/**
 * Public types of the layer system: what a layer is, what an adapter
 * declares, and how a layer is configured.
 *
 * A cache is an ordered list of layers, nearest first. Layer 0 is the
 * in-process memory layer. Every other layer wraps an adapter that stores
 * HC1-encoded bytes: Redis, Cloudflare KV, or any store made with
 * `defineStore()`.
 */
import type { CacheLevelOptions, CacheStore, EncodedCacheStore } from '../types/core.types.js';
import type { CacheKey } from '../types/index.js';
import type { Duration } from '../utils/duration.js';

/** How far a layer's contents are shared. */
export type LayerScope = 'process' | 'host' | 'region' | 'global';

/**
 * What an adapter can do. Declared by the adapter, or detected from a
 * built-in store. The cache plans every operation from these flags once, when
 * it is built, and refuses settings that need a capability no layer has.
 */
export interface LayerCapabilities {
  /** `strong`: a read after a completed write sees it. `eventual`: it may lag (Cloudflare KV). */
  consistency: 'strong' | 'eventual';
  /** The backend expires entries itself. Expiry is also checked on read either way. */
  nativeTtl: boolean;
  /** Hands out per-key leases (`acquireLock` / `releaseLock`) for one load per key per fleet. */
  leases: boolean;
  /** Reads a key and takes its lease in one round trip. */
  readOrAcquire: boolean;
  /** Publishes a value only while still owning the lease, so a late loader cannot overwrite. */
  atomicPublish: boolean;
  /** Deletes keys by glob pattern. */
  patternDelete: boolean;
  /** Largest value the backend accepts, in bytes. */
  maxValueBytes?: number;
}

/** Resource limits of one layer. The runtime enforces them, whatever the adapter does. */
export interface LayerLimits {
  /** Operations in flight at once. Default 64. */
  maxConcurrent?: number;
  /** Operations waiting for a slot. Beyond this a call fails fast as `overload`. Default 1,024. */
  maxQueue?: number;
  /** Per-operation deadline. Default 1 s. */
  deadline?: Duration;
}

/**
 * When to copy a value found in a farther layer into this one.
 * - `always` (default): on every hit in a farther layer.
 * - `never`: this layer only receives writes.
 * - `adaptive`: once a key has been read from farther layers twice recently,
 *   so one-off reads do not fill a small or costly layer.
 * - `{ minHits }`: as `adaptive`, with a chosen threshold.
 */
export type PromotePolicy = 'always' | 'never' | 'adaptive' | { minHits: number };

/** Breaker settings of one layer, or `false` to never open it. */
export type LayerBreakerOptions = false | { failureThreshold?: number; cooldown?: Duration };

/**
 * Typed extension keys. Augment it to give your own extensions types:
 *
 * ```ts
 * declare module 'lazy-layers-cache' {
 *   interface LayerExtensions { 'acme.region': 'eu' | 'us' }
 * }
 * ```
 */
// biome-ignore lint/suspicious/noEmptyInterface: augmented by users and adapter packages
export interface LayerExtensions {}

/** Built-in extensions, always registered. */
export interface BuiltInLayerExtensions {
  /** Human-readable label shown in `describe()`. */
  'lazy.label': string;
  /** Owner team or service, shown in `describe()` and diagnostics. */
  'lazy.owner': string;
}

/**
 * Extension values on a layer: typed keys from {@link LayerExtensions}, plus
 * any other namespaced key (`vendor.name` or `x-name`) as free-form metadata.
 * Unknown or invalid entries never break the cache: they become diagnostics.
 */
export type LayerExtensionInput = {
  [K in keyof (LayerExtensions & BuiltInLayerExtensions)]?: (LayerExtensions &
    BuiltInLayerExtensions)[K];
} & { [key: `${string}.${string}` | `x-${string}`]: unknown };

/** Settings every non-memory layer accepts. */
export interface LayerOptions {
  /** Unique name, used in events, metrics and `describe()`. Defaults to the adapter's kind. */
  name?: string;
  /** TTL of writes that bring none of their own. Default: the cache's TTL. */
  ttl?: Duration;
  /** Upper bound on any TTL written to this layer, including promoted copies. */
  maxTtl?: Duration;
  /** When to fill this layer from farther layers. Default `always`. */
  promote?: PromotePolicy;
  /** Which values this layer accepts. Others skip it and go on to farther layers. */
  admit?: { maxValueBytes?: number; minValueBytes?: number };
  /** Never written, deleted or promoted into by this cache. For shared read replicas. */
  readOnly?: boolean;
  /**
   * `await` (default): writes finish before the call returns.
   * `background`: writes run after it returns, in key order, drained on close.
   * Deletes are always awaited.
   */
  write?: 'await' | 'background';
  /** Resource limits. */
  limits?: LayerLimits;
  /** Breaker that skips the layer after repeated failures. Default: 5 failures, 5 s cooldown. */
  breaker?: LayerBreakerOptions;
  /** Make this layer the lease coordinator. Default: the nearest layer with `leases`. */
  coordinator?: boolean;
  /** Override detected capabilities, for adapters that cannot be inspected. */
  capabilities?: Partial<LayerCapabilities>;
  /** Custom properties. See {@link LayerExtensionInput}. */
  extensions?: LayerExtensionInput;
}

