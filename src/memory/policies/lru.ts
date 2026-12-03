import { LinkedSlots } from '../linkedSlots.js';
import type { EvictionPolicy, EvictionPolicyFactory } from './types.js';

/**
 * Least recently used.
 *
 * Every hit moves the entry to the head; the victim is always the tail. This
 * is the policy most caches use and the one the L1 store used before 8.0.
 * It handles recency-driven workloads and sequential scans well, and costs six
 * link writes per hit.
 */
export class LruPolicy implements EvictionPolicy {
  readonly name = 'lru';
  private readonly list: LinkedSlots;
  private evictions = 0;

  constructor(capacity: number) {
    this.list = new LinkedSlots(capacity);
  }

  resize(capacity: number): void {
    this.list.resize(capacity);
  }

  onInsert(slot: number): void {
    this.list.pushHead(slot);
  }

  onHit(slot: number): void {
    const list = this.list;
    // Hot keys are often already the most recent; skip the relink.
    if (slot !== list.head) list.moveToHead(slot);
  }

  onRemove(slot: number): void {
    this.list.unlink(slot);
  }

  selectVictim(): number {
    const victim = this.list.tail;
    if (victim !== 0) this.evictions += 1;
    return victim;
  }

  peekVictims(limit: number, visit: (slot: number) => boolean): void {
    let slot = this.list.tail;
    for (let seen = 0; slot !== 0 && seen < limit; seen++) {
      if (!visit(slot)) return;
      slot = this.list.newer[slot] as number;
    }
  }

  clear(): void {
    this.list.clear();
  }

  stats(): Readonly<Record<string, number>> {
    return { evictions: this.evictions };
  }
}

/** Factory for {@link LruPolicy}. */
export function lruPolicy(): EvictionPolicyFactory {
  return (capacity) => new LruPolicy(capacity);
}
