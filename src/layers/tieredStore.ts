/**
 * Every layer after the memory layer, chained into one store.
 *
 * The cache uses a `TieredStore` as its shared tier, so the lease, fencing,
 * fail-safe and invalidation machinery that already guards the shared tier
 * applies to every layer. This store adds the rules for several layers:
 *
 * - **Read:** nearest layer first. A hit is copied into the promotable layers
 *   in front of it, unless this process changed the key during the read.
 * - **Write and delete:** farthest layer first, so a nearer layer is never left
 *   newer than a farther one. A promotable layer is swept once more shortly
 *   afterwards, to remove a copy that a concurrent reader promoted from a
 *   farther layer before it changed.
 * - **Failure:** a failing layer is skipped. A key whose write or delete failed
 *   in a layer is not read from that layer until the change is repaired.
 * - **Leases:** owned by the coordinator, the nearest layer that can lease. On a
 *   lease miss the farther layers are read before the origin is called, and a
 *   hit there fills the coordinator under the same lease.
 */
import type {
  AtomicPublicationResult,
  CacheOptions,
  DescribableStore,
  EncodedCacheStore,
  LeaseReadResult,
  LeaseReleaseResult,
  StoreDescription,
} from '../types/core.types.js';
import type { CacheKey } from '../types/index.js';
import { DEFAULT_CACHE_TTL_MS } from '../cache/defaults.js';
import { FrequencySketch } from '../memory/frequencySketch.js';
import { decodeCacheRecord, encodeWithStats } from '../utils/serializer.js';
import { AdapterContractError, AdapterUnavailableError } from './errors.js';
import { MAX_BACKGROUND_WRITES, type LayerRuntime } from './runtime.js';
import { REPAIR_INTERVAL_MS } from '../cache/repairSet.js';
import type { LayerDescription } from './types.js';

type EncodedHit = { buffer: Buffer; ttlRemainingMs: number };

interface Resweep {
  due: number;
  id: string;
  seq: number;
  apply: (layer: LayerRuntime) => Promise<void>;
}

/** Pending resweeps before new ones are skipped. */
const MAX_RESWEEPS = 65_536;

/** Mutated keys this process remembers, to keep reads from promoting what a write replaced. */
const MUTATION_MEMORY = 16_384;

export interface TieredStoreOptions {
  /** Fallback TTL for writes that bring none. */
  defaultTtlMs?: number;
  /** Delay before the second sweep of promotable layers after a change. 0 disables it. */
  resweepMs: number;
  /** Called for every hit, promotion and drop, when anyone listens. */
  onPromote?: (layer: LayerRuntime, key: CacheKey, from: LayerRuntime) => void;
  onDrop?: (layer: LayerRuntime, key: CacheKey, reason: 'not-admitted' | 'queue-full') => void;
}

/**
 * Per-key change counter. A read records the counter when it starts. Its
 * promotion is skipped when the key changed since, or when the key's record
 * was forgotten after the read started (conservative).
 */
class MutationLog {
  clock = 0;
  private forgottenUpTo = 0;
  private readonly keys = new Map<string, number>();

  touch(key: string): number {
    const seq = ++this.clock;
    this.keys.delete(key);
    this.keys.set(key, seq);
    if (this.keys.size > MUTATION_MEMORY) {
      const oldest = this.keys.entries().next().value as [string, number];
      this.keys.delete(oldest[0]);
      this.forgottenUpTo = oldest[1];
    }
    return seq;
  }

  touchAll(): void {
    this.forgottenUpTo = ++this.clock;
    this.keys.clear();
  }

  changedSince(key: string, seq: number): boolean {
    const last = this.keys.get(key);
    if (last !== undefined) return last > seq;
    return this.forgottenUpTo > seq;
  }
}

export class TieredStore implements EncodedCacheStore<CacheKey, unknown>, DescribableStore {
  readonly encodedFormat = 'lazy-layers-hc1' as const;
  readonly defaultTtlMs?: number;
  readonly coordinator?: LayerRuntime;

