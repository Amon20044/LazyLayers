import { getHeapStatistics } from 'node:v8';
import { readMemorySignals, type MemorySignalReader, type MemorySignals } from './memorySignals.js';

export type MemoryCategory = 'fresh' | 'stale' | 'metadata' | 'queue' | 'transient' | (string & {});
export type MemoryLimit =
  | number
  | `${number}%`
  | `${number}${'B' | 'KB' | 'MB' | 'GB' | 'KiB' | 'MiB' | 'GiB'}`;
export interface MemoryBudgetOptions {
  /**
   * Bytes all caches sharing this budget may hold. Percentages are of
   * effective memory (the container limit, or host memory). A value above
   * {@link MAX_MEMORY_SHARE} of effective memory is lowered to it, with a
   * warning, so a typo cannot let the cache take the whole machine.
   */
  maxMemory: MemoryLimit;
  minMemory?: MemoryLimit;
  /**
   * Resident memory (RSS) the whole process should stay under. Above 90% of it
   * the budget enters pressure and shrinks; above 100% it is critical. Unlike
   * `maxMemory`, which bounds what the cache stores, this reacts to everything
   * the process holds, including memory outside the V8 heap. Percentages are
   * of effective memory. Default: effective memory itself (the container
   * limit, or host memory), so a process nearing it always makes the cache
   * give memory back.
   */
  maxProcessMemory?: MemoryLimit;
  memory?: MemorySignalReader;
  /**
   * How often to sample machine and process memory, in milliseconds. Default
   * 5000; 0 turns periodic sampling off. Writes still check the V8 heap, and
   * a check that finds it near its limit starts sampling until memory is
   * normal again, so turning sampling off cannot let the cache exhaust the heap.
   */
  sampleIntervalMs?: number;
  pressureWindowMs?: number;
  recoveryWindowMs?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => any;
  clearTimer?: (timer: any) => void;
}
export interface MemoryBudgetSnapshot {
  hardCap: number;
  target: number;
  accountedBytes: number;
  pressureState: 'normal' | 'pressure' | 'critical';
  /**
   * What the last sample found pressing: `budget` (accounted bytes over the
   * cap), `available` (little free memory), `psi` (kernel stall pressure),
   * `heap` (V8 heap near its limit), `process` (RSS near `maxProcessMemory`).
   */
  pressureCauses: PressureCause[];
  categories: Record<string, number>;
  clients: number;
  signals: MemorySignals;
  evictions: number;
  admissions: number;
  failedAdmissions: number;
}
export type PressureCause = 'budget' | 'available' | 'psi' | 'heap' | 'process';
type PressureState = MemoryBudgetSnapshot['pressureState'];

/**
 * Largest share of effective memory that `maxMemory` may claim. A larger
 * setting, such as `'100%'` or a size above the container limit, would leave
 * nothing for the rest of the process, so it is lowered to this share.
 */
export const MAX_MEMORY_SHARE = 0.75;

/** Heap use, as a share of V8's heap limit, at which the budget enters pressure. */
const HEAP_PRESSURE_RATIO = 0.85;
/** Heap use at which the budget is critical: close to an out-of-memory crash. */
const HEAP_CRITICAL_RATIO = 0.95;
/** Share of `maxProcessMemory` at which the budget enters pressure. */
const PROCESS_PRESSURE_RATIO = 0.9;

/** Share of what the caches hold that they keep, per sample, under sustained pressure. */
const PRESSURE_KEEP = 0.9;
/** Share they keep, per sample, when memory is critical. */
const CRITICAL_KEEP = 0.7;
/** Share of the hard cap the target regains per calm sample once pressure has passed. */
const RECOVERY_STEP = 0.05;

/** Evictions per slice of reclaiming; later slices run on later turns of the event loop. */
const RECLAIM_SLICE = 1024;

/**
 * Reservations, and reserved bytes, between two checks of the V8 heap, so a
 * burst of writes between samples cannot exhaust it.
 */
const GUARD_EVERY_RESERVATIONS = 1024;
const GUARD_EVERY_BYTES = 4 * 2 ** 20;

