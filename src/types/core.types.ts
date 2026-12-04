import type { EvictionPolicyOption } from '../memory/policies/types.js';
import type { CompressionMode, CompressionTier, DeserializeOptions } from '../utils/serializer.js';

export type CacheLevel = 'L1' | 'L2';
export type CacheKey = string | number;

/**
 * Write policy for one cache tier. Reads accept every HC1 revision so a
 * rolling deployment can change this policy without a key rewrite.
 */
export interface CacheCodecOptions {
  /** `msgpack` is the compact production format; `json` is interoperable/debug-only. */
  format?: 'msgpack' | 'json';
  /** Compression is lossless and applies only to new writes in this tier. */
  compression?: CompressionMode | CompressionTier[];
}

export interface CacheLevelOptions {
  maxEntries?: number;
  ttlMs?: number;
  maxMemory?:
    | number
    | `${number}%`
    | `${number}${'B' | 'KB' | 'MB' | 'GB' | 'KiB' | 'MiB' | 'GiB'}`;
  minMemory?:
    | number
    | `${number}%`
    | `${number}${'B' | 'KB' | 'MB' | 'GB' | 'KiB' | 'MiB' | 'GiB'}`;
  /**
   * L1 only. Whether the shared budget samples memory every 5 seconds and
   * shrinks the cache under pressure. Default true. Disabling it stops only the
   * periodic sampling: writes still evict to fit `maxEntries` and `maxMemory`,
   * and still check the V8 heap, which starts sampling again near its limit.
   */
  autoEvict?: { enabled?: boolean };
  /**
   * L1 only. Resident memory the whole process should stay under; the shared
   * budget shrinks the cache as the process approaches it. See `MemoryBudget`.
   */
  maxProcessMemory?:
    | number
    | `${number}%`
    | `${number}${'B' | 'KB' | 'MB' | 'GB' | 'KiB' | 'MiB' | 'GiB'}`;
  admission?: { enabled?: boolean; maxEntryBytes?: number };
  /** Independent L1/L2 write representation; omitted means the package default. */
  codec?: CacheCodecOptions;
  /**
   * L1 only. Which resident entry leaves when the store needs room: `'s3fifo'`
   * (default), `'lru'`, `'lfu'`, `'sieve'`, `'fifo'`, a name added with
   * `registerEvictionPolicy`, or a factory such as `sievePolicy({ maxVisits: 3 })`.
   */
  policy?: EvictionPolicyOption;
  /**
   * L1 only. `'encoded'` (default) keeps values in wire form: every read returns
   * a private copy and byte accounting is exact. `'reference'` keeps the object
   * itself and returns that same object to every caller without decoding,
   * which is several times faster; callers must not modify returned values.
   */
  valueMode?: 'encoded' | 'reference';
  /**
   * L1 `reference` mode only. How a stored object is charged to the memory
   * budget: `'estimate'` (default) walks it once, cheaply, approximating its
   * heap footprint; `'encoded'` encodes it once and charges the exact encoded
   * size (slower, and rejects values that cannot be encoded); or a function
   * returning bytes.
   */
  sizeOf?: 'estimate' | 'encoded' | ((value: unknown) => number);
  /**
   * L1 `reference` mode only. Deep-freeze stored values so an accidental
   * mutation fails loudly instead of changing what other callers read.
   * Defaults to true unless `NODE_ENV` is `production`.
   */
  freezeValues?: boolean;
}

export interface CacheLoaderContext {
  signal: AbortSignal;
}

export type CacheLoader<V> = (context?: CacheLoaderContext) => Promise<V | undefined>;

export interface InflightEntry<K extends CacheKey, V> {
  key: K;
  promise: Promise<V | undefined>;
  /** Wall-clock start, from `Date.now()`. */
  startedAt: number;
  /**
   * When the load stops being shared, on the cache's monotonic millisecond
   * clock (the `performance.now()` scale), not `Date.now()`.
   */
  expiresAt?: number;
}

export type InflightStore<K extends CacheKey, V> = Map<K, InflightEntry<K, V>>;

export interface InflightOptions {
  enabled?: boolean;
  ttlMs?: number;
  maxEntries?: number;
  /** Cache-wide maximum outstanding followers; default 10,000. */
  maxWaiters?: number;
}