  // Lease capabilities, present only when the coordinator has them, so the
  // cache's capability checks see exactly what this chain can do.
  readonly readOrAcquireSupported?: boolean;
  readonly atomicPublicationSupported?: boolean;
  acquireLock?: (key: CacheKey, token: string, ttlMs: number) => Promise<boolean>;
  releaseLock?: (key: CacheKey, token: string) => Promise<void>;
  renewLock?: (key: CacheKey, token: string, ttlMs: number) => Promise<boolean>;
  getEncodedOrAcquireLock?: (
    key: CacheKey,
    token: string,
    lockTtlMs: number,
  ) => Promise<LeaseReadResult>;
  publishIfOwner?: (
    key: CacheKey,
    token: string,
    buffer: Uint8Array,
    options?: CacheOptions | number,
  ) => Promise<AtomicPublicationResult>;
  publishAndRelease?: (
    key: CacheKey,
    token: string,
    buffer: Uint8Array,
    options?: CacheOptions | number,
  ) => Promise<LeaseReleaseResult>;

  private rawLeaseOps: {
    publishIfOwner?: (
      key: CacheKey,
      token: string,
      buffer: Uint8Array,
      options?: CacheOptions | number,
    ) => Promise<AtomicPublicationResult>;
    publishAndRelease?: (
      key: CacheKey,
      token: string,
      buffer: Uint8Array,
      options?: CacheOptions | number,
    ) => Promise<LeaseReleaseResult>;
  } = {};
  private readonly mutations = new MutationLog();
  private readonly sketch = new FrequencySketch();
  /** Promotable layers in front of another layer: the ones a resweep repeats a change on. */
  private readonly resweepTargets: readonly LayerRuntime[];
  private readonly resweepQueue: Resweep[] = [];
  private resweepHead = 0;
  private resweepTimer?: ReturnType<typeof setTimeout>;
  /** Resweeps skipped because the queue was full. */
  resweepsDropped = 0;
  private repairTimer: ReturnType<typeof setInterval> | undefined;
  private closed = false;

  constructor(
    readonly layers: readonly LayerRuntime[],
    private readonly options: TieredStoreOptions,
  ) {
    if (layers.length === 0) throw new RangeError('A tiered store needs at least one layer');
    this.coordinator = layers.find((layer) => layer.config.coordinator);
    this.defaultTtlMs =
      options.defaultTtlMs ?? this.coordinator?.config.ttlMs ?? layers[0]?.config.ttlMs;
    this.resweepTargets = layers.filter(
      (layer, index) =>
        index < layers.length - 1 && !layer.config.readOnly && layer.config.promote !== 'never',
    );
    this.installLeases();
    // The repair timer is armed only while a layer has failed changes (scheduleRepair).
  }

  /** Remember a failed change in `layer` and make sure the background repair runs. */
  private markForRepair(layer: LayerRuntime, id: string): void {
    layer.markForRepair(id);
    this.scheduleRepair();
  }

  /** Remember a pattern delete `layer` could not run and make sure the repair runs. */
  private blockLayerPattern(layer: LayerRuntime, pattern: string): void {
    layer.blockPattern(pattern);
    this.scheduleRepair();
  }

  /**
   * Retry failed changes every REPAIR_INTERVAL_MS while some are left. An idle store holds no
   * timer, so a host that sleeps when idle (a Durable Object) can hibernate.
   */
  private scheduleRepair(): void {
    if (this.closed || this.repairTimer !== undefined) return;
    if (this.layers.every((layer) => layer.repair.clean)) return;
    this.repairTimer = setInterval(() => void this.repairSome(), REPAIR_INTERVAL_MS);
    this.repairTimer.unref?.();
  }

  // --------------------------------------------------------------------- read

  async getEncoded(key: CacheKey): Promise<EncodedHit | undefined> {
    const seq = this.mutations.clock;
    const found = await this.readFrom(key, 0, this.layers.length);
    if (found === undefined) return undefined;
    if (found.index > 0) this.promote(key, found.hit, found.index, seq);
    return found.hit;
  }

