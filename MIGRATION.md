# Migrating from 0.7 to 8.0

8.0 is a major release. Most applications upgrade by installing the optional packages they use
(step 1) and re-reading the dashboard section if they enable it. Everything else is additive or
changes behaviour only in edge cases, listed below with what to do.

The wire formats are unchanged: 0.7 and 8.0 instances can share one Redis and one event bus during a
rolling deploy. `test/mixed-version.test.js` checks reads, deletes, pattern invalidation, peer
priming and cross-process leases in both directions.

## 1. Install the integrations you use

The package now has one runtime dependency (`msgpackr`). Redis, RabbitMQ, NATS and the two native
codecs are optional peer dependencies, loaded only when a feature that needs them starts.

| You use | Install |
| --- | --- |
| Redis L2, Redis Pub/Sub, `setupCache({ redis })`, Redis transactions | `npm install ioredis` |
| `RabbitMQEventBus` | `npm install amqplib` |
| `NatsEventBus` | `npm install @nats-io/transport-node @nats-io/jetstream` |
| LZ4 or Snappy compression (default for 256 B to 4 KB values) | `npm install lz4-napi snappy` |

Imports do not change. A missing package raises `MissingPeerDependencyError`, whose message is the
install command.

**Compression.** If `lz4-napi` is not installed, values that would use LZ4 fall back to Snappy, then
Zstandard (Node 22.15+), then no compression. gzip is never chosen implicitly. During a rolling
upgrade, an 8.0 instance without `lz4-napi` reads LZ4 records written by 0.7 as misses and reloads
them. Install `lz4-napi` (and `snappy` if you configured it) to avoid that.

The native codecs load in the background. `setupCache` waits for them. If you construct caches
directly and need LZ4 from the first write, either `await nativeCodecsReady` once at startup or pass
the modules yourself:

```js
import * as lz4 from 'lz4-napi'
import { registerNativeCodecs } from 'lazy-layers-cache'

registerNativeCodecs({ lz4 })
```

**TypeScript.** The published declarations still reference the client libraries' types. With
`skipLibCheck: false` and a library not installed, add `skipLibCheck: true` or install the library.

## 2. Observability dashboard

| 0.7 | 8.0 | What to do |
| --- | --- | --- |
| Built-in credentials `lazydev` / `lazydev` | No built-in credentials. With nothing configured, a random token is generated and its URL printed once at startup. | Set `observability.auth.token` (or `LAZY_OBS_TOKEN`), or `auth.username` and `auth.password`. |
| `/observelazyily` alias route | Removed. | Use `/__lazylayers` or your configured `route`. |
| Basic auth with only a username or password | Rejected at startup. | Set both. |

Opening the dashboard with `?token=` sets an HttpOnly, SameSite=Strict cookie scoped to the
dashboard route, so the page keeps working after the token leaves the address bar.

## 3. Debug logging

Debug lines (one per cache hit, miss and load) used to be printed whenever `NODE_ENV` was not
`production`. They are now opt-in: `logging: { enabled: true }`, `logging: { env: 'development' }`,
or `LAZY_LAYERS_DEBUG=1`. Errors are still logged. To send a cache's logs somewhere else, pass a
pino-style logger: `createCache({ logger })`.

## 4. Fail-safe snapshots

With the built-in L1, fail-safe snapshots are now taken when a value leaves L1: when it expires or
is evicted. They are no longer refreshed on every hit. Snapshots share L1's stored bytes or object
instead of copying them.

| | 0.7 | 8.0 |
| --- | --- | --- |
| When a snapshot is made | Every write, promotion and L1 hit | When a value expires from L1 or is evicted by the entry limit (writes and promotions that L1 declined still snapshot immediately). Values removed to free memory are not kept. |
| Snapshot lifetime | `staleTtlMs` after the last read | `staleTtlMs` past the value's expiry, or after its eviction |
| After `delete` or invalidation | No snapshot | No snapshot |
| Memory | A second copy of every recently read value | Nothing while the value is in L1 |

A hot set larger than `failSafe.maxEntries` (1,000 by default) used to churn the snapshot map on
every hit. That cost is gone. Caches with `versioning.enabled` and caches with a custom L1 store keep
the 0.7 behaviour.

## 5. L1 engine

`lru-cache` is no longer used. The built-in L1 is a typed-array slot table with a pluggable eviction
policy. **The default policy is now S3-FIFO instead of LRU**, so which entries are evicted changes:
on the policy matrix it missed less than LRU on every skewed workload, by up to 14.2 points, and
never more than 4.5 points more. Set `levels: { L1: { policy: 'lru' } }` to keep 0.7's order.

- `levels.L1.policy`: `'s3fifo'` (default), `'lru'`, `'sieve'`, `'fifo'`, a name from
  `registerEvictionPolicy`, or a factory such as `sievePolicy({ maxVisits: 3 })`. See
  `benchmarks/results/8.0.0-dev/policies.md` for which to choose.
