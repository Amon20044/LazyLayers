# Changelog

## Unreleased

## 9.2.1 (2026-12-19)

No wire-format changes.

### Fixed

- A cache with a shared layer (`l2`), and a layered cache (`layers`), no longer keep a 5-second
  repair `setInterval` running for their whole life. The timer is now set only while a failed
  change waits for its retry, and cleared once nothing is left to repair. A pending
  `setInterval` keeps a Cloudflare Durable Object from hibernating and from being evicted, and it
  is billed for that time: on a staging deployment, one object served 11 requests in an hour and
  was billed for all 3,600 seconds of it. Node processes are unaffected (the timer was `unref`ed).
- On Cloudflare Workers a `MemoryBudget` no longer samples memory on a 5-second timer by default,
  for the same reason. Pressure found while reserving memory still turns sampling on until memory
  is normal again, and an explicit `sampleIntervalMs` still samples. Node keeps the 5-second default.

## 9.2.0 (2026-12-10)

No wire-format changes: 9.x servers can share Redis and an event bus.

### Added

- `cache.stats()`: `hits`, `misses`, `hitRate`, `hitsByLevel`, `negativeHits`, `loads`,
  `loadErrors`, `loadTimeouts`, `coalesced`, `staleServed`, `originOffload`, `sets`, `deletes`
  and `since`. A lookup counts once: a memory miss answered by the shared layer is one L2 hit.
  `stats({ reset: true })` returns the window and starts a new one. It reads the observability
  counters, so it returns `undefined` while observability is off and such a cache does no counting.
- `observability.maxEvents: 0` counts without keeping any event: no copy per event, no dashboard
  notice and no generated token when the server is also off. In a benchmark of memory hits its
  extra cost (0 to 20 ns per hit) was within the run-to-run noise.
- `observability.maxBufferBytes` (`LAZY_OBS_MAX_BUFFER_BYTES`, default 1 MiB) caps the bytes the
  event buffer holds, whatever `maxEvents` is. Before, 1,000 events of up to 64 KiB each could
  hold 64 MiB.
- The dashboard is redesigned in the LazyLayers brand: a live layer stack where each request lands
  on the layer that answered it, answers per second by layer, loader latency percentiles, memory
  budget, circuit breakers and stale values served, a key explorer with a decoded value preview
  and a tree view, a live feed with filters, light and dark themes, and a phone layout. It shows
  only the layers the cache has, and names the host and process it runs in.