  /**
   * Read layers `[from, to)` nearest first and report where the value was
   * found. Rejects only when every layer in range failed, so the cache can
   * tell an outage from a miss.
   */
  private async readFrom(
    key: CacheKey,
    from: number,
    to: number,
  ): Promise<{ hit: EncodedHit; index: number } | undefined> {
    const id = String(key);
    const now = Date.now();
    let failed = 0;
    let tried = 0;
    let lastError: unknown;
    for (let index = from; index < to; index++) {
      const layer = this.layers[index] as LayerRuntime;
      if (!layer.readable(id, now)) continue;
      tried++;
      let hit: EncodedHit | undefined;
      try {
        hit = await layer.getEncoded(key);
      } catch (error) {
        if (!(error instanceof AdapterContractError)) {
          failed++;
          lastError = error;
        }
        continue;
      }
      if (hit === undefined) {
        layer.stats.misses++;
        continue;
      }
      layer.stats.hits++;
      return { hit, index };
    }
    if (tried !== 0 && failed === tried) {
      throw lastError instanceof AdapterUnavailableError
        ? lastError
        : new AdapterUnavailableError('tiers', 'get', 'failed', { cause: lastError });
    }
    return undefined;
  }

  /**
   * Copy a hit from layer `source` into the promotable layers in front of it,
   * except `exclude` (a coordinator already filled under its lease).
   */
  private promote(
    key: CacheKey,
    hit: EncodedHit,
    source: number,
    seq: number,
    exclude?: LayerRuntime,
  ): void {
    const id = String(key);
    let counted = false;
    for (let index = 0; index < source; index++) {
      const target = this.layers[index] as LayerRuntime;
      if (target === exclude) continue;
      const policy = target.config.promote;
      if (policy === 'never' || target.config.readOnly) continue;
      if (policy !== 'always') {
        if (!counted) {
          this.sketch.record(id);
          counted = true;
        }
        const minHits = policy === 'adaptive' ? 2 : policy.minHits;
        if (this.sketch.estimate(id) < minHits) continue;
      }
      if (!target.admits(hit.buffer.byteLength)) continue;
      const ttlMs = target.ttlFor(hit.ttlRemainingMs, hit.ttlRemainingMs);
      const from = this.layers[source] as LayerRuntime;
      this.background(target, id, async () => {
        if (this.mutations.changedSince(id, seq)) return;
        await target.setEncoded(key, hit.buffer, ttlMs);
        target.stats.promotions++;
        this.options.onPromote?.(target, key, from);
      });
    }
  }

  async get(key: CacheKey): Promise<unknown> {
    const hit = await this.getEncoded(key);
    if (hit === undefined) return undefined;
    const record = decodeCacheRecord(hit.buffer);
    return record.hit ? record.value : undefined;
  }

  async has(key: CacheKey): Promise<boolean> {
    return (await this.getEncoded(key)) !== undefined;
  }

  async getOrSet(
    key: CacheKey,
    loader: () => Promise<unknown>,
    options?: CacheOptions,
  ): Promise<unknown> {
    const cached = await this.get(key);
    if (cached !== undefined) return cached;
    const value = await loader();
    if (value !== undefined) await this.set(key, value, options);
    return value;
  }

  async size(): Promise<number> {
    for (const layer of this.layers) {
      try {
        return await layer.size();
      } catch {
        // try the next layer
      }
    }
    return 0;
  }

  // -------------------------------------------------------------------- write

  async set(key: CacheKey, value: unknown, options?: CacheOptions): Promise<void> {
    await this.setEncoded(key, encodeWithStats(value).buffer, options);
  }

  async setEncoded(key: CacheKey, payload: Uint8Array, options?: CacheOptions): Promise<void> {
    const id = String(key);
    const seq = this.mutations.touch(id);
    const entryTtl = entryTtlMs(options);
    await this.writeLayers(key, payload, entryTtl, undefined);
    this.resweep(id, seq, (layer) => layer.setEncoded(key, payload, this.ttlOf(layer, entryTtl)));
  }

