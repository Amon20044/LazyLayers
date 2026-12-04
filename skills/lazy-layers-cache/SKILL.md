---
name: lazy-layers-cache
description: Add, configure or debug caching with lazy-layers-cache (LazyLayers) in Node.js or Cloudflare Workers. Use when a task mentions lazy-layers-cache or LazyLayers, or asks to cache database or API reads, add an in-memory layer or a Redis / Cloudflare KV layer, build a multi-tier cache, prevent cache stampedes, invalidate cached values across servers, refresh keys when they expire, or bound cache memory.
---

# lazy-layers-cache

An open-source multi-tier cache for Node.js and Cloudflare Workers. Reads go to
in-process memory, then any further layers (more memory tiers, Redis, Cloudflare
KV, a Durable Object cache tier, or a store you write), then your loader. One
call does all of it: `getOrSet(key, loader)`. The two-level `l1`/`l2` form from
8.x still works.

- Package: `lazy-layers-cache` (MIT, ESM and CommonJS, TypeScript types built in).
- Runtimes: Node.js 22 or later, Cloudflare Workers through `lazy-layers-cache/cloudflare`.
- One runtime dependency (`msgpackr`). Redis (`ioredis`), RabbitMQ (`amqplib`), NATS and native
  codecs are optional peer dependencies: install only what the setup uses. A missing one throws
  `MissingPeerDependencyError` with the install command.
- Full docs for models: https://lazy-layers-cache.vercel.app/llms.txt and `/llms-full.txt`.

## 1. Pick the setup first

Ask, or read the code, to answer these before writing anything:

| Situation | Setup |
| --- | --- |
| One Node.js process, or each process may load on its own | Memory only: `setupCache({ redis: false })` |
| Several instances should share values and load each key once | Redis L2: `setupCache()` with `REDIS_URL`, or `RedisStore` |
| Instances must drop stale L1 copies after a write | Add an event bus: `RedisStreamEventBus` (replays what a server missed), `RedisEventBus`, NATS, RabbitMQ |
| More than two levels, or per-layer limits and policies | `createCache({ layers: [memory(), memory({ policy: 'lfu' }), redisLayer({ client })] })` |
| A hot key must be reloaded when it expires, not on the next read | `keepFresh(key, loader)` with `refresh: { sources: redisExpirySource(redis, { store }) }` |
| Cloudflare Workers | `CloudflareWorkerCache` from `lazy-layers-cache/cloudflare` with a KV binding |
| No Redis, but MongoDB is there | MongoDB coordination for locks, counters and invalidation. It is **not** an L2 |

Start with the smallest setup that works. Memory only needs no infrastructure.

## 2. Install

```bash
npm install lazy-layers-cache
npm install ioredis            # only for Redis L2 or the Redis event bus
```

## 3. Core patterns

### Memory only (runs as is)

```js
import { setupCache } from 'lazy-layers-cache'

const cache = await setupCache({ namespace: 'demo', redis: false })
try {
  const load = async () => ({ name: 'Ada' })
  await cache.getOrSet('user:42', load)               // runs the loader
  const user = await cache.getOrSet('user:42', load)  // served from memory
} finally {
  await cache.close()
}
```

### Redis L2 behind an in-memory L1

```ts
import Redis from 'ioredis'
import { LazyLayersCache, RedisStore } from 'lazy-layers-cache'

const redis = new Redis(process.env.REDIS_URL)
const cache = new LazyLayersCache({
  ttlMs: 300_000,
  levels: {
    L1: { maxEntries: 25_000, ttlMs: 60_000 }, // S3-FIFO eviction by default
    L2: { ttlMs: 300_000 },
  },
  l2: new RedisStore(redis, { prefix: 'app:' }),
})

const user = await cache.getOrSet(`user:${id}`, () => db.users.findById(id))
```

With Redis, a per-key lease makes one instance run the loader for a cold key while the others
wait; a miss costs 2 Redis round trips.