/** Registered clients above which caches are probably created and never closed. */
const MANY_CLIENTS = 1000;

const DEFAULT_SAMPLE_INTERVAL_MS = 5000;

/**
 * On Cloudflare Workers periodic sampling is off unless asked for: a pending setInterval keeps a
 * Durable Object from hibernating, and it is billed for that time. Pressure found while reserving
 * memory still starts sampling until memory is normal again (guard).
 */
function defaultSampleIntervalMs(): number {
  const agent = (globalThis as { navigator?: { userAgent?: string } }).navigator?.userAgent;
  return agent === 'Cloudflare-Workers' ? 0 : DEFAULT_SAMPLE_INTERVAL_MS;
}

/** Tier of a client that does not choose one. */
const DEFAULT_TIER = 1;

/**
 * Categories for bookkeeping rather than cached values: in-flight loads,
 * queued operations, invalidation state and admission counters. Each has its
 * own cap where it is used, and refusing it would fail reads and loads rather
 * than free memory, so it is checked against the hard cap, not the target that
 * pressure lowers.
 */
const BOOKKEEPING: ReadonlySet<string> = new Set([
  'metadata',
  'queue',
  'transient',
  'coordination-metadata',
]);

export interface MemoryBudgetClient {
  /** Free one entry's bytes. False when the client has nothing it can free. */
  evictOne: () => boolean;
  /**
   * Clients in a lower tier give up memory first. Default 1. A cache's
   * fail-safe snapshots use 0: they are read only when a loader fails, so they
   * are the least valuable bytes it holds.
   */
  tier?: number;
}

const units: Record<string, number> = {
  B: 1,
  KB: 1000,
  MB: 1e6,
  GB: 1e9,
  KiB: 1024,
  MiB: 2 ** 20,
  GiB: 2 ** 30,
};
function parseLimit(value: MemoryLimit, capacity: number): number {
  if (typeof value === 'number') return value;
  const percent = /^([\d.]+)%$/.exec(value);
  if (percent) {
    const p = Number(percent[1]);
    if (p <= 0 || p > 100)
      throw new RangeError('Memory percentage must be greater than 0 and no greater than 100');
    return (capacity * p) / 100;
  }
  const bytes = /^([\d.]+)(B|KB|MB|GB|KiB|MiB|GiB)$/.exec(value);
  if (bytes) return Number(bytes[1]) * units[bytes[2]];
  throw new RangeError(`Invalid memory limit: ${String(value)}`);
}

/** `maxMemory` in whole bytes, as configured, before {@link MAX_MEMORY_SHARE} applies. */
function requestedBytes(options: MemoryBudgetOptions, signals: MemorySignals): number {
  const capacity =
    signals.effectiveBytes ?? (typeof options.maxMemory === 'number' ? options.maxMemory : 0);
  return Math.floor(parseLimit(options.maxMemory, capacity));
}

function formatBytes(bytes: number): string {
  if (bytes >= 2 ** 30) return `${(bytes / 2 ** 30).toFixed(1)} GiB`;
  if (bytes >= 2 ** 20) return `${(bytes / 2 ** 20).toFixed(1)} MiB`;
  return `${bytes} bytes`;
}

const warned = new Set<string>();
/** Emit a process warning once per code, where the runtime supports it. */
function warnOnce(code: string, message: string): void {
  if (warned.has(code)) return;
  warned.add(code);
  if (typeof process !== 'undefined' && typeof process.emitWarning === 'function') {
    process.emitWarning(message, { code, type: 'LazyLayersWarning' });
  } else {
    console.warn(`[${code}] ${message}`);
  }
}

const SEVERITY: Record<PressureState, number> = { normal: 0, pressure: 1, critical: 2 };

/**
 * Shared, process-local byte ledger for all cache namespaces.
 *
 * Writes reserve bytes here; a write that does not fit makes its store evict
 * its least valuable entries first. The budget also watches the process: when
 * free memory, kernel pressure, the V8 heap or RSS approach a limit, it lowers
 * the target to a share of what the caches hold and evicts down to it, lowest
 * tier first, in slices that never block the event loop for long.
 */
