import { growUint8, LinkedSlots } from '../linkedSlots.js';
import type { EvictionPolicy, EvictionPolicyFactory } from './types.js';

/** Largest visit count a slot can hold; the counter is one byte. */
export const MAX_SIEVE_VISITS = 255;

export interface SievePolicyOptions {
  /**
   * How many hits an entry can bank. A hit raises the count up to this limit;
   * each pass of the hand lowers it by one, and an entry is evicted when the
   * hand finds it at zero.
   *
   * 1 (the default) is the algorithm as published: one visited bit. Larger
   * values make an entry that was hit several times survive several passes,
   * which helps when sequential scans are mixed with a popular working set, at
   * the cost of longer hand walks. Integer from 1 to 255.
   */
  maxVisits?: number;
}

/**
 * SIEVE (Zhang et al., NSDI 2024).
 *
 * Entries stay in insertion order. A hit only raises the entry's visit count;
 * nothing moves. To evict, a hand walks from the oldest entry toward the
 * newest, lowering visit counts as it passes, and evicts the first entry it
 * finds at zero. The hand keeps its place between evictions and wraps from the
 * newest entry back to the oldest.
 *
 * Compared with LRU, a hit is one byte write instead of six link writes, new
 * entries that are never read again leave quickly, and popular entries are
 * kept without being moved. On workloads where popularity is skewed (most web
 * and API traffic) this usually gives a lower miss ratio. SIEVE does worse than
 * LRU when a long sequential scan runs through a popular working set; raise
 * `maxVisits` or choose LRU for such workloads.
 *
 * One eviction can walk the whole list when every entry was recently hit. That
 * walk is not capped, because a cap would change which entry leaves. Its length
 * is reported as `maxHandWalk` and `handSteps` in {@link SievePolicy.stats}.
 */
export class SievePolicy implements EvictionPolicy {
  readonly name: string;
  private readonly list: LinkedSlots;
  private visits: Uint8Array;
  private hand = 0;
  private evictions = 0;
  private handSteps = 0;
  private maxHandWalk = 0;

  constructor(
    capacity: number,
    private readonly maxVisits: number,
  ) {
    this.name = maxVisits === 1 ? 'sieve' : `sieve-k${maxVisits}`;
    this.list = new LinkedSlots(capacity);
    this.visits = new Uint8Array(capacity);
  }

  resize(capacity: number): void {
    this.list.resize(capacity);
    if (capacity > this.visits.length) this.visits = growUint8(this.visits, capacity);
  }

  onInsert(slot: number): void {
    this.visits[slot] = 0;
    this.list.pushHead(slot);
  }

  onHit(slot: number): void {
    const visits = this.visits[slot] as number;
    if (visits < this.maxVisits) this.visits[slot] = visits + 1;
  }

  onRemove(slot: number): void {
    // The hand must never point at a slot that is no longer linked. Moving it
    // one step toward the head is where the next eviction would have gone.
    if (slot === this.hand) this.hand = this.list.newer[slot] as number;
    this.list.unlink(slot);
  }

  selectVictim(isExpired: (slot: number) => boolean): number {
    const list = this.list;
    let slot = this.hand === 0 ? list.tail : this.hand;
    if (slot === 0) return 0;

    let steps = 0;
    while ((this.visits[slot] as number) > 0 && !isExpired(slot)) {
      this.visits[slot] = (this.visits[slot] as number) - 1;
      slot = list.newerOrWrap(slot);
      steps += 1;
    }

    this.hand = slot;
    this.evictions += 1;
    this.handSteps += steps;
    if (steps > this.maxHandWalk) this.maxHandWalk = steps;
    return slot;
  }

  peekVictims(limit: number, visit: (slot: number) => boolean): void {
    const list = this.list;
    const start = this.hand === 0 ? list.tail : this.hand;
    if (start === 0) return;

    // First pass: entries at zero, in the order the hand would reach them. The
    // walk is bounded so admission control never scans a large store.
    const maxSteps = Math.min(list.length, limit * 8);
    let slot = start;
    let reported = 0;
    for (let step = 0; step < maxSteps && reported < limit; step++) {
      if (this.visits[slot] === 0) {
        reported += 1;
        if (!visit(slot)) return;
      }
      slot = list.newerOrWrap(slot);
      if (slot === start) break;
    }

    // Every sampled entry had been visited: the hand would clear them and
    // evict the first one it reaches again, which is where it stands now.
    if (reported === 0) visit(start);
  }

  clear(): void {
    this.list.clear();
    this.hand = 0;
  }

  stats(): Readonly<Record<string, number>> {
    return {
      evictions: this.evictions,
      handSteps: this.handSteps,
      maxHandWalk: this.maxHandWalk,
    };
  }
}

/** Factory for {@link SievePolicy}. */
export function sievePolicy(options: SievePolicyOptions = {}): EvictionPolicyFactory {
  const maxVisits = options.maxVisits ?? 1;
  if (!Number.isInteger(maxVisits) || maxVisits < 1 || maxVisits > MAX_SIEVE_VISITS) {
    throw new RangeError(`SIEVE maxVisits must be an integer from 1 to ${MAX_SIEVE_VISITS}`);
  }
  return (capacity) => new SievePolicy(capacity, maxVisits);
}