  /**
   * Write every writable layer except `skip`, farthest first. Awaited layers
   * finish before this resolves. Rejects only when no awaited layer accepted
   * the write and at least one was tried.
   */
  private async writeLayers(
    key: CacheKey,
    payload: Uint8Array,
    entryTtl: number | undefined,
    skip: LayerRuntime | undefined,
  ): Promise<void> {
    const id = String(key);
    let awaited = 0;
    let failed = 0;
    let lastError: unknown;
    for (let index = this.layers.length - 1; index >= 0; index--) {
      const layer = this.layers[index] as LayerRuntime;
      if (layer === skip || layer.config.readOnly) continue;
      if (!layer.admits(payload.byteLength)) {
        // A value this layer will not hold must not leave an older one readable.
        layer.stats.dropped++;
        this.options.onDrop?.(layer, key, 'not-admitted');
        this.background(layer, id, () => layer.delete(key));
        continue;
      }
      const ttlMs = this.ttlOf(layer, entryTtl);
      const write = async () => {
        await layer.setEncoded(key, payload, ttlMs);
        layer.stats.writes++;
        layer.repair.delete(id);
      };
      if (layer.config.write === 'background') {
        this.background(layer, id, write);
        continue;
      }
      awaited++;
      try {
        await this.afterPending(layer, id);
        await write();
      } catch (error) {
        failed++;
        lastError = error;
        this.markForRepair(layer, id);
      }
    }
    if (awaited !== 0 && failed === awaited) throw lastError;
  }

  async delete(key: CacheKey): Promise<void> {
    const id = String(key);
    const seq = this.mutations.touch(id);
    let tried = 0;
    let failed = 0;
    let lastError: unknown;
    for (let index = this.layers.length - 1; index >= 0; index--) {
      const layer = this.layers[index] as LayerRuntime;
      if (layer.config.readOnly) continue;
      tried++;
      try {
        await this.afterPending(layer, id);
        await layer.delete(key);
        layer.stats.deletes++;
        layer.repair.delete(id);
      } catch (error) {
        failed++;
        lastError = error;
        this.markForRepair(layer, id);
      }
    }
    this.resweep(id, seq, (layer) => layer.delete(key));
    if (tried !== 0 && failed === tried) throw lastError;
  }

  async deleteByPattern(pattern: string): Promise<void> {
    this.mutations.touchAll();
    for (let index = this.layers.length - 1; index >= 0; index--) {
      const layer = this.layers[index] as LayerRuntime;
      if (layer.config.readOnly) {
        this.blockLayerPattern(layer, pattern);
        continue;
      }
      if (!layer.config.capabilities.patternDelete) {
        // It cannot forget these keys, so it must stop serving them.
        this.blockLayerPattern(layer, pattern);
        continue;
      }
      try {
        await layer.deleteByPattern(pattern);
      } catch {
        this.blockLayerPattern(layer, pattern);
      }
    }
  }

  async clear(): Promise<void> {
    this.mutations.touchAll();
    for (let index = this.layers.length - 1; index >= 0; index--) {
      const layer = this.layers[index] as LayerRuntime;
      if (layer.config.readOnly) continue;
      try {
        await layer.clear();
      } catch {
        layer.distrust();
      }
    }
  }

  // ------------------------------------------------------------------- leases