- Overwriting a key counts as a use of it, as in 0.7.
- Expired entries now release their bytes during later writes (a bounded sweep of 16 slots), not
  only when read.
- `MemoryStore.stats()` gains `policy` and `policyStats`.
- `MemoryStore.inspect()` lists keys in insertion order (0.7 listed most recently used first).

## 6. Behaviour changes in edge cases

- **Concurrent `getOrSet` on a cold key** now shares the L2 read as well as the load. The first
  caller becomes the key's leader before it awaits anything, so a stampede costs one shared-tier
  read instead of one per caller.
- **Follower accounting.** Callers that join an in-flight load are charged to the memory budget in
  blocks of 32 (160 bytes each), released when the load settles. `getCoordinationStats()` reports
  the same counts as before.
- **`KeyInspection.encoding`** can now be `'reference'`.
- **`CacheEvent` `stale:hit`** has a new reason, `'revalidate'`.
- **Dashboard `/api/config`** layer entries gain `description`.
- **`CACHE_FORMAT` and `CACHE_DEBUG_SERIALIZATION`** are read once at startup instead of on every
  write. Set them before the process starts, or choose a format per layer with
  `levels.L1.codec.format` / `levels.L2.codec.format`.
- **`serializeWithStats` and `serialize`** return the same bytes as before, with one fewer internal
  copy.
- **Memory pressure.** The target now drops to 90% (pressure) or 70% (critical) of what the caches
  hold, not of `maxMemory`, and eviction continues until it is met. Under pressure, writes are
  stored by evicting older entries; 0.7 refused them. Critical memory still refuses them.
  `MemoryBudgetSnapshot.target` values therefore differ from 0.7's.
- **`maxMemory` above 75% of effective memory** is lowered to 75%, with a warning. 0.7 accepted up
  to 100%. `MemoryBudget.requestedMaxMemory` keeps the configured value.
- **`maxProcessMemory` defaults to effective memory.** With nothing configured, the cache now
  shrinks when the process's RSS passes 90% of the container limit (or host memory), and writes
  check RSS as well as the V8 heap. `MemoryBudget.maxProcessMemory` reports the limit in use.
- **The cache's TTL reaches L2.** In 0.7, `new HybridCache({ ttlMs, l2: new RedisStore(redis) })`
  wrote Redis entries with the store's own TTL (one hour by default) unless each call passed one.
  The cache now passes the TTL it resolved with every L2 write, as documented. If you set `ttlMs`
  on the cache for L1 only and a longer one on the store, move the cache's to `levels.L1.ttlMs`,
  or set `levels.L2.ttlMs` on the cache.
- **Reference-mode sizes.** Reference-mode values are charged their heap size from a model of V8's
  object layout. Objects with many short fields and dictionary-mode objects are charged more than
  before, plain integer arrays and wide objects less, so the same `maxMemory` holds a different
  number of entries.
- **Custom stores implementing `publishAndRelease`** (new in 8.0) may return
  `'published-unwaited'` when they know nobody waited for the lease. Returning `'published'`
  remains correct.

## 7. New, opt-in

None of these change behaviour until you use them.

| Feature | How |
| --- | --- |
| LRU, SIEVE or your own eviction policy | `levels: { L1: { policy: 'lru' } }` |
| Reference value mode (no decode on L1 hits) | `levels: { L1: { valueMode: 'reference' } }`; values are charged their heap size from a model of V8's layout, or `sizeOf: 'encoded'` for the exact encoded size |
| Synchronous local read | `cache.peekLocal(key)` |
| Batch operations | `getMany`, `setMany`, `deleteMany`, `getOrSetMany(keys, loadMissing)` |
| Namespaces | `cache.namespace('tenant:42')` |
| Tag invalidation | `set(key, value, { tags: ['store:7'] })`, then `invalidateTags(['store:7'])`. During a rolling upgrade, 0.7 instances read tagged values as misses and store untagged copies; 8.0 instances reading with tags load those again with their tags, but a 0.7 instance's own L1 copy lives until its L1 TTL, so finish the upgrade before relying on it. `tagCheckMs` bounds how long instances without an event bus take to see an invalidation |
| Event-driven lock waits | Configure an event bus: waiters are woken when the load finishes, and poll every `distributedLock.reconcileMs` only as a fallback |
| Early refresh (reload before expiry) | `earlyRefresh: 0.8` |
| Stale-while-revalidate | `staleWhileRevalidate: true` |
| TTL jitter | `ttlJitter: 0.1` |
| Readable durations | `ttlMs: ms('2.5h')` |
| Per-cache logger | `logger: pino()` |
| New metrics | loader latency histogram, L1 and memory budget gauges, in-flight gauges |