- `scripts/demo-dashboard.mjs` runs a cache under simulated traffic with the dashboard on.
- Docs: [Your own servers](https://layerscache.com/docs/setups/self-hosted) (EC2, VMs and bare
  metal, with or without Redis) and [Moving from cacheable](https://layerscache.com/docs/guides/from-cacheable).
- Docs: [Alternatives](https://layerscache.com/docs/alternatives) (Redis, cache servers, cacheable,
  cache-manager, bentocache, Keyv, lru-cache and node-cache), a
  [self-hosted cache cluster](https://layerscache.com/docs/learn/self-hosted-cache-cluster),
  [Kubernetes](https://layerscache.com/docs/setups/kubernetes), and lessons on the fastest Node.js
  cache, Redis costs, S3-FIFO and SIEVE, cache avalanche and penetration, Next.js, Fastify and Hono.

### Fixed

- The overview's `hitRatio` counted a lookup that missed memory and was answered by the shared
  layer as both a hit and a miss, so a cache answering every read from Redis showed 50%.
- The key explorer marked every uncompressed memory entry as truncated and never showed its value.
- `emit()` allocated two closures per handler for every event while anyone listened.
- The JSDoc example of `createCache` used `memory({ maxBytes })`, which is not an option;
  it is `maxMemory`.

## 9.1.0 (2026-12-05)

No API or wire-format changes: 9.0 and 9.1 servers can share Redis and an event bus.

### Fixed

- A caller awaiting a hung Redis call could see the process exit with the await still pending,
  because the only timer behind it was unref'd. On Node 22 the test runner cancelled 62 tests this
  way. The shared L2 deadline timer is ref'd again while a call runs and cleared as soon as none
  is; layer deadlines, queue waits, `settleWithin` (close and flush bounds) and `waitForReady` use
  ref'd timers that are cleared on settle.
- `RedisStreamEventBus.disconnect()` aborts a read or handler backoff in progress, so closing no
  longer waits up to 5 s for it, and a stopped bus never retries a handler.

### Documentation

- The docs moved to [layerscache.com/docs](https://layerscache.com/docs), and every sample is
  TypeScript.
- [Learn caching](https://layerscache.com/docs/learn): a course from what a cache is to
  distributed cache design, with lessons on cache-aside, invalidation, LRU and eviction policies,
  cache stampedes, Redis, deleting keys by pattern, PostgreSQL, how Discord, Meta, Uber and others
  cache, and a list of the papers and posts it cites.
- The `EventBus` reference documents `onStatus`, `replaysMissedEvents` and the `gap` status;
  `getOriginLoadStats()` and its `tenants` field are documented; the eviction page lists LFU and
  says the built-in policy names cannot be registered again.

## 9.0.0 (2026-12-04)

Multi-tier caching. A cache can now be built from any number of layers, each with its own eviction
policy, limits and failure handling. Invalidation can survive an outage through a Redis Stream
outbox, origin load is shared fairly across tenants, and every custom adapter fails open. The wire
format is unchanged, so 8.0 and 9.0 servers can share Redis and an event bus during a rolling
deploy. Read [MIGRATION.md](MIGRATION.md) before upgrading.

**Highlights**

- **Layers.** `createCache({ layers })` stacks any number of memory tiers, Redis, Cloudflare KV and
  stores you write, each with its own eviction policy, byte limit, TTL cap, deadline and breaker.
- **Batch scripts and your own Lua.** Redis calls made in the same tick run as one Lua script per
  64 keys (500 keys: 8 script calls), and `cache.runScript` runs Lua of your own on cache keys,
  fenced against loads in flight.
- **Outage recovery.** Invalidations the bus missed are resent, writes Redis missed are repaired,
  a Redis Streams outbox replays what peers missed, and a reconnected Redis is probed at once.
- **Freshness.** Event-driven refresh (keep-fresh keys reload once per expiry fleet-wide),
  adaptive TTL, and memory sync after a bus gap.
- **Speed.** Compression of large values off the main thread, L2 calls sharing one timeout timer,
  batched peer events for `setMany` and `deleteMany`, and LFU eviction.
- **Fleet tested.** Six servers in Docker under a Redis freeze, Sentinel and Cluster failovers and
  a crashed lease holder; results and known limits are in
  [BENCHMARKS.md](BENCHMARKS.md#a-fleet-of-servers-under-faults).

### Breaking

- Node.js 22 or later. Node 20 reached end of life in April 2026; CI runs on 22 and 24.
- `lfu` is a built-in eviction policy name, so `registerEvictionPolicy('lfu', ...)` now throws.
  Register a custom LFU under another name.
- `EventBusStatus` gains `'gap'`. A custom bus or status listener that switches over the statuses
  exhaustively needs a case for it.
- `OriginLoadGate.stats()` gains a `tenants` field. Code that compares the whole object with
  `deepEqual` needs updating.

### Changed

- `set()` publishes a `del` invalidation for the key, as `delete()` already did. Before, another
  server kept serving its in-process copy until that copy expired. With an event bus this is one
  extra publish per write; without one, nothing changes.
- A load whose lease another server took over while it ran now returns its value to its caller,
  stores nothing and emits `load:fenced`. Before, it threw `DistributedLockLostError`, which is
  still exported for calls that have no stale value to fall back on.
- `has()` answers from memory without a round trip when invalidation is trusted.
- `CloudflareWorkerMemoryStore` is bounded in bytes as well as entries: 32 MiB per isolate by
  default, and a value larger than an eighth of the limit is not stored. Pass
  `{ maxEntries, maxBytes }` to change it. The 8.x form, `new CloudflareWorkerMemoryStore(1000)`,
  still works.
- A logger method may return anything (`LogMethod` returns `unknown`); a returned promise that
  rejects is contained like a throw.
- An open circuit breaker probes again after `minCooldownMs` (1 s) and doubles the wait after each
  failed probe, up to `cooldownMs` (still 30 s), instead of always waiting `cooldownMs`. In the fleet
  harness a Sentinel or Cluster failover took Redis away for about four seconds, but the L2
  breaker then skipped Redis for the full 30 s, and every read in that time went to the origin: up
  to 337,000 origin loads in one 25-second run. Set `minCooldownMs` equal to `cooldownMs` for the
  old behaviour.
- A breaker no longer waits out its backoff once the dependency is reachable again: when the
  Redis client reconnects (`RedisStore.onReady`, from the ioredis `ready` event) the L2 breaker
  lets the next call through as a probe at once, and when the event bus reports `ready` or
  `subscribed` the cache resends what the bus missed. Layers get the same from their store.
- `setupCache` creates its Redis client with `connectTimeout: 2000`
  (`PRODUCTION_REDIS_CONNECT_TIMEOUT_MS`). After a failover the client's first reconnect usually
  goes to the server that just stopped, and the ioredis default of 10 s kept the whole fleet off
  Redis for that long, although Sentinel had promoted the replica within 3 s. Set it on clients
  you create yourself.
- A peer's `set` hint is primed from L2 in the background (see Fixed). A test that awaited the bus
  handler and then expected the value in memory has to wait for it.
- `setupCache({ ttlMs })` applies `ttlMs` to the shared layer, as the configuration reference
  describes, instead of always writing it with one hour. The memory TTL stays 10 seconds, or
  `ttlMs` when that is shorter, so memory never outlives the shared copy.

### Added

- **Scripts of your own.** `RedisStore`'s `scripts` option takes named Lua scripts, and
  `cache.runScript(name, keys, args)` runs one on the Redis keys of cache keys (their lease keys
  follow). A script declared `writes: true` is fenced against loads in flight, and the cache drops
  its keys from memory here and on peers afterwards. New types: `RedisScript`, `ScriptArgument`,
  `ScriptRunningStore`.

- **Layers.** `createCache({ layers: [...] })` with `memory()`, `redisLayer()`, `kvLayer()`,
  `storeLayer()` and `{ use: 'name' }` entries for JSON configuration. Layer 0 keeps the
  synchronous memory fast path. Further `memory()` entries are extra in-process tiers with their own
  size and policy. Reads go nearest first and promote hits (`promote`: `'always'`, `'never'`,
  `'adaptive'` or `{ minHits }`); writes and deletes go farthest first. Each layer has a deadline,
  a concurrency limit with a bounded queue, a circuit breaker, `admit` size bounds, `maxTtl`,
  `readOnly` and `write: 'background'`. A key whose write or delete failed is not read from that
  layer until a retry succeeds. `cache.layers.describe()` and `cache.layers.health()` report each
  layer. `l1`/`l2` work as before.
- `defineStore({ name, get, set, delete })` to write a layer over any byte store, with `mapError`
  to classify backend errors as `AdapterUnavailableError` or `AdapterRejectedError`.
  `storeConformance` in `lazy-layers-cache/testing` runs the built-in stores' checks against it.
- **Extensions.** Namespaced custom properties on any layer (`'acme.region': 'eu'`), typed by
  augmenting `LayerExtensions` and given behaviour with `defineExtension` (validate, required
  capabilities, wrap the store, default options). An unknown or invalid extension becomes a
  diagnostic and is skipped; `strict: true` turns error diagnostics into a `CacheConfigError`.
- **Diagnostics.** Each has a stable `code`, `severity`, `layer`, `path`, `message` and `hint`, is
  written to the logger, emitted as a `diagnostic` event and passed to `onDiagnostic`.
  Configuration errors are collected and thrown together as one `CacheConfigError`.
- **LFU eviction.** `policy: 'lfu'` or `lfuPolicy({ maxFrequency, agingPeriod })`. O(1) per
  operation, with aging so keys that were popular once do not stay forever.
- **Guarded custom policies.** A custom eviction policy is checked when the store is built and
  runs behind a guard: if a hook throws or picks a slot that is not resident, the store evicts in
  insertion order from then on and reports `POLICY_FAILED`. Built-in policies are not wrapped.
  `defineEvictionPolicy` checks a factory up front.
- **Redis Stream outbox.** `RedisStreamEventBus` appends each invalidation to a Stream trimmed to
  about `maxLen` entries (100,000). A cache that loses its connection keeps its memory, stops
  reading it, and on reconnect replays what it missed before trusting it again. A gap longer than
  the Stream's retention is reported as `gap`, and the cache empties its memory, or checks it with
  `sync`. A handler that keeps failing on one event is skipped after `maxHandlerAttempts` and
  reported the same way, so one bad event cannot stall the stream.
- **Sync.** `cache.sync()` compares each in-process entry with the shared layer, keeps identical
  ones and removes the rest; it never writes memory. `sync: { onRecovery: true }` runs it when a
  bus without replay reconnects, and `sync: { intervalMs }` runs it periodically in bounded,
  resumable batches. Both are off by default. Each run emits `sync:completed` with a `SyncReport`.
- **Fair loading.** `originLoad.tenant(key)` serves waiting loads round-robin across tenants, FIFO
  within one. `originLoad.perTenant: { maxConcurrent, maxQueued }` caps what one tenant may hold.
- **Logger adapters.** `logger` takes one logger or a list. Each may implement any of `debug`,
  `info`, `warn` and `error`, plus `name`, `minLevel`, `context` and `flush`; methods are called on
  the logger itself. `defineLogger` types one. A logger that throws, rejects or hangs never affects
  the cache; the first failure is reported once, and `flush` on close is bounded to one second.
- `defineEventBus` types a custom bus and its optional `replaysMissedEvents`.
- **Event-driven refresh.** `cache.keepFresh(key, loader)` registers a key to reload in the
  background when a refresh source names it or `cache.refresh(key)` is called; readers keep the
  current value meanwhile. Reloads go through deduplication, the origin gate and the lease, so a
  fleet calls the origin once per signal. `refresh: { sources, maxKeys }` configures it (10,000
  keys by default). `redisExpirySource(redis, { store })` reloads keys when they expire in Redis,
  from keyspace notifications, filtered by the store's prefix on the server. A source that fails to
  start or stop is reported and never affects the cache. `defineRefreshSource` types your own; a
  source that sets `reportsRemovals: true` (as `redisExpirySource` does) names keys that just left
  the shared layer, so a server whose signal arrives after another server's reload uses that
  reload instead of loading again. Namespaces have `keepFresh` and `refresh` too.
- **Adaptive TTL.** `adaptiveTtl: { minMs, maxMs, factor, maxKeys, fingerprint }` learns how often
  each key's value changes and sets its TTL to `factor` times that interval, clamped to the bounds.
  A value that stays the same earns a longer TTL. Applies to writes without their own TTL, with
  `ttlJitter` on top; history is bounded to `maxKeys`.
- `RedisStore.redisKeyPattern(pattern)` and `RedisStore.cacheKeyOf(redisKey)` map between cache
  keys and the Redis keys the store uses.
- `ReadyNotifyingStore`: a store with `onReady(listener)` tells the cache its client reconnected,
  so the breaker probes at once. `RedisStore` implements it, and `defineStore` accepts `onReady`.
- **Off-thread compression.** Large shared-layer values are compressed and decompressed on the
  libuv thread pool, so one big value no longer stalls every other request on the process. On by
  default from 64 KiB of packed MessagePack (`offThread: { minBytes, maxInFlight }`, or `false`).
  Packing stays on the calling thread; the stored bytes are identical to inline compression, so
  8.0 servers read them unchanged. At most `maxInFlight` jobs (twice `UV_THREADPOOL_SIZE`) are on
  the pool at once; past that, work runs inline. Decode limits apply on the pool as they do inline.
  `cache.offThreadStats()` reports what was offloaded.
- `fleet/`: a Docker Compose harness that runs several cache servers, each in its own container,
  against standalone Redis, Sentinel and Redis Cluster, and injects real faults (pause, stop,
  kill) while traffic runs. It measures throughput, latency, origin loads, event-loop delay and
  stale reads. See [BENCHMARKS.md](BENCHMARKS.md#a-fleet-of-servers-under-faults).

### Fixed

- An explicit `set` or `delete` could be dropped because a different key that shares its revision
  counter changed meanwhile. Keys share 4,096 counters, so with many keys and concurrent writes
  this happened often: a dropped delete left the old value in Redis, where every server kept
  reading it until the key was written again or expired, and a dropped `set` was lost silently. A
  delete that overlapped another delete of the same key also returned before Redis had removed
  the value. Sets and deletes now give way only to a later change of the same key, and a delete
  stands down only once a later `set` has sent its value. Found by the fleet harness: one server,
  32 concurrent callers, 1% writes over 1,000 keys gave 41 to 286 stale reads per run of 90,000 to
  170,000 checked reads, with off-thread compression on or off; none after the fix. Present since
  0.6.3.
- A delete or explicit `set` that failed against L2, or that an open breaker skipped, left the old
  value in Redis, and every server read it again once Redis was back, until it expired (an hour by
  default). Such keys are now remembered, as the 9.0 layers already did: they are not read from L2
  until a delete of them succeeds, which the next read of the key tries first, and which runs for
  every remembered key as soon as an L2 call succeeds again and every five seconds. A failed
  pattern delete blocks the keys it matches the same way. Past 10,000 keys or 64 patterns, L2 is
  not read until anything it holds has expired. The repair is per server, so other servers can
  read an old value in the moment between Redis returning and the failing server's repair.
- A busy fleet's invalidations could arrive seconds late. After each load a server broadcasts a
  `set` hint, and each peer read the key from L2 before applying the next event. On a bus that
  applies events in order, such as `RedisStreamEventBus`, deletes queued behind those reads:
  six servers at 50,000 reads/s fell 3.7 s behind at the median and 7.4 s at p99, and served
  stale values for up to 5.9 s. A hint now primes from L2 in the background, at most 32 at a
  time; past that it only drops the server's copy. A delete of the key still fences it. The same
  fleet now applies invalidations 8 ms after they are published at the median (185 ms at most),
  and a stale read lasts no longer than that.
- An invalidation the event bus did not take was lost: a publish that failed, or that an open
  bus breaker skipped, left other servers serving the old value from memory until it expired. The
  cache now remembers each one and resends it, as a delete of its keys, every 250 ms until the bus
  takes it, and at once when the bus reports it is back. Past 10,000 keys or 64 patterns it sends
  one delete of everything instead. In the fleet harness this took the worst stale read in a
  Sentinel failover from 14.7 s down to the failover itself (about 3 s), and the reads over 1 s
  stale in a Cluster failover from 63 to 27, at twice the throughput.
- After a failed delete was repaired in L2, other servers that had read the old value back in the
  meantime kept it. The repair now tells them to drop it.
- `keepFresh` with `redisExpirySource` reloaded an expired key about three times per fleet instead
  of once: a server whose notification arrived after another server's reload had finished took
  the free lease and loaded again. Such a server now uses the value already back in Redis.
- `RedisStreamEventBus` waited up to 5 s between read retries after losing its connection; it now
  retries as soon as the connection is ready again.
- `RedisStreamEventBus` failed its health check, and could miss its first reads, on a client
  created with `enableOfflineQueue: false` (as `setupCache` creates them): its reader connection
  was used before it was ready. It now waits for both connections.

- A layer wrapped by an extension that copied the store with object spread lost its wrapped
  methods on the signalled path.
- A bus whose `subscribe` threw no longer leaves an unhandled rejection.
- Loggers, telemetry adapters, event listeners and bus status listeners can no longer throw into a
  cache operation.

### Performance

- **Batch scripts.** With `RedisStore`, reads, writes and deletes issued in the same tick run as
  one Lua script per 64 keys or 1 MiB (`batchScripts`, on by default with the v2 layout on
  standalone Redis and Sentinel). A burst of 500 reads, writes or deletes makes 8 script calls
  instead of 500, and uses 1.2 to 2.6 times less Redis CPU. A pattern delete no longer waits for
  one round trip per key before sending the next: 500 keys took 36 ms and now take 1.9 ms
  ([BENCHMARKS.md](BENCHMARKS.md#batch-scripts)). Writes and deletes of one key keep their order,
  and batched writes fence loads in flight as single writes do. `batchScripts: false` restores
  one script per call.
- L2 calls share one timeout timer instead of a timer and a racing promise each. Writes to a
  MemoryStore L2 take about 14% less CPU than in 8.0.
- `setMany` and `deleteMany` tell peers in one event per 256 keys (keys sharing a generation share
  an event). `deleteMany` of 100 keys published 100 events before; it now publishes one.
- A loader result broadcast to peers is encoded once; before, it was encoded once to check
  `broadcastSetMaxBytes` and again by the bus.
- Debug logging costs nothing when it is off, and the codec policies of L1 and L2 are no longer
  compared with `JSON.stringify` on every write when neither sets one.

## 8.0.0 (2026-11-12)

A major release: a faster L1 engine with pluggable eviction, a light install, read-through features
for scale, and observability that is secure by default. Wire formats are unchanged, so 0.7 and 8.0
instances can share Redis and an event bus during a rolling deploy. Read [MIGRATION.md](MIGRATION.md)
before upgrading.

### Breaking

- Redis (`ioredis`), RabbitMQ (`amqplib`), NATS (`@nats-io/transport-node`, `@nats-io/jetstream`)
  and the native codecs (`lz4-napi`, `snappy`) are optional peer dependencies. Install the ones you
  use. The package has one runtime dependency, `msgpackr`. A missing package raises
  `MissingPeerDependencyError` with the install command.
- The observability dashboard has no built-in credentials. Without configured credentials it
  generates a token and prints its URL once. The `/observelazyily` alias route is removed. Basic
  auth needs both username and password.
- Debug logging is opt-in (`logging.enabled`, `logging.env`, or `LAZY_LAYERS_DEBUG`) instead of on
  whenever `NODE_ENV` is not `production`.
- With the built-in L1, fail-safe snapshots are taken when a value expires from L1 or is evicted by
  the entry limit, and last `staleTtlMs` past its expiry, instead of being refreshed on every hit.
  Values removed to free memory are not kept.

### Added

- **Eviction policies.** `levels.L1.policy` selects `'s3fifo'` (default; Yang et al., SOSP 2023),
  `'lru'`, `'sieve'` (Zhang et al., NSDI 2024), `'fifo'`, a factory such as
  `s3fifoPolicy({ promoteAfterHits: 2 })` or `sievePolicy({ maxVisits: 3 })`, or a name added with
  `registerEvictionPolicy`. Each built-in policy is tested against a reference model eviction for
  eviction. S3-FIFO is the default because it had the lowest average miss ratio on the policy matrix
  and stayed within 4.5 points of LRU in its worst case.
- **Reference value mode.** `levels.L1.valueMode: 'reference'` keeps the stored object and returns
  it without decoding. Values are charged their heap size, computed from V8's object layout and
  checked against measured heap use in the test suite (or their exact encoded size with
  `levels.L1.sizeOf: 'encoded'`, or a function) and deep-frozen outside production
  (`levels.L1.freezeValues`).
- `cache.peekLocal(key)`: a synchronous L1 read that never touches L2.
- `MemoryStore.setSync(key, value, options?)`, beside `getSync` and `hasSync`, for using the store
  directly as an in-process cache without a promise per write.
- Batch operations: `getMany`, `setMany`, `deleteMany`, and `getOrSetMany`, which loads every miss
  with one loader call, joins keys already in flight, and never overwrites a newer write.
- `cache.namespace(name)`: a prefixed view sharing layers, budget and connections, with its own
  `clear()`. Namespaces nest.
- **Tag invalidation.** `set`, `getOrSet`, `setMany` and `getOrSetMany` accept `{ tags }`, and
  `invalidateTags(tags)` invalidates every value carrying one of them, in every layer and on every
  instance, without scanning keys. Each tag has a random token, kept in L2 when there is one; an
  entry is valid while the tokens it was loaded under are current, so clocks do not matter and a
  load that started before the invalidation cannot bring its value back. Peers learn of it as a
  `del` of a reserved key, which earlier releases ignore. Tagged L2 records start with `HC1T`,
  which earlier releases read as a miss. Counted in `deletes_total{kind="tags"}` and reported as
  `delete-tags`. A `getOrSet` with tags serves only a value stored with all of them, so a copy
  stored without them (by a plain `set`, or by 0.7 during a rolling upgrade) is loaded again with
  its tags. Without an event bus, other instances see an invalidation within `tagCheckMs` (1 s by
  default, or the L1 TTL when shorter; `0` checks on every read); tokens in steady use are read
  again in the background, so reads do not wait. While L2 is down, the last known tokens are used,
  so tagged values are still served and cached. At most 50,000 tokens are remembered.
- `earlyRefresh`: after a share of a value's lifetime (the L2 TTL when there is an L2), the first
  `getOrSet` hit returns the cached value and reloads the key once in the background, through the
  usual deduplication, origin gate and lock. A failed reload is retried halfway to expiry. Counted in
  `early_refresh_total` and reported as `refresh:early`.
- `staleWhileRevalidate`: serve a fail-safe snapshot at once and refresh in the background.
- `ttlJitter`: spread expiry so keys written together do not expire together.
- `logger`: a pino-style logger per cache.
- `ms('2.5h')` for readable durations.
- `nativeCodecsReady` and `registerNativeCodecs()`.
- Metrics: loader duration histogram, stale values served by reason, L1 bytes, admissions and
  evictions by policy, memory budget and pressure state, loads and followers in flight, fail-safe
  and negative entries, invalidation trust, and `l1_info`. A new `/api/gauges` endpoint.
- `describe()` on stores (`StoreDescription`). The dashboard labels layers from it instead of
  assuming Redis and LRU, and shows an Engine panel.
- Benchmarks: `benchmarks/policies.mjs` (policy miss ratios next to the offline optimum),
  `benchmarks/policies-store.mjs` (the same traces through `MemoryStore`, admission on and off) and
  `benchmarks/competitors/` (pinned competitor versions, fresh process per measurement).
- **Event-driven lock waits.** With an event bus, a caller waiting for another instance's load is
  woken when that load finishes: by its `set` broadcast, or by a lease announcement (a `del` event
  with no keys and a `leases` field, which earlier releases accept and ignore). Polling only
  reconciles a lost notification, every `distributedLock.reconcileMs` (default four times
  `pollMs`). Announcements are sent only when someone waited: a reader that finds the lease held
  leaves a mark in Redis that `publishAndRelease` clears and reports (`LeaseReleaseResult`).
- `defaultTtlMs` on `RedisStore`, `CloudflareKVStore` and `RemoteCacheStore`: how long a write that
  brings no TTL lives there.
- Production guards: a `maxMemory` above 75% of effective memory is lowered to 75%, with a
  `LAZY_LAYERS_MAX_MEMORY` warning; writes check the V8 heap and RSS every 1,024 reservations or
  4 MiB, even with `autoEvict` disabled, and start sampling until memory is normal again; more than 1,000
  caches on one budget produce a `LAZY_LAYERS_MANY_CACHES` warning.
- Contributor tooling: Biome formatting and linting, `npm run check` and `npm run fix`, and
  `scripts/build-baseline.mjs` for paired comparisons against a released tag.

### Changed

- The L1 is a typed-array slot table instead of `lru-cache`: no object per entry, arrays that grow
  with use, and a bounded expiry sweep on writes.
- A warm L1 hit is synchronous: no mutation guard, no await, no buffer copy, and no event object
  unless someone listens. Bytes this package encoded, or has validated once, skip structural
  validation on later reads.
- `getOrSet` registers a key's in-flight leader before its first await, so a stampede shares the
  L2 read as well as the load. Followers share the leader's promise and are counted in bulk.
- A cached 1 ms monotonic clock replaces two clock reads per hit.
- MemoryBudget exposes `accountedBytes`, `targetBytes` and `pressureState` without building a
  snapshot.
- **Memory pressure frees memory.** The target drops to a share of what the caches hold (90% per
  sample under sustained pressure, 70% when critical) instead of a share of `maxMemory`, so a cache
  far below its cap still shrinks. Reclaiming continues until the target is met, in slices of 1,024
  evictions that yield to the event loop, instead of stopping after 32 evictions per sample.
  Fail-safe snapshots are evicted before live entries. Under pressure, new writes are stored by
  evicting older entries; only critical memory refuses them. Bookkeeping (loads in flight,
  invalidation state) is checked against `maxMemory`, not the lowered target, so pressure no
  longer fails reads with overload errors.
- The budget enters pressure when the V8 heap passes 85% of its limit (critical at 95%), and when
  RSS passes 90% of the new `levels.L1.maxProcessMemory`, which defaults to effective memory (the
  container limit, or host memory). So with nothing configured, a process nearing its container
  limit makes the cache give memory back, including memory outside the heap such as Buffers.
  Snapshots and Prometheus (`memory_pressure_cause`) report which signal is pressing.
- Reference-mode values are charged by a model of V8's object layout instead of a rough walk. On
  measured shapes it is within 3% of real heap use for values that own their contents (the old
  walk was off by 0.27× to 3×), and high, never low, where `JSON.parse` shares short strings
  between values (`test/size-estimate.test.js`).

### Fixed

- The cache's own TTL now reaches the L2 store. `new HybridCache({ ttlMs: 5_000, l2: redisStore })`
  wrote Redis entries with the store's default of one hour; the cache now passes the TTL it
  resolved (per call, then `levels.L2.ttlMs`, then `ttlMs`) with every write, as documented, and
  the store's own `ttlMs` applies only when the cache sets none. `earlyRefresh` is timed against the
  TTL the value was actually written with, including a store's own.

### Performance

Measured on an Apple M5, Node 24.21, against 0.7.0 rebuilt from its tag on the same machine in the
same session. Every number, with how it was measured, is in [BENCHMARKS.md](BENCHMARKS.md); raw
results are in `benchmarks/results/8.0.0-dev/`.

- Paired micro benchmark (`benchmarks/audit.mjs`, compared with `scripts/audit-compare.mjs`): warm
  L1 read −67%, warm read with fail-safe −75%, in-flight registration −15% to −60%, L2-to-L1
  promotion −14%, same-key herds −15% (10 callers) to −90% (100,000 callers). No scenario regressed.
  This resolves the warm-read and herd regressions the 0.6.3 audit flagged.
- Read-through warm hit (`getOrSet`, 10,000 keys): 6,490 ns to 1,610 ns encoded, 180 ns reference.
- 10,000 concurrent callers on one cold key, 20 ms loader: 72.9 ms to 30.8 ms, one loader call.
- In-memory `getOrSet` miss: about 10.0 µs in 0.7.0 to 5.0 µs encoded and 4.1 µs reference
  (sequential misses on distinct keys, same machine and session). A miss looks up L1 once, hashes
  its key once, skips L2 calls when there is no L2, and arms no timeout timer for a loader that
  settles within a few microtasks.
- A second optimization round, measured side by side against the previous commit
  ([BENCHMARKS.md](BENCHMARKS.md#the-optimization-round-of-2026-11-12)): read-through over Zipf
  traffic −55% per call and a miss into a full cache −58% (reference mode; −36% and −44% encoded),
  in-memory inserts −34% to −35%, memory per entry −21% (LRU) and −12% (S3-FIFO). Against 0.7.0 in
  the same harness: −69% per call over Zipf traffic, −59% per miss. Loader timeouts arm a timer only
  for loads still running when the event loop turns; a miss goes through three async functions
  instead of about fifteen; writes to the built-in L1 complete synchronously; work in flight notes a
  counter in a fixed hashed table instead of a map entry; S3-FIFO's ghost queue and the fail-safe
  store's eviction order are O(1) rings in typed arrays (the fail-safe store had been O(n) per
  eviction); the free-slot list lives in freed slots, and S3-FIFO's queues share their links.
- Encoded L1 records of up to 2 KiB are kept as one-byte strings instead of one Buffer each, and
  decoded through a shared scratch buffer: memory per small entry 276 → 76 bytes (LRU) and 298 → 98
  (S3-FIFO), inserts −37%, reads unchanged within noise. Such entries are charged 96 bytes of
  overhead instead of 160, so a given `maxMemory` holds more of them.
- Joining a load in flight costs 107 → 82 ns: its expiry check reads the coarse monotonic clock
  instead of `Date.now()`, and the admission sketch no longer rehashes a key missed repeatedly.
- A caller waiting for another instance's load is woken within one bus hop of it finishing,
  instead of at its next 50 ms poll, and each poll it still makes is one Redis round trip instead
  of two.
- Redis round trips per `getOrSet` miss: 7 to 2 with the distributed lock, 4 to 2 without it.
  The read takes the key's lease in the same script when the key is empty
  (`getEncodedOrAcquireLock`, v2 key layout), a load no longer rereads a key it has just read, and
  the value is published and the lease released in one script (`publishAndRelease`). Both are
  optional store capabilities (`LeaseReadStore`, `AtomicPublishStore`).
- Read-through over Zipf traffic at 10% capacity: 9,077 ns to 4,003 ns encoded, 2,011 ns
  reference with SIEVE, which also raises the hit ratio from 72.9% to 75.4%.
- Against nine other caches (`benchmarks/competitors/`, pinned versions): the fastest read-through
  hit of any library tested in reference mode, and the highest hit ratio on skewed traffic, 78.2%
  with S3-FIFO against 76.6% for the best other library. Inserts and the read-through miss path
  remain slower than the leanest libraries; see [BENCHMARKS.md](BENCHMARKS.md).

### Compatibility

- HC1 and invalidation event wire formats are unchanged.
- The full live-service suite (Docker Redis, RabbitMQ and NATS) passes, including the mixed-version
  test against 0.7.0.

## 0.7.0 (2026-11-10)

### Added

- `lazy-layers-cache/coordination` (ESM and CommonJS): Redis-free coordination for multi-instance apps.
  - One asynchronous `Coordination` API on every backend: `get`, `mget`, `set` (with `ttlMs` and `ifAbsent` for locks), `del`, `delIfEquals` (release only your own lock), `incr` (atomic counters with a fixed expiry window), `pttl`, `ping`, `cacheTier`.
  - Backends: `durableObjectCoordination` (Cloudflare Durable Objects, keys sharded by a stable hash, SQLite storage), `mongoCoordination` (one atomic command per operation on a shared collection), `localCoordination` (one process, tests).
  - `createCoordinationObject(ctx)`: the inside of a coordination Durable Object (SQLite storage, RPC allow-list, alarm cleanup of expired keys), without importing `cloudflare:workers`.
  - `consumeRateLimit`: fixed-window rate limiting on any backend.
  - `RemoteCacheStore`: a `CacheStore` L2 on the Durable Object cache tier, shared and strongly consistent.
  - `BroadcastEventBus` (any broadcast transport, such as Durable Object RPC) and `MongoChangeStreamEventBus` (MongoDB change streams). Both report status, so LazyLayers stops trusting L1 during a gap and reconciles it afterwards.
  - Building blocks: `createCoordinationCore`, `memoryCoordinationStorage`, `sqliteCoordinationStorage`.
- `examples/cloudflare-durable-object-coordination` and `npm run cloudflare:coordination:verify`, which runs it in the Workers runtime.
- Docs: [Without Redis](https://layerscache.com/docs/setups/coordination) and the [coordination reference](https://layerscache.com/docs/reference/coordination).

### Compatibility

- Additive only. Existing exports, options, defaults, wire formats and production dependencies are unchanged; the 481 existing tests pass unchanged.
- The new entry point loads no Redis, NATS, RabbitMQ or native codec code (tested), so it bundles for Cloudflare Workers.
- `mongodb` and `mongodb-memory-server` are new development dependencies (tests only). MongoDB support is duck-typed: pass your driver's collection.

## 0.6.3 (2026-10-08)

### Changed

- Built-in L1 uses dynamically growing, count-bounded LRU storage, per-key expiry checks, and incremental accounting. Closing the store drops its owned cache structures.
- Same-key followers join existing work before another cache read. In-flight maintenance and admission sampling use bounded work.
- Event handler and retry queues retain owned wire snapshots with incremental byte accounting. Telemetry snapshots and SSE clients have finite retention and backpressure limits.

### Added

- Cache-wide `inflight.maxWaiters` protection, defaulting to 10,000, with `InflightOverloadError` and reservations held until the accepted work actually settles.
- Bounded internal decoding through `decodeLimits`, including encoded/expanded size, nesting and collection checks, strict UTF-8 validation, and owned binary results.
- Scoped invalidation metadata and typed numeric-key propagation. Shared-L2 peer hints verify authoritative data before local promotion.
- Isolated Docker correctness, multi-process load and fault harnesses; memory snapshots, admission/codec experiments, raw results, and metrics configurations under `audit/`.
- PR and scheduled performance workflows with repeated comparisons, variance-aware regression gates, resource limits and cleanup.

### Fixed

- An unleased loader fallback can no longer overwrite protected Redis v2 state or publish an unsafe peer success event after coordination failure.
- Pattern invalidation fences matching lease-only keys. Redis v2 namespace filtering and escaped patterns preserve nested/foreign tenants and distinguish malformed Unicode keys.
- Per-key mutation guards protect fills and promotions without suppressing unrelated writes. Lower-generation deletes conservatively invalidate local state rather than resurrecting forgotten versions.
- Loader cancellation, queue admission rechecks, close guards, and remaining-TTL propagation prevent obsolete local publication and unintended TTL extension.
- Corrupt internal records are cache misses; legitimate null remains a hit. Redis snapshots check encoded size before transferring an oversized value.
- Decoded binary views no longer expose the retained cache bytes through ordinary reads or inspection.
- Event queue overflow, malformed delivery and transport gaps trigger conservative reconciliation; reconnect must restore subscription trust after cleanup.
- Worker local lifecycle guards prevent obsolete completion from restoring local state after invalidation or close.

### Validation and measured trade-offs

- The full isolated live-service suite passes 480 tests on Node 20, 22 and 24. The final 15-case fault matrix and 93 focused independent checks pass.
- Paired Apple M5 / Node 24 measurements show 97.56% lower heap-plus-external retention for 20 empty stores and 99.83% faster membership/expiry checks at 8,192 entries.
- Warm-read microbenchmarks take 30.46% longer, and the performance gate rejects warm-read and large accepted-herd regressions. Safety controls remain in place; this is not a universal speedup or production-readiness claim.
- See the [full comparison](audit/10-before-after-comparison.md), [reproduction guide](audit/README.md), and [readiness gates](audit/12-production-readiness.md) for workload definitions, raw evidence and limitations.

### Compatibility and rollout

- Public signatures, exports, HC1 tags and permissive one-argument public decoding remain compatible. New resource errors, terminal close behavior, stricter internal decoding, Redis ACL requirements and scoped-event migration are documented in [migration notes](audit/migration.md).
- Production dependencies are unchanged; the package and lockfile version advance to 0.6.3.
- Node 20 passes the tested runtime suite, but the current NATS transitive dependency declares Node 22 or newer; use Node 22+ for that integration.
- Redis failover/Cluster, durable source fencing and invalidation, legacy/custom non-atomic adapters, Worker aggregate resource budgets, tenant-wide origin fairness and long-duration RSS guarantees remain open gates. Redis owner tokens do not fence external database effects, and KV remains eventually consistent.

## 0.6.2

### Changed

- Centralized portable cache value encoding behind `serializeCacheValue` and `deserializeCacheValue`, sharing HC1 tags, null handling, gzip thresholds, and Worker-safe decoding between Node.js and Workers.
- Cloudflare KV adapters now call the shared serializer facade instead of maintaining their own encoding implementations.

## 0.6.1

### Added

- Added Cloudflare KV as an L2 choice in `setupCache`, with a Workers KV binding adapter and a Node.js REST namespace client.
- Added a Worker-safe `lazy-layers-cache/cloudflare` entrypoint with HC1 MessagePack L2, optional isolate L1, `getOrSet`, and pattern invalidation.
- Added a separate `lazy-layers-cache/cloudflare-events` entrypoint and Queue consumer example for Workers Builds and KV namespace lifecycle events.
- Added application invalidation publication from both Worker bindings and Node.js REST, with a separate Queue consumer that retries KV deletions.
- Added Hono examples for both Cloudflare Workers and Node.js, plus a Cloudflare KV guide in the Fumadocs site.
- Added Worker/Node interoperable HC1 MessagePack and adaptive gzip for KV values, using the existing serializer's 1 KiB gzip floor and 15% minimum saving. The Worker decoder is bounded and compression can be disabled. Compression changes stored bytes, not KV operation counts.

### Changed

- Removed the duplicate Mintlify documentation tree and configuration. `documentation/content/docs` is the only documentation source.

### Compatibility

- Redis remains available. An explicit KV selection replaces Redis L2 and does not implicitly connect to `REDIS_URL`. An explicit Redis configuration may still provide the Redis event bus.
- Cloudflare KV is eventually consistent and has no atomic lease or key-level Event Subscription. The transaction API remains Redis-only.

## 0.5.3

### Added

- Added the opt-in `lazy-layers-cache/transactions` subpath with a primary-only
  Redis operation store, bounded dispatch gate, canonical payment fingerprints,
  explicit coordination outcomes, and a versioned cached-Lua state machine.
- Added a ticketing example and recovery tests covering independent seat
  resource locking, provider idempotency, crash recovery, and duplicate retries.
- Added bounded, read-only Redis capability discovery with supported,
  unavailable, and unknown states plus reconnect invalidation.
- Added `bench:representations` to compare HC1, V8 JSON, HASH-shaped payloads,
  and optional live Redis memory usage without changing server configuration.
- Added `bench:transactions` for coordination latency, throughput, event-loop,
  and memory observations against a local adapter or an explicitly supplied
  Redis primary.

### Changed

- Redis cache lease release, renewal, publication, and coherent snapshots use
  registered scripts when the client supports them, with `NOSCRIPT` recovery
  and no replay of ambiguous transport failures.
- Redis L2 now prefers native TTL and operator-managed eviction. The sorted-set
  namespace catalogue is opt-in with `useIndex: true`, or selected when
  `levels.L2.maxEntries` is explicitly configured. Its entry limit is a
  bounded, best-effort namespace cache policy under concurrent writers, not a
  transaction quota.
- L1 and L2 write codecs can be selected independently with `levels.L1.codec`
  and `levels.L2.codec`. Existing tagged HC1 values remain readable and no
  native HASH/JSON representation is enabled by default.
- Cache publication rejects a stale lease without promoting the value to L1,
  stale state, or a peer success event. Redis failures remain ordinary cache
  fail-open outcomes.

### Compatibility and safety

- Transaction coordination never consults or populates L1, uses cache events,
  or falls back to `getOrSet`. All instances handling one operation must share
  one authoritative Redis primary/shard and durable database.
- A Redis lease, Lua script, or provider idempotency key cannot provide
  exactly-once effects across Redis, a database, and an external payment
  provider. Unknown outcomes require durable/provider reconciliation.
- Existing deployments that depend on the namespace index can retain
  `useIndex: true` during migration. The library never changes Redis `CONFIG`
  or the server-wide eviction policy.

## 0.5.2

### Added

- L1 now retains serializer wire values, applies byte-aware admission, and
  participates in a shared, pressure-aware process memory budget.
- Added bounded origin-loader and L2-operation queues to keep dependency
  outages from creating unbounded local work.
- Added release regressions plus reproducible memory, herd, and synthetic
  pressure benchmarks that run in CI.
- Managed Redis setup now validates the Redis 6+ core baseline through
  `INFO server` and returns classified version, ACL, command, or transport
  failures without copying raw server responses into errors.

### Changed

- Redis L2 promotions reuse the encoded payload and preserve the remaining
  Redis TTL when populating L1.
- L2 and peer values bypass L1 promotion while the local budget is pressured
  or full, emitting `promotion:bypassed` without blocking a successful L2 read.
- Redis Pub/Sub reconnects explicitly resubscribe and discard queued
  pre-disconnect deliveries before L1 trust is restored.
- Managed ioredis clients enable auto-pipelining, readiness checks, finite
  command timeouts and retries, and disable offline command queues and
  uncertain command replay. Injected clients remain caller-owned and unchanged.
- Built-in L1 reads now return a decoded copy rather than preserving object
  identity. Custom `CacheStore` implementations keep their value-based contract.

### Fixed

- Local and remote invalidations fence in-flight loads and L2 promotions so an
  older result cannot repopulate an invalidated key.
- Redis pipeline command errors now fail the surrounding cache operation.
- Retry queues preserve immutable event snapshots and never evict an event
  while it is being published.
- Expired L1 entries and stale fallbacks release their accounted memory.
- Fail-safe snapshots retain only immutable encoded bytes and participate in
  the same pressure-aware budget as fresh built-in L1 entries.
- NATS consumer and subscription teardown is deadline-bounded so a stuck
  JetStream close cannot hold process shutdown indefinitely.

### Compatibility

- Redis Search, vector indexes, embeddings, semantic caching, payload indexing,
  and AI connection setup are not part of the v0.5.2 core path.
- Redis `CLIENT TRACKING`, Redis Cluster certification, native Redis value
  layouts, and alternative L1 replacement algorithms remain later roadmap work.
- Set `levels.L1.autoEvict.enabled: false` to disable adaptive pressure sampling,
  or `levels.L1.admission.enabled: false` to disable admission competition. The
  configured byte ceiling remains enforced.

### Changed

- `getOrSet` coordinates both cold and expired keys automatically with Redis L2.
  RedisStore renews active leases with a token-checked Lua operation. Waiters retry
  released locks and recheck the cache after acquisition before loading.
- **Contention timeout behavior changed:** the default wait budget is now derived
  from `max(lock ttlMs, loader hardMs) + pollMs` (10,050 ms with defaults).
  At the deadline, eligible stale data is returned or `DistributedLockTimeoutError`
  is thrown. Set `distributedLock.onTimeout: 'load'` to restore the prior unlocked
  fallback. Explicit wait budgets are still honored.
- Detected lease loss aborts the loader signal and discards late loader results.
  `DistributedLockLostError` is exported for calls without eligible stale data.
  Custom locking stores may implement optional `renewLock` to extend their leases.
- Added `lock:timeout` events and the `lock-timeout` stale fallback reason.
- In-flight lifetime now adapts to the wait and loader budgets instead of expiring
  at five seconds during a healthy slow load. Explicit lifetimes remain supported.
- Finishing an older in-flight operation no longer removes a replacement entry.


## 0.5.0

### Breaking

- **NATS client migrated to the modular `nats.js` v3 packages.** The `nats` package
  is deprecated upstream ("Package moved. Use `@nats-io/transport-node`") and has
  been replaced by `@nats-io/transport-node` (connection) and `@nats-io/jetstream`
  (JetStream mode). If you inject your own connection via `NatsEventBus`'s
  `connection` option, build it with `connect()` from `@nats-io/transport-node`
  instead of from `nats` — a v2 `NatsConnection` is no longer accepted.
- `NatsEventBusOptions.connectionOptions` is now typed as `NodeConnectionOptions`
  (from `@nats-io/transport-node`) rather than `ConnectionOptions`. The option
  names are unchanged; only the TLS field is narrowed to the Node transport shape.
- **Minimum Node.js is now 20** (`engines: "20 || >=22"`), following `ioredis@6`
  and `lru-cache@11`.

The `NatsEventBus` public API — `mode`, `subject`, `jetstream.*`, `retryQueue`,
`connect` / `publish` / `subscribe` / `healthCheck` / `disconnect` — is unchanged.

### Dependency updates

- `nats@2` → `@nats-io/transport-node@3` + `@nats-io/jetstream@3`
- `amqplib@1` → `@2`. Note the upstream breaking change: `heartbeat: 0` now
  *disables* heartbeats instead of deferring to the server's suggested value.
  amqplib now bundles its own TypeScript types, so the `@types/amqplib`
  devDependency was dropped.
- `ioredis@5` → `@6`. ioredis 6 defaults to **RESP3** (`protocol: 3`). Reply
  shapes are unchanged by default because `replyMapping` defaults to `"legacy"`,
  but RESP3 requires Redis 6.0+ — pass `protocol: 2` to your own client if you
  talk to an older server. `lazy-layers-cache` never constructs a Redis client
  itself, so this only affects the instance you pass in.
- `msgpackr@1` → `@2`, `lru-cache@11.3` → `@11.5`
- Dev: `typescript@5` → `@7`, `@types/node@25` → `@26`

### Fixes

- `RedisStore.trimIndex` now passes the `zrange` stop index as a string, matching
  ioredis 6's narrowed typings.
- The CommonJS build uses `moduleResolution: "Bundler"`. The previous `"Node"`
  (node10) setting could not read the `exports` maps the `@nats-io` packages ship,
  and node10 resolution was removed outright in TypeScript 7.
- `redisEventBus` imported `ioredis`'s default export without using it, pulling
  the client into the runtime graph for a type-only need. It is now `import type`.

## 0.4.0

### Observability dashboard (opt-in, zero new dependencies)

- New `observability` option. Set `observability: true` to serve a live dashboard
  at `/observelazyily` (standalone `node:http` server on `127.0.0.1:7077` by
  default), or pass an options object. Disabled by default — zero hot-path cost
  when off.
- Five navigations: **Overview** (live metrics), **L1/LRU**, **L2/Redis**
  (Redis-Insight-style nested key tree), **Event Stream** (live SSE feed), and
  **Config**.
- **Per-key serialized-vs-in-memory size comparison** with compression ratio and
  wire encoding, for both L1 and L2.
- Live event feed is an in-memory, bounded ring buffer streamed over SSE — it is
  **never persisted** to Redis or disk.
- HTTP Basic auth with default credentials `lazydev` / `lazydev`. A one-time
  "dev/staging only" notice is logged on enable (`quiet: true` to silence).
- Mountable handler via `cache.getObservabilityHandler()` for existing
  Express/Fastify/raw-http servers (use `server: false`).
- Full environment-variable configuration (`LAZY_OBS_*`), precedence
  `option > env > default`.

### Prometheus

- Built-in Prometheus exposition endpoint at `{route}/metrics` (enable with
  `observability.prometheus`). Metrics are labeled by `level`/`kind`/`result`
  only — never by cache key — keeping series cardinality bounded. `public: true`
  allows unauthenticated scrapes.

### Telemetry

- Raw event stream published to a `node:diagnostics_channel` named
  `lazycache:cache:event` for OpenTelemetry/APM, guarded by `hasSubscribers` so it
  is a single boolean check on the hot path when nothing is attached. New
  `subscribeTelemetry` / `publishTelemetry` / `TELEMETRY_CHANNEL_NAME` exports.

### Store introspection

- New `InspectableStore` interface and `inspect()` on `MemoryStore` (via `peek()`
  — never disturbs LRU order) and `RedisStore` (cursor-paginated `SCAN`).
- New serializer helpers: `inspectBuffer`, `estimateValueBytes`, `sizeSavings`.
- New `./observability` package export subpath.

## 0.3.0

- New `set` invalidation event type. When a `getOrSet` loader returns a value, the cache broadcasts the value over the event bus so every connected peer populates its L1 — peers no longer need to repeat the loader call.
- New `HybridCacheOptions.broadcastSet` (default `true` when an `eventBus` is configured). Set `false` to keep the older delete-only fanout semantics.
- New observability events: `set:broadcast` and `set:received`.
- Direct `cache.set()` calls still do not broadcast — only `getOrSet` loader successes do.
- Public type export: `SetEvent`.

## 0.1.6

- Relaxed lru-cache dependency to avoid ETARGET install failures on deploy environments.
- No runtime API changes.