  private installLeases(): void {
    const coordinator = this.coordinator;
    if (coordinator === undefined) return;
    const store = coordinator.store as EncodedCacheStore<CacheKey, unknown> & {
      acquireLock?: (key: CacheKey, token: string, ttlMs: number) => Promise<boolean>;
      releaseLock?: (key: CacheKey, token: string) => Promise<void>;
      renewLock?: (key: CacheKey, token: string, ttlMs: number) => Promise<boolean>;
      getEncodedOrAcquireLock?: (
        key: CacheKey,
        token: string,
        lockTtlMs: number,
      ) => Promise<LeaseReadResult>;
      publishIfOwner?: (
        key: CacheKey,
        token: string,
        buffer: Uint8Array,
        options?: CacheOptions | number,
      ) => Promise<AtomicPublicationResult>;
      publishAndRelease?: (
        key: CacheKey,
        token: string,
        buffer: Uint8Array,
        options?: CacheOptions | number,
      ) => Promise<LeaseReleaseResult>;
    };
    const caps = coordinator.config.capabilities;
    if (!caps.leases || typeof store.acquireLock !== 'function') return;
    const acquire = store.acquireLock.bind(store);
    const release = store.releaseLock?.bind(store);
    if (release === undefined) return;

    this.acquireLock = (key, token, ttlMs) =>
      coordinator.run('acquireLock', () => acquire(key, token, ttlMs));
    this.releaseLock = (key, token) => coordinator.run('releaseLock', () => release(key, token));
    if (typeof store.renewLock === 'function') {
      const renew = store.renewLock.bind(store);
      this.renewLock = (key, token, ttlMs) =>
        coordinator.run('renewLock', () => renew(key, token, ttlMs));
    }

    if (caps.readOrAcquire && typeof store.getEncodedOrAcquireLock === 'function') {
      const readOrAcquire = store.getEncodedOrAcquireLock.bind(store);
      (this as { readOrAcquireSupported?: boolean }).readOrAcquireSupported = true;
      this.getEncodedOrAcquireLock = (key, token, lockTtlMs) =>
        this.readOrAcquire(key, token, lockTtlMs, (k, t, ttl) =>
          coordinator.run('readOrAcquire', () => readOrAcquire(k, t, ttl)),
        );
    }

    if (caps.atomicPublish && typeof store.publishIfOwner === 'function') {
      const publishIfOwner = store.publishIfOwner.bind(store);
      this.rawLeaseOps.publishIfOwner = publishIfOwner;
      (this as { atomicPublicationSupported?: boolean }).atomicPublicationSupported = true;
      this.publishIfOwner = async (key, token, buffer, options) => {
        const result = await this.publishThenFill(key, buffer, options, () =>
          publishIfOwner(key, token, buffer, this.coordinatorTtl(options)),
        );
        return result;
      };
      if (typeof store.publishAndRelease === 'function') {
        const publishAndRelease = store.publishAndRelease.bind(store);
        this.rawLeaseOps.publishAndRelease = publishAndRelease;
        this.publishAndRelease = (key, token, buffer, options) =>
          this.publishThenFill(key, buffer, options, () =>
            publishAndRelease(key, token, buffer, this.coordinatorTtl(options)),
          );
      }
    }
  }

  /**
   * Read the layers in front of the coordinator, then read-or-lease at the
   * coordinator, then, holding the lease, read the layers behind it. A hit
   * behind the coordinator fills it under the lease and releases the lease.
   */
  private async readOrAcquire(
    key: CacheKey,
    token: string,
    lockTtlMs: number,
    readOrAcquire: (key: CacheKey, token: string, ttlMs: number) => Promise<LeaseReadResult>,
  ): Promise<LeaseReadResult> {
    const coordinator = this.coordinator as LayerRuntime;
    const at = coordinator.config.index;
    const seq = this.mutations.clock;
    const id = String(key);

    if (at > 0) {
      const near = await this.readFrom(key, 0, at).catch(() => undefined);
      if (near !== undefined) {
        if (near.index > 0) this.promote(key, near.hit, near.index, seq);
        return { kind: 'hit', ...near.hit };
      }
    }

    if (!coordinator.readable(id, Date.now())) {
      // The coordinator may hold a stale copy of this key, so its read is not
      // used. Its lease is still taken, and farther layers answer the read.
      const acquired = await this.acquireLock?.(key, token, lockTtlMs);
      if (acquired !== true) return { kind: 'contended' };
      return this.fillFromFarther(key, token, { kind: 'acquired' }, seq);
    }

    const result = await readOrAcquire(key, token, lockTtlMs);
    if (result.kind === 'hit') {
      coordinator.stats.hits++;
      if (at > 0)
        this.promote(
          key,
          { buffer: result.buffer, ttlRemainingMs: result.ttlRemainingMs },
          at,
          seq,
        );
      return result;
    }
    coordinator.stats.misses++;
    if (result.kind === 'contended') return result;
    return this.fillFromFarther(key, token, result, seq);
  }

  private async fillFromFarther(
    key: CacheKey,
    token: string,
    lease: LeaseReadResult,
    seq: number,
  ): Promise<LeaseReadResult> {
    const coordinator = this.coordinator as LayerRuntime;
    const at = coordinator.config.index;
    if (at + 1 >= this.layers.length) return lease;
    const far = await this.readFrom(key, at + 1, this.layers.length).catch(() => undefined);
    if (far === undefined) return lease;
    const ttlMs = coordinator.ttlFor(far.hit.ttlRemainingMs, far.hit.ttlRemainingMs);
    if (lease.kind === 'acquired') {
      // Fill the coordinator under the lease, so a writer that fenced it wins.
      try {
        const published = await this.publishUnderLease(key, token, far.hit.buffer, ttlMs);
        if (published !== 'not-owner') coordinator.stats.promotions++;
      } catch {
        await this.releaseLock?.(key, token).catch(() => {});
      }
    }
    // Every other promotable layer in front of the hit, but never the
    // coordinator outside its lease: that write would fence other loaders.
    this.promote(key, far.hit, far.index, seq, coordinator);
    return { kind: 'hit', ...far.hit };
  }

