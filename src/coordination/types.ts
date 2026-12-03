/**
 * Redis-free coordination: shared, strongly consistent keys for every instance of an app
 * (locks, token revocations, idempotency records, counters, rate-limit windows) plus an optional
 * shared byte cache. Backends: in process, Cloudflare Durable Objects (SQLite), MongoDB.
 */

/** A durable key: string value and expiry (epoch ms, null = never). */
export interface CoordinationRow {
  v: string;
  exp: number | null;
}

/**
 * Synchronous key storage under a coordination core. Synchronous on purpose: an operation never
 * yields between its read and its write, which is what makes it atomic inside one owner
 * (a Durable Object or a process).
 */
export interface CoordinationStorage {
  read(key: string): CoordinationRow | null;
  write(key: string, value: string, exp: number | null): void;
  remove(key: string): void;
  /** Removes up to `limit` expired keys; returns how many were removed. */
  purge(now: number, limit: number): number;
  count(): number;
  hasExpiring(): boolean;
}

/** The part of a Durable Object's `ctx.storage.sql` this package uses. */
export interface SqlStorageLike {
  exec(
    query: string,
    ...bindings: unknown[]
  ): { toArray(): Record<string, unknown>[]; readonly rowsWritten: number };
}

export interface CoordinationSetOptions {
  /** Expiry in milliseconds; without it the key never expires. */
  ttlMs?: number;
  /** Write only when the key does not exist (a lock). */
  ifAbsent?: boolean;
}

export interface CoordinationCounterOptions {
  /** Added to the current value (default 1). */
  by?: number;
  /** Expiry given to a new key (a fixed window); an existing key keeps its expiry. */
  ttlMs?: number;
}

export interface CoordinationCounter {
  value: number;
  /** Epoch ms when the key expires, or null. */
  expiresAt: number | null;
}

/** Shared bytes with a TTL (LRU in memory), e.g. a cache L2 shared by every instance. */
export interface CoordinationCacheTier {
  get(key: string): Promise<Uint8Array | null>;
  set(key: string, value: Uint8Array, ttlMs: number): Promise<boolean>;
  delete(keys: string[]): Promise<number>;
  /** `*` matches any run of characters (not line terminators), as in LazyLayers patterns. */
  deletePattern(pattern: string): Promise<number>;
  clear(): Promise<number>;
  size(): Promise<number>;
}

/** The same asynchronous API on every backend. */
export interface Coordination {
  readonly backend: string;
  get(key: string): Promise<string | null>;
  mget(keys: string[]): Promise<(string | null)[]>;
  /** Returns whether the value was written (false only with `ifAbsent` when the key exists). */
  set(key: string, value: string, options?: CoordinationSetOptions): Promise<boolean>;
  /** Returns how many of the keys existed. */
  del(keys: string[]): Promise<number>;
  /** Deletes the key only while it still holds `value` (releasing a lock you own). */
  delIfEquals(key: string, value: string): Promise<boolean>;
  incr(key: string, options?: CoordinationCounterOptions): Promise<CoordinationCounter>;
  /** Milliseconds until expiry: -1 = no expiry, -2 = missing. */
  pttl(key: string): Promise<number>;
  ping(): Promise<boolean>;
  /** The shared cache tier, when the backend has one. */
  cacheTier(): CoordinationCacheTier | null;
}

/** The operations a coordination object answers over RPC (`exec(op, args)`). */
export type CoordinationOperation =
  | 'get'
  | 'mget'
  | 'set'
  | 'del'
  | 'delIfEquals'
  | 'incr'
  | 'pttl'
  | 'cacheGet'
  | 'cacheSet'
  | 'cacheDelete'
  | 'cacheDeletePattern'
  | 'cacheClear'
  | 'cacheSize'
  | 'info'
  | 'ping';
