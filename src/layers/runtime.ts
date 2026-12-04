/**
 * One layer at run time: the adapter, plus everything the cache enforces
 * around it whatever the adapter does. That covers:
 * - deadlines
 * - bounded concurrency
 * - a circuit breaker
 * - error classification
 * - repair tracking
 * - counters
 */
import { CircuitBreaker } from '../cache/circuitBreaker.js';
import { matchesPattern } from '../cache/pattern.js';
import type { CacheOptions, EncodedCacheStore } from '../types/core.types.js';
import type { CacheKey } from '../types/index.js';
import {
  ADAPTER_INFO,
  type AdapterInfo,
  ByteStoreBase,
  SIGNALLED,
  type SignalledOperations,
} from './define.js';
import {
  AdapterContractError,
  AdapterRejectedError,
  AdapterUnavailableError,
  type UnavailableReason,
} from './errors.js';
import type {
  LayerCapabilities,
  LayerScope,
  LayerState,
  LayerStats,
  PromotePolicy,
} from './types.js';

export const DEFAULT_LAYER_MAX_CONCURRENT = 64;
export const DEFAULT_LAYER_MAX_QUEUE = 1_024;
export const DEFAULT_LAYER_DEADLINE_MS = 1_000;
export const DEFAULT_LAYER_BREAKER_FAILURES = 5;
export const DEFAULT_LAYER_BREAKER_COOLDOWN_MS = 5_000;
/** Keys a layer remembers as needing repair before it stops serving reads altogether. */
export const MAX_REPAIR_KEYS = 10_000;
/** Pattern deletes remembered for a layer that cannot delete by pattern. */
export const MAX_BLOCKED_PATTERNS = 64;
/** Background writes queued per layer before new ones are dropped. */
export const MAX_BACKGROUND_WRITES = 1_024;

/** Everything the runtime needs about one layer, resolved once at build time. */
export interface LayerConfig {
  index: number;
  name: string;
  kind: string;
  scope: LayerScope;
  store: EncodedCacheStore<CacheKey, unknown>;
  capabilities: LayerCapabilities;
  ttlMs?: number;
  maxTtlMs?: number;
  promote: PromotePolicy;
  admit: { maxValueBytes?: number; minValueBytes?: number };
  readOnly: boolean;
  write: 'await' | 'background';
  maxConcurrent: number;
  maxQueue: number;
  deadlineMs: number;
  breaker: false | { failureThreshold: number; cooldownMs: number };
  coordinator: boolean;
  extensions: Record<string, unknown>;
  owned: boolean;
  close?: () => unknown;
}

/** What the runtime reports to its owner. */
export interface LayerRuntimeEvents {
  error(layer: LayerRuntime, operation: string, reason: UnavailableReason, error: unknown): void;
  contract(layer: LayerRuntime, error: AdapterContractError): void;
  state(layer: LayerRuntime, state: LayerState): void;
}

interface Waiter {
  start: () => void;
  timer: ReturnType<typeof setTimeout>;
}

export class LayerRuntime {
  readonly stats: LayerStats = {
    hits: 0,
    misses: 0,
    writes: 0,
    deletes: 0,
    promotions: 0,
    errors: 0,
    timeouts: 0,
    rejected: 0,
    skipped: 0,
    dropped: 0,
    latencyMs: 0,
  };
  /** Background writes, chained per key so they land in order. */
  readonly pending = new Map<string, Promise<void>>();
  /** Keys whose last write or delete failed here: not read from this layer until repaired. */
  readonly repair = new Set<string>();
  /** Pattern deletes this layer could not run, with when they stop mattering. */
  readonly blockedPatterns: { pattern: string; until: number }[] = [];
  /** Reads are skipped until this time, after more failures than can be tracked. */
  untrustedUntil = 0;

  private readonly signalled?: SignalledOperations;
  private readonly info?: AdapterInfo;
  private readonly breaker?: CircuitBreaker;
  private active = 0;
  private readonly queue: Waiter[] = [];
  private closed = false;
  private lastState: LayerState = 'ready';

  constructor(
    readonly config: LayerConfig,
    private readonly events: LayerRuntimeEvents,
  ) {
    const store = config.store as Partial<{
      [SIGNALLED]: SignalledOperations;
      [ADAPTER_INFO]: AdapterInfo;
    }>;
    // Only a store built by defineStore()/adaptStore() itself takes the
    // signalled path. A wrapper that copied the store with a spread carries
    // the symbol too, and using it would skip the wrapper's own methods.
    this.signalled = store instanceof ByteStoreBase ? store[SIGNALLED] : undefined;
    this.info = store[ADAPTER_INFO];
    if (config.breaker !== false) {
      this.breaker = new CircuitBreaker({
        failureThreshold: config.breaker.failureThreshold,
        cooldownMs: config.breaker.cooldownMs,
      });
    }
  }