  /** Write the coordinator only while `token` still owns the lease, then release it. */
  private async publishUnderLease(
    key: CacheKey,
    token: string,
    buffer: Buffer,
    ttlMs: number,
  ): Promise<AtomicPublicationResult | LeaseReleaseResult> {
    const coordinator = this.coordinator as LayerRuntime;
    const raw = this.rawLeaseOps;
    if (raw.publishAndRelease) {
      const release = raw.publishAndRelease;
      return coordinator.run('publish', () => release(key, token, buffer, ttlMs));
    }
    if (raw.publishIfOwner) {
      const publish = raw.publishIfOwner;
      const result = await coordinator.run('publish', () => publish(key, token, buffer, ttlMs));
      await this.releaseLock?.(key, token);
      return result;
    }
    // No ownership check exists: release, and let the next reader load normally.
    await this.releaseLock?.(key, token);
    return 'not-owner';
  }

  /** Publish at the coordinator, then write the other layers if it was accepted. */
  private async publishThenFill<R extends AtomicPublicationResult | LeaseReleaseResult>(
    key: CacheKey,
    buffer: Uint8Array,
    options: CacheOptions | number | undefined,
    publish: () => Promise<R>,
  ): Promise<R> {
    const coordinator = this.coordinator as LayerRuntime;
    const id = String(key);
    const seq = this.mutations.touch(id);
    const result = await coordinator.run('publish', publish);
    if (result === 'not-owner') return result;
    coordinator.stats.writes++;
    coordinator.repair.delete(id);
    const entryTtl = typeof options === 'number' ? options : entryTtlMs(options);
    await this.writeLayers(key, buffer, entryTtl, coordinator).catch(() => {});
    this.resweep(id, seq, (layer) =>
      layer === coordinator
        ? Promise.resolve()
        : layer.setEncoded(key, buffer, this.ttlOf(layer, entryTtl)),
    );
    return result;
  }

  private coordinatorTtl(options: CacheOptions | number | undefined): number {
    const coordinator = this.coordinator as LayerRuntime;
    const entryTtl = typeof options === 'number' ? options : entryTtlMs(options);
    return this.ttlOf(coordinator, entryTtl);
  }

  // ------------------------------------------------------------------ helpers

  private ttlOf(layer: LayerRuntime, entryTtl: number | undefined): number {
    return layer.ttlFor(entryTtl, this.defaultTtlMs ?? DEFAULT_CACHE_TTL_MS);
  }

  /** Run `task` after earlier background work for the same key on this layer. */
  private background(layer: LayerRuntime, id: string, task: () => Promise<void>): void {
    if (this.closed) return;
    const previous = layer.pending.get(id);
    if (previous === undefined && layer.pending.size >= MAX_BACKGROUND_WRITES) {
      layer.stats.dropped++;
      // Dropping a write could leave an older value readable: stop trusting it for this key.
      this.markForRepair(layer, id);
      this.options.onDrop?.(layer, id, 'queue-full');
      return;
    }
    const next: Promise<void> = (previous ?? Promise.resolve())
      .then(task)
      .catch(() => {
        this.markForRepair(layer, id);
      })
      .finally(() => {
        if (layer.pending.get(id) === next) layer.pending.delete(id);
      });
    layer.pending.set(id, next);
  }

  private async afterPending(layer: LayerRuntime, id: string): Promise<void> {
    const pending = layer.pending.get(id);
    if (pending !== undefined) await pending;
  }