export class MemoryBudget {
  /** Bytes the caches may hold: `maxMemory`, lowered to {@link MAX_MEMORY_SHARE} of effective memory. */
  readonly hardCap: number;
  /** `maxMemory` in bytes as configured, before it was lowered. */
  readonly requestedMaxMemory: number;
  readonly minMemory?: number;
  /**
   * RSS ceiling for the whole process: `maxProcessMemory`, or effective
   * memory when that is not set. Undefined only when neither is known.
   */
  readonly maxProcessMemory?: number;
  private causes: PressureCause[] = [];
  private target: number;
  private used = 0;
  private readonly categories = new Map<string, number>();
  private readonly clients: MemoryBudgetClient[] = [];
  /** Clients grouped by tier, lowest first; rebuilt after clients change. */
  private tiers: MemoryBudgetClient[][] | undefined;
  private state: PressureState = 'normal';
  private pressureAt?: number;
  private recoveryAt?: number;
  private timer?: any;
  /** True while sampling runs only because a write found the heap near its limit. */
  private emergencySampling = false;
  private reclaimPending: ReturnType<typeof setImmediate> | undefined;
  private reservationsSinceGuard = 0;
  private bytesSinceGuard = 0;
  private evictions = 0;
  private admissions = 0;
  private failedAdmissions = 0;
  private readonly now: () => number;
  private readonly opts: MemoryBudgetOptions;
  private signals: MemorySignals;

  constructor(options: MemoryBudgetOptions) {
    this.opts = options;
    this.now = options.now ?? Date.now;
    this.signals = readMemorySignals(options.memory);
    if (
      options.sampleIntervalMs !== undefined &&
      (options.sampleIntervalMs < 0 || !Number.isFinite(options.sampleIntervalMs))
    )
      throw new RangeError('sampleIntervalMs must be positive or zero');
    const requested = requestedBytes(options, this.signals);
    if (!Number.isFinite(requested) || requested <= 0 || !Number.isInteger(requested))
      throw new RangeError('maxMemory must resolve to a positive integer');
    this.requestedMaxMemory = requested;
    this.hardCap = requested;
    const effective = this.signals.effectiveBytes;
    if (effective !== undefined && requested > effective * MAX_MEMORY_SHARE) {
      this.hardCap = Math.max(1, Math.floor(effective * MAX_MEMORY_SHARE));
      warnOnce(
        'LAZY_LAYERS_MAX_MEMORY',
        `maxMemory resolves to ${formatBytes(requested)}, more than ${MAX_MEMORY_SHARE * 100}% of the ${formatBytes(effective)} this process can use; the cache will hold at most ${formatBytes(this.hardCap)}.`,
      );
    }

    const capacity = effective ?? (typeof options.maxMemory === 'number' ? options.maxMemory : 0);
    const minMemory =
      options.minMemory === undefined
        ? undefined
        : Math.floor(parseLimit(options.minMemory, capacity));
    if (
      minMemory !== undefined &&
      (minMemory <= 0 || !Number.isInteger(minMemory) || minMemory > requested)
    )
      throw new RangeError('minMemory must be a positive integer no greater than maxMemory');
    this.minMemory = minMemory === undefined ? undefined : Math.min(minMemory, this.hardCap);
    if (options.maxProcessMemory !== undefined) {
      const limit = Math.floor(parseLimit(options.maxProcessMemory, capacity));
      if (!Number.isFinite(limit) || limit <= 0) {
        throw new RangeError('maxProcessMemory must resolve to a positive number of bytes');
      }
      this.maxProcessMemory = limit;
    } else {
      this.maxProcessMemory = effective;
    }
    this.target = this.hardCap;
  }