### Keep every instance's L1 current

```ts
import { LazyLayersCache, RedisStore, RedisEventBus } from 'lazy-layers-cache'

const bus = new RedisEventBus(redis, 'cache.invalidate')
await bus.connect()

const cache = new LazyLayersCache({
  l2: new RedisStore(redis),
  eventBus: bus,
  source: process.env.POD_NAME, // ignore our own events
})

await cache.getOrSet(`user:${id}`, loadUser, { tags: ['tenant:42'] })

// After the database write COMMITS, never before:
await cache.invalidate(`user:${id}`)
await cache.invalidateByPattern('tenant:42:*')
await cache.invalidateTags(['tenant:42'])
```

Delivery depends on the bus: Redis Pub/Sub is at most once, so a server that reconnects empties
its memory. `RedisStreamEventBus` keeps invalidations in a bounded Redis Stream and replays the ones
a server missed, so memory is kept. NATS JetStream and RabbitMQ can be durable. Do not promise more
than the chosen bus gives. Every server in a fleet must use the same bus type.

### Several layers

```ts
import { createCache, memory, redisLayer } from 'lazy-layers-cache'

const cache = createCache({
  layers: [
    memory({ maxEntries: 10_000, valueMode: 'reference' }), // layer 0: the synchronous fast path
    memory({ name: 'warm', maxMemory: '256MB', policy: 'lfu' }),
    redisLayer({ client: redis, limits: { deadline: '50ms' } }),
  ],
})
console.log(cache.layers.describe()) // every layer, its state, policy and counters
```

Memory layers come first. Each other layer has a deadline, concurrency limit and breaker; a slow or
failing layer is skipped. Configuration problems throw one `CacheConfigError` listing every issue
with a `code`, `path` and `hint`. Write a layer with `defineStore({ name, get, set, delete })`.

### Keep a hot key fresh

```ts
import { createCache, redisExpirySource } from 'lazy-layers-cache'

const cache = createCache({
  l2: redisStore,
  refresh: { sources: redisExpirySource(redis, { store: redisStore }) },
  adaptiveTtl: { minMs: 5_000, maxMs: 3_600_000 }, // optional: TTL from how often values change
})
cache.keepFresh('rates:usd', () => fetchRates('usd'))
cache.refresh('rates:usd') // also callable from a webhook or change stream
```

Redis needs `notify-keyspace-events` to include `Kx`. Notifications can be lost; a lost one only
means the key is loaded on its next read. Every server gets the notification; one reloads, and the
others reuse its result. A custom source sets `reportsRemovals: true` only when each key it names
has just left the shared layer (as an expiry has); change-stream sources leave it unset.

### Cloudflare Workers

```ts
import { CloudflareWorkerCache } from 'lazy-layers-cache/cloudflare'

const cache = new CloudflareWorkerCache(env.CACHE, {
  prefix: 'users-api:',
  l1,                                   // optional CloudflareWorkerMemoryStore, reused across requests
  invalidationPublisher: queuePublisher, // optional: invalidations over a Queue
})

const user = await cache.getOrSet(key, loadUser)
await cache.invalidateByPattern('tenant:42:user:*')
```

Tell the user plainly:
- KV is eventually consistent; reads elsewhere can be stale for a while after a write.
- There is no cross-isolate loader lease on KV. Callers in one isolate share a load; different
  isolates can each load. Use the Durable Objects coordination entry for shared locks and counters.
- The Worker L1 (`CloudflareWorkerMemoryStore`) is bounded by entries (1,000 by default), bytes
  (32 MiB by default; values over an eighth of that are not kept) and a short TTL (`l1TtlMs`, 10 s
  by default). An isolate has 128 MB of memory in total.

## 4. Options worth knowing

Set only what the task needs.