  /**
   * Repeat a change on the promotable layers that sit in front of another
   * layer, after `resweepMs`, unless the key changed again since. This removes
   * a copy that a concurrent reader promoted from a farther layer before the
   * change reached it.
   */
  private resweep(id: string, seq: number, apply: (layer: LayerRuntime) => Promise<void>): void {
    if (this.options.resweepMs <= 0 || this.closed || this.resweepTargets.length === 0) return;
    if (this.resweepQueue.length - this.resweepHead >= MAX_RESWEEPS) {
      this.resweepsDropped++;
      return;
    }
    this.resweepQueue.push({ due: Date.now() + this.options.resweepMs, id, seq, apply });
    if (this.resweepTimer === undefined) this.scheduleResweep(this.options.resweepMs);
  }

  private scheduleResweep(delayMs: number): void {
    this.resweepTimer = setTimeout(() => this.runResweeps(), Math.max(0, delayMs));
    this.resweepTimer.unref?.();
  }

  /** Apply every due resweep. One timer serves all of them, so writes create no timers. */
  private runResweeps(): void {
    this.resweepTimer = undefined;
    if (this.closed) return;
    const now = Date.now();
    const queue = this.resweepQueue;
    while (this.resweepHead < queue.length) {
      const entry = queue[this.resweepHead] as Resweep;
      if (entry.due > now) break;
      this.resweepHead++;
      if (this.mutations.changedSince(entry.id, entry.seq)) continue;
      for (const layer of this.resweepTargets) {
        this.background(layer, entry.id, () => entry.apply(layer));
      }
    }
    if (this.resweepHead > 1_024 && this.resweepHead * 2 > queue.length) {
      queue.splice(0, this.resweepHead);
      this.resweepHead = 0;
    }
    const next = queue[this.resweepHead];
    if (next !== undefined) this.scheduleResweep(next.due - now);
  }

  /** Retry deletes for keys whose change failed, a batch at a time. */
  private async repairSome(): Promise<void> {
    for (const layer of this.layers) {
      if (layer.repair.size === 0 || layer.state !== 'ready') continue;
      await layer.repair.repairSome((id) => layer.delete(id));
    }
    if (this.repairTimer !== undefined && this.layers.every((layer) => layer.repair.clean)) {
      clearInterval(this.repairTimer);
      this.repairTimer = undefined;
    }
  }

  // --------------------------------------------------------------- reporting

  describe(): StoreDescription {
    return {
      kind: 'tiered',
      label: `Tiered: ${this.layers.map((layer) => layer.name).join(' → ')}`,
      details: { layers: this.layers.length, coordinator: this.coordinator?.name ?? 'none' },
    };
  }

  /** Each layer as plain data. Index 0 here is the first layer after memory. */
  describeLayers(offset: number): LayerDescription[] {
    return this.layers.map((layer) => describeLayer(layer, offset));
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.repairTimer);
    clearTimeout(this.resweepTimer);
    this.resweepQueue.length = 0;
    await Promise.allSettled(this.layers.map((layer) => layer.close()));
  }
}

function entryTtlMs(options: CacheOptions | undefined): number | undefined {
  return options?.levels?.L2?.ttlMs ?? options?.ttlMs;
}

export function describeLayer(layer: LayerRuntime, offset: number): LayerDescription {
  const config = layer.config;
  const promote =
    typeof config.promote === 'string' ? config.promote : `minHits:${config.promote.minHits}`;
  return {
    index: config.index + offset,
    name: config.name,
    kind: config.kind,
    scope: config.scope,
    state: layer.state,
    coordinator: config.coordinator,
    readOnly: config.readOnly,
    promote,
    write: config.write,
    ...policyOf(config),
    ...(config.ttlMs !== undefined ? { ttlMs: config.ttlMs } : {}),
    ...(config.maxTtlMs !== undefined ? { maxTtlMs: config.maxTtlMs } : {}),
    capabilities: { ...config.capabilities },
    extensions: { ...config.extensions },
    stats: { ...layer.stats, latencyMs: Math.round(layer.stats.latencyMs * 1000) / 1000 },
  };
}

/** The eviction policy of an in-process tier, read defensively. */
function policyOf(config: LayerRuntime['config']): { policy?: string } {
  if (config.kind !== 'memory') return {};
  try {
    const policy = (config.store as { policyName?: unknown }).policyName;
    return typeof policy === 'string' ? { policy } : {};
  } catch {
    return {};
  }
}
