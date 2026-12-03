# Benchmarks

Every result, the comparison with other caches and the feature table are collected in
[BENCHMARKS.md](../BENCHMARKS.md). Add new results there; this file describes how to run each
benchmark.

## Comparing two builds

```bash
npm run build
node scripts/build-baseline.mjs 0.7.0   # or keep any other build to compare against
node --expose-gc benchmarks/ab/read-through.mjs before=$PWD/.baseline/0.7.0/dist/index.js after=$PWD/dist/index.js
node --expose-gc benchmarks/ab/insert.mjs before=... after=... [policy:lru] [mode:encoded]
node --expose-gc benchmarks/ab/memory.mjs $PWD/dist/index.js s3fifo
```

The builds run side by side in one process, interleaved, so machine load affects both alike:
compare them with each other, not with numbers from another session. `MODE=encoded` switches the
read-through comparison to encoded L1s.

## Waiting for another server's load

```bash
npm run build
node benchmarks/lease-wait.mjs [--rounds=200]
```

Two caches share an in-memory Redis double. One loads a key; the other waits for it. Reports the
delay from the load finishing to the waiter having the value, when it polls and when an event bus
wakes it.

For the cache-system correctness, memory, load and fault audit, use the [audit reproduction guide](../audit/README.md) and [paired results](../audit/10-before-after-comparison.md). It includes regressions and unmeasured limits alongside improvements.

These are the reproducible numbers published on <https://lazy-layers-cache.vercel.app>.

They compare `lazy-layers-cache`'s serializer (MessagePack + size-tiered LZ4/Zstd compression) against:

1. **Raw JSON.stringify(value)**: Pure serialization baseline.
2. **BentoCache default Redis payload**: BentoCache 1.6.1's default L2 storage format (`JSON.stringify`), which wraps each value in a `CacheEntry` envelope (`{ value, createdAt, logicalExpiration }`) as written to Redis.

> **Note on metadata envelopes**: BentoCache's measurement includes its `CacheEntry` envelope because that metadata is part of what it writes to Redis. LazyLayers manages cache metadata and generation counters differently and does not include an equivalent envelope in the serialized payload.

## Eviction policies

```bash
npm run build
node --expose-gc benchmarks/policies.mjs [--quick] [--output=path.json]
```

Replays nine synthetic workloads (Zipf at four skews, uniform, one-time keys, scans, a loop, a shifting hot set) at five cache sizes through LRU, SIEVE, SIEVE with three visits, S3-FIFO (promoting after one hit and after two), and FIFO, next to Bélády's offline optimum, and measures CPU per request for the policy alone and through `MemoryStore`. Results and the default-policy decision: [`results/8.0.0-dev/policies.md`](results/8.0.0-dev/policies.md).

```bash
node benchmarks/policies-store.mjs [--quick] [--output=path.json]
```

Replays the same traces (`traces.mjs`) through the real `MemoryStore` with admission on and off, to confirm the default policy is still best once admission control sits in front of it: [`results/8.0.0-dev/policies-store.md`](results/8.0.0-dev/policies-store.md).

## Competitors

```bash
npm run build
cd benchmarks/competitors && npm ci
node run.mjs [--repeats=5] [--only=sync:hit,async:herd]
node report.mjs ../results/8.0.0-dev/competitors.json > ../results/8.0.0-dev/competitors.md
```

Every library is pinned in [`competitors/package.json`](competitors/package.json) and configured as its documentation shows; faster non-default settings appear as separate rows. Each measurement runs in a fresh process, libraries are interleaved within every round, and the machine's load average is recorded with the results. Scenarios: in-memory hit, insert with eviction, skewed traffic and memory per entry; read-through hit, a 10,000-caller herd, and skewed traffic with a loader. Set `LAZY_LAYERS_MODULE` to measure another build of this package, for example a release from `scripts/build-baseline.mjs`.

