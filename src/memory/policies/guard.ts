import { LinkedSlots } from '../linkedSlots.js';
import { FifoPolicy } from './fifo.js';
import { LfuPolicy } from './lfu.js';
import { LruPolicy } from './lru.js';
import { S3FifoPolicy } from './s3fifo.js';
import { SievePolicy } from './sieve.js';
import type { EvictionPolicy, EvictionPolicyFactory } from './types.js';

const HOOKS = [
  'resize',
  'onInsert',
  'onHit',
  'onRemove',
  'selectVictim',
  'peekVictims',
  'clear',
  'stats',
] as const;

/**
 * Check a policy's shape. Throws `TypeError` when a hook is missing, so a
 * broken custom policy fails when the cache is built, not on the first write.
 */
export function assertEvictionPolicy(policy: unknown): asserts policy is EvictionPolicy {
  if (typeof policy !== 'object' || policy === null) {
    throw new TypeError('An eviction policy factory must return a policy object');
  }
  const candidate = policy as Record<string, unknown>;
  if (typeof candidate.name !== 'string' || candidate.name === '') {
    throw new TypeError('An eviction policy needs a non-empty name');
  }
  const missing = HOOKS.filter((hook) => typeof candidate[hook] !== 'function');
  if (missing.length > 0) {
    throw new TypeError(`Eviction policy "${candidate.name}" is missing ${missing.join(', ')}`);
  }
}

function isBuiltIn(policy: EvictionPolicy): boolean {
  return (
    policy instanceof S3FifoPolicy ||
    policy instanceof SievePolicy ||
    policy instanceof LruPolicy ||
    policy instanceof LfuPolicy ||
    policy instanceof FifoPolicy
  );
}

/**
 * Wrap a custom policy so it can never break the store.
 *
 * Built-in policies are returned unchanged, with no cost on the hot path.
 * A custom policy is checked for shape, then run behind a guard that also
 * keeps every resident slot in insertion order. When a hook throws, or
 * `selectVictim` returns a slot that is not resident, the guard reports it
 * once and evicts in that insertion order (FIFO) from then on. Reads, writes
 * and eviction keep working; only the eviction order changes.
 */
export function guardEvictionPolicy(
  policy: EvictionPolicy,
  capacity: number,
  report: (message: string, error: unknown) => void,
): EvictionPolicy {
  assertEvictionPolicy(policy);
  if (isBuiltIn(policy)) return policy;
  return new GuardedPolicy(policy, capacity, report);
}

class GuardedPolicy implements EvictionPolicy {
  readonly name: string;
  readonly usesKeyHash: boolean;
  private readonly order: LinkedSlots;
  private failed = false;
  private failures = 0;

  constructor(
    private readonly inner: EvictionPolicy,
    capacity: number,
    private readonly report: (message: string, error: unknown) => void,
  ) {
    this.name = inner.name;
    this.usesKeyHash = inner.usesKeyHash === true;
    this.order = new LinkedSlots(capacity);
  }

  resize(capacity: number): void {
    this.order.resize(capacity);
    if (!this.failed) this.attempt(() => this.inner.resize(capacity));
  }

  onInsert(slot: number, keyHash?: number): void {
    this.order.pushHead(slot);
    if (!this.failed) this.attempt(() => this.inner.onInsert(slot, keyHash));
  }

  onHit(slot: number): void {
    if (!this.failed) this.attempt(() => this.inner.onHit(slot));
  }

  onRemove(slot: number): void {
    if (this.isResident(slot)) this.order.unlink(slot);
    if (!this.failed) this.attempt(() => this.inner.onRemove(slot));
  }

  selectVictim(isExpired: (slot: number) => boolean): number {
    if (!this.failed) {
      let victim: unknown;
      try {
        victim = this.inner.selectVictim(isExpired);
      } catch (error) {
        this.fail(error);
      }
      if (!this.failed) {
        if (victim === 0 && this.order.length === 0) return 0;
        if (typeof victim === 'number' && this.isResident(victim)) return victim;
        this.fail(
          new RangeError(`selectVictim returned ${String(victim)}, which is not a resident slot`),
        );
      }
    }
    return this.order.tail;
  }

  peekVictims(limit: number, visit: (slot: number) => boolean): void {
    if (!this.failed) {
      let stopped = false;
      const ok = this.attempt(() =>
        this.inner.peekVictims(limit, (slot) => {
          if (stopped || !this.isResident(slot)) return false;
          stopped = !visit(slot);
          return !stopped;
        }),
      );
      if (ok) return;
    }
    let slot = this.order.tail;
    for (let seen = 0; slot !== 0 && seen < limit; seen++) {
      if (!visit(slot)) return;
      slot = this.order.newer[slot] as number;
    }
  }

  clear(): void {
    // Zero the links too: `isResident` reads them, and cleared slots are not resident.
    this.order.clear();
    this.order.newer.fill(0);
    this.order.older.fill(0);
    if (!this.failed) this.attempt(() => this.inner.clear());
  }

  stats(): Readonly<Record<string, number>> {
    let inner: Readonly<Record<string, number>> = {};
    if (!this.failed) {
      try {
        const value = this.inner.stats();
        if (value !== null && typeof value === 'object') inner = value;
      } catch (error) {
        this.fail(error);
      }
    }
    return { ...inner, policyFailures: this.failures, fallbackFifo: this.failed ? 1 : 0 };
  }

  private isResident(slot: number): boolean {
    const order = this.order;
    return (
      Number.isInteger(slot) &&
      slot > 0 &&
      slot < order.newer.length &&
      (order.head === slot || order.older[slot] !== 0 || order.newer[slot] !== 0)
    );
  }

  private attempt(call: () => void): boolean {
    try {
      call();
      return true;
    } catch (error) {
      this.fail(error);
      return false;
    }
  }

  private fail(error: unknown): void {
    this.failures += 1;
    if (this.failed) return;
    this.failed = true;
    try {
      this.report(
        `eviction policy "${this.name}" failed; evicting in insertion order (FIFO) from now on`,
        error,
      );
    } catch {
      // A failing report must not turn a fallback into a failure.
    }
  }
}

/**
 * Check a custom policy factory and return it unchanged. It builds one small
 * instance to check its shape, so a missing hook fails at the call site.
 * Pass the result to `policy`, or to `registerEvictionPolicy`.
 */
export function defineEvictionPolicy(factory: EvictionPolicyFactory): EvictionPolicyFactory {
  if (typeof factory !== 'function') {
    throw new TypeError('defineEvictionPolicy: give a factory, (capacity) => policy');
  }
  assertEvictionPolicy(factory(16));
  return factory;
}
