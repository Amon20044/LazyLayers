/**
 * One adapter per library, each exposing the same small interface so every
 * scenario drives every library identically.
 *
 * Synchronous in-memory caches implement:  create(capacity) -> { get(key), set(key, value) }
 * Read-through caches implement:           create(capacity) -> { getOrSet(key, load), close() }
 *
 * Each adapter is configured the way its documentation shows for an in-memory
 * cache with an entry limit. Where a library has a notably faster non-default
 * setting, that setting is a second, separately labelled adapter.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
/**
 * The lazy-layers-cache build under test. LAZY_LAYERS_MODULE points at another build,
 * for example a release rebuilt by scripts/build-baseline.mjs, to compare versions.
 */
const lazyModule = process.env.LAZY_LAYERS_MODULE ?? '../../dist/index.js';
const lazy = await import(
  lazyModule.startsWith('.') ? lazyModule : new URL(`file://${lazyModule}`).href
);

export const LONG_TTL_MS = 60 * 60 * 1000;

function versionOf(name) {
  try {
    return require(`${name}/package.json`).version;
  } catch {
    const lockfile = require('./package.json');
    return lockfile.dependencies[name];
  }
}

const ownVersion = process.env.LAZY_LAYERS_MODULE
  ? (process.env.LAZY_LAYERS_VERSION ?? 'baseline')
  : require('../../package.json').version;

/** A fresh memory budget per cache so no adapter shares state with another run. */
function budget() {
  return new lazy.MemoryBudget({ maxMemory: '1GiB', sampleIntervalMs: 0 });
}

// ── Synchronous in-memory caches ────────────────────────────────────────────

function lazyStore(policy, valueMode) {
  return {
    library: 'lazy-layers-cache',
    version: ownVersion,
    setting: `MemoryStore ${valueMode}, ${policy}`,
    create(capacity) {
      const store = new lazy.MemoryStore({
        memoryBudget: budget(),
        ttlMs: LONG_TTL_MS,
        levels: {
          L1: {
            maxEntries: capacity,
            policy,
            valueMode,
            freezeValues: false,
            admission: { enabled: false },
            codec: { compression: 'none' },
          },
        },
      });
      // The synchronous API, as every other library here is called. Builds
      // before 8.0 have only the promise-returning set().
      const set =
        typeof store.setSync === 'function' ? store.setSync.bind(store) : store.set.bind(store);
      return {
        get: (key) => store.getSync(key),
        set: (key, value) => {
          set(key, value);
        },
      };
    },
  };
}