  get name(): string {
    return this.config.name;
  }

  get state(): LayerState {
    if (this.closed) return 'closed';
    if (this.breaker !== undefined && this.breaker.currentState !== 'closed') return 'degraded';
    if (this.untrustedUntil > Date.now()) return 'degraded';
    return 'ready';
  }

  /** The store itself, for lease operations the tiered store forwards. */
  get store(): EncodedCacheStore<CacheKey, unknown> {
    return this.config.store;
  }

  // ------------------------------------------------------------ operations

  getEncoded(key: CacheKey): Promise<{ buffer: Buffer; ttlRemainingMs: number } | undefined> {
    return this.run('get', async (signal) => {
      const hit = this.signalled
        ? await this.signalled.getEncoded(key, signal)
        : await this.config.store.getEncoded(key);
      if (hit === undefined || hit === null) return undefined;
      if (
        !(hit.buffer instanceof Uint8Array) ||
        !Number.isFinite(hit.ttlRemainingMs) ||
        hit.ttlRemainingMs <= 0
      ) {
        throw new AdapterContractError(this.name, 'get', 'returned a malformed entry');
      }
      return hit;
    });
  }

  setEncoded(key: CacheKey, payload: Uint8Array, ttlMs: number): Promise<void> {
    return this.run('set', async (signal) => {
      if (this.signalled) await this.signalled.setEncoded(key, payload, ttlMs, signal);
      else await this.config.store.setEncoded(key, payload, ttlOptions(ttlMs));
    });
  }

  delete(key: CacheKey): Promise<void> {
    return this.run('delete', async (signal) => {
      if (this.signalled) await this.signalled.delete(key, signal);
      else await this.config.store.delete(key);
    });
  }

  deleteByPattern(pattern: string): Promise<void> {
    return this.run('deletePattern', async (signal) => {
      if (this.signalled?.deleteByPattern) await this.signalled.deleteByPattern(pattern, signal);
      else await this.config.store.deleteByPattern(pattern);
    });
  }

  clear(): Promise<void> {
    return this.run('clear', () => this.config.store.clear());
  }

  size(): Promise<number> {
    return this.run('size', () => this.config.store.size());
  }

  // --------------------------------------------------------------- policy

  /** The TTL this layer stores an entry for, given the entry's own TTL. */
  ttlFor(entryTtlMs: number | undefined, fallbackMs: number): number {
    const base = entryTtlMs ?? this.config.ttlMs ?? fallbackMs;
    const capped = this.config.maxTtlMs === undefined ? base : Math.min(base, this.config.maxTtlMs);
    return Math.max(1, Math.floor(capped));
  }

  admits(bytes: number): boolean {
    const { maxValueBytes, minValueBytes } = this.config.admit;
    const backendMax = this.config.capabilities.maxValueBytes;
    if (maxValueBytes !== undefined && bytes > maxValueBytes) return false;
    if (backendMax !== undefined && bytes > backendMax) return false;
    if (minValueBytes !== undefined && bytes < minValueBytes) return false;
    return true;
  }

  /** Whether a read may use this layer for `key`. */
  readable(key: string, now: number): boolean {
    if (this.untrustedUntil > now) return false;
    if (this.repair.size !== 0 && this.repair.has(key)) return false;
    const patterns = this.blockedPatterns;
    if (patterns.length !== 0) {
      for (let i = patterns.length - 1; i >= 0; i--) {
        const blocked = patterns[i] as { pattern: string; until: number };
        if (blocked.until <= now) patterns.splice(i, 1);
        else if (matchesPattern(key, blocked.pattern)) return false;
      }
    }
    return true;
  }

  /** Remember a key whose write or delete failed here. */
  markForRepair(key: string): void {
    if (this.repair.size >= MAX_REPAIR_KEYS) {
      this.distrust();
      return;
    }
    this.repair.add(key);
  }

  /** Remember a pattern delete this layer could not run. */
  blockPattern(pattern: string): void {
    if (this.blockedPatterns.length >= MAX_BLOCKED_PATTERNS) {
      this.distrust();
      return;
    }
    this.blockedPatterns.push({ pattern, until: Date.now() + this.longestTtlMs() });
  }

  /** Stop reading this layer until everything it may hold has expired. */
  distrust(): void {
    this.untrustedUntil = Date.now() + this.longestTtlMs();
    this.repair.clear();
    this.reportState();
  }