  register(client: MemoryBudgetClient | (() => boolean)): () => void {
    const value = typeof client === 'function' ? { evictOne: client } : client;
    this.clients.push(value);
    this.tiers = undefined;
    if (this.clients.length > MANY_CLIENTS) {
      warnOnce(
        'LAZY_LAYERS_MANY_CACHES',
        `More than ${MANY_CLIENTS} caches share one memory budget. Create caches once and reuse them, and call close() on caches you no longer need.`,
      );
    }
    const interval = this.opts.sampleIntervalMs ?? defaultSampleIntervalMs();
    if (!this.timer && interval !== 0) this.startSampling(interval);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      const i = this.clients.indexOf(value);
      if (i >= 0) this.clients.splice(i, 1);
      this.tiers = undefined;
      if (!this.clients.length) this.stopSampling();
    };
  }

  tryReserve(bytes: number, category: MemoryCategory = 'fresh'): boolean {
    if (!Number.isFinite(bytes) || !Number.isInteger(bytes) || bytes < 0) return false;
    this.bytesSinceGuard += bytes;
    if (
      ++this.reservationsSinceGuard >= GUARD_EVERY_RESERVATIONS ||
      this.bytesSinceGuard >= GUARD_EVERY_BYTES
    ) {
      this.guard();
    }
    const limit = BOOKKEEPING.has(category) ? this.hardCap : this.target;
    if (this.used + bytes > limit) {
      this.failedAdmissions++;
      return false;
    }
    this.used += bytes;
    this.categories.set(category, (this.categories.get(category) ?? 0) + bytes);
    this.admissions++;
    return true;
  }

  release(bytes: number, category: MemoryCategory = 'fresh'): void {
    if (!Number.isFinite(bytes) || !Number.isInteger(bytes) || bytes < 0) return;
    const prior = this.categories.get(category) ?? 0;
    const amount = Math.min(bytes, prior, this.used);
    if (!amount) return;
    this.categories.set(category, prior - amount);
    this.used -= amount;
  }

  /** Read memory signals, update the pressure state and target, and evict down to the target. */
  sample(signals?: MemorySignals | MemorySignalReader): MemoryBudgetSnapshot {
    this.evaluate(
      signals &&
        'available' in signals &&
        ('effectiveBytes' in signals || 'availableBytes' in signals)
        ? (signals as MemorySignals)
        : readMemorySignals((signals as MemorySignalReader) ?? this.opts.memory),
    );
    this.reclaim();
    if (this.emergencySampling && this.state === 'normal' && this.target >= this.hardCap) {
      this.stopSampling();
    }
    return this.snapshot();
  }

  /** Admission gate for gradual recovery; callers can use it before promotions. */
  permitsPromotion(bytes = 0): boolean {
    return (
      this.state === 'normal' &&
      Number.isFinite(bytes) &&
      Number.isInteger(bytes) &&
      bytes >= 0 &&
      this.used + bytes <= this.target
    );
  }

  /** Bytes currently reserved. Cheap: no snapshot object is built. */
  get accountedBytes(): number {
    return this.used;
  }

  /** Bytes reservations may currently reach; lowered under memory pressure. */
  get targetBytes(): number {
    return this.target;
  }

  /** Current pressure state. Cheap: no snapshot object is built. */
  get pressureState(): PressureState {
    return this.state;
  }

  snapshot(): MemoryBudgetSnapshot {
    return {
      hardCap: this.hardCap,
      target: this.target,
      accountedBytes: this.used,
      pressureState: this.state,
      pressureCauses: [...this.causes],
      categories: Object.fromEntries(this.categories),
      clients: this.clients.length,
      signals: this.signals,
      evictions: this.evictions,
      admissions: this.admissions,
      failedAdmissions: this.failedAdmissions,
    };
  }

  close(): void {
    this.stopSampling();
    if (this.reclaimPending) clearImmediate(this.reclaimPending);
    this.reclaimPending = undefined;
    this.clients.length = 0;
    this.tiers = undefined;
  }

  /** Update the pressure state and target from `signals`. Evicts nothing itself. */
  private evaluate(signals: MemorySignals): void {
    this.signals = signals;
    const now = this.now();
    const available = signals.availableBytes;
    const capacity = signals.effectiveBytes ?? this.hardCap;
    const ratio = available !== undefined && capacity > 0 ? available / capacity : undefined;
    const psiCritical = signals.psiSomeAvg10 !== undefined && signals.psiSomeAvg10 >= 50;
    const psiPressure = signals.psiSomeAvg10 !== undefined && signals.psiSomeAvg10 >= 10;
    const { heapUsedBytes, heapLimitBytes, rssBytes } = signals;
    const heapRatio =
      heapUsedBytes !== undefined && heapLimitBytes !== undefined && heapLimitBytes > 0
        ? heapUsedBytes / heapLimitBytes
        : undefined;
    const processRatio =
      this.maxProcessMemory !== undefined && rssBytes !== undefined
        ? rssBytes / this.maxProcessMemory
        : undefined;

    const criticalCauses: PressureCause[] = [];
    if (this.used > this.hardCap) criticalCauses.push('budget');
    if (ratio !== undefined && ratio < 0.05) criticalCauses.push('available');
    if (psiCritical) criticalCauses.push('psi');
    if (heapRatio !== undefined && heapRatio >= HEAP_CRITICAL_RATIO) criticalCauses.push('heap');
    if (processRatio !== undefined && processRatio >= 1) criticalCauses.push('process');

    // Bytes above a lowered target are not a cause of their own: reclaiming
    // removes them, and counting them would keep the target falling after the
    // machine has recovered whenever some bytes cannot be evicted.
    const pressureCauses: PressureCause[] = [];
    if (ratio !== undefined && ratio < 0.15) pressureCauses.push('available');
    if (psiPressure) pressureCauses.push('psi');
    if (heapRatio !== undefined && heapRatio >= HEAP_PRESSURE_RATIO) pressureCauses.push('heap');
    if (processRatio !== undefined && processRatio >= PROCESS_PRESSURE_RATIO) {
      pressureCauses.push('process');
    }

    const critical = criticalCauses.length > 0;
    const pressured = !critical && pressureCauses.length > 0;
    this.causes = critical ? criticalCauses : pressureCauses;
    if (critical) {
      this.state = 'critical';
      this.shrink(CRITICAL_KEEP);
      this.pressureAt = now;
      this.recoveryAt = undefined;
    } else if (pressured) {
      this.pressureAt ??= now;
      this.recoveryAt = undefined;
      if (now - this.pressureAt >= (this.opts.pressureWindowMs ?? 5000)) {
        this.state = 'pressure';
        this.shrink(PRESSURE_KEEP);
      }
    } else {
      this.recoveryAt ??= now;
      this.pressureAt = undefined;
      if (now - this.recoveryAt >= (this.opts.recoveryWindowMs ?? 30000)) {
        this.state = 'normal';
        this.target = Math.min(
          this.hardCap,
          this.target + Math.max(1, Math.floor(this.hardCap * RECOVERY_STEP)),
        );
      }
    }
  }

  /**
   * Lower the target to `keep` of what the caches hold, or of the current
   * target when that is lower. Relative to what is held, so pressure always
   * frees memory, even when the caches are far below their cap.
   */
  private shrink(keep: number): void {
    this.target = Math.max(
      this.minMemory ?? 1,
      Math.floor(Math.min(this.target, this.used) * keep),
    );
  }

  /**
   * Evict until the reserved bytes fit the target: lowest tier first, round
   * robin within a tier, and at most {@link RECLAIM_SLICE} evictions now. The
   * rest is scheduled. A tier is left once every client in it has failed to
   * free anything in a row.
   */
  private reclaim(): void {
    let remaining = RECLAIM_SLICE;
    for (const tier of this.clientTiers()) {
      let idle = 0;
      let cursor = 0;
      while (this.used > this.target && idle < tier.length) {
        if (remaining-- === 0) {
          this.scheduleReclaim();
          return;
        }
        const client = tier[cursor++ % tier.length] as MemoryBudgetClient;
        const before = this.used;
        let evicted = false;
        try {
          evicted = client.evictOne();
        } catch {
          /* one failing client must not stop the others from freeing memory */
        }
        if (evicted) this.evictions++;
        idle = evicted && this.used < before ? 0 : idle + 1;
      }
      if (this.used <= this.target) return;
    }
  }

  private scheduleReclaim(): void {
    if (this.reclaimPending !== undefined || this.clients.length === 0) return;
    this.reclaimPending = setImmediate(() => {
      this.reclaimPending = undefined;
      this.reclaim();
    });
    this.reclaimPending.unref?.();
  }

  private clientTiers(): MemoryBudgetClient[][] {
    if (this.tiers === undefined) {
      const byTier = new Map<number, MemoryBudgetClient[]>();
      for (const client of this.clients) {
        const tier = client.tier ?? DEFAULT_TIER;
        const list = byTier.get(tier);
        if (list) list.push(client);
        else byTier.set(tier, [client]);
      }
      this.tiers = [...byTier.entries()].sort((a, b) => a[0] - b[0]).map(([, list]) => list);
    }
    return this.tiers;
  }

  /**
   * Check the V8 heap and RSS between samples. Only a check that finds the process closer to a limit than the
   * current state takes a full sample. Evicting then runs on the next turn of
   * the event loop, never inside the write that made the check.
   */
  private guard(): void {
    this.reservationsSinceGuard = 0;
    this.bytesSinceGuard = 0;
    const level = this.quickLevel();
    const escalates =
      SEVERITY[level] > SEVERITY[this.state] &&
      (level === 'critical' || this.pressureAt === undefined);
    if (!escalates) return;
    this.evaluate(readMemorySignals(this.opts.memory));
    if (this.used > this.target) this.scheduleReclaim();
    if (!this.timer && this.clients.length > 0) {
      // Sampling may be off; keep watching until memory is normal again.
      this.emergencySampling = true;
      this.startSampling(this.opts.sampleIntervalMs || DEFAULT_SAMPLE_INTERVAL_MS);
    }
  }

  /** Pressure level from the V8 heap and RSS alone, which are cheap to read. */
  private quickLevel(): PressureState {
    const reader = this.opts.memory;
    let heapUsed = reader?.heapUsedBytes;
    let heapLimit = reader?.heapLimitBytes;
    if (heapUsed === undefined || heapLimit === undefined) {
      const heap = getHeapStatistics();
      heapUsed ??= heap.used_heap_size;
      heapLimit ??= heap.heap_size_limit;
    }
    const heapRatio = heapLimit > 0 ? heapUsed / heapLimit : 0;
    const processRatio =
      this.maxProcessMemory === undefined
        ? 0
        : (reader?.rssBytes ?? process.memoryUsage.rss()) / this.maxProcessMemory;
    if (heapRatio >= HEAP_CRITICAL_RATIO || processRatio >= 1) return 'critical';
    if (heapRatio >= HEAP_PRESSURE_RATIO || processRatio >= PROCESS_PRESSURE_RATIO) {
      return 'pressure';
    }
    return 'normal';
  }

  private startSampling(ms: number): void {
    const timer = this.opts.setTimer ?? ((fn, delay) => setInterval(fn, delay));
    this.timer = timer(() => this.sample(), ms);
    this.timer?.unref?.();
  }

  private stopSampling(): void {
    if (this.timer) (this.opts.clearTimer ?? clearInterval)(this.timer);
    this.timer = undefined;
    this.emergencySampling = false;
  }
}

let defaultBudget: MemoryBudget | undefined;
export function getDefaultMemoryBudget(options?: MemoryBudgetOptions): MemoryBudget {
  if (!defaultBudget) defaultBudget = new MemoryBudget(options ?? { maxMemory: '20%' });
  else if (options) {
    const requested = requestedBytes(options, readMemorySignals(options.memory));
    if (requested !== defaultBudget.requestedMaxMemory)
      throw new Error(
        `Conflicting shared memory budget configuration: maxMemory resolves to ${formatBytes(requested)}, but the process-wide budget was created with ${formatBytes(defaultBudget.requestedMaxMemory)}. Configure L1 memory limits the same way for every cache, or pass each cache its own MemoryBudget as memoryBudget.`,
      );
  }
  return defaultBudget;
}
export function resetDefaultMemoryBudget(): void {
  defaultBudget?.close();
  defaultBudget = undefined;
}
