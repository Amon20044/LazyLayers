export { FifoPolicy, fifoPolicy } from './fifo.js';
export { assertEvictionPolicy, defineEvictionPolicy, guardEvictionPolicy } from './guard.js';
export { LfuPolicy, type LfuPolicyOptions, lfuPolicy, MAX_LFU_FREQUENCY } from './lfu.js';
export { LruPolicy, lruPolicy } from './lru.js';
export {
  DEFAULT_EVICTION_POLICY,
  evictionPolicyNames,
  registerEvictionPolicy,
  resolveEvictionPolicy,
} from './registry.js';
export { S3FifoPolicy, s3fifoPolicy, type S3FifoPolicyOptions } from './s3fifo.js';
export { MAX_SIEVE_VISITS, SievePolicy, sievePolicy, type SievePolicyOptions } from './sieve.js';
export type {
  BuiltInEvictionPolicyName,
  EvictionPolicy,
  EvictionPolicyFactory,
  EvictionPolicyOption,
} from './types.js';
