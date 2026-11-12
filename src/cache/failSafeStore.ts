import type { MemoryBudget } from './memoryBudget.js';

/** Bytes charged per snapshot on top of its payload and key. */
const SNAPSHOT_OVERHEAD_BYTES = 80;

/** Snapshots kept by default; the oldest leave first. */
export const DEFAULT_FAIL_SAFE_MAX_ENTRIES = 1_000;

/** Bytes snapshots may hold by default. */
export const DEFAULT_FAIL_SAFE_MAX_BYTES = 16 * 1024 * 1024;

/**
 * One fail-safe snapshot. `encoded` holds wire bytes; when it is undefined the
 * snapshot is the `value` reference itself (L1 `reference` mode).
 */
export interface Snapshot {
  encoded: Buffer | undefined;
  value: unknown;
  bytes: number;
  /** On the {@link coarseNow} clock. */
  expiresAt: number;
}

export interface SnapshotLimits {
  maxEntries: number;
  maxBytes: number;
}

/**
 * Values kept after they leave the cache, to answer when the origin fails.
 *
 * A bounded map in insertion order: when a limit is reached the oldest
 * snapshot leaves. Every snapshot is charged to the shared memory budget under
 * `stale`, so memory pressure can reclaim them through {@link evictOldest}.
 * Deciding when to keep a snapshot, and decoding it, is the cache's job.
 */
export class FailSafeStore<K> {
  private readonly entries = new Map<K, Snapshot>();
  private totalBytes = 0;

  constructor(private readonly budget: MemoryBudget | undefined) {}

  get size(): number {
    return this.entries.size;
  }

  get bytes(): number {
    return this.totalBytes;
  }

  keys(): IterableIterator<K> {
    return this.entries.keys();
  }

  /** The snapshot for `key` if it is still usable at `now`. An expired one is removed. */
  get(key: K, now: number): Snapshot | undefined {
    const entry = this.entries.get(key);
    if (entry === undefined) return undefined;
    if (entry.expiresAt <= now) {
      this.remove(key);
      return undefined;
    }
    return entry;
  }

  /**
   * Extend the snapshot for `key` if it holds exactly `held` (the same bytes or
   * object). Returns false when there is no such snapshot. A single timestamp
   * update; nothing is copied or re-reserved.
   */
  refresh(key: K, held: unknown, expiresAt: number): boolean {
    const entry = this.entries.get(key);
    if (entry === undefined) return false;
    const same = entry.encoded === undefined ? entry.value === held : entry.encoded === held;
    if (!same) return false;
    entry.expiresAt = expiresAt;
    return true;
  }

  /**
   * Keep a snapshot for `key`, replacing any previous one. The previous
   * snapshot is removed even when the new one is refused (by the limits or the
   * memory budget), so an older value is never left in place of a newer one.
   *
   * @returns whether the snapshot was kept.
   */
  store(
    key: K,
    held: { encoded: Buffer; value?: undefined } | { encoded?: undefined; value: unknown },
    payloadBytes: number,
    expiresAt: number,
    limits: SnapshotLimits,
  ): boolean {
    this.remove(key);
    if (limits.maxEntries === 0 || limits.maxBytes === 0) return false;
    const bytes = payloadBytes + Buffer.byteLength(String(key)) * 2 + SNAPSHOT_OVERHEAD_BYTES;
    if (bytes > limits.maxBytes) return false;
    if (this.budget && !this.budget.tryReserve(bytes, 'stale')) return false;

    this.entries.set(key, { encoded: held.encoded, value: held.value, bytes, expiresAt });
    this.totalBytes += bytes;
    while (this.entries.size > limits.maxEntries || this.totalBytes > limits.maxBytes) {
      if (!this.evictOldest()) break;
    }
    return this.entries.has(key);
  }

  remove(key: K): void {
    const entry = this.entries.get(key);
    if (entry === undefined) return;
    this.entries.delete(key);
    this.totalBytes -= entry.bytes;
    this.budget?.release(entry.bytes, 'stale');
  }

  /** Remove the oldest snapshot. Registered with the memory budget so pressure can reclaim snapshots. */
  evictOldest(): boolean {
    const oldest = this.entries.keys().next();
    if (oldest.done) return false;
    this.remove(oldest.value);
    return true;
  }

  clear(): void {
    if (this.totalBytes > 0) this.budget?.release(this.totalBytes, 'stale');
    this.entries.clear();
    this.totalBytes = 0;
  }
}