| Option | What it does |
| --- | --- |
| `levels.L1.maxEntries`, `levels.L1.maxMemory` | Bound L1 by entries and bytes (`'256MB'`, `'10%'`) |
| `levels.L1.policy` | `'s3fifo'` (default), `'lru'`, `'sieve'`, `'fifo'`, `'lfu'`, or a custom policy (run behind a guard) |
| `levels.L1.valueMode` | `'encoded'` (default, private copy per read) or `'reference'` (faster; callers must not mutate) |
| `levels.L1.maxProcessMemory` | RSS the process should stay under; the cache gives memory back as it gets close |
| `failSafe: { enabled: true }` | Serve the last good value when the loader fails or times out |
| `staleWhileRevalidate: true` | Serve the stale snapshot at once and refresh in the background (needs fail-safe) |
| `earlyRefresh: 0.8` | Reload in the background after 80% of a value's lifetime |
| `negativeCache: { enabled: true, ttlMs: 5_000 }` | Remember "not found" so repeated misses skip the database |
| `ttlJitter` | Spread expiry so keys written together do not expire together |
| `adaptiveTtl: { minMs, maxMs }` | Learn each key's TTL from how often its value changes |
| `refresh: { sources }` + `keepFresh` | Reload registered keys when a source says they expired or changed |
| `originLoad: { tenant, perTenant }` | Share origin load fairly across tenants; cap what one tenant holds |
| `sync: { onRecovery, intervalMs }` | Check memory against the shared layer after missed invalidations |
| `logger` | A pino logger, any `{ debug, info, warn, error }` object, or a list; failures never reach the cache |
| `compression: 'auto'` | Compress large values when it pays off |
| `offThread` | On by default: values from 64 KiB are compressed on the thread pool, not the event loop. `false` turns it off |
| `observability: true` | Prometheus metrics and a token-protected dashboard at `/__lazylayers` |

Memory pressure is handled without configuration: the L1 shrinks when the V8 heap passes 85% of its
limit, or RSS nears `maxProcessMemory` (by default the container or host memory).

## 5. Rules

- With Redis, `getMany`/`setMany`/`deleteMany` and bursts of calls already run as one Lua script per 64 keys (`redis.store.batchScripts`); do not hand-roll pipelines around the cache. For atomic logic on cache keys, register Lua in `redis.store.scripts` and call `cache.runScript(name, keys, args)`; set `writes: true` when the script changes those keys.
- Always `await cache.close()` on shutdown, and in scripts and tests.
- Keys are strings you control. Include tenant and version, for example `tenant:42:user:7:v2`.
- Invalidate after the write commits, never before.
- Loaders must be idempotent reads. Do not cache values that depend on the caller unless the key does.
- In `reference` mode, never mutate a value returned by the cache.
- Do not claim numbers that are not in BENCHMARKS.md. Measured on an Apple M5 with Node 24.21: a
  warm hit costs 1,610 ns in the default mode (180 ns in reference mode); 10,000 concurrent callers
  on one cold key with a 20 ms loader ran it once and were all served in 30.8 ms.

## 6. Debugging

- Unexpected loads: check the key is identical, and that `ttlMs` is not shorter than expected.
- Stale reads on other instances: is an event bus configured, and is `invalidate` called after commit?
- A layer reported `degraded`: read `cache.layers.describe()` and the `layer:error` events for the reason.
- Diagnostics (`diagnostic` events, `onDiagnostic`) carry a stable `code` and a `hint` to fix it.
- `MissingPeerDependencyError`: install the package it names.
- Turn on debug logs with `LAZY_LAYERS_DEBUG=1`.

## Links

- Quickstart: https://lazy-layers-cache.vercel.app/docs/quickstart
- Configuration reference: https://lazy-layers-cache.vercel.app/docs/reference/configuration
- API reference: https://lazy-layers-cache.vercel.app/docs/reference/api
- Cloudflare KV: https://lazy-layers-cache.vercel.app/docs/setups/cloudflare-kv
- Benchmarks: https://github.com/Amon20044/LazyLayers/blob/main/BENCHMARKS.md
