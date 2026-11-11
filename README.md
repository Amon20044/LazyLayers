# lazy-layers-cache

L1/L2 caching for Node.js services and Cloudflare Workers. Use Redis or Cloudflare KV as shared L2, with `getOrSet` and pattern invalidation in Hono or other frameworks. Or run several instances without Redis: locks, counters, rate limits and invalidation on Cloudflare Durable Objects or MongoDB.

[![npm version](https://img.shields.io/npm/v/lazy-layers-cache.svg)](https://www.npmjs.com/package/lazy-layers-cache)
[![CI](https://github.com/Amon20044/LazyLayers/actions/workflows/ci.yml/badge.svg)](https://github.com/Amon20044/LazyLayers/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/lazy-layers-cache.svg)](LICENSE)
[![types](https://img.shields.io/npm/types/lazy-layers-cache.svg)](https://www.npmjs.com/package/lazy-layers-cache)

**[Docs](https://lazy-layers-cache.vercel.app/docs)** · **[Memory and cost calculator](https://lazy-layers-cache.vercel.app/#calculator)** · **[LLM index](https://lazy-layers-cache.vercel.app/llms.txt)** · **[Full LLM context](https://lazy-layers-cache.vercel.app/llms-full.txt)**

## Get started

Requires Node.js 20 or 22+. Use Node.js 22+ for the NATS integration because its current transitive dependency declares that minimum. Redis is optional for a single process.

```bash
npm install lazy-layers-cache
```

Save this as `cache-demo.mjs` and run `node cache-demo.mjs`:

```js
import { setupCache } from 'lazy-layers-cache'

const cache = await setupCache({ namespace: 'demo', redis: false })
let loaderCalls = 0

try {
  const loadUser = async () => {
    loaderCalls++
    return { id: '42', name: 'Ada' }
  }

  await cache.getOrSet('user:42', loadUser)
  const user = await cache.getOrSet('user:42', loadUser)
  console.log(user.name, loaderCalls) // Ada 1
} finally {
  await cache.close()
}
```

For multiple instances, set `REDIS_URL` and use:

```js
const cache = await setupCache({
  namespace: 'users-api',
  redis: { required: true },
})
```

`setupCache` creates Redis L2 and Redis Pub/Sub, checks readiness, and manages shutdown. Each instance keeps its own L1. Use the same namespace and Redis service for instances that share cached data.

The [quickstart](https://lazy-layers-cache.vercel.app/docs/quickstart) takes you from this example to database reads, invalidation, and shutdown.

## Cloudflare KV

Use the [Workers Hono example](examples/cloudflare-kv-hono) with the Worker-safe `lazy-layers-cache/cloudflare` import and a KV binding. Use the [Node.js Hono example](examples/cloudflare-kv-node-hono) with `CloudflareKVRestNamespace` and `setupCache({ kv: { namespace } })`. Both support `getOrSet` and `invalidateByPattern` with the same key pattern syntax. An optional [Cloudflare Queue consumer](examples/cloudflare-kv-invalidation) retries application invalidations from either runtime. The [Cloudflare KV guide](https://lazy-layers-cache.vercel.app/docs/setups/cloudflare-kv) covers setup, TTLs, and KV limits.

KV writes call `serializeCacheValue` from `lazy-layers-cache` or `lazy-layers-cache/cloudflare`. That facade applies the shared HC1 MessagePack policy with adaptive gzip: payloads at least 1 KiB are compressed only when gzip saves at least 15% of the packed bytes. Set `compression: 'none'` in a KV store to skip the trial. Compression saves stored bytes, while per-key KV read/write/list/delete charges remain unchanged. Local L1 hits can avoid some KV reads. See the guide for the full cost model and consistency limits.

Cloudflare [Event Subscriptions](examples/cloudflare-event-subscriptions) report build and KV namespace lifecycle events to their own platform-monitoring Queue consumer. They do not report individual cache key changes. Application invalidations use the separate [invalidation Queue consumer](examples/cloudflare-kv-invalidation).

## Without Redis

`lazy-layers-cache/coordination` (new in 0.7) gives several instances the shared state Redis usually provides, on what you may already run:

| You run on | Locks, counters, rate limits, shared keys | Shared L2 | Invalidation between instances |
| --- | --- | --- | --- |
| Cloudflare Workers | Durable Objects (SQLite) | Durable Object cache tier | Durable Object RPC (`BroadcastEventBus`) |
| Node.js with MongoDB | a MongoDB collection | — | change streams (`MongoChangeStreamEventBus`) |

```js
import { durableObjectCoordination, consumeRateLimit } from 'lazy-layers-cache/coordination'

const coordination = durableObjectCoordination({ namespace: env.COORDINATOR, shards: 4 })
await coordination.set('lock:job', workerId, { ifAbsent: true, ttlMs: 30_000 }) // true for one caller
const limit = await consumeRateLimit(coordination, `rl:login:${ip}`, { limit: 5, windowMs: 60_000 })
```

Every operation is atomic. The entry point loads no Redis, NATS, RabbitMQ or native codec code and bundles for Workers. See [Without Redis](https://lazy-layers-cache.vercel.app/docs/setups/coordination), the [coordination reference](https://lazy-layers-cache.vercel.app/docs/reference/coordination), and the [Durable Object example](examples/cloudflare-durable-object-coordination), which `npm run cloudflare:coordination:verify` runs in the Workers runtime.

## The methods you need

| Task | Method | Details |
| --- | --- | --- |
| Read a value, loading it on a miss | `getOrSet(key, loader)` | [Read API](https://lazy-layers-cache.vercel.app/docs/reference/api#getorset) |
| Refresh after a committed database write | `invalidate(key)` | [Invalidation](https://lazy-layers-cache.vercel.app/docs/concepts/invalidation) |
| Invalidate a key family | `invalidateByPattern('tenant:42:*')` | [Pattern API](https://lazy-layers-cache.vercel.app/docs/reference/api#invalidatebypattern) |
| Warm a key before traffic needs it | `prewarm(key, loader)` | [Warm-up API](https://lazy-layers-cache.vercel.app/docs/reference/api#prewarm) |
| Release managed resources | `close()` | [Shutdown](https://lazy-layers-cache.vercel.app/docs/reference/api#lifecycle-methods) |

Commit database writes before invalidating. Keep cache loaders read-only. A cache lease reduces duplicate loads but does not authorize a business operation or guarantee exactly-once execution.

## What happens on a read

1. `getOrSet` returns a cached value from L1 or shared Redis L2 when available.
2. On a miss, in-flight dedupe shares work within the process. Redis per-key leases coordinate loaders across instances.
3. A successful load fills the cache when its publication guard remains valid. Scoped event hints can warm peer L1 caches; shared-L2 peers verify current data before promotion.
4. Redis or bus failures degrade the cache path. Eligible stale data can cover a loader failure, but loader errors, overload, or lock deadlines can still reach the caller.

Built-in L1 retains encoded values with LRU eviction, entry limits, and a shared memory budget. `setupCache` defaults to a 10 second L1 TTL and a 32 KiB peer-broadcast ceiling. Values above that ceiling skip peer priming. L1 admission can also decline a value under memory pressure.

Use [production setup](https://lazy-layers-cache.vercel.app/docs/setups/production) for deployment decisions and [configuration](https://lazy-layers-cache.vercel.app/docs/reference/configuration) for defaults and tuning. Redis Pub/Sub, RabbitMQ, NATS Core, and NATS JetStream have different [delivery guarantees](https://lazy-layers-cache.vercel.app/docs/guides/event-buses).

## Latest release: v0.7.0

This release adds the `lazy-layers-cache/coordination` entry point: shared keys with expiry, locks, atomic counters, fixed-window rate limits, a shared cache tier (`RemoteCacheStore`), and two event buses (`BroadcastEventBus` for Durable Object RPC, `MongoChangeStreamEventBus` for MongoDB), on Cloudflare Durable Objects, MongoDB or in process.

It is additive: no existing export, option, default or dependency changed, and every 0.6.3 test passes unchanged. The new code has its own tests, including real MongoDB (locks and counters under concurrency, replica-set change streams) and a run in the Workers runtime with Durable Object SQLite storage (rate limit, lock contention, lost-increment check, persistence across a restart).

Read the [changelog](CHANGELOG.md#070-2026-11-10). Install this release with `npm install lazy-layers-cache@0.7.0`.

## Previous release: v0.6.3

0.6.3 added bounded followers and internal decoding, scoped invalidation, safer Redis publication during outages, and fixes for binary ownership, TTL propagation and shutdown. Read its [changelog](CHANGELOG.md#063-2026-10-08), [before/after comparison](audit/10-before-after-comparison.md), [migration notes](audit/migration.md), and [production-readiness report](audit/12-production-readiness.md).

## Find the next answer

| You want to… | Read |
| --- | --- |
| Add caching to an application | [Quickstart](https://lazy-layers-cache.vercel.app/docs/quickstart) |
| Follow one key through the system | [Walkthrough](https://lazy-layers-cache.vercel.app/docs/walkthrough) |
| Choose a deployment setup | [Production setup](https://lazy-layers-cache.vercel.app/docs/setups/production) |
| Handle timeouts and outages | [Failure handling](https://lazy-layers-cache.vercel.app/docs/guides/failure-handling) |
| Inspect cache behavior | [Observability](https://lazy-layers-cache.vercel.app/docs/guides/observability) |
| Look up a method or option | [API](https://lazy-layers-cache.vercel.app/docs/reference/api) · [Configuration](https://lazy-layers-cache.vercel.app/docs/reference/configuration) |

## Development

```bash
npm ci
npm run ci
npm run docs:build
```

`npm run ci` builds and checks the ESM/CommonJS package and runs the test suite. See the [benchmark guide](https://github.com/Amon20044/LazyLayers/tree/main/benchmarks) for reproducible performance and memory workloads, and the [examples](https://github.com/Amon20044/LazyLayers/tree/main/examples) for runnable integrations.

The [cache engineering audit](audit/README.md) includes isolated Docker correctness/load/fault scripts, source-backed findings, raw before/after measurements, and explicit release gates. Review its [compatibility and rollout notes](audit/migration.md) before adopting the audited changes.

## License

[MIT](https://github.com/Amon20044/LazyLayers/blob/main/LICENSE)