export const SYNC_ADAPTERS = {
  map: {
    library: 'Map',
    version: process.version,
    setting: 'no eviction, no TTL (ceiling)',
    create() {
      const map = new Map();
      return { get: (key) => map.get(key), set: (key, value) => map.set(key, value) };
    },
  },
  'lru-cache': {
    library: 'lru-cache',
    version: versionOf('lru-cache'),
    setting: 'max',
    async init() {
      this.LRUCache = (await import('lru-cache')).LRUCache;
    },
    create(capacity) {
      const cache = new this.LRUCache({ max: capacity });
      return { get: (key) => cache.get(key), set: (key, value) => cache.set(key, value) };
    },
  },
  'quick-lru': {
    library: 'quick-lru',
    version: versionOf('quick-lru'),
    setting: 'maxSize',
    async init() {
      this.QuickLRU = (await import('quick-lru')).default;
    },
    create(capacity) {
      const cache = new this.QuickLRU({ maxSize: capacity });
      return { get: (key) => cache.get(key), set: (key, value) => cache.set(key, value) };
    },
  },
  'tiny-lru': {
    library: 'tiny-lru',
    version: versionOf('tiny-lru'),
    setting: 'lru(max)',
    async init() {
      this.lru = (await import('tiny-lru')).lru;
    },
    create(capacity) {
      const cache = this.lru(capacity);
      return { get: (key) => cache.get(key), set: (key, value) => cache.set(key, value) };
    },
  },
  mnemonist: {
    library: 'mnemonist',
    version: versionOf('mnemonist'),
    setting: 'LRUCache',
    async init() {
      this.LRUCache = (await import('mnemonist')).LRUCache;
    },
    create(capacity) {
      const cache = new this.LRUCache(capacity);
      return { get: (key) => cache.get(key), set: (key, value) => cache.set(key, value) };
    },
  },
  'toad-cache': {
    library: 'toad-cache',
    version: versionOf('toad-cache'),
    setting: 'Lru',
    async init() {
      this.Lru = (await import('toad-cache')).Lru;
    },
    create(capacity) {
      const cache = new this.Lru(capacity, LONG_TTL_MS);
      return { get: (key) => cache.get(key), set: (key, value) => cache.set(key, value) };
    },
  },
  ttlcache: {
    library: '@isaacs/ttlcache',
    version: versionOf('@isaacs/ttlcache'),
    setting: 'max, ttl',
    async init() {
      this.TTLCache = (await import('@isaacs/ttlcache')).TTLCache;
    },
    create(capacity) {
      const cache = new this.TTLCache({ max: capacity, ttl: LONG_TTL_MS });
      return { get: (key) => cache.get(key), set: (key, value) => cache.set(key, value) };
    },
  },
  'lazy-reference-s3fifo': lazyStore('s3fifo', 'reference'),
  'lazy-reference-lru': lazyStore('lru', 'reference'),
  'lazy-reference-sieve': lazyStore('sieve', 'reference'),
  'lazy-encoded-s3fifo': lazyStore('s3fifo', 'encoded'),
  'lazy-encoded-lru': lazyStore('lru', 'encoded'),
  'lazy-encoded-sieve': lazyStore('sieve', 'encoded'),
};

// ── Read-through caches (async, load on miss) ───────────────────────────────

function lazyCache(valueMode, policy = 's3fifo') {
  return {
    library: 'lazy-layers-cache',
    version: ownVersion,
    setting: `getOrSet, L1 ${valueMode}, ${policy}`,
    create(capacity) {
      const cache = new lazy.LazyLayersCache({
        memoryBudget: budget(),
        ttlMs: LONG_TTL_MS,
        logging: { enabled: false },
        levels: {
          L1: {
            maxEntries: capacity,
            policy,
            valueMode,
            freezeValues: false,
            admission: { enabled: false },
            codec: { compression: 'none' },
          },
        },
        inflight: { maxWaiters: 1_000_000 },
      });
      return {
        getOrSet: (key, load) => cache.getOrSet(key, load),
        close: () => cache.close(),
      };
    },
  };
}

