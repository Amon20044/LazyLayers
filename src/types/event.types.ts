export type InvalidationType = 'del' | 'pattern' | 'set';

export interface BaseInvalidationEvent {
  id?: string;
  type: InvalidationType;
  source: string;
  ts: number;
  generation?: number;
  /** Optional isolation scope; scoped caches reject unscoped or other-scope events. */
  namespace?: string;
  /** Preserves numeric CacheKey identity without changing legacy string keys. */
  keyTypes?: Array<'string' | 'number'>;
}

export interface DeleteEvent extends BaseInvalidationEvent {
  type: 'del';
  keys: string[];
  /**
   * Keys whose distributed lease was just released, so callers waiting for
   * it can read the key at once. Releases without this field see a delete of
   * no keys, and ignore it.
   */
  leases?: string[];
}

export interface PatternEvent extends BaseInvalidationEvent {
  type: 'pattern';
  pattern: string;
}

export interface SetEvent extends BaseInvalidationEvent {
  type: 'set';
  keys: string[];
  value: unknown;
  ttlMs?: number;
}

export type InvalidationEvent = DeleteEvent | PatternEvent | SetEvent;
