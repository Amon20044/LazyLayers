/**
 * Built-in layers, and the registry that resolves layers by name.
 */
import type { Redis } from 'ioredis';
import {
  type CloudflareKVNamespace,
  CloudflareKVStore,
  type CloudflareKVStoreOptions,
} from '../cache/cloudflareKvStore.js';
import { MemoryStore } from '../cache/memoryStore.js';
import { RedisStore, type RedisStoreOptions } from '../cache/redisStore.js';
import type { CacheKey } from '../types/core.types.js';
import { describeStore } from '../types/index.js';
import { ADAPTER_INFO, type AdapterInfo } from './define.js';
import {
  LAYER_SPEC,
  type LayerOptions,
  type LayerScope,
  type LayerSpec,
  type LayerStore,
  type MemoryLayerOptions,
  type MemoryLayerSpec,
  type NamedLayerSpec,
  type StoreLayerSpec,
} from './types.js';

/**
 * The in-process layer. Put it first, or leave it out to get it with defaults.
 * `memory({ enabled: false })` builds a cache with no in-process layer.
 */
export function memory(options: MemoryLayerOptions = {}): MemoryLayerSpec {
  return Object.freeze({ [LAYER_SPEC]: 'memory' as const, kind: 'memory' as const, options });
}

/**
 * An extra in-process tier: a `memory()` listed after layer 0. It runs as an
 * ordinary layer over its own MemoryStore, which keeps encoded bytes and uses
 * its own eviction policy. The cache owns and closes it.
 */
export function memoryTier(options: MemoryLayerOptions, defaultName: string): StoreLayerSpec {
  const {
    enabled: _enabled,
    name,
    promote,
    maxTtl,
    admit,
    extensions,
    ttlMs,
    valueMode: _valueMode,
    sizeOf: _sizeOf,
    freezeValues: _freezeValues,
    ...level
  } = options;
  return storeSpec(
    'memory',
    'process',
    { name: name ?? defaultName, promote, maxTtl, admit, extensions, ttl: ttlMs },
    () =>
      new MemoryStore<CacheKey, unknown>({
        levels: { L1: { ...level, ttlMs, valueMode: 'encoded' } },
      }),
    true,
  );
}

/** Options of {@link redisLayer}. */
export type RedisLayerOptions = LayerOptions &
  Omit<RedisStoreOptions, keyof import('../types/core.types.js').CacheOptions> & {
    /** An ioredis client. The cache never disconnects it. */
    client?: Redis;
    /** An existing store, instead of `client`. */
    store?: RedisStore<unknown>;
  };

/**
 * Redis (or Valkey). Strongly consistent, hands out leases and publishes under
 * them, so it becomes the coordinator by default.
 */
export function redisLayer(options: RedisLayerOptions): StoreLayerSpec {
  const { client, store, ...rest } = options;
  const { layer, adapter } = splitOptions(rest);
  if (store === undefined && client === undefined) {
    throw new TypeError('redisLayer needs a client or a store');
  }
  return storeSpec(
    'redis',
    'region',
    layer,
    () => store ?? new RedisStore<unknown>(client as Redis, adapter as RedisStoreOptions),
  );
}

/** Options of {@link kvLayer}. */
export type KvLayerOptions = LayerOptions &
  Omit<CloudflareKVStoreOptions, keyof import('../types/core.types.js').CacheOptions> & {
    /** The KV namespace binding, `env.CACHE`. */
    namespace: CloudflareKVNamespace;
  };

/**
 * Cloudflare KV. Global and eventually consistent: a write can take 60 s or
 * more to reach other locations. Writes run in the background by default,
 * since a KV write is slow and its visibility is delayed anyway.
 */
export function kvLayer(options: KvLayerOptions): StoreLayerSpec {
  const { namespace, ...rest } = options;
  const { layer, adapter } = splitOptions(rest);
  if (namespace === undefined) throw new TypeError('kvLayer needs a namespace binding');
  return storeSpec(
    'cloudflare-kv',
    'global',
    {
      write: 'background',
      ...layer,
      capabilities: {
        consistency: 'eventual',
        nativeTtl: true,
        leases: false,
        readOrAcquire: false,
        atomicPublish: false,
        ...layer.capabilities,
      },
    },
    () => new CloudflareKVStore(namespace, adapter as CloudflareKVStoreOptions),
  );
}

