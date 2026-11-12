import { GhostQueue } from '../ghostQueue.js';
import { growUint8, growUint32, LinkedSlots } from '../linkedSlots.js';
import type { EvictionPolicy, EvictionPolicyFactory } from './types.js';

/** Highest value of the per-entry access counter (two bits). */
const MAX_FREQUENCY = 3;

const QUEUE_NONE = 0;
const QUEUE_SMALL = 1;
const QUEUE_MAIN = 2;

export interface S3FifoPolicyOptions {
  /**
   * Share of resident entries kept in the small probation queue. New keys
   * start there; most keys seen once leave from it quickly. Default 0.1, the
   * value the authors chose from their traces.
   */
  smallFraction?: number;
  /**
   * Hits a key needs while in the small queue to move to the main queue.
   * Default 1: on the policy matrix it missed less than 2 in almost every
   * case, and its worst case against LRU was smaller.
   */
  promoteAfterHits?: number;
}

/**
 * S3-FIFO (Yang et al., SOSP 2023): three FIFO queues.
 *
 * - **Small** (10% of entries): every new key starts here. A key hit enough
 *   times before it reaches the tail moves to main; any other key is evicted
 *   and its hash remembered in the ghost queue. One-time keys therefore leave
 *   after a short stay, without displacing the working set.
 * - **Main** (the rest): a FIFO with reinsertion. A key at the tail with a
 *   non-zero counter goes back to the head with the counter lowered by one;
 *   otherwise it is evicted.
 * - **Ghost**: hashes of keys recently evicted from small. A key that comes
 *   back while remembered enters main directly, so a new hot set is adopted
 *   within one round.
 *
 * Hits set two bits and move nothing, as in SIEVE. Unlike SIEVE, a sudden
 * change of popular keys is absorbed by the small queue and the ghost, instead
 * of new keys being evicted while stale ones are cleared.
 */
export class S3FifoPolicy implements EvictionPolicy {
  readonly name = 's3fifo';
  readonly usesKeyHash = true;
  private readonly small: LinkedSlots;
  private readonly main: LinkedSlots;
  private readonly ghost: GhostQueue;
  private queue: Uint8Array;
  private frequency: Uint8Array;
  private hashes: Uint32Array;
  private evictions = 0;
  private promotions = 0;
  private reinsertions = 0;
  private ghostHits = 0;

  constructor(
    capacity: number,
    private readonly smallFraction: number,
    private readonly promoteAfterHits: number,
  ) {
    // A slot is in at most one queue, so the two share their link arrays.
    this.small = new LinkedSlots(capacity);
    this.main = new LinkedSlots(capacity, this.small);
    this.ghost = new GhostQueue();
    this.queue = new Uint8Array(capacity);
    this.frequency = new Uint8Array(capacity);
    this.hashes = new Uint32Array(capacity);
  }

  resize(capacity: number): void {
    this.small.resize(capacity);
    this.main.shareLinks(this.small);
    if (capacity > this.queue.length) {
      this.queue = growUint8(this.queue, capacity);
      this.frequency = growUint8(this.frequency, capacity);
      this.hashes = growUint32(this.hashes, capacity);
    }
  }

  onInsert(slot: number, keyHash = 0): void {
    this.frequency[slot] = 0;
    this.hashes[slot] = keyHash;
    if (this.ghost.take(keyHash)) {
      this.ghostHits += 1;
      this.queue[slot] = QUEUE_MAIN;
      this.main.pushHead(slot);
    } else {
      this.queue[slot] = QUEUE_SMALL;
      this.small.pushHead(slot);
    }
  }

  onHit(slot: number): void {
    const frequency = this.frequency[slot] as number;
    if (frequency < MAX_FREQUENCY) this.frequency[slot] = frequency + 1;
  }

  onRemove(slot: number): void {
    const queue = this.queue[slot];
    if (queue === QUEUE_SMALL) this.small.unlink(slot);
    else if (queue === QUEUE_MAIN) this.main.unlink(slot);
    this.queue[slot] = QUEUE_NONE;
  }

  selectVictim(isExpired: (slot: number) => boolean): number {
    const small = this.small;
    const main = this.main;
    // Every step either evicts, promotes a small entry once, or lowers a main
    // counter, so the loop ends within |small| + 3 x |main| + 1 steps.
    for (;;) {
      const resident = small.length + main.length;
      if (resident === 0) return 0;

      if (small.length > 0 && (main.length === 0 || small.length >= this.smallTarget(resident))) {
        const tail = small.tail;
        if (isExpired(tail)) return this.evicted(tail);
        if ((this.frequency[tail] as number) >= this.promoteAfterHits) {
          small.unlink(tail);
          main.pushHead(tail);
          this.queue[tail] = QUEUE_MAIN;
          this.frequency[tail] = 0;
          this.promotions += 1;
          continue;
        }
        this.ghost.add(this.hashes[tail] as number, main.length);
        return this.evicted(tail);
      }

      const tail = main.tail;
      if (isExpired(tail)) return this.evicted(tail);
      const frequency = this.frequency[tail] as number;
      if (frequency > 0) {
        this.frequency[tail] = frequency - 1;
        main.moveToHead(tail);
        this.reinsertions += 1;
        continue;
      }
      return this.evicted(tail);
    }
  }

  peekVictims(limit: number, visit: (slot: number) => boolean): void {
    const resident = this.small.length + this.main.length;
    if (resident === 0) return;
    const fromSmall =
      this.small.length > 0 &&
      (this.main.length === 0 || this.small.length >= this.smallTarget(resident));
    const list = fromSmall ? this.small : this.main;
    const threshold = fromSmall ? this.promoteAfterHits : 1;
    const maxSteps = Math.min(list.length, limit * 8);
    let slot = list.tail;
    let reported = 0;
    for (let step = 0; step < maxSteps && slot !== 0 && reported < limit; step++) {
      if ((this.frequency[slot] as number) < threshold) {
        reported += 1;
        if (!visit(slot)) return;
      }
      slot = list.newer[slot] as number;
    }
    if (reported === 0 && list.tail !== 0) visit(list.tail);
  }

  clear(): void {
    this.small.clear();
    this.main.clear();
    this.ghost.clear();
  }

  stats(): Readonly<Record<string, number>> {
    return {
      evictions: this.evictions,
      promotions: this.promotions,
      reinsertions: this.reinsertions,
      ghostHits: this.ghostHits,
      smallEntries: this.small.length,
      mainEntries: this.main.length,
      ghostEntries: this.ghost.size,
    };
  }

  private smallTarget(resident: number): number {
    return Math.max(1, Math.ceil(resident * this.smallFraction));
  }

  private evicted(slot: number): number {
    this.evictions += 1;
    return slot;
  }
}

/** Factory for {@link S3FifoPolicy}. */
export function s3fifoPolicy(options: S3FifoPolicyOptions = {}): EvictionPolicyFactory {
  const smallFraction = options.smallFraction ?? 0.1;
  const promoteAfterHits = options.promoteAfterHits ?? 1;
  if (!(smallFraction > 0 && smallFraction < 1)) {
    throw new RangeError('S3-FIFO smallFraction must be between 0 and 1');
  }
  if (
    !Number.isInteger(promoteAfterHits) ||
    promoteAfterHits < 1 ||
    promoteAfterHits > MAX_FREQUENCY
  ) {
    throw new RangeError(`S3-FIFO promoteAfterHits must be an integer from 1 to ${MAX_FREQUENCY}`);
  }
  return (capacity) => new S3FifoPolicy(capacity, smallFraction, promoteAfterHits);
}