/**
 * Settings of an in-process memory layer: the 8.x `levels.L1` options, such as
 * `maxEntries`, `maxMemory` and `policy` (`s3fifo`, `lru`, `lfu`, `sieve`,
 * `fifo` or your own).
 *
 * The first `memory()` is layer 0, the fast synchronous path. Further
 * `memory()` entries listed right after it are extra in-process tiers, each
 * with its own size and eviction policy: for example a small `sieve` tier for
 * the hottest keys in front of a large `lfu` tier of compact bytes. Extra
 * tiers always store encoded bytes.
 */
export interface MemoryLayerOptions extends CacheLevelOptions {
  /** Set `false` for a cache with no in-process layer. */
  enabled?: boolean;
  /** Unique name. Default `memory` for layer 0, then `memory-1`, `memory-2`, ... */
  name?: string;
  /** Extra tiers only: when to fill this tier from farther layers. Default `always`. */
  promote?: PromotePolicy;
  /** Extra tiers only: upper bound on any TTL written to this tier. */
  maxTtl?: Duration;
  /** Extra tiers only: which values this tier accepts, by encoded size. */
  admit?: { maxValueBytes?: number; minValueBytes?: number };
  extensions?: LayerExtensionInput;
}

export const LAYER_SPEC: unique symbol = Symbol.for('lazy-layers.layer-spec');

/** The memory layer, as returned by `memory()`. */
export interface MemoryLayerSpec {
  readonly [LAYER_SPEC]: 'memory';
  readonly kind: 'memory';
  readonly options: MemoryLayerOptions;
}

/** A store a layer can wrap: one that keeps HC1 bytes, or any 8.x `CacheStore`. */
export type LayerStore = EncodedCacheStore<CacheKey, unknown> | CacheStore<CacheKey, unknown>;

/** Anything outside layer 0, as returned by `redisLayer()`, `kvLayer()` or `storeLayer()`. */
export interface StoreLayerSpec {
  readonly [LAYER_SPEC]: 'store';
  /** Adapter kind, for example `redis`, `cloudflare-kv` or a `defineStore` name. */
  readonly kind: string;
  readonly scope: LayerScope;
  readonly options: LayerOptions;
  /** Creates the store. Called once, when the cache is built. */
  readonly create: () => LayerStore;
  /** The cache closes the store when it closes. False for stores the caller passed in. */
  readonly owned: boolean;
}

/** A layer selected by registered name, for configuration read from JSON or the environment. */
export interface NamedLayerSpec extends LayerOptions {
  /** A name registered with `registerLayerType`, for example `redis`. */
  use: string;
  [option: string]: unknown;
}

export type LayerSpec = MemoryLayerSpec | StoreLayerSpec | NamedLayerSpec;

/** Health of one layer. */
export type LayerState = 'ready' | 'degraded' | 'closed';

/** Counters of one layer since the cache started. */
export interface LayerStats {
  hits: number;
  misses: number;
  writes: number;
  deletes: number;
  promotions: number;
  errors: number;
  timeouts: number;
  rejected: number;
  skipped: number;
  /** Writes dropped because the background queue was full or the value was not admitted. */
  dropped: number;
  /** Exponentially weighted mean operation latency, in milliseconds. */
  latencyMs: number;
}

/** One layer as plain data, for dashboards, logs and agents. */
export interface LayerDescription {
  index: number;
  name: string;
  kind: string;
  scope: LayerScope;
  state: LayerState;
  coordinator: boolean;
  readOnly: boolean;
  promote: string;
  write: 'await' | 'background';
  /** Eviction policy of an in-process layer, for example `s3fifo` or `lfu`. */
  policy?: string;
  ttlMs?: number;
  maxTtlMs?: number;
  capabilities: LayerCapabilities;
  extensions: Record<string, unknown>;
  stats: LayerStats;
}