/** Process-local bound on executions that reach the origin loader. */
export interface OriginLoadOptions {
  enabled?: boolean;
  maxConcurrent?: number;
  /** Maximum number of distinct keys waiting for a slot. */
  maxQueued?: number;
  /** How long a queued request may wait before it is rejected. */
  queueTimeoutMs?: number;
  /**
   * The tenant a key belongs to, for fair loading. When set, waiting loads
   * are served round-robin across tenants instead of first-come first-served,
   * so a tenant with a burst of misses cannot make every other tenant wait.
   * Keys for which it returns `undefined` share one default tenant.
   *
   * @example tenant: (key) => String(key).split(':', 1)[0]
   */
  tenant?: (key: CacheKey) => string | undefined;
  /** Limits per tenant. Need `tenant`. */
  perTenant?: {
    /** Origin loads one tenant may run at once. Default: `maxConcurrent` (no cap). */
    maxConcurrent?: number;
    /** Loads one tenant may have waiting. Default: `maxQueued`. */
    maxQueued?: number;
  };
}

export interface NegativeCacheOptions {
  enabled?: boolean;
  ttlMs?: number;
  maxEntries?: number;
}

export interface FailSafeOptions {
  enabled?: boolean;
  staleTtlMs?: number;
  maxEntries?: number;
  maxBytes?: number;
}

export interface TimeoutOptions {
  softMs?: number;
  hardMs?: number;
}

export interface VersioningOptions {
  enabled?: boolean;
}

export interface DistributedLockOptions {
  enabled?: boolean;
  ttlMs?: number;
  /** Defaults to max(lock ttlMs, loader hardMs) + pollMs. */
  waitTimeoutMs?: number;
  /**
   * How often a caller waiting for another instance's load reads the key
   * again, in milliseconds. Default 50. With an event bus, waiters are woken
   * as soon as the lease is free and read again only every `reconcileMs`.
   */
  pollMs?: number;
  /**
   * With an event bus, how often a waiter reads the key again in case the
   * notification that wakes it is lost. Default four times `pollMs`.
   */
  reconcileMs?: number;
  /** On contention timeout, use eligible stale data or throw (default), or explicitly allow an unlocked load. */
  onTimeout?: 'throw' | 'load';
}

export interface CacheOptions {
  memoryBudget?: import('../cache/memoryBudget.js').MemoryBudget;
  /** Constructor read limits for built-in encoded stores; defaults to 25 MiB. */
  decodeLimits?: DeserializeOptions;
  ttlMs?: number;
  levels?: Partial<Record<CacheLevel, CacheLevelOptions>>;
  inflight?: InflightOptions;
  originLoad?: OriginLoadOptions;
  negativeCache?: NegativeCacheOptions;
  failSafe?: FailSafeOptions;
  timeouts?: TimeoutOptions;
  versioning?: VersioningOptions;
  distributedLock?: DistributedLockOptions;
  /**
   * Spread expiry: each write's TTL is scaled by a random factor in
   * `[1 - ttlJitter, 1 + ttlJitter]`, the same factor for every layer. Keys
   * written together then expire at different moments instead of all missing
   * at once. A fraction from 0 (default, off) to below 1; 0.1 is typical.
   */
  ttlJitter?: number;
  /**
   * Serve a recently seen value immediately when it has expired, and refresh it
   * once in the background. Callers never wait for the origin while a usable
   * snapshot exists. The snapshot window is `failSafe.staleTtlMs` (30 s by
   * default) from the last read; fail-safe must be enabled. Invalidated keys
   * are never served this way. Default false.
   */
  staleWhileRevalidate?: boolean;
  /**
   * Reload a value in the background before it expires, while callers keep
   * reading the cached one. A fraction of the value's lifetime, which is the
   * L2 TTL when there is an L2 and the L1 TTL otherwise: with 0.8, the first
   * `getOrSet` hit after 80% of the lifetime reloads the key once, through
   * the usual deduplication, origin gate and distributed lock. A reload that
   * fails or finds nothing is retried halfway to expiry, not on every hit.
   * Applies to `getOrSet` with the built-in L1. Default off.
   */
  earlyRefresh?: number;
  /**
   * Per call, on `set`, `getOrSet`, `setMany` and `getOrSetMany`: labels for
   * the value, so `invalidateTags([...])` can invalidate it together with
   * every other value sharing a tag. At most 32 tags of up to 256 characters.
   * A tagged value is kept by the built-in L1 and an encoded L2 (such as
   * Redis), and is never kept as a fail-safe snapshot.
   */
  tags?: readonly string[];
}