export const ASYNC_ADAPTERS = {
  'lazy-reference': lazyCache('reference'),
  'lazy-reference-lru': lazyCache('reference', 'lru'),
  'lazy-reference-sieve': lazyCache('reference', 'sieve'),
  'lazy-encoded': lazyCache('encoded'),
  bentocache: {
    library: 'bentocache',
    version: versionOf('bentocache'),
    setting: 'getOrSet, memory driver (default: serialized)',
    async init() {
      this.BentoCache = (await import('bentocache')).BentoCache;
      this.bentostore = (await import('bentocache')).bentostore;
      this.memoryDriver = (await import('bentocache/drivers/memory')).memoryDriver;
    },
    create(capacity, serialize = true) {
      const bento = new this.BentoCache({
        default: 'memory',
        stores: {
          memory: this.bentostore().useL1Layer(
            this.memoryDriver({ maxItems: capacity, serialize }),
          ),
        },
      });
      return {
        getOrSet: (key, load) => bento.getOrSet({ key, ttl: LONG_TTL_MS, factory: load }),
        close: () => bento.disconnectAll(),
      };
    },
  },
  'bentocache-unserialized': {
    library: 'bentocache',
    version: versionOf('bentocache'),
    setting: 'getOrSet, memory driver, serialize: false',
    async init() {
      await ASYNC_ADAPTERS.bentocache.init.call(this);
    },
    create(capacity) {
      return ASYNC_ADAPTERS.bentocache.create.call(this, capacity, false);
    },
  },
  cacheable: {
    library: 'cacheable',
    version: versionOf('cacheable'),
    setting: 'getOrSet, in-memory primary',
    async init() {
      const module = await import('cacheable');
      this.Cacheable = module.Cacheable;
      this.KeyvCacheableMemory = module.KeyvCacheableMemory;
      this.Keyv = module.Keyv;
    },
    create(capacity) {
      const primary = new this.Keyv({ store: new this.KeyvCacheableMemory({ lruSize: capacity }) });
      const cache = new this.Cacheable({ primary, ttl: LONG_TTL_MS });
      return {
        getOrSet: (key, load) => cache.getOrSet(key, load),
        close: async () => cache.disconnect?.(),
      };
    },
  },
  'cache-manager': {
    library: 'cache-manager',
    version: versionOf('cache-manager'),
    setting: 'wrap, Keyv in-memory store',
    async init() {
      this.createCache = (await import('cache-manager')).createCache;
      const cacheable = await import('cacheable');
      this.Keyv = cacheable.Keyv;
      this.KeyvCacheableMemory = cacheable.KeyvCacheableMemory;
    },
    create(capacity) {
      const store = new this.Keyv({ store: new this.KeyvCacheableMemory({ lruSize: capacity }) });
      const cache = this.createCache({ stores: [store], ttl: LONG_TTL_MS });
      return {
        getOrSet: (key, load) => cache.wrap(key, load),
        close: async () => cache.disconnect(),
      };
    },
  },
  cachified: {
    library: '@epic-web/cachified',
    version: versionOf('@epic-web/cachified'),
    setting: 'cachified with an lru-cache store',
    async init() {
      this.cachified = (await import('@epic-web/cachified')).cachified;
      this.LRUCache = (await import('lru-cache')).LRUCache;
    },
    create(capacity) {
      const lru = new this.LRUCache({ max: capacity });
      const cache = {
        get: (key) => lru.get(key),
        set: (key, value) => lru.set(key, value),
        delete: (key) => lru.delete(key),
      };
      return {
        getOrSet: (key, load) =>
          this.cachified({ key, cache, ttl: LONG_TTL_MS, getFreshValue: load }),
        close: async () => {},
      };
    },
  },
  'async-cache-dedupe': {
    library: 'async-cache-dedupe',
    version: versionOf('async-cache-dedupe'),
    setting: 'defined function, memory storage',
    async init() {
      this.createCache = (await import('async-cache-dedupe')).createCache;
    },
    create(capacity) {
      let currentLoad;
      const cache = this.createCache({
        ttl: Math.floor(LONG_TTL_MS / 1000),
        storage: { type: 'memory', options: { size: capacity } },
      });
      cache.define('fetch', { serialize: (key) => key }, (key) => currentLoad(key));
      return {
        getOrSet: (key, load) => {
          currentLoad = load;
          return cache.fetch(key);
        },
        close: async () => {},
      };
    },
  },
  'layered-loader': {
    library: 'layered-loader',
    version: versionOf('layered-loader'),
    setting: 'Loader with in-memory cache',
    async init() {
      this.Loader = (await import('layered-loader')).Loader;
    },
    create(capacity) {
      let currentLoad;
      const loader = new this.Loader({
        inMemoryCache: { ttlInMsecs: LONG_TTL_MS, maxItems: capacity },
        dataSourceGetOneFn: (key) => currentLoad(key),
      });
      return {
        getOrSet: (key, load) => {
          currentLoad = load;
          return loader.get(key);
        },
        close: async () => {},
      };
    },
  },
};
