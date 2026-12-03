import type { MemoryBudget } from './memoryBudget.js';

/** Bytes charged per snapshot on top of its payload and key. */
const SNAPSHOT_OVERHEAD_BYTES = 80;

/** Snapshots kept by default; the oldest leave first. */
export const DEFAULT_FAIL_SAFE_MAX_ENTRIES = 1_000;

/** Bytes snapshots may hold by default. */
export const DEFAULT_FAIL_SAFE_MAX_BYTES = 16 * 1024 * 1024;

/**
 * One fail-safe snapshot. `encoded` holds the record: its bytes, or a one-byte
 * string holding them, as the built-in L1 keeps small records. When it is
 * undefined the snapshot is the `value` reference itself (L1 `reference` mode).
 */
export interface Snapshot {
  encoded: Buffer | string | undefined;
  value: unknown;
  bytes: number;
  /** On the {@link coarseNow} clock. */
  expiresAt: number;
  /** Position in insertion order; a ring entry with another sequence is stale. */
  sequence: number;
}

const MIN_RING = 16;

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
 *
 * Insertion order lives in a ring of (key, sequence) beside the map, so the
 * oldest snapshot is found in O(1). Reading it from the map's own order would
 * skip every deleted entry V8 has not yet compacted, which grows to O(n) per
 * eviction in exactly this first-in, first-out use. Removing a snapshot leaves
 * its ring entry stale; stale entries are skipped, and compacted once they
 * outnumber live ones.
 */
export class FailSafeStore<K> {
  private readonly entries = new Map<K, Snapshot>();
  private totalBytes = 0;
  private ringKeys: (K | undefined)[] = new Array(MIN_RING);
  private ringSequences = new Float64Array(MIN_RING);
  private ringHead = 0;
  private ringLength = 0;
  private nextSequence = 0;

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
   * @param encoded The value's record, as bytes or a one-byte string; when
   *   undefined, `value` itself is kept (L1 `reference` mode).
   * @returns whether the snapshot was kept.
   */
  store(
    key: K,
    encoded: Buffer | string | undefined,
    value: unknown,
    payloadBytes: number,
    expiresAt: number,
    limits: SnapshotLimits,
  ): boolean {
    this.remove(key);
    if (limits.maxEntries === 0 || limits.maxBytes === 0) return false;
    // V8 stores a key with at most two bytes per character.
    const keyLength = typeof key === 'string' ? key.length : String(key).length;
    const bytes = payloadBytes + keyLength * 2 + SNAPSHOT_OVERHEAD_BYTES;
    if (bytes > limits.maxBytes) return false;
    if (this.budget && !this.budget.tryReserve(bytes, 'stale')) return false;

    const sequence = this.nextSequence++;
    this.entries.set(key, {
      encoded,
      value: encoded === undefined ? value : undefined,
      bytes,
      expiresAt,
      sequence,
    });
    this.ringPush(key, sequence);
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
    const mask = this.ringKeys.length - 1;
    while (this.ringLength > 0) {
      const index = this.ringHead;
      const key = this.ringKeys[index] as K;
      const sequence = this.ringSequences[index] as number;
      this.ringKeys[index] = undefined;
      this.ringHead = (index + 1) & mask;
      this.ringLength -= 1;
      const entry = this.entries.get(key);
      if (entry !== undefined && entry.sequence === sequence) {
        this.entries.delete(key);
        this.totalBytes -= entry.bytes;
        this.budget?.release(entry.bytes, 'stale');
        return true;
      }
    }
    return false;
  }

  clear(): void {
    if (this.totalBytes > 0) this.budget?.release(this.totalBytes, 'stale');
    this.entries.clear();
    this.totalBytes = 0;
    this.ringKeys = new Array(MIN_RING);
    this.ringSequences = new Float64Array(MIN_RING);
    this.ringHead = 0;
    this.ringLength = 0;
  }

  private ringPush(key: K, sequence: number): void {
    if (this.ringLength === this.ringKeys.length) {
      // Mostly stale entries: drop them instead of growing.
      if (this.ringLength >= 2 * this.entries.size + MIN_RING) this.compactRing();
      else this.resizeRing(this.ringKeys.length * 2);
    }
    const index = (this.ringHead + this.ringLength) & (this.ringKeys.length - 1);
    this.ringKeys[index] = key;
    this.ringSequences[index] = sequence;
    this.ringLength += 1;
  }

  /** Keep only ring entries still live, in order, from the current head. */
  private compactRing(): void {
    const mask = this.ringKeys.length - 1;
    let kept = 0;
    for (let offset = 0; offset < this.ringLength; offset++) {
      const index = (this.ringHead + offset) & mask;
      const key = this.ringKeys[index] as K;
      const sequence = this.ringSequences[index] as number;
      this.ringKeys[index] = undefined;
      if (this.entries.get(key)?.sequence !== sequence) continue;
      const target = (this.ringHead + kept) & mask;
      this.ringKeys[target] = key;
      this.ringSequences[target] = sequence;
      kept += 1;
    }
    this.ringLength = kept;
  }

  private resizeRing(capacity: number): void {
    const keys: (K | undefined)[] = new Array(capacity);
    const sequences = new Float64Array(capacity);
    const mask = this.ringKeys.length - 1;
    for (let offset = 0; offset < this.ringLength; offset++) {
      const index = (this.ringHead + offset) & mask;
      keys[offset] = this.ringKeys[index];
      sequences[offset] = this.ringSequences[index] as number;
    }
    this.ringKeys = keys;
    this.ringSequences = sequences;
    this.ringHead = 0;
  }
}