export interface CacheEntry<V> {
  value: V;
  expiresAt?: number;
}

export interface CacheStore<K extends CacheKey, V> {
  /**
   * Optional: how long a write that brings no TTL of its own lives in this
   * store. A cache with no TTL configured for this layer reads it to know how
   * long the values it writes here will live, for `earlyRefresh`.
   */
  readonly defaultTtlMs?: number;
  set(key: K, value: V, options?: CacheOptions): Promise<void>;
  get(key: K): Promise<V | undefined>;
  getOrSet(key: K, loader: CacheLoader<V>, options?: CacheOptions): Promise<V | undefined>;
  has(key: K): Promise<boolean>;
  delete(key: K): Promise<void>;
  deleteByPattern(pattern: string): Promise<void>;
  clear(): Promise<void>;
  size(): Promise<number>;
}

/**
 * Optional capability: a store whose client reconnects says so. The cache
 * then probes the store at once instead of waiting out its circuit breaker's
 * backoff. Returns a function that stops listening.
 */
export interface ReadyNotifyingStore {
  onReady(listener: () => void): () => void;
}

/** An argument to a store script. */
export type ScriptArgument = string | number | Buffer;

/**
 * A store that runs Lua scripts of your own on its keys, such as RedisStore
 * with its `scripts` option. `cache.runScript` needs its L2 to be one.
 */
export interface ScriptRunningStore {
  runScript(
    name: string,
    keys: readonly CacheKey[],
    args?: readonly ScriptArgument[],
  ): Promise<unknown>;
  /** Whether the named script changes its keys; undefined when there is no such script. */
  scriptWrites(name: string): boolean | undefined;
}

/** Optional internal capability for stores that retain the serializer wire value. */
export interface EncodedCacheStore<K extends CacheKey, V> extends CacheStore<K, V> {
  readonly encodedFormat: 'lazy-layers-hc1';
  setEncoded(
    key: K,
    buffer: Uint8Array,
    options?: CacheOptions,
    originalBytes?: number,
  ): Promise<void>;
  getEncoded(
    key: K,
  ): Promise<{ buffer: Buffer; ttlRemainingMs: number; originalBytes?: number } | undefined>;
}

/**
 * Result of an ownership-checked cache publication.
 *
 * `not-owner` is a normal coordination outcome: the lease was gone (or was
 * replaced) at the instant Redis evaluated the publication script. It is kept
 * separate from a rejected promise, which represents a Redis/transport error.
 */
export type AtomicPublicationResult = 'published' | 'not-owner';

/**
 * Result of `publishAndRelease`: `published` and `not-owner` as for
 * `publishIfOwner`. A store that records readers finding the lease held
 * returns `published-unwaited` when none did, so the cache need not tell
 * other instances that the lease is free. `published` makes no such claim.
 */
export type LeaseReleaseResult = AtomicPublicationResult | 'published-unwaited';

/**
 * Optional capability for stores that can publish an encoded value while
 * checking a distributed lease in the same server-side operation.
 *
 * A store must reject with an error when the operation could not be evaluated;
 * it must return `not-owner` for a clean ownership rejection. This distinction
 * lets callers retain ordinary cache fail-open behavior without treating an
 * uncommitted value as an atomic write.
 */
export interface AtomicPublishStore<K extends CacheKey = CacheKey> {
  /** False means the adapter intentionally selected its compatibility path. */
  readonly atomicPublicationSupported?: boolean;
  publishIfOwner(
    key: K,
    token: string,
    buffer: Uint8Array,
    options?: CacheOptions | number,
  ): Promise<AtomicPublicationResult>;
  /**
   * Optional: `publishIfOwner`, also releasing the lease in the same
   * operation when it is owned. Saves the separate release of every load.
   */
  publishAndRelease?(
    key: K,
    token: string,
    buffer: Uint8Array,
    options?: CacheOptions | number,
  ): Promise<LeaseReleaseResult>;
}