If a number does not reproduce, open a [benchmark dispute](https://github.com/Amon20044/LazyLayers/issues/new?template=benchmark_dispute.yml).

## Running them

```bash
npm run build                    # the harness imports from dist/
npm --prefix benchmarks i        # installs bentocache fixture dependency
node benchmarks/run.mjs          # single pipeline: bytes, round-trip check & median-of-15 throughput
npm run bench:herd               # 10,000-caller stampede collapse
npm run bench:release-memory     # v0.5.2 memory and queue workload harness
npm run bench:representations    # HC1 vs V8 JSON vs HASH-shaped payloads
npm run bench:transactions       # bounded payment-coordination path
```

## Bounded cache-system audit

Build the library, then run:

```bash
npm run test:audit          # disposable Redis, RabbitMQ and NATS correctness suite
npm run bench:audit         # repeated offline microbenchmarks
npm run bench:audit:e2e     # two cache processes, controlled origin and separate generator
npm run test:audit:chaos    # label-validated Redis faults and owned worker crashes
npm run audit:memory       # fresh-process payload, ownership and cleanup profiles
```

Docker runners create their own capped UUID projects on loopback ports and remove them automatically. They do not reuse ambient service URLs. CPU comparisons should run sequentially, with the same runtime, dependencies, workloads and resource limits for both revisions. `LAZY_AUDIT_MODULE` selects the compiled comparison module; labels and output paths select the raw receipts.

The audit's five-repeat full comparison and seven-repeat CI comparison are separate artifacts. The CI gate intentionally reports measured warm-read/herd regressions; successful correctness tests do not waive that gate. See [benchmark methodology](../audit/08-benchmark-results.md) and [fault results](../audit/09-chaos-test-results.md). Historic serializer results below are separate workloads and should not be substituted for end-to-end cache capacity.

## v0.5.3 representation and V8 experiment

`representations.mjs` records Node/V8 versions, round-trip correctness, source
bytes, payload bytes, and p50/p95/p99 codec timings for the HC1 string path, a
V8 `JSON.stringify` path, and a top-level HASH-shaped payload. The local run
does not pretend to measure Redis allocator overhead. For a controlled server,
run `REDIS_URL=... npm run bench:representations -- --live` to add `MEMORY
USAGE` for opaque strings, HASH records, and native JSON when the JSON module is
available. The script uses a unique namespace and cleans it up without changing
Redis `CONFIG`.

The benchmark is a decision aid, not a claim that JSON or HASH is universally
faster. LazyLayers keeps opaque HC1 strings as the default until a deployment's
schema, module availability, memory profile, and tail-latency evidence justify
an explicit representation.

## Thundering herd

`herd.mjs` fires 10,000 concurrent `getOrSet` calls at a single cold key within one Node.js process and counts loader executions. Set `LAZY_HERD_CALLERS` to raise or lower the concurrent caller count.

```txt
with inflight dedupe (default)   callers=10000  loaderCalls=1      inflightReuse=9999
with inflight + origin guard disabled
                                 callers=10000  loaderCalls=10000  inflightReuse=0
```

The first caller's promise is stored and every concurrent caller for that key awaits the same promise, so the origin sees one loader invocation instead of ten thousand. The comparison deliberately disables both protections to measure the unbounded baseline. Both runs assert every caller received the correct value.

## v0.5.2 release stress harness

`release-memory.mjs` emits JSON for deterministic workloads that match their names:

- hot-key reads
- concurrent distinct-key surges with measured actual loader concurrency
- incompressible oversized-object scans
- two-phase changing hot sets
- injected L2 failure handling
- uneven traffic routed across three real cache instances
- synthetic critical-memory pressure against an encoded L1 store

The pressure scenario (v0.5.2 only) verifies that the shared budget reaches `critical` and
evicts retained entries to the reduced target. The harness exits nonzero if any
workload reports an error, making it suitable for CI.

It records throughput, latency percentiles, process CPU time, event-loop delay, before/peak/after process memory, cache telemetry, accounted bytes, error count, and origin-gate statistics. To compare the published baseline, install v0.5.1 outside this repository and pass its ESM entry point:

```bash
LAZY_BENCH_ITERATIONS=10000 \
LAZY_BENCH_SEED=20250911 \
LAZY_BASELINE_MODULE=/tmp/lazy-baseline/node_modules/lazy-layers-cache/dist/index.js \
LAZY_BENCH_OUTPUT=benchmarks/release-memory.json \
npm run bench:release-memory
```

The outage workload uses an intentionally failing `CacheStore`; it does not claim to measure Redis server behavior. Run the live Redis tests with `REDIS_URL` against a controlled Redis 7/8 service when measuring transport behavior. Every release/workload pair uses a fresh child process, so peak memory from one workload cannot contaminate another.

The executable release gates require all workloads to complete without errors, origin concurrency to remain at or below the configured limit of 16, the oversized scan to retain no rejected values, critical pressure to evict below its adaptive target, and every measured workload to report p95/p99 latency, CPU time, and peak RSS. Throughput is reported for comparison but is not given a universal threshold because encoded L1 deliberately trades CPU for bounded retained bytes and results vary by machine.

## Reading the results

- **Byte counts are deterministic**: Fixtures are seeded with a deterministic LCG, so `run.mjs` reproduces the exact published byte sizes on any machine.
- **Throughput is measured via fixed-iteration timing**: `run.mjs` computes the median of 15 fixed-iteration reps. Ratios are the true signal, as absolute ops/s will vary with CPU clock and thermal throttling.

## What the numbers actually say

We store **33%–92% fewer bytes in Redis** across typical application payloads.

We are deliberately slower at serialization than native `JSON.stringify` (roughly **0.38×–0.93×** the speed of JSON.stringify on writes, and **0.56×–0.79×** on reads).

**This is an intentional engineering trade-off: CPU cycles for bytes.**
Native `JSON.stringify` is implemented in C++ in V8 and absurdly optimized. We trade some CPU time at cache boundaries to substantially reduce Redis memory bills, wire serialization size, network transfer, and replication pressure.

## Memory Footprint Note

Payload bytes are not total Redis memory consumption. Real Redis instances also incur memory for key names, Redis object headers, jemalloc allocator chunk fragmentation, sorted-set indexes (when enabled), and replication buffers. Fewer payload bytes directly reduce both raw memory and replication traffic.
