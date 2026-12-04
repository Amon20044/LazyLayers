import { growUint8, LinkedSlots } from '../linkedSlots.js';
import type { EvictionPolicy, EvictionPolicyFactory } from './types.js';

/** Options of {@link lfuPolicy}. */
export interface LfuPolicyOptions {
  /**
   * Highest access count an entry can reach, from 2 to 64. Default 15. A low
   * cap lets a newly popular key catch up with an old favourite sooner.
   */
  maxFrequency?: number;
  /**
   * Halve every count after this many hits per resident entry, so keys that
   * were popular long ago do not stay forever. From 1 to 1,000. Default 10.
   */
  agingPeriod?: number;
}

/** Highest allowed `maxFrequency`. */
export const MAX_LFU_FREQUENCY = 64;

/**
 * Least frequently used, with aging.
 *
 * Each entry has an access count from 1 to `maxFrequency`. Entries with the
 * same count share a list ordered by recency, so the victim is the least
 * recently used entry among the least frequently used: O(1) per hit, insert
 * and eviction, and eight bytes of links plus one byte of count per entry.
 *
 * Plain LFU never forgets: a key read a million times yesterday would outlive
 * every key read today. Every `agingPeriod` hits per resident entry the counts
 * are halved, which costs one pass over the entries and is amortised to well
 * under one step per hit.
 *
 * Use it for skewed, stable popularity: product catalogues, configuration,
 * reference data. For recency-driven or shifting workloads prefer `s3fifo`
 * (the default) or `sieve`.
 */
export class LfuPolicy implements EvictionPolicy {
  readonly name = 'lfu';
  private readonly maxFrequency: number;
  private readonly agingPeriod: number;
  /** One list per count. Index 0 is unused. All share one pair of link arrays. */
  private readonly buckets: LinkedSlots[];
  private frequency: Uint8Array;
  private resident = 0;
  private hitsSinceAging = 0;
  private evictions = 0;
  private agings = 0;

  constructor(capacity: number, options: LfuPolicyOptions = {}) {
    this.maxFrequency = options.maxFrequency ?? 15;
    this.agingPeriod = options.agingPeriod ?? 10;
    const first = new LinkedSlots(capacity);
    this.buckets = [first];
    for (let count = 1; count <= this.maxFrequency; count++) {
      this.buckets.push(new LinkedSlots(capacity, first));
    }
    this.frequency = new Uint8Array(capacity);
  }

  resize(capacity: number): void {
    const first = this.buckets[0] as LinkedSlots;
    first.resize(capacity);
    for (let count = 1; count <= this.maxFrequency; count++) {
      (this.buckets[count] as LinkedSlots).shareLinks(first);
    }
    if (capacity > this.frequency.length) this.frequency = growUint8(this.frequency, capacity);
  }

  onInsert(slot: number): void {
    this.frequency[slot] = 1;
    (this.buckets[1] as LinkedSlots).pushHead(slot);
    this.resident += 1;
  }

  onHit(slot: number): void {
    const count = this.frequency[slot] as number;
    if (count === 0) return;
    if (count < this.maxFrequency) {
      (this.buckets[count] as LinkedSlots).unlink(slot);
      (this.buckets[count + 1] as LinkedSlots).pushHead(slot);
      this.frequency[slot] = count + 1;
    } else {
      (this.buckets[count] as LinkedSlots).moveToHead(slot);
    }
    this.hitsSinceAging += 1;
    if (this.hitsSinceAging >= this.agingPeriod * Math.max(this.resident, 64)) this.age();
  }

  onRemove(slot: number): void {
    const count = this.frequency[slot] as number;
    if (count === 0) return;
    (this.buckets[count] as LinkedSlots).unlink(slot);
    this.frequency[slot] = 0;
    this.resident -= 1;
  }

  selectVictim(isExpired: (slot: number) => boolean): number {
    let fallback = 0;
    for (let count = 1; count <= this.maxFrequency; count++) {
      const tail = (this.buckets[count] as LinkedSlots).tail;
      if (tail === 0) continue;
      // A dead entry anywhere among the bucket tails goes first.
      if (isExpired(tail)) {
        this.evictions += 1;
        return tail;
      }
      if (fallback === 0) fallback = tail;
    }
    if (fallback !== 0) this.evictions += 1;
    return fallback;
  }

  peekVictims(limit: number, visit: (slot: number) => boolean): void {
    let seen = 0;
    for (let count = 1; count <= this.maxFrequency && seen < limit; count++) {
      const bucket = this.buckets[count] as LinkedSlots;
      for (let slot = bucket.tail; slot !== 0 && seen < limit; seen++) {
        if (!visit(slot)) return;
        slot = bucket.newer[slot] as number;
      }
    }
  }

  clear(): void {
    for (const bucket of this.buckets) bucket.clear();
    this.frequency.fill(0);
    this.resident = 0;
    this.hitsSinceAging = 0;
  }

  stats(): Readonly<Record<string, number>> {
    return { evictions: this.evictions, agings: this.agings, resident: this.resident };
  }

  /** Halve every count. Buckets are drained lowest first, so no entry moves twice. */
  private age(): void {
    this.hitsSinceAging = 0;
    this.agings += 1;
    for (let count = 2; count <= this.maxFrequency; count++) {
      const from = this.buckets[count] as LinkedSlots;
      const target = count >> 1;
      const to = this.buckets[target] as LinkedSlots;
      // Oldest first, so the moved entries keep their recency order.
      for (let slot = from.tail; slot !== 0; slot = from.tail) {
        from.unlink(slot);
        to.pushHead(slot);
        this.frequency[slot] = target;
      }
    }
  }
}

/** Factory for {@link LfuPolicy}. Options are checked here, at configuration time. */
export function lfuPolicy(options: LfuPolicyOptions = {}): EvictionPolicyFactory {
  const { maxFrequency, agingPeriod } = options;
  if (
    maxFrequency !== undefined &&
    (!Number.isInteger(maxFrequency) || maxFrequency < 2 || maxFrequency > MAX_LFU_FREQUENCY)
  ) {
    throw new RangeError(
      `lfuPolicy maxFrequency must be a whole number from 2 to ${MAX_LFU_FREQUENCY}`,
    );
  }
  if (
    agingPeriod !== undefined &&
    (!Number.isInteger(agingPeriod) || agingPeriod < 1 || agingPeriod > 1_000)
  ) {
    throw new RangeError('lfuPolicy agingPeriod must be a whole number from 1 to 1000');
  }
  return (capacity) => new LfuPolicy(capacity, options);
}
