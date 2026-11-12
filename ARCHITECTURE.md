# Architecture

A map of the code for contributors: where things live, how a request flows, and the rules every
change must keep.

## Module map

```
src/
  index.ts              public root entry (re-exports; loads no optional peer)
  setup.ts              setupCache: managed Redis client, bus, startup checks
  types/                public types: CacheStore and its optional capabilities, options, events
  cache/
    hybridCache.ts      the orchestrator: read path, load path, writes, invalidation, fail-safe
    namespace.ts        prefixed views over a cache
    memoryStore.ts      the built-in L1 (slot table + eviction policy + byte budget)
    memoryBudget.ts     process-wide byte ledger and memory-pressure states
    memorySignals.ts    container and system memory readings
    redisStore.ts       Redis L2 (key layouts, leases, ownership-checked publication)
    cloudflareKvStore.ts, cloudflareKvRest.ts   Cloudflare KV L2
    originLoadGate.ts   process-wide limit on concurrent origin loads
    l2OperationGate.ts  bounded queue for shared-tier operations
    circuitBreaker.ts, distributedLock.ts, pattern.ts, defaults.ts, events.ts
  memory/
    slotTable.ts        entries addressed by integer slots, numbers in typed arrays
    linkedSlots.ts      a doubly linked list of slots in two typed arrays
    policies/           EvictionPolicy contract, LRU, SIEVE, FIFO, name registry
    frequencySketch.ts  decayed access counts for admission
    coarseClock.ts      cached 1 ms monotonic clock for hot paths
    deepFreeze.ts       freezes reference-mode values outside production
  event-bus/            Redis Pub/Sub, RabbitMQ, NATS buses; wire codec; retry and handler queues
  utils/
    serializer.ts       HC1 wire format, bounded decoding, trusted fast decoding
    codecs.ts           compression codecs and size tiers; optional native codecs
    optionalPeer.ts     loading optional peer dependencies with a clear error
    logger.ts, debugLog.ts, duration.ts
  observability/        event collector, histogram, Prometheus text, dashboard, HTTP handler
  cloudflare/, cloudflare-events/   Worker-safe entry points
  coordination/         Redis-free locks, counters, rate limits (Durable Objects, MongoDB)
  transactions/         Redis operation coordination
```

Dependency direction: `types` ← `memory` ← `cache` ← `observability`, `setup`. Adapters (stores,
buses, codecs) depend on `types`, never on `hybridCache.ts`. Nothing in `src/` imports an optional
peer at module load; it is loaded with `importPeer()` when the feature starts.

## The read path

`get(key)`:

1. Closed or saturated version tracking: return early.
2. **Synchronous L1 hit** (built-in, unmodified `MemoryStore`, invalidation trusted, no remembered
   miss): `getSync` returns the value. Trusted bytes decode without a validation pass; reference
   mode returns the object. No await, no mutation guard, no event unless someone listens.
3. Otherwise take a mutation guard and read asynchronously: L1 (if not already checked), then L2.
   An L2 hit is promoted to L1 with the remaining TTL, only if the guard is still current.

## The load path

`getOrSet(key, loader)`:

1. An in-flight entry exists: join it (followers share the leader's promise), or serve a stale
   snapshot first if stale-while-revalidate is on.
2. Synchronous L1 hit: return it.
3. Otherwise register as this key's **leader before the first await**. Callers that arrive now join
   the leader, so a stampede shares the L2 read and the load.
4. The leader reads the layers, checks the negative cache and stale-while-revalidate, then loads:
   distributed lease (Redis), origin gate, soft and hard timeouts, fail-safe on errors.
5. The result is written through the same guarded path as `set()`, so it never overwrites a newer
   write or delete.

## Extension points

| To add | Implement | Register or select |
| --- | --- | --- |
| A shared store | `CacheStore`; optionally `EncodedCacheStore`, `InspectableStore`, `DescribableStore`, `AtomicPublishStore` | pass as `l2` |
| An event bus | `EventBus`, including `onStatus` | pass as `eventBus` |
| An eviction policy | `EvictionPolicy` | `levels.L1.policy` (factory) or `registerEvictionPolicy(name, factory)` |
| Native codecs | `NativeCodec` (`compressSync`, `uncompressSync`) | `registerNativeCodecs()` |
| Logging | `CacheLogger` (pino-style) | `logger` |
| Telemetry | subscribe to `TELEMETRY_CHANNEL_NAME` or `cache.on()` | — |

## Invariants

Every change must keep these. Most have tests named after them.

1. Accounted bytes never exceed the budget target after an operation returns.
2. Every auxiliary structure (in-flight entries, followers, fail-safe snapshots, negative cache,
   generations, event dedupe) has a count limit and a byte limit.
3. A fill never overwrites a write or delete that happened while it loaded.
4. While invalidation is not trusted (bus gap), L1 is not read.
5. A corrupt or oversized record is a miss, never an exception to the caller.
6. A rejected replacement never leaves the previous value readable.
7. In `encoded` mode, a returned value cannot be used to change stored bytes.
8. `close()` releases every timer, reservation and connection the cache created.
9. A failing shared tier or bus degrades to a slower correct answer or a typed error, never to
   serving data known to be invalidated.
10. One loader call per key per process under concurrent `getOrSet`, and one per fleet while the
    distributed lease is healthy.
11. A 0.7 and an 8.0 instance interoperate on the HC1 and event wire formats.

## Where to measure

| Question | Tool |
| --- | --- |
| Did a change slow anything down? | `benchmarks/audit.mjs` against a baseline from `scripts/build-baseline.mjs`, compared with `scripts/audit-compare.mjs` |
| Which eviction policy misses least? | `benchmarks/policies.mjs` |
| How does it compare with other libraries? | `benchmarks/competitors/run.mjs` |
| Is a stampede coalesced? | `benchmarks/herd.mjs` |
| Correctness under faults | `npm run test:audit`, `npm run test:audit:chaos` |