/**
 * Outcome of reading a key and, when it holds no value, taking its lease in
 * the same store operation. See `LeaseReadStore`.
 */
export type LeaseReadResult =
  | { kind: 'hit'; buffer: Buffer; ttlRemainingMs: number }
  | { kind: 'acquired' }
  | { kind: 'contended' }
  | { kind: 'miss' };

/**
 * Optional capability: read a key, or take its distributed lease when it
 * holds no value, in one operation. A read-through miss then costs one round
 * trip before the loader runs instead of three.
 */
export interface LeaseReadStore<K extends CacheKey = CacheKey> {
  /** Must be true for the cache to use `getEncodedOrAcquireLock`. */
  readonly readOrAcquireSupported?: boolean;
  getEncodedOrAcquireLock(key: K, token: string, lockTtlMs: number): Promise<LeaseReadResult>;
}

/** Options for a single page of read-only store introspection (observability). */
export interface StoreInspectOptions {
  /** Opaque cursor returned by a previous page (`'0'`/undefined = start). */
  cursor?: string;
  /** Max keys to return in this page. */
  limit?: number;
  /** Glob pattern (e.g. `user:*`) to scope the scan. */
  match?: string;
  /** When false, return only metadata (no decoded values). */
  includeValues?: boolean;
  /** Decoded values larger than this many bytes are truncated. */
  maxValueBytes?: number;
}

/** One key's read-only snapshot for the dashboard. */
export interface KeyInspection {
  key: string;
  /** Remaining TTL in ms; `undefined` when unknown, `-1` when no expiry. */
  ttlRemainingMs?: number;
  /** Bytes on the wire (L2: actual stored buffer; L1: prospective wire size). */
  serializedBytes: number;
  /** Estimated decoded/in-memory size of the value (UTF-8 JSON byte length). */
  deserializedBytes: number;
  /** Saved fraction of wire vs decoded size in [0, 1) — higher = more compact. */
  compressionRatio: number;
  /** Wire encoding (`legacy` = unprefixed buffer). */
  encoding:
    | 'reference'
    | 'msgpack'
    | 'msgpack-gzip'
    | 'msgpack-zstd'
    | 'msgpack-lz4'
    | 'msgpack-snappy'
    | 'json'
    | 'legacy';
  /** Decoded value (omitted when includeValues is false or value truncated). */
  value?: unknown;
  /** True when the value was omitted because it exceeded maxValueBytes. */
  truncated?: boolean;
}

/** One page of store introspection. */
export interface StoreInspection {
  /** Total entries the layer reports (may be approximate for L2). */
  size: number;
  /** Cursor for the next page; absent/`'0'` means the scan is complete. */
  cursor?: string;
  keys: KeyInspection[];
}

/** A store that can be safely introspected without disturbing its state. */
export interface InspectableStore {
  inspect(options?: StoreInspectOptions): Promise<StoreInspection>;
}

/** Type guard for {@link InspectableStore}. */
export function isInspectableStore(store: unknown): store is InspectableStore {
  return typeof (store as InspectableStore | undefined)?.inspect === 'function';
}

/** What a store reports about itself, for dashboards and configuration views. */
export interface StoreDescription {
  /** Short machine-readable kind, for example `memory`, `redis` or `cloudflare-kv`. */
  kind: string;
  /** Human-readable label, for example `In-process memory (sieve)`. */
  label: string;
  /** Plain-data settings worth showing; never credentials or values. */
  details?: Record<string, string | number | boolean>;
}

/** Optional capability: a store that can describe itself. */
export interface DescribableStore {
  describe(): StoreDescription;
}

/** A store's description, or one derived from its class name when it has none. */
export function describeStore(store: unknown): StoreDescription | undefined {
  if (store === undefined || store === null) return undefined;
  const describe = (store as Partial<DescribableStore>).describe;
  if (typeof describe === 'function') {
    try {
      return describe.call(store);
    } catch {
      // fall through to the class name
    }
  }
  const name = (store as object).constructor?.name ?? 'custom';
  return { kind: 'custom', label: name };
}