  private longestTtlMs(): number {
    return this.config.maxTtlMs ?? this.config.ttlMs ?? 24 * 60 * 60 * 1000;
  }

  // -------------------------------------------------------------- running

  /**
   * Run one adapter operation with the layer's breaker, concurrency limit and
   * deadline. Resolves with the result, or rejects with one of the adapter
   * error classes. Never leaves a rejection unhandled, even after a timeout.
   */
  async run<T>(operation: string, call: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.closed) throw new AdapterUnavailableError(this.name, operation, 'closed');
    const breaker = this.breaker;
    if (breaker !== undefined && !breaker.canCall()) {
      this.stats.skipped++;
      throw new AdapterUnavailableError(this.name, operation, 'circuit-open');
    }
    const epoch = breaker?.currentEpoch;
    await this.acquireSlot(operation);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const started = performance.now();
    try {
      const attempt = Promise.resolve().then(() => call(controller.signal));
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const error = new AdapterUnavailableError(this.name, operation, 'timeout');
          controller.abort(error);
          reject(error);
        }, this.config.deadlineMs);
        timer.unref?.();
      });
      let result: T;
      try {
        result = await Promise.race([attempt, deadline]);
      } catch (error) {
        attempt.catch(() => {});
        throw error;
      }
      this.recordLatency(performance.now() - started);
      breaker?.recordSuccess(epoch);
      this.reportState();
      return result;
    } catch (raw) {
      throw this.classify(operation, raw, epoch);
    } finally {
      clearTimeout(timer);
      this.releaseSlot();
    }
  }

  private classify(operation: string, raw: unknown, epoch: number | undefined): Error {
    const error = this.info?.mapError ? safeMap(this.info.mapError, raw) : raw;
    if (error instanceof AdapterRejectedError) {
      this.stats.rejected++;
      return error;
    }
    if (error instanceof AdapterContractError) {
      this.stats.errors++;
      this.events.contract(this, error);
      return error;
    }
    const reason: UnavailableReason =
      error instanceof AdapterUnavailableError ? error.reason : 'failed';
    if (reason === 'timeout') this.stats.timeouts++;
    else this.stats.errors++;
    if (reason !== 'closed') this.breaker?.recordFailure(epoch);
    this.events.error(this, operation, reason, error);
    this.reportState();
    return error instanceof AdapterUnavailableError
      ? error
      : new AdapterUnavailableError(this.name, operation, reason, { cause: error });
  }

  private acquireSlot(operation: string): Promise<void> | void {
    if (this.active < this.config.maxConcurrent) {
      this.active++;
      return;
    }
    if (this.queue.length >= this.config.maxQueue) {
      this.stats.rejected++;
      throw new AdapterUnavailableError(this.name, operation, 'overload');
    }
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        start: () => {
          clearTimeout(waiter.timer);
          resolve();
        },
        timer: setTimeout(() => {
          const at = this.queue.indexOf(waiter);
          if (at !== -1) this.queue.splice(at, 1);
          this.stats.timeouts++;
          reject(new AdapterUnavailableError(this.name, operation, 'timeout'));
        }, this.config.deadlineMs),
      };
      waiter.timer.unref?.();
      this.queue.push(waiter);
    });
  }

  private releaseSlot(): void {
    const next = this.queue.shift();
    if (next === undefined) this.active--;
    else next.start();
  }

  private recordLatency(ms: number): void {
    const stats = this.stats;
    stats.latencyMs = stats.latencyMs === 0 ? ms : stats.latencyMs * 0.9 + ms * 0.1;
  }

  private reportState(): void {
    const state = this.state;
    if (state === this.lastState) return;
    this.lastState = state;
    this.events.state(this, state);
  }

  /** Wait for background writes, then release the adapter if this cache created it. */
  async close(): Promise<void> {
    if (this.closed) return;
    await Promise.allSettled([...this.pending.values()]);
    this.closed = true;
    for (const waiter of this.queue.splice(0)) clearTimeout(waiter.timer);
    this.reportState();
    if (this.config.owned) {
      try {
        await (this.config.close?.() ?? this.info?.close?.());
      } catch {
        // Closing is best effort: the cache is already shut.
      }
    }
  }
}

function ttlOptions(ttlMs: number): CacheOptions {
  return { ttlMs, levels: { L2: { ttlMs } } };
}

function safeMap(map: (error: unknown) => unknown, error: unknown): unknown {
  try {
    return map(error);
  } catch {
    return error;
  }
}