/**
 * Any store as a layer: one made with `defineStore()`, a built-in store, or an
 * 8.x `CacheStore`. The cache does not close a store passed here; pass
 * `owned: true` in a `defineStore` close() if it should.
 */
export function storeLayer(
  store: LayerStore,
  options: LayerOptions & { scope?: LayerScope } = {},
): StoreLayerSpec {
  const { scope, ...layer } = options;
  const info = (store as { [ADAPTER_INFO]?: AdapterInfo })[ADAPTER_INFO];
  const kind = info?.kind ?? describeStore(store)?.kind ?? 'custom';
  return storeSpec(kind, scope ?? 'region', layer, () => store, false);
}

const LAYER_OPTION_KEYS = new Set<string>([
  'name',
  'ttl',
  'maxTtl',
  'promote',
  'admit',
  'readOnly',
  'write',
  'limits',
  'breaker',
  'coordinator',
  'capabilities',
  'extensions',
]);

/** Separate layer settings from the store's own settings. */
function splitOptions(options: Record<string, unknown>): {
  layer: LayerOptions;
  adapter: Record<string, unknown>;
} {
  const layer: Record<string, unknown> = {};
  const adapter: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(options)) {
    if (LAYER_OPTION_KEYS.has(key)) layer[key] = value;
    else adapter[key] = value;
  }
  return { layer: layer as LayerOptions, adapter };
}

function storeSpec(
  kind: string,
  scope: LayerScope,
  options: LayerOptions,
  create: () => LayerStore,
  owned = false,
): StoreLayerSpec {
  return Object.freeze({ [LAYER_SPEC]: 'store' as const, kind, scope, options, create, owned });
}

// ------------------------------------------------------------------ registry

/**
 * Layer types selectable by name. Augment it to type your own:
 *
 * ```ts
 * declare module 'lazy-layers-cache' {
 *   interface LayerTypes { dynamo: { table: string } }
 * }
 * ```
 */
export interface LayerTypes {
  memory: MemoryLayerOptions;
  redis: RedisLayerOptions;
  'cloudflare-kv': KvLayerOptions;
}

type LayerFactory = (options: Record<string, unknown>) => LayerSpec;

const layerTypes = new Map<string, LayerFactory>([
  ['memory', (options) => memory(options as MemoryLayerOptions)],
  ['redis', (options) => redisLayer(options as unknown as RedisLayerOptions)],
  ['cloudflare-kv', (options) => kvLayer(options as unknown as KvLayerOptions)],
]);

/** Make a layer type selectable as `{ use: name, ...options }`. */
export function registerLayerType<N extends string>(
  name: N,
  factory: (
    options: N extends keyof LayerTypes ? LayerTypes[N] : Record<string, unknown>,
  ) => LayerSpec,
): void {
  if (typeof name !== 'string' || name === '') throw new TypeError('A layer type needs a name');
  if (layerTypes.has(name)) throw new TypeError(`A layer type is already registered as "${name}"`);
  layerTypes.set(name, factory as LayerFactory);
}

/** Names usable in `{ use: name }`. */
export function registeredLayerTypes(): string[] {
  return [...layerTypes.keys()].sort();
}

/** A layer selected by name, typed by `LayerTypes`. */
export type NamedLayer = {
  [N in keyof LayerTypes]: { use: N } & LayerTypes[N];
}[keyof LayerTypes];

export function isNamedSpec(spec: unknown): spec is NamedLayerSpec {
  return (
    typeof spec === 'object' &&
    spec !== null &&
    !(LAYER_SPEC in spec) &&
    typeof (spec as { use?: unknown }).use === 'string'
  );
}

/** Resolve `{ use }` through the registry. Returns undefined for an unknown name. */
export function resolveNamed(spec: NamedLayerSpec): LayerSpec | undefined {
  const factory = layerTypes.get(spec.use);
  if (factory === undefined) return undefined;
  const { use: _use, ...options } = spec;
  return factory(options);
}
