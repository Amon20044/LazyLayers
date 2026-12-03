import { LinkedSlots } from '../linkedSlots.js';
import type { EvictionPolicy, EvictionPolicyFactory } from './types.js';

/**
 * First in, first out.
 *
 * Entries leave in insertion order and hits change nothing. Included as a
 * control for benchmarks: it is the cheapest possible policy, so it shows how
 * much of a policy's miss-ratio gain is worth its extra work.
 */
export class FifoPolicy implements EvictionPolicy {
  readonly name = 'fifo';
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

  onHit(): void {
    // Insertion order is the only order FIFO keeps.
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

/** Factory for {@link FifoPolicy}. */
export function fifoPolicy(): EvictionPolicyFactory {
  return (capacity) => new FifoPolicy(capacity);
}
