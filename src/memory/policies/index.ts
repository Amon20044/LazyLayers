export { FifoPolicy, fifoPolicy } from './fifo.js';
export { LruPolicy, lruPolicy } from './lru.js';
export {
  DEFAULT_EVICTION_POLICY,
  evictionPolicyNames,
  registerEvictionPolicy,
  resolveEvictionPolicy,
} from './registry.js';
export { MAX_SIEVE_VISITS, SievePolicy, sievePolicy, type SievePolicyOptions } from './sieve.js';
export type {
  BuiltInEvictionPolicyName,
  EvictionPolicy,
  EvictionPolicyFactory,
  EvictionPolicyOption,
} from './types.js';
