import type { CacheKey, CacheLevel } from '../types/index.js';
import type { Diagnostic } from '../layers/diagnostics.js';
import type { UnavailableReason } from '../layers/errors.js';
import type { LayerState } from '../layers/types.js';
import type { CircuitBreakerState } from './circuitBreaker.js';

/** What one sync of in-process memory against the shared layer did. */
export interface SyncReport {
  /** `recovery`: the event bus came back. `interval`: the periodic check. `manual`: `cache.sync()`. */
  reason: 'recovery' | 'interval' | 'manual';
  /** Entries compared with the shared layer. */
  checked: number;
  /** Entries identical to the shared layer, kept. */
  kept: number;
  /** Entries that differed or were gone from the shared layer, removed. */
  dropped: number;
  /** Entries whose shared copy could not be read, removed to be safe. */
  failed: number;
  /** False when the run stopped early: the shared layer kept failing, or the cache closed. */
  complete: boolean;
  durationMs: number;
}

export type CacheEvent =
  | { type: 'hit'; key: CacheKey; level: CacheLevel }
  | { type: 'miss'; key: CacheKey; level: CacheLevel | 'negative' }
  | { type: 'set'; key: CacheKey; levels: CacheLevel[] }
  | { type: 'delete'; key: CacheKey }
  | { type: 'delete-pattern'; pattern: string }
  | { type: 'delete-tags'; tags: string[] }
  | { type: 'loader:start'; key: CacheKey }
  | { type: 'loader:success'; key: CacheKey; durationMs: number }
  | { type: 'loader:error'; key: CacheKey; durationMs: number; error: unknown }
  | { type: 'loader:timeout'; key: CacheKey; timeoutMs: number }
  /**
   * A write or delete fenced this load while it ran. The loader's value went to
   * its caller but was not stored or broadcast.
   */
  | { type: 'load:fenced'; key: CacheKey }
  | { type: 'inflight:reuse'; key: CacheKey }
  /** A layer operation failed, timed out, was shed, or was skipped by the layer's breaker. */
  | {
      type: 'layer:error';
      layer: string;
      operation: string;
      reason: UnavailableReason;
      error: unknown;
    }
  /** A layer became `ready`, `degraded` or `closed`. */
  | { type: 'layer:state'; layer: string; state: LayerState }
  /** A value found in a farther layer was copied into a nearer one. */
  | { type: 'layer:promoted'; layer: string; key: CacheKey; from: string }
  /** A layer did not take a write: the value was not admitted, or its queue was full. */
  | { type: 'layer:dropped'; layer: string; key: CacheKey; reason: 'not-admitted' | 'queue-full' }
  /** A configuration or adapter finding. Reported once each. */
  | { type: 'diagnostic'; diagnostic: Diagnostic }
  | { type: 'inflight:bypass'; key: CacheKey; reason: string }
  /** A `getOrSet` hit passed the key's `earlyRefresh` time and started a background reload. */
  | { type: 'refresh:early'; key: CacheKey }
  /** A refresh source or `refresh(key)` started a background reload of a key kept fresh. */
  | { type: 'refresh:signal'; key: CacheKey }
  | {
      type: 'stale:hit';
      key: CacheKey;
      reason: 'loader-error' | 'soft-timeout' | 'hard-timeout' | 'lock-timeout' | 'revalidate';
    }
  | { type: 'lock:timeout'; key: CacheKey; timeoutMs: number; onTimeout: 'throw' | 'load' }
  | { type: 'negative:set'; key: CacheKey; ttlMs: number }
  | {
      type: 'l2:error';
      operation: string;
      key: CacheKey | string;
      state: CircuitBreakerState;
      error: unknown;
    }
  | { type: 'l2:skipped'; operation: string; key: CacheKey | string; state: CircuitBreakerState }
  | { type: 'promotion:bypassed'; key: CacheKey; reason: 'pressure' | 'budget'; bytes?: number }
  | {
      type: 'event-bus:publish-error';
      eventType: string;
      state: CircuitBreakerState;
      error: unknown;
    }
  | { type: 'event-bus:publish-skipped'; eventType: string; state: CircuitBreakerState }
  | { type: 'invalidation:received'; eventId: string; eventType: string }
  | { type: 'invalidation:duplicate'; eventId: string }
  | { type: 'invalidation:untrusted' }
  | { type: 'invalidation:trusted' }
  | ({ type: 'sync:completed' } & SyncReport)
  | {
      type: 'invalidation:stale';
      eventId: string;
      eventType: string;
      key: CacheKey;
      generation?: number;
      localGeneration: number;
    }
  | { type: 'set:received'; key: CacheKey; level: CacheLevel }
  | {
      type: 'set:broadcast-skipped';
      key: CacheKey;
      /**
       * `max-bytes` when the encoded event exceeded `broadcastSetMaxBytes`.
       * `encode-failed` when the value could not be represented on the wire, in
       * which case there are no sizes to report.
       */
      reason: 'max-bytes' | 'encode-failed';
      bytes?: number;
      maxBytes?: number;
    }
  | { type: 'set:broadcast'; key: CacheKey };

export type CacheEventHandler = (event: CacheEvent) => void;
