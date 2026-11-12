import type { MemoryBudget } from './memoryBudget.js';

interface NegativeEntry {
  expiresAt: number;
  bytes: number;
}

/**
 * Keys recently confirmed absent at the origin, so a stream of lookups for
 * missing keys does not reach it every time.
 *
 * A bounded map in insertion order: the oldest entry leaves when the entry or
 * byte limit is reached. Entries are charged to the shared memory budget as
 * coordination metadata. Whether negative caching applies, and for how long,
 * is the cache's decision.
 */
export class NegativeCache<K> {
  private readonly entries = new Map<K, NegativeEntry>();
  private totalBytes = 0;

  /**
   * @param budget Shared memory budget, if any.
   * @param maxBytes Ceiling on the bytes this structure may hold.
   */
  constructor(
    private readonly budget: MemoryBudget | undefined,
    private readonly maxBytes: number,
  ) {}

  get size(): number {
    return this.entries.size;
  }

  get bytes(): number {
    return this.totalBytes;
  }

  keys(): IterableIterator<K> {
    return this.entries.keys();
  }

  /** True when `key` is remembered as missing at `now`. An expired entry is removed. */
  has(key: K, now: number): boolean {
    if (this.entries.size === 0) return false;
    const entry = this.entries.get(key);
    if (entry === undefined) return false;
    if (entry.expiresAt <= now) {
      this.remove(key);
      return false;
    }
    return true;
  }

  /**
   * Remember `key` as missing until `expiresAt`, making room within
   * `maxEntries` and the byte ceiling by dropping the oldest entries.
   *
   * @returns whether the key was remembered.
   */
  remember(key: K, expiresAt: number, keyBytes: number, maxEntries: number): boolean {
    if (maxEntries === 0 || keyBytes > this.maxBytes) return false;
    this.remove(key);
    while (this.entries.size >= maxEntries || this.totalBytes + keyBytes > this.maxBytes) {
      if (!this.removeOldest()) break;
    }
    if (this.budget && !this.budget.tryReserve(keyBytes, 'coordination-metadata')) return false;
    this.entries.set(key, { expiresAt, bytes: keyBytes });
    this.totalBytes += keyBytes;
    return true;
  }

  remove(key: K): void {
    const entry = this.entries.get(key);
    if (entry === undefined) return;
    this.entries.delete(key);
    this.totalBytes -= entry.bytes;
    this.budget?.release(entry.bytes, 'coordination-metadata');
  }

  clear(): void {
    if (this.totalBytes > 0) this.budget?.release(this.totalBytes, 'coordination-metadata');
    this.entries.clear();
    this.totalBytes = 0;
  }

  private removeOldest(): boolean {
    const oldest = this.entries.keys().next();
    if (oldest.done) return false;
    this.remove(oldest.value);
    return true;
  }
}
