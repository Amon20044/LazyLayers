# lazy-layers-cache

**lazy-layers-cache is an open-source multi-layer cache for Node.js and Cloudflare Workers: process memory in front of Redis, Cloudflare KV or a store you write, read through with one `getOrSet` call.**

[![npm version](https://img.shields.io/npm/v/lazy-layers-cache.svg)](https://www.npmjs.com/package/lazy-layers-cache)
[![CI](https://github.com/Amon20044/LazyLayers/actions/workflows/ci.yml/badge.svg)](https://github.com/Amon20044/LazyLayers/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/lazy-layers-cache.svg)](https://github.com/Amon20044/LazyLayers/blob/main/LICENSE)
[![types](https://img.shields.io/npm/types/lazy-layers-cache.svg)](https://www.npmjs.com/package/lazy-layers-cache)

<p align="center"><a href="https://layerscache.com/#film"><img src="https://layerscache.com/video/launch-play.jpg" alt="Watch the lazy-layers-cache 9.2.0 launch film (79 seconds)" width="100%" /></a></p>

<p align="center"><a href="https://layerscache.com/docs/guides/observability"><img src="https://raw.githubusercontent.com/Amon20044/LazyLayers/main/documentation/public/images/dashboard/dashboard-hero.webp" alt="The lazy-layers-cache dashboard: hit rate per lookup, every request landing on the layer that answered it, and cache.stats()" width="100%" /></a></p>

**[Docs](https://layerscache.com/docs)** · **[Learn caching](https://layerscache.com/docs/learn)** · **[Comparison](https://layerscache.com/docs/comparison)** · **[Benchmarks](https://github.com/Amon20044/LazyLayers/blob/main/BENCHMARKS.md)** · **[FAQ](https://layerscache.com/docs/faq)** · **[Changelog](https://github.com/Amon20044/LazyLayers/blob/main/CHANGELOG.md)** · **[llms.txt](https://layerscache.com/llms.txt)**

## You only need `getOrSet`

`getOrSet(key, () => load())` is the whole read path. Give it a key and a loader. The cache answers from memory when it can, from Redis when another server already loaded the key, and calls your loader only when every layer misses. We handle the rest.

```ts
import { setupCache } from 'lazy-layers-cache'

interface User {
  id: string
  name: string
}

const cache = await setupCache<string, User>({ namespace: 'users-api' })

const user = await cache.getOrSet(`user:${id}`, () => db.users.find(id))
```

With `REDIS_URL` set, `setupCache` also uses Redis for the shared layer and the event bus. Without it, the same code runs on process memory alone. `getOrSet` returns `Promise<User | undefined>`: the value type comes from `setupCache<string, User>`, and the loader may return `undefined` for a missing record.

After a write, invalidate a whole family of keys with one call:

```ts
await cache.invalidateByPattern('tenant:42:*')
```

It removes every matching key from every layer and, over the event bus, from every server's memory. In a recorded run on 500 keys it took 8 Redis script calls instead of 500, and 1.9 ms instead of 36.3 ms ([measured](https://github.com/Amon20044/LazyLayers/blob/main/BENCHMARKS.md#batch-scripts)).

## What it does

Use it to:

- put an in-memory L1 in front of Redis or Cloudflare KV, and read through both with one `getOrSet` call, in Hono or any other framework;
- stack as many layers as you need, each with its own size, eviction policy (S3-FIFO, LRU, LFU, SIEVE, FIFO or your own), TTL cap and failure limits;
- stop cache stampedes: concurrent callers for one key share one load in a process, and a Redis lease makes one instance load it for the whole fleet;
- keep every instance's L1 correct after a write, invalidating by key, pattern or tag over Redis Pub/Sub, a Redis Stream outbox that replays missed invalidations, RabbitMQ, NATS, Durable Objects or MongoDB;
- keep serving when Redis, the bus or the database fails, with fail-safe stale values, stale-while-revalidate, early refresh and circuit breakers, and repair what an outage missed once it ends;
- cut Redis round trips: calls made together run as one Lua script per 64 keys, and Lua scripts of your own run on cache keys with `cache.runScript`;
- bound L1 by bytes as well as entries, with S3-FIFO eviction, and give memory back when the heap or the process nears its limit;
- run several instances without Redis: locks, counters, rate limits and invalidation on Cloudflare Durable Objects or MongoDB;
- turn the RAM of your own servers (EC2, VMs, bare metal) into a cache kept in sync over NATS or Redis, with or without a shared Redis copy;
- read the hit rate per lookup with `cache.stats()`, and watch every server live in a dashboard that shows only the layers it has.

## What's new

**9.2.0** adds `cache.stats()`: hits, misses, a hit rate that counts each lookup once, hits by layer, loads and coalesced callers, with `stats({ reset: true })` for per-minute windows. It reads the observability counters, so a cache without observability pays nothing, and `observability: { enabled: true, server: false, maxEvents: 0 }` counts without keeping any events. The dashboard is redesigned: a live layer stack, answers per second by layer, loader latency, a key explorer with value previews, light and dark themes, and only the layers your cache has. See [your own servers](https://layerscache.com/docs/setups/self-hosted) and the [changelog](https://github.com/Amon20044/LazyLayers/blob/main/CHANGELOG.md).

**9.1.0** changes no API or wire format. It keeps a process alive while a call waits on a hung Redis, makes `RedisStreamEventBus.disconnect()` return without waiting out a backoff, and adds [Learn caching](https://layerscache.com/docs/learn), a free course from what a cache is to distributed cache design. See the [changelog](https://github.com/Amon20044/LazyLayers/blob/main/CHANGELOG.md#910-2026-12-05).

**9.0** added:

| | |
| --- | --- |
| **Layers** | Any number of cache layers, each with its own eviction policy, byte limit, TTL cap, deadline and circuit breaker |
| **Batch scripts** | Redis reads, writes and deletes issued together run as one Lua script per 64 keys: 500 keys, 8 script calls ([measured](https://github.com/Amon20044/LazyLayers/blob/main/BENCHMARKS.md#batch-scripts)) |
| **Your own Lua** | `scripts` option and `cache.runScript`, fenced against loads in flight and synced to every server's memory |
| **Outage recovery** | Invalidations the bus missed are resent; writes Redis missed are repaired; a Redis Streams outbox replays what peers missed |
| **Off-thread compression** | Values from 64 KiB are compressed on the libuv pool: worst event-loop stall 461 ms → 169 ms ([measured](https://github.com/Amon20044/LazyLayers/blob/main/BENCHMARKS.md#a-fleet-of-servers-under-faults)) |
| **LFU and tenant fairness** | A built-in LFU policy, and round-robin origin loading across tenants |
| **Fleet tested** | Six servers in Docker under Redis freezes, Sentinel and Cluster failovers and a crashed lease holder ([results](https://github.com/Amon20044/LazyLayers/blob/main/BENCHMARKS.md#a-fleet-of-servers-under-faults)) |

Upgrading from 8.x? See [Upgrading](#upgrading) below.

MIT license. TypeScript, ESM and CommonJS. One runtime dependency. How it compares with bentocache, cache-manager, cacheable, cachified, layered-loader, async-cache-dedupe and lru-cache, with every number and how it was measured, is in [BENCHMARKS.md](https://github.com/Amon20044/LazyLayers/blob/main/BENCHMARKS.md) and on the [comparison page](https://layerscache.com/docs/comparison).

## Get started

Requires Node.js 22 or later (22.18 or later to run `.ts` files with `node` directly). Redis is optional for a single process.

```bash
npm install lazy-layers-cache
```

The package has one runtime dependency. Install the integrations you use alongside it; importing the package never loads them:

| You use | Also install |
| --- | --- |
| Redis L2 or Redis Pub/Sub (`setupCache({ redis })`) | `ioredis` |
| RabbitMQ event bus | `amqplib` |
| NATS event bus | `@nats-io/transport-node @nats-io/jetstream` |
| LZ4 or Snappy compression (recommended with Redis) | `lz4-napi snappy` |

Save this as `cache-demo.ts` and run `node cache-demo.ts` (Node.js 22.18 or later runs TypeScript directly) or `npx tsx cache-demo.ts`:

```ts
import { setupCache } from 'lazy-layers-cache'

interface User {
  id: string
  name: string
}

const cache = await setupCache<string, User>({ redis: false })
let loaderCalls = 0

try {
  const loadUser = async (): Promise<User> => {
    loaderCalls++
    return { id: '42', name: 'Ada' }
  }

  await cache.getOrSet('user:42', loadUser)
  const user = await cache.getOrSet('user:42', loadUser)
  console.log(user?.name, loaderCalls) // Ada 1
} finally {
  await cache.close()
}
```

For multiple instances, set `REDIS_URL` and use:

```ts
const cache = await setupCache<string, User>({
  namespace: 'users-api',
  redis: { required: true },
})
```

`setupCache` creates Redis L2 and Redis Pub/Sub, checks readiness, and manages shutdown. Each instance keeps its own L1. Use the same namespace and Redis service for instances that share cached data.

The [quickstart](https://layerscache.com/docs/quickstart) takes you from this example to database reads, invalidation, and shutdown.

## Layers

`createCache({ layers })` builds a cache from an ordered list, nearest first. The first `memory()` is the synchronous in-process fast path. Every layer after it gets its own deadline, concurrency limit and circuit breaker, so a slow or failing layer is skipped instead of slowing every read.

```ts
import { createCache, memory, redisLayer, storeLayer } from 'lazy-layers-cache'

const cache = createCache({
  layers: [
    memory({ maxEntries: 10_000, policy: 'sieve' }),            // hottest keys, no decode
    memory({ name: 'warm', maxMemory: '256MB', policy: 'lfu' }), // larger, compact bytes
    redisLayer({ client: redis, limits: { deadline: '50ms' } }), // shared, hands out leases
    storeLayer(archive, { promote: 'adaptive', write: 'background' }),
  ],
})

console.log(cache.layers.describe()) // every layer, its policy, health and counters, as JSON
```

- **Reads** go nearest first. A hit in a farther layer is copied into the nearer ones: always, never, or only once a key has been read twice (`promote: 'adaptive'`), so one-off reads do not fill a small or costly layer.
- **Writes and deletes** go farthest first, so a nearer layer is never newer than a farther one.
- **Failures.** A layer whose write failed for a key is not read for that key until the write is repaired. A layer that cannot delete by pattern stops serving the keys a pattern delete covered.
- **Leases.** The nearest layer that can lease (Redis) coordinates, so one server in the fleet loads a key. On a lease miss, farther layers are read before the origin is called.
- **Configuration** that cannot work throws one `CacheConfigError` listing every problem with a code and path. Anything that can work but looks wrong becomes a diagnostic in `cache.layers.diagnostics()` and the cache's logger; `strict: true` makes error diagnostics fatal.

Write your own layer with `defineStore({ name, get, set, delete })` over bytes; the cache handles expiry, encoding and the deadline signal. Layers can also carry namespaced extensions (`'acme.region': 'eu'`) that you define, validate and mount with `defineExtension`. An unknown or invalid extension is reported and ignored; it never breaks the cache. The [multi-tier guide](https://layerscache.com/docs/concepts/multi-tier) has every option and edge case.

## Cloudflare KV

Use the [Workers Hono example](https://github.com/Amon20044/LazyLayers/tree/main/examples/cloudflare-kv-hono) with the Worker-safe `lazy-layers-cache/cloudflare` import and a KV binding. Use the [Node.js Hono example](https://github.com/Amon20044/LazyLayers/tree/main/examples/cloudflare-kv-node-hono) with `CloudflareKVRestNamespace` and `setupCache({ kv: { namespace } })`. Both support `getOrSet` and `invalidateByPattern` with the same key pattern syntax. An optional [Cloudflare Queue consumer](https://github.com/Amon20044/LazyLayers/tree/main/examples/cloudflare-kv-invalidation) retries application invalidations from either runtime. The [Cloudflare KV guide](https://layerscache.com/docs/setups/cloudflare-kv) covers setup, TTLs, and KV limits.

KV writes call `serializeCacheValue` from `lazy-layers-cache` or `lazy-layers-cache/cloudflare`. That facade applies the shared HC1 MessagePack policy with adaptive gzip: payloads at least 1 KiB are compressed only when gzip saves at least 15% of the packed bytes. Set `compression: 'none'` in a KV store to skip the trial. Compression saves stored bytes, while per-key KV read/write/list/delete charges remain unchanged. Local L1 hits can avoid some KV reads. See the guide for the full cost model and consistency limits.

Cloudflare [Event Subscriptions](https://github.com/Amon20044/LazyLayers/tree/main/examples/cloudflare-event-subscriptions) report build and KV namespace lifecycle events to their own platform-monitoring Queue consumer. They do not report individual cache key changes. Application invalidations use the separate [invalidation Queue consumer](https://github.com/Amon20044/LazyLayers/tree/main/examples/cloudflare-kv-invalidation).

## Without Redis

`lazy-layers-cache/coordination` gives several instances the shared state Redis usually provides, on what you may already run:

| You run on | Locks, counters, rate limits, shared keys | Shared L2 | Invalidation between instances |
| --- | --- | --- | --- |
| Cloudflare Workers | Durable Objects (SQLite) | Durable Object cache tier | Durable Object RPC (`BroadcastEventBus`) |
| Node.js with MongoDB | a MongoDB collection | — | change streams (`MongoChangeStreamEventBus`) |

```ts
import { durableObjectCoordination, consumeRateLimit } from 'lazy-layers-cache/coordination'

const coordination = durableObjectCoordination({ namespace: env.COORDINATOR, shards: 4 })
await coordination.set('lock:job', workerId, { ifAbsent: true, ttlMs: 30_000 }) // true for one caller
const limit = await consumeRateLimit(coordination, `rl:login:${ip}`, { limit: 5, windowMs: 60_000 })
```

Every operation is atomic. The entry point loads no Redis, NATS, RabbitMQ or native codec code and bundles for Workers. See [Without Redis](https://layerscache.com/docs/setups/coordination), the [coordination reference](https://layerscache.com/docs/reference/coordination), and the [Durable Object example](https://github.com/Amon20044/LazyLayers/tree/main/examples/cloudflare-durable-object-coordination), which `npm run cloudflare:coordination:verify` runs in the Workers runtime.

## Durable invalidation

Redis Pub/Sub drops an invalidation published while a server is disconnected. Until 9.0 a server emptied its memory after every reconnect to stay correct. `RedisStreamEventBus` appends invalidations to a bounded Redis Stream instead. Each server replays the ones it missed, then trusts its memory again without reloading anything:

```ts
import { createCache, RedisStreamEventBus } from 'lazy-layers-cache'

const cache = createCache({
  l2: redisStore,
  eventBus: new RedisStreamEventBus(redis, { maxLen: 100_000 }),
})
```

A server that was away longer than the stream keeps (`maxLen`) cannot know what it missed, so it empties its memory as before. `cache.sync()`, and the optional `sync: { onRecovery, intervalMs }` setting, compare memory with the shared layer and remove what differs, for a bus that cannot replay.

## Keeping keys fresh

`keepFresh(key, loader)` reloads a key in the background whenever something says it changed, while readers keep getting the current value. Signals come from a refresh source or from `cache.refresh(key)`, which you can call from a webhook, a queue or a database change stream. `redisExpirySource` turns Redis keyspace notifications into signals, so a hot key is reloaded the moment it expires in Redis:

```ts
import { createCache, redisExpirySource } from 'lazy-layers-cache'

const cache = createCache({
  l2: redisStore,
  refresh: { sources: redisExpirySource(redis, { store: redisStore }) },
})

cache.keepFresh('rates:usd', () => fetchRates('usd'))
```

Every server receives the signal, but the reload goes through the lease, so the origin is called once per fleet. Redis must have `notify-keyspace-events` set to include `Kx`; the source warns when it is not, and `configure: true` sets it where `CONFIG` is allowed.

## Adaptive TTL

`adaptiveTtl` sizes each key's TTL to how often its value changes. A value that keeps coming back the same earns a longer TTL; one that changes often gets a shorter one, within `[minMs, maxMs]`:

```ts
const cache = createCache({
  l2: redisStore,
  adaptiveTtl: { minMs: 5_000, maxMs: 3_600_000, fingerprint: (doc) => (doc as { version: number }).version },
})
```

Without `fingerprint`, a hash of the stored bytes decides whether the value changed. A TTL passed to a call is kept as given.

## Large values

Compressing a 1 MiB value takes close to a millisecond, and done inline every other request on the process waits for it. From 64 KiB, the cache compresses and decompresses shared-layer values on the libuv thread pool instead, so the event loop keeps serving. The bytes stored are the same either way. It is on by default; `offThread: { minBytes, maxInFlight }` tunes it and `offThread: false` turns it off. A memory hit on an encoded L1 still decodes on the calling thread, so keep large, frequently read values in `valueMode: 'reference'`.

## Custom adapters

Loggers, telemetry, event buses, eviction policies, stores and extensions are all yours to replace, and none of them can break a cache operation. A throw, a rejected promise or a hang is contained, reported once and, where it keeps happening, suspended:

| Adapter | Define it with | When it fails |
| --- | --- | --- |
| Logger (pino, bunyan, your own; one or several) | `defineLogger` | The line is dropped; the first failure is reported to the console |
| Telemetry (OpenTelemetry, StatsD, a spy) | `defineTelemetry` | Suspended for 30 s after 50 failures in a row; `flush` and `close` are bounded to 1 s |
| Event bus | `defineEventBus` | A failed publish is reported as an event and the write still succeeds |
| Eviction policy | `defineEvictionPolicy` | The store evicts in insertion order from then on, and reports `POLICY_FAILED` |
| Store (a layer) | `defineStore` | Skipped behind its deadline and breaker; bytes it never stored count as a miss |
| Extension | `defineExtension` | The layer runs without it, with a diagnostic |

Each `define*` checks the shape when it is called, so a typo fails at startup instead of in production.

## The methods you need

| Task | Method | Details |
| --- | --- | --- |
| Read a value, loading it on a miss | `getOrSet(key, loader)` | [Read API](https://layerscache.com/docs/reference/api#getorset) |
| Refresh after a committed database write | `invalidate(key)` | [Invalidation](https://layerscache.com/docs/concepts/invalidation) |
| Invalidate a key family | `invalidateByPattern('tenant:42:*')` | [Pattern API](https://layerscache.com/docs/reference/api#invalidatebypattern) |
| Warm a key before traffic needs it | `prewarm(key, loader)` | [Warm-up API](https://layerscache.com/docs/reference/api#prewarm) |
| Read or load many keys at once | `getMany(keys)`, `getOrSetMany(keys, loadMissing)` | One loader call for every miss |
| Group keys you can clear together | `namespace('tenant:42')` | `clear()` invalidates only that namespace |
| Read L1 without awaiting | `peekLocal(key)` | Synchronous; never touches L2 |
| Read the hit rate | `stats()`, `stats({ reset: true })` | [Observability](https://layerscache.com/docs/guides/observability#hit-rate-in-code-cachestats) |
| See every layer, its health and counters | `layers.describe()`, `layers.health()` | Plain JSON, for dashboards and agents |
| Check memory against the shared layer | `sync()` | Keeps identical entries, removes the rest |
| Reload a key when it expires or changes | `keepFresh(key, loader)`, `refresh(key)` | [Keeping keys fresh](https://layerscache.com/docs/concepts/freshness) |
| Release managed resources | `close()` | [Shutdown](https://layerscache.com/docs/reference/api#lifecycle-methods) |

Commit database writes before invalidating. Keep cache loaders read-only. A cache lease reduces duplicate loads but does not authorize a business operation or guarantee exactly-once execution.

## What happens on a read

1. `getOrSet` returns a cached value from L1 or shared Redis L2 when available.
2. On a miss, in-flight dedupe shares work within the process. Redis per-key leases coordinate loaders across instances.
3. A successful load fills the cache when its publication guard remains valid. Scoped event hints can warm peer L1 caches; shared-L2 peers verify current data before promotion.
4. Redis or bus failures degrade the cache path. Eligible stale data can cover a loader failure, but loader errors, overload, or lock deadlines can still reach the caller.

Built-in L1 keeps values in a typed-array slot table bounded by entry count and a shared memory budget. Eviction always removes the least valuable entries first and is pluggable: S3-FIFO by default, or LRU, LFU, SIEVE, FIFO or your own policy. Values are stored encoded (every read is a private copy) or, with `valueMode: 'reference'`, as the object itself (no decode on a hit). `setupCache` defaults to a 10 second L1 TTL and a 32 KiB peer-broadcast ceiling. Values above that ceiling skip peer priming. L1 admission can also decline a value under memory pressure.

```ts
const cache = await setupCache({
  namespace: 'users-api',
  redis: { required: true },
  levels: { L1: { valueMode: 'reference' } }, // eviction: S3-FIFO by default
  earlyRefresh: 0.8, // reload popular keys in the background before they expire
  staleWhileRevalidate: true,
  ttlJitter: 0.1,
})
```

S3-FIFO is the default because it was the best all-round policy on the [policy matrix](https://github.com/Amon20044/LazyLayers/blob/main/benchmarks/results/8.0.0-dev/policies.md): the lowest average miss ratio, up to 14.2 percentage points fewer misses than LRU on skewed traffic, and never more than 4.5 points behind LRU, even when the popular set is replaced abruptly. Use `policy: 'lru'` if your popular set is replaced wholesale and fits in the cache, and `policy: 'lfu'` for stable, skewed popularity such as catalogues and configuration.

Use [production setup](https://layerscache.com/docs/setups/production) for deployment decisions and [configuration](https://layerscache.com/docs/reference/configuration) for defaults and tuning. Redis Pub/Sub, RabbitMQ, NATS Core, and NATS JetStream have different [delivery guarantees](https://layerscache.com/docs/guides/event-buses).

## See it live

Turn on `observability` and every server serves a dashboard: hit rate per lookup, each request landing on the layer that answered it, answers per second by layer, loader latency, the memory budget, circuit breakers, a key explorer with decoded values and a live event feed. It binds to `127.0.0.1` behind a token by default; [Observability](https://layerscache.com/docs/guides/observability) shows how to mount it behind your own login or reach it on EC2 over an SSH tunnel.

```ts
const cache = createCache({ observability: { enabled: true, auth: { token: process.env.CACHE_DASH_TOKEN } } })

cache.stats() // { hits, misses, hitRate, hitsByLevel: { L1, L2 }, loads, coalesced, ... }
```

<p align="center"><img src="https://raw.githubusercontent.com/Amon20044/LazyLayers/main/documentation/public/images/dashboard/dashboard-features.webp" alt="Key explorer with value preview, live event feed, and the dashboard of a memory-only cache" width="100%" /></p>

## Upgrading

**From 9.0 to 9.1:** no code changes.

**From 8.x to 9.x:** most applications upgrade without code changes. The wire format is unchanged, so 8.x and 9.x servers can share one Redis and one event bus during a rolling deploy. Check these:

- Node.js 22 or later is required.
- With an event bus, `set()` now tells other servers to drop their copy of the key.
- A load that loses its lease returns its value instead of throwing `DistributedLockLostError`, and emits `load:fenced`.
- `'lfu'` is a built-in policy name, so rename a custom policy registered as `'lfu'`.
- `EventBusStatus` has a new `'gap'` status: add a case to exhaustive switches.
- `OriginLoadGate.stats()` has a new `tenants` field: update assertions that compare the whole object.
- `setupCache({ ttlMs })` now also sets the shared-layer TTL.

[MIGRATION.md](https://github.com/Amon20044/LazyLayers/blob/main/MIGRATION.md) has every change and what to do about it. Measured against 8.0.0 built from its release commit, in one process on one machine, 9.0 is no slower:

| | 8.0.0 | 9.0.0 |
| --- | ---: | ---: |
| `has()` on a memory hit | 86 ns | 63 ns |
| Read-through over skewed traffic (reference) | 416 ns | 421 ns |
| Read-through over skewed traffic (encoded) | 1,179 ns | 1,139 ns |
| Insert (S3-FIFO) | 291 ns | 290 ns |

A warm hit through `layers` costs the same as through `l1`/`l2` (380 ns against 373 ns): the extra layers are only touched on a memory miss.

## How it compares

[`benchmarks/competitors/`](https://github.com/Amon20044/LazyLayers/tree/main/benchmarks/competitors) runs nine other caches at pinned versions, each in a fresh process and configured as its documentation shows. These numbers were measured on 8.0, on an Apple M5 with Node 24.21. [BENCHMARKS.md](https://github.com/Amon20044/LazyLayers/blob/main/BENCHMARKS.md) has every table, a feature-by-feature comparison, and where another library is the better choice:

| Read-through cache | Warm hit | 10,000-caller herd | Skewed traffic |
| --- | ---: | ---: | ---: |
| **lazy-layers-cache 8.0** (reference, SIEVE) | **180 ns** | 30.2 ms | 2,011 ns · **75.4% hits** |
| lazy-layers-cache 8.0 (encoded) | 1,504 ns | 31.0 ms | 4,021 ns · 72.9% hits |
| layered-loader 17.0.0 | 220 ns | 25.6 ms | 435 ns · 72.9% hits |
| async-cache-dedupe 3.4.0 | 658 ns | **25.1 ms** | 911 ns · 72.9% hits |
| @epic-web/cachified 5.6.3 | 821 ns | 45.1 ms | 1,150 ns · 72.9% hits |
| bentocache 1.6.1 (serialize: false) | 1,120 ns | 89.8 ms | 1,936 ns · 72.9% hits |
| bentocache 1.6.1 (default) | 2,429 ns | 114 ms | 3,640 ns · 72.9% hits |
| cache-manager 7.2.9 | 9,337 ns | 35.6 ms | 10,635 ns · 72.9% hits |
| cacheable 2.5.0 | 9,470 ns | 99.9 ms | 11,003 ns · 72.9% hits |

Every library ran the loader once per key in the herd. Lazy Layers is fastest on a warm hit and misses least on skewed traffic; layered-loader and async-cache-dedupe are faster on a miss, where Lazy Layers spends time on its guards (in-flight dedupe across L2, mutation fencing, timeouts, fail-safe snapshots). The comparison covers in-process behaviour only; shared-tier and multi-instance behaviour are not measured there. If a number does not reproduce, open a [benchmark dispute](https://github.com/Amon20044/LazyLayers/issues/new?template=benchmark_dispute.yml).

**Coming from cacheable?** `set`, `get`, `getOrSet`, LRU limits, `getMany` / `setMany` / `deleteMany`, tags, namespaces, `stats` and a memory layer over a shared store all carry over. [Moving from cacheable](https://layerscache.com/docs/guides/from-cacheable) maps every option and method, and lists what lazy-layers-cache does not have (`wrap`, `take`, `getRaw`, Keyv adapters).

**Choosing between caches?** Each comparison gives the measured numbers and says plainly when the other option is the better pick:

- [Redis alternative](https://layerscache.com/docs/alternatives/redis-alternative): use your servers' own RAM as the cache, kept in sync over NATS.
- [Valkey, Memcached and Dragonfly](https://layerscache.com/docs/alternatives/cache-servers): whether you need a cache server at all.
- Library comparisons: [cacheable](https://layerscache.com/docs/alternatives/cacheable) · [cache-manager](https://layerscache.com/docs/alternatives/cache-manager) · [bentocache](https://layerscache.com/docs/alternatives/bentocache) · [Keyv](https://layerscache.com/docs/alternatives/keyv) · [lru-cache and node-cache](https://layerscache.com/docs/alternatives/lru-cache-and-node-cache).
- Run it yourself: [a self-hosted cache cluster](https://layerscache.com/docs/learn/self-hosted-cache-cluster) · [Kubernetes](https://layerscache.com/docs/setups/kubernetes).


## Find the next answer

| You want to… | Read |
| --- | --- |
| Add caching to an application | [Quickstart](https://layerscache.com/docs/quickstart) |
| Follow one key through the system | [Walkthrough](https://layerscache.com/docs/walkthrough) |
| Choose a deployment setup | [Production setup](https://layerscache.com/docs/setups/production) |
| Cache on your own servers (EC2, VMs) | [Your own servers](https://layerscache.com/docs/setups/self-hosted) |
| Handle timeouts and outages | [Failure handling](https://layerscache.com/docs/guides/failure-handling) |
| Inspect cache behavior | [Observability](https://layerscache.com/docs/guides/observability) |
| Look up a method or option | [API](https://layerscache.com/docs/reference/api) · [Configuration](https://layerscache.com/docs/reference/configuration) |
| Compare it with other caches | [Comparison](https://layerscache.com/docs/comparison) · [BENCHMARKS.md](https://github.com/Amon20044/LazyLayers/blob/main/BENCHMARKS.md) |
| Move from cacheable | [Moving from cacheable](https://layerscache.com/docs/guides/from-cacheable) |
| Find a short answer | [FAQ](https://layerscache.com/docs/faq) |
| Learn caching from the start | [Learn caching](https://layerscache.com/docs/learn) |

## Development

```bash
npm ci
npm run check     # format, lint, types
npm test          # build first with npm run build; live-service tests skip without services
npm run ci        # everything CI runs on a pull request
```

`npm run ci` formats-checks, lints, typechecks, builds the ESM and CommonJS packages, runs the test suite and verifies the published package. See [CONTRIBUTING.md](https://github.com/Amon20044/LazyLayers/blob/main/CONTRIBUTING.md) and [ARCHITECTURE.md](https://github.com/Amon20044/LazyLayers/blob/main/ARCHITECTURE.md). See the [benchmark guide](https://github.com/Amon20044/LazyLayers/tree/main/benchmarks) for reproducible performance and memory workloads, and the [examples](https://github.com/Amon20044/LazyLayers/tree/main/examples) for runnable integrations.

The [engineering audit](https://github.com/Amon20044/LazyLayers/blob/main/audit/README.md) has the Docker correctness, load and fault scripts, with their raw results.

## License

[MIT](https://github.com/Amon20044/LazyLayers/blob/main/LICENSE)
