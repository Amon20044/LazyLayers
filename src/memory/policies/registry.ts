import { fifoPolicy } from './fifo.js';
import { lfuPolicy } from './lfu.js';
import { lruPolicy } from './lru.js';
import { s3fifoPolicy } from './s3fifo.js';
import { sievePolicy } from './sieve.js';
import type { EvictionPolicyFactory, EvictionPolicyOption } from './types.js';

/**
 * The policy a store uses when none is configured: S3-FIFO, which had the lowest
 * average miss ratio and the smallest worst case against LRU on the policy
 * matrix (benchmarks/results/8.0.0-dev/policies.md).
 */
export const DEFAULT_EVICTION_POLICY = 's3fifo';

const BUILT_IN_POLICIES: ReadonlyMap<string, EvictionPolicyFactory> = new Map([
  ['lru', lruPolicy()],
  ['sieve', sievePolicy()],
  ['s3fifo', s3fifoPolicy()],
  ['fifo', fifoPolicy()],
  ['lfu', lfuPolicy()],
]);

const registeredPolicies = new Map<string, EvictionPolicyFactory>();

const POLICY_NAME = /^[a-z][a-z0-9-]{0,63}$/;

/**
 * Make a policy selectable by name, for example from configuration loaded as
 * plain data. Built-in names cannot be replaced, and a name can be registered
 * once per process.
 */
export function registerEvictionPolicy(name: string, factory: EvictionPolicyFactory): void {
  if (!POLICY_NAME.test(name)) {
    throw new TypeError(
      'Policy names are lowercase letters, digits and dashes, up to 64 characters',
    );
  }
  if (typeof factory !== 'function') {
    throw new TypeError('An eviction policy factory must be a function');
  }
  if (BUILT_IN_POLICIES.has(name) || registeredPolicies.has(name)) {
    throw new Error(`Eviction policy "${name}" is already registered`);
  }
  registeredPolicies.set(name, factory);
}

/** Names that `resolveEvictionPolicy` accepts, built-in first. */
export function evictionPolicyNames(): string[] {
  return [...BUILT_IN_POLICIES.keys(), ...registeredPolicies.keys()];
}

/** Turn a configured policy into a factory. Unknown names fail at configuration time. */
export function resolveEvictionPolicy(
  option: EvictionPolicyOption | undefined,
): EvictionPolicyFactory {
  if (typeof option === 'function') return option;

  const name = option ?? DEFAULT_EVICTION_POLICY;
  const factory = BUILT_IN_POLICIES.get(name) ?? registeredPolicies.get(name);
  if (!factory) {
    throw new RangeError(
      `Unknown eviction policy "${name}". Available: ${evictionPolicyNames().join(', ')}`,
    );
  }
  return factory;
}
