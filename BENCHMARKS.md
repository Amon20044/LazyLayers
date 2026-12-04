# Benchmarks and comparisons

Every number this project quotes, in one place: 8.0.0 against 0.7.0, a fleet of 9.0.0 servers under faults, batch scripts, against other Node.js caches,
eviction policies, Redis round trips, memory accounting, and a feature comparison. Add new results
here (see [Adding a result](#adding-a-result)); the README, changelog and docs link to this file
rather than keeping numbers of their own.

Raw data and the generated reports stay in [`benchmarks/results/`](benchmarks/results/), and every
section names the command that produced it.

- [Summary](#summary)
- [8.0.0 against 0.7.0](#800-against-070)
- [The optimization round of 2026-11-12](#the-optimization-round-of-2026-11-12)
- [Redis round trips](#redis-round-trips) and [batch scripts](#batch-scripts)
- [Waiting for another server's load](#waiting-for-another-servers-load)
- [One million callers on one cold key](#one-million-callers-on-one-cold-key)
- [One million API requests](#one-million-api-requests)
- [A fleet of servers under faults](#a-fleet-of-servers-under-faults)
- [Against other caches](#against-other-caches)
- [Eviction policies](#eviction-policies)
- [Memory accounting](#memory-accounting)
- [Features compared](#features-compared)
- [Not measured yet](#not-measured-yet)
- [Adding a result](#adding-a-result)

## Summary

All measured on an Apple M5 (10 logical CPUs), Node 24.21, macOS (Darwin 27.0), on 2026-11-12.

**Better than 0.7.0, in every scenario measured:**

- A warm read-through hit costs 1,610 ns (encoded) or 180 ns (reference), down from 6,490 ns.
- A miss costs 2 Redis round trips, down from 7.
- Read-through over Zipf traffic costs 69% less per call, and a miss into a full cache 59% less
  (encoded mode, the default, measured side by side in one session).
- A server waiting for another server's load gets the value 0.8 ms after it finishes, down from
  36 ms, when an event bus is configured.
- 10,000 callers on one cold key are all served in 30.8 ms, down from 72.9 ms, with one loader call.
- One runtime dependency, down from eight.

**Against other caches:**

- The fastest read-through hit of the libraries tested, in reference mode: 180 ns, against 220 ns
  for layered-loader and 1,120 ns for bentocache on a quiet machine; level with layered-loader
  (235 against 232 ns) in a same-session rerun on a busy one.
- The highest hit ratio on skewed traffic: 78.2% with S3-FIFO, the default, against 76.6% for the
  best other library (quick-lru, which holds up to twice its configured size) and 73.6% for
  lru-cache.
- The only library compared here that coordinates a load across processes, wakes waiting servers
  when it finishes, limits L1 by bytes, and gives memory back under process pressure.

**Where it is slower, and why:**

- Inserting into a full in-memory cache: 422 ns (LRU) to 573 ns (S3-FIFO), against 182–221 ns for
  quick-lru and lru-cache. Every write measures the value, charges a shared memory budget, and
  keeps an expiry time and an eviction order that quick-lru does not.
- Encoded mode decodes a private copy on every hit (about 1.5 µs for a 1 KiB record). Use
  reference mode when callers do not modify values.
- Memory per entry: 74.5 bytes (LRU) to 96.8 (S3-FIFO) in reference mode, against 57.1 for
  lru-cache, for the expiry time, charged bytes and payload size each entry keeps, and S3-FIFO's
  queue state. That is less than quick-lru (76.8) and @isaacs/ttlcache (77.1). Encoded mode, the
  default, now costs the same: 76.1 bytes with LRU, 98.4 with S3-FIFO, down from 276 to 298.
- A thundering herd on one process: 28.2 ms, against 25.5 ms for async-cache-dedupe in the same
  session.
- Read-through over skewed traffic: level with async-cache-dedupe (1,063 against 1,068 ns per call
  in the same session) and about twice layered-loader (454 ns). A Lazy Layers miss also arms a
  timeout, takes an origin slot, keeps a fail-safe snapshot of what it evicts and accounts for its
  memory; it misses 11% fewer keys, which matters more once the loader is a real query.

## 8.0.0 against 0.7.0

Same machine, same session, same harness, each run in a fresh process. 0.7.0 rebuilt from its tag
with `node scripts/build-baseline.mjs 0.7.0`. Raw results:
[`benchmarks/results/8.0.0-dev/`](benchmarks/results/8.0.0-dev/).

| Scenario | 0.7.0 | 8.0.0 encoded | 8.0.0 reference |
| --- | ---: | ---: | ---: |
| Read-through warm hit (`getOrSet`, 10,000 keys) | 6,490 ns | 1,610 ns | 180 ns |
| Warm L1 `get()`, fail-safe on | 4,372 ns | 1,141 ns | 120 ns |
| In-memory `getOrSet` miss | 10.0 µs | 5.0 µs | 4.1 µs |
| 10,000 concurrent callers on one cold key (20 ms loader) | 72.9 ms | 30.8 ms | 30.2 ms |
| Read-through over Zipf traffic, 10% capacity | 9,077 ns | 4,003 ns (LRU) | 2,011 ns (SIEVE) |
| Hit ratio on that traffic | 72.85% | 75.89% with S3-FIFO, the default; 75.41% SIEVE; 72.85% LRU | same |
| Redis round trips per miss, with the lock | 7 | 2 | 2 |
| Delay before a waiting server has the value (with a bus) | 36 ms | 0.8 ms | 0.8 ms |
| Runtime dependencies | 8 | 1 | 1 |

Paired micro benchmark (`benchmarks/audit.mjs`, compared with `scripts/audit-compare.mjs`): warm L1
read −67%, warm read with fail-safe −75%, in-flight registration −15% to −60%, L2-to-L1 promotion
−14%, same-key herds −15% (10 callers) to −90% (100,000 callers). No scenario regressed.

Reproduce the read-through rows:

```sh
node scripts/build-baseline.mjs 0.7.0
cd benchmarks/competitors
LAZY_LAYERS_MODULE=$PWD/../../.baseline/0.7.0/dist/index.js NODE_ENV=production \
  node --expose-gc scenario.mjs async:hit lazy-encoded
NODE_ENV=production node --expose-gc scenario.mjs async:hit lazy-encoded
```

## The optimization round of 2026-11-12

Each build measured side by side in one session, interleaved, minimum of 7 rounds (9 for inserts),
on a machine with a load average of 4–6, so compare rows, not absolute values. *Before* is the
commit that added this file. Reference mode unless noted; L1 holds 10,000 entries with S3-FIFO, so
every miss also evicts. Reproduce with `benchmarks/ab/read-through.mjs`,
`benchmarks/ab/insert.mjs` and `benchmarks/ab/memory.mjs`, which take the builds to compare as
arguments.

| Path | Before | After | Change |
| --- | ---: | ---: | ---: |
| Read-through over Zipf traffic, per call | 1,752 ns | 787 ns | −55% |
| Read-through miss into a full cache | 5,289 ns | 2,240 ns | −58% |
| Read-through over Zipf traffic, encoded | 3,487 ns | 2,235 ns | −36% |
| Read-through miss into a full cache, encoded | 6,779 ns | 3,791 ns | −44% |
| In-memory insert into a full cache, S3-FIFO | 885 ns | 573 ns | −35% |
| In-memory insert into a full cache, LRU | 641 ns | 422 ns | −34% |
| Memory per entry, LRU (100,000 entries) | 104.7 B | 82.7 B | −21% |
| Memory per entry, S3-FIFO | 118.9 B | 105.0 B | −12% |
| Reference-mode sizing of a 200-object list | 15.2 µs, 0.25×–3× off | 11.4 µs, within 3% | −25% |
| Memory per entry, encoded, LRU (100,000 small values) | 276.0 B | 76.1 B | −72% |
| Memory per entry, encoded, S3-FIFO | 298.3 B | 98.4 B | −67% |
| In-memory insert, encoded, S3-FIFO (fresh process) | 2,378 ns | 1,489 ns | −37% |
| In-memory hit, encoded, 100,000 entries (fresh process) | 2,502 ns | 1,858 ns | −26% |
| A caller joining a load in flight, synchronous part | 107 ns | 82 ns | −23% |
| In-memory over Zipf traffic, S3-FIFO (fresh process) | 608 ns | 564 ns | −7% |

Against 0.7.0 in the same harness (encoded, its only mode): read-through over Zipf traffic 8,615 →
2,694 ns per call (−69%), a miss into a full cache 11,897 → 4,913 ns (−59%).

What changed:

- **Timeouts without timers.** A load is noted in an array; one shared `setImmediate` arms a timer
  only for loads still running when the event loop turns. The earlier version waited up to 16
  microtask turns per load first, which cost more than the timer it avoided.
- **Fewer promises.** `getOrSet` returns the leader's promise instead of wrapping it; the leader's
  cleanup runs inside the load; writes to the built-in L1 complete synchronously; with no L2, a key
  just missed in L1 is not read again.
- **No map entry per operation.** Work in flight notes a counter in a fixed table of 4,096,
  indexed by a hash of the key, instead of creating, charging and deleting a map entry.
- **O(1) queues.** S3-FIFO's ghost queue is a ring and an open-addressing table in typed arrays;
  the fail-safe store finds its oldest snapshot through a ring instead of the map's own order,
  which skipped deleted entries and grew to O(n) per eviction.
- **Less per entry.** The free-slot list lives in a free slot's byte-count field, S3-FIFO's two
  queues share one pair of link arrays, and the admission index is only kept when admission is on.
- **`MemoryStore.setSync`**, so the store can be used synchronously, as other in-memory caches are,
  without a promise per write.
- **Cheaper joins.** A caller joining a load in flight checked its expiry with `Date.now()`, a
  fifth of its cost; it now reads the coarse monotonic clock. A herd missing one key no longer
  rehashes it for the admission sketch on every call, and sketch indexes are integer masks. A
  herd's wall time did not move measurably (28.5 ms): it is the loader and resolving 10,000
  promises.
- **Compact encoded records.** A Buffer costs about 200 bytes before its first byte: a view object,
  an ArrayBuffer object and a separate native allocation. Records of up to 2 KiB are now kept as
  one-byte strings, one character per byte, which V8 holds inline behind a 16-byte header. A hit
  writes the string into one shared scratch buffer and decodes from there, without allocating;
  decoding copies binary fields, so nothing returned refers to that buffer. Strings are immutable,
  so fail-safe snapshots still share a record instead of copying it. Measured: inserts 37% faster
  (no unpooled allocation), reads unchanged within noise, memory per entry −67% to −72%.

## Redis round trips

Counted with a recording Redis client in `test/lease-read.test.js` and `test/lease-notify.test.js`,
with RedisStore's v2 key layout.

| Operation | 0.7.0 | 8.0.0 |
| --- | ---: | ---: |
| `getOrSet` miss, with the distributed lock | 7 | 2 |
| `getOrSet` miss, without the lock | 4 | 2 |
| One poll by a server waiting for another's load | 2 | 1 |
| Telling a waiting server the load finished, with an event bus | none: it polls | one bus message, only if someone waited |

A miss is one script that reads the key and takes its lease when it is empty, and one that
publishes the value and releases the lease.

### Batch scripts

`REDIS_URL=… node benchmarks/redis-batch.mjs --rounds=5`, recorded 2026-12-04 (UTC) on an Apple M5
with Node 24.22 and a local Redis 8, 9.0.0. Raw output:
[`redis-batch.json`](benchmarks/results/9.0.0/redis-batch.json). Two `setupCache` instances share
the Redis; each case runs once to load its scripts, then five times, and the median is shown.
`batchScripts: false` (one script per call, as in 8.0.0) against the default (one script per 64
keys).

| 500 keys | Script calls, off → on | Redis CPU ms, off → on | Wall ms, off → on |
| --- | ---: | ---: | ---: |
| `setMany` | 500 → 8 | 1.0 → 0.8 | 6.5 → 4.0 |
| `getMany`, values in Redis | 500 → 8 | 0.9 → 0.6 | 4.9 → 3.0 |
| 500 concurrent `get`, values in Redis | 500 → 8 | 0.9 → 0.6 | 4.7 → 3.1 |
| `deleteMany` | 500 → 8 | 0.6 → 0.4 | 4.0 → 3.0 |
| `invalidateByPattern` | 500 → 8 | 1.3 → 0.5 | 36.3 → 1.9 |

Script calls are counted by Redis and do not depend on the machine; CPU and wall time do, and the
machine was heavily loaded (load average about 50 on 10 CPUs), so read those as ratios. Batched
calls were already pipelined on one connection, which is why most wall times move less than the
call count. A pattern delete is the exception: it used to wait for each key's script before sending
the next.

## Waiting for another server's load

`node benchmarks/lease-wait.mjs --rounds=200`. Two caches on one in-memory Redis double, so the
number is the cache's own delay, not network time. Server A loads a key with a 20 ms loader; server
B asks for it 5 ms later. The delay runs from A's load returning to B having the value.

| How the waiter learns the value is ready | Median delay | p95 delay |
| --- | ---: | ---: |
| Polling every 50 ms (0.7.0, or 8.0.0 without an event bus) | 36.11 ms | 41.68 ms |
| Woken by the `set` broadcast (8.0.0 with a bus) | 0.81 ms | 2.61 ms |
| Woken by a lease announcement, for a tagged value (8.0.0 with a bus) | 0.72 ms | 2.27 ms |

## Against other caches

`benchmarks/competitors/` (pinned versions in its `package.json`): every library in every scenario,
each measurement in a fresh process, libraries interleaved within every round, median of 5 runs.

Timings below come from the run on 2026-11-12 with a mean one-minute load average of 2.8 on 10
logical CPUs ([report](benchmarks/results/8.0.0-dev/competitors.md),
[raw](benchmarks/results/8.0.0-dev/competitors.json)). A second run the same day, after S3-FIFO
became the default, had a load average of 7.8 from other applications. Its timings are two to three
times slower for every library, so it is kept only for reference
([report](benchmarks/results/8.0.0-dev/competitors-busy.md)). Hit ratios and bytes per entry do not
depend on load, so the S3-FIFO rows for those come from that run.

Lazy Layers `encoded` rows decode a private copy of a ~1 KiB record on every hit; every other
in-memory library, and Lazy Layers `reference` rows, return the stored object.

### In-memory: warm hit

100,000 resident entries, 2,000,000 reads in random order. Lower is better.

| Library | Version | Setting | ns per read (median) | min – max | 
|---|---|---|---:|---:|
| Map | v24.21.0 | no eviction, no TTL (ceiling) | 53.4 | 51.5 – 53.6 |
| @isaacs/ttlcache | 2.1.5 | max, ttl | 58.2 | 57.3 – 64.9 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore reference, sieve | 79.2 | 75.4 – 85.4 |
| mnemonist | 0.40.8 | LRUCache | 80.5 | 73.1 – 102 |
| lru-cache | 11.5.3 | max | 94.6 | 92.7 – 105 |
| quick-lru | 7.3.0 | maxSize | 99.0 | 97.6 – 102 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore reference, lru | 110 | 108 – 122 |
| tiny-lru | 13.1.1 | lru(max) | 181 | 163 – 198 |
| toad-cache | 3.7.4 | Lru | 223 | 205 – 327 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore encoded, lru | 2,386 | 2,335 – 2,427 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore encoded, sieve | 2,400 | 2,266 – 2,457 |

### In-memory: insert into a full cache

Capacity 10,000; 1,000,000 writes of new keys, so every write evicts. Lower is better.

| Library | Version | Setting | ns per write (median) | min – max | 
|---|---|---|---:|---:|
| quick-lru | 7.3.0 | maxSize | 182 | 179 – 204 |
| lru-cache | 11.5.3 | max | 211 | 209 – 231 |
| tiny-lru | 13.1.1 | lru(max) | 536 | 515 – 756 |
| mnemonist | 0.40.8 | LRUCache | 555 | 551 – 896 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore reference, lru | 570 | 564 – 576 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore reference, sieve | 593 | 581 – 641 |
| toad-cache | 3.7.4 | Lru | 610 | 563 – 679 |
| @isaacs/ttlcache | 2.1.5 | max, ttl | 786 | 769 – 792 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore encoded, lru | 2,257 | 2,235 – 2,291 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore encoded, sieve | 2,304 | 2,256 – 2,393 |

### In-memory: skewed traffic

Zipf α = 1.0 over 100,000 keys, cache holds 10%; get, and set on a miss. Hit ratio: higher is better.

| Library | Version | Setting | ns per request (median) | min – max | hit ratio |
|---|---|---|---:|---:|---:|
| quick-lru | 7.3.0 | maxSize | 131 | 125 – 141 | 76.64% |
| lru-cache | 11.5.3 | max | 133 | 128 – 136 | 73.59% |
| mnemonist | 0.40.8 | LRUCache | 134 | 127 – 149 | 73.59% |
| tiny-lru | 13.1.1 | lru(max) | 155 | 149 – 161 | 73.59% |
| toad-cache | 3.7.4 | Lru | 205 | 196 – 223 | 73.59% |
| @isaacs/ttlcache | 2.1.5 | max, ttl | 276 | 267 – 281 | 70.01% |
| **lazy-layers-cache** | 8.0.0 | MemoryStore reference, sieve | 278 | 269 – 289 | 78.01% |
| **lazy-layers-cache** | 8.0.0 | MemoryStore reference, lru | 342 | 332 – 344 | 73.59% |
| **lazy-layers-cache** | 8.0.0 | MemoryStore encoded, sieve | 1,894 | 1,840 – 2,049 | 78.01% |
| **lazy-layers-cache** | 8.0.0 | MemoryStore encoded, lru | 2,070 | 2,004 – 2,133 | 73.59% |

### Read-through: warm hit

10,000 resident keys, 500,000 awaited getOrSet calls in random order. Lower is better.

| Library | Version | Setting | ns per call (median) | min – max | 
|---|---|---|---:|---:|
| **lazy-layers-cache** | 8.0.0 | getOrSet, L1 reference, sieve | 180 | 177 – 186 |
| **lazy-layers-cache** | 8.0.0 | getOrSet, L1 reference, lru | 187 | 176 – 194 |
| layered-loader | 17.0.0 | Loader with in-memory cache | 220 | 212 – 223 |
| async-cache-dedupe | 3.4.0 | defined function, memory storage | 658 | 654 – 668 |
| @epic-web/cachified | 5.6.3 | cachified with an lru-cache store | 821 | 810 – 862 |
| bentocache | 1.6.1 | getOrSet, memory driver, serialize: false | 1,120 | 1,117 – 1,136 |
| **lazy-layers-cache** | 8.0.0 | getOrSet, L1 encoded, lru | 1,504 | 1,499 – 1,536 |
| bentocache | 1.6.1 | getOrSet, memory driver (default: serialized) | 2,429 | 2,398 – 2,495 |
| cache-manager | 7.2.9 | wrap, Keyv in-memory store | 9,337 | 9,287 – 9,438 |
| cacheable | 2.5.0 | getOrSet, in-memory primary | 9,470 | 9,334 – 9,685 |

### Read-through: thundering herd

10,000 concurrent callers ask for one cold key; the loader takes 20 ms, so 20 ms is the floor.

| Library | Version | Setting | ms until every caller has a value (median) | min – max | loader calls |
|---|---|---|---:|---:|---:|
| async-cache-dedupe | 3.4.0 | defined function, memory storage | 25.1 | 24.8 – 25.2 | 1 |
| layered-loader | 17.0.0 | Loader with in-memory cache | 25.6 | 25.3 – 25.6 | 1 |
| **lazy-layers-cache** | 8.0.0 | getOrSet, L1 reference, sieve | 30.2 | 29.7 – 31.3 | 1 |
| **lazy-layers-cache** | 8.0.0 | getOrSet, L1 reference, lru | 30.7 | 30.0 – 31.5 | 1 |
| **lazy-layers-cache** | 8.0.0 | getOrSet, L1 encoded, lru | 31.0 | 30.4 – 31.1 | 1 |
| cache-manager | 7.2.9 | wrap, Keyv in-memory store | 35.6 | 35.5 – 36.5 | 1 |
| @epic-web/cachified | 5.6.3 | cachified with an lru-cache store | 45.1 | 45.1 – 45.9 | 1 |
| bentocache | 1.6.1 | getOrSet, memory driver, serialize: false | 89.8 | 89.2 – 91.2 | 1 |
| cacheable | 2.5.0 | getOrSet, in-memory primary | 99.9 | 99.8 – 102 | 1 |
| bentocache | 1.6.1 | getOrSet, memory driver (default: serialized) | 114 | 112 – 118 | 1 |

### Read-through: skewed traffic

Zipf α = 1.0 over 100,000 keys, capacity 10%; 300,000 awaited getOrSet calls with an instant loader.

| Library | Version | Setting | ns per call (median) | min – max | hit ratio | loader calls |
|---|---|---|---:|---:|---:|---:|
| layered-loader | 17.0.0 | Loader with in-memory cache | 435 | 415 – 450 | 72.85% | 81,442 |
| async-cache-dedupe | 3.4.0 | defined function, memory storage | 911 | 896 – 943 | 72.85% | 81,442 |
| @epic-web/cachified | 5.6.3 | cachified with an lru-cache store | 1,150 | 1,127 – 1,155 | 72.85% | 81,442 |
| bentocache | 1.6.1 | getOrSet, memory driver, serialize: false | 1,936 | 1,909 – 2,018 | 72.85% | 81,442 |
| **lazy-layers-cache** | 8.0.0 | getOrSet, L1 reference, sieve | 2,011 | 1,976 – 2,544 | 75.41% | 73,757 |
| **lazy-layers-cache** | 8.0.0 | getOrSet, L1 reference, lru | 2,179 | 2,166 – 2,217 | 72.85% | 81,442 |
| bentocache | 1.6.1 | getOrSet, memory driver (default: serialized) | 3,640 | 3,564 – 3,694 | 72.85% | 81,442 |
| **lazy-layers-cache** | 8.0.0 | getOrSet, L1 encoded, lru | 4,021 | 3,977 – 4,072 | 72.85% | 81,442 |
| cache-manager | 7.2.9 | wrap, Keyv in-memory store | 10,635 | 10,376 – 10,708 | 72.85% | 81,442 |
| cacheable | 2.5.0 | getOrSet, in-memory primary | 11,003 | 10,883 – 11,114 | 72.85% | 81,442 |

### Same session, after the optimization round

`node benchmarks/competitors/scenario.mjs`, three fresh processes per row, interleaved, median.
Load average 4.5 on 10 logical CPUs, so every library is slower than on the quiet run above;
compare rows within this table only.

| Scenario | Library | Result |
| --- | --- | ---: |
| Read-through warm hit | **lazy-layers-cache** reference | 234.9 ns |
| | layered-loader | 232.4 ns |
| | lazy-layers-cache encoded | 2,108 ns |
| Read-through over Zipf traffic | layered-loader | 453.6 ns, 72.85% hits |
| | **lazy-layers-cache** reference | 1,063 ns, 75.89% hits |
| | async-cache-dedupe | 1,068 ns, 72.85% hits |
| | lazy-layers-cache encoded | 3,533 ns, 75.89% hits |
| 10,000 callers on one cold key | async-cache-dedupe | 25.5 ms |
| | layered-loader | 25.7 ms |
| | **lazy-layers-cache** reference | 28.2 ms |
| In-memory insert into a full cache | quick-lru | 188.1 ns |
| | lru-cache | 221.4 ns |
| | **lazy-layers-cache** LRU | 566.7 ns |
| | lazy-layers-cache S3-FIFO | 673.0 ns |
| In-memory warm hit | @isaacs/ttlcache | 61.1 ns |
| | **lazy-layers-cache** S3-FIFO | 86.0 ns |
| | lru-cache | 131.1 ns |
| In-memory over Zipf traffic | quick-lru | 181.1 ns, 76.64% hits |
| | lru-cache | 199.5 ns, 73.59% hits |
| | **lazy-layers-cache** S3-FIFO | 445.2 ns, 78.23% hits |

Each Zipf record carries an 800-character string built with `'x'.repeat()`, which V8 keeps as a
rope; measuring it in reference mode makes V8 flatten it once, which a string from JSON, a
database or the network does not need. Fresh processes also include JIT warm-up, which costs a
larger library more: warmed up, the read-through over Zipf traffic is 787 ns, not 1,063.

### Hit ratio on skewed traffic, with S3-FIFO

Zipf α = 1.0 over 100,000 keys, cache holds 10%. From the second run; hit ratios do not depend on
machine load.

In memory (get, and set on a miss):

| Library | Version | Setting | hit ratio |
| --- | --- | --- | ---: |
| **lazy-layers-cache** | 8.0.0 | MemoryStore reference, s3fifo | 78.23% |
| **lazy-layers-cache** | 8.0.0 | MemoryStore encoded, s3fifo | 78.23% |
| **lazy-layers-cache** | 8.0.0 | MemoryStore reference, sieve | 78.01% |
| **lazy-layers-cache** | 8.0.0 | MemoryStore encoded, sieve | 78.01% |
| quick-lru | 7.3.0 | maxSize | 76.64% |
| lru-cache | 11.5.3 | max | 73.59% |
| mnemonist | 0.40.8 | LRUCache | 73.59% |
| toad-cache | 3.7.4 | Lru | 73.59% |
| tiny-lru | 13.1.1 | lru(max) | 73.59% |
| **lazy-layers-cache** | 8.0.0 | MemoryStore reference, lru | 73.59% |
| **lazy-layers-cache** | 8.0.0 | MemoryStore encoded, lru | 73.59% |
| @isaacs/ttlcache | 2.1.5 | max, ttl | 70.01% |

Read-through (`getOrSet` with an instant loader):

| Library | Version | Setting | hit ratio | loader calls |
| --- | --- | --- | ---: | ---: |
| **lazy-layers-cache** | 8.0.0 | getOrSet, L1 reference, s3fifo | 75.89% | 72,341 |
| **lazy-layers-cache** | 8.0.0 | getOrSet, L1 encoded, s3fifo | 75.89% | 72,341 |
| **lazy-layers-cache** | 8.0.0 | getOrSet, L1 reference, sieve | 75.41% | 73,757 |
| layered-loader | 17.0.0 | Loader with in-memory cache | 72.85% | 81,442 |
| @epic-web/cachified | 5.6.3 | cachified with an lru-cache store | 72.85% | 81,442 |
| async-cache-dedupe | 3.4.0 | defined function, memory storage | 72.85% | 81,442 |
| bentocache | 1.6.1 | getOrSet, memory driver, serialize: false | 72.85% | 81,442 |
| **lazy-layers-cache** | 8.0.0 | getOrSet, L1 reference, lru | 72.85% | 81,442 |
| bentocache | 1.6.1 | getOrSet, memory driver (default: serialized) | 72.85% | 81,442 |
| cacheable | 2.5.0 | getOrSet, in-memory primary | 72.85% | 81,442 |
| cache-manager | 7.2.9 | wrap, Keyv in-memory store | 72.85% | 81,442 |

### In-memory: retained memory

100,000 entries with a small object value; heap and external memory after GC. Measured after the
optimization round of 2026-11-12, two fresh processes per row; bytes do not depend on machine load.

Earlier versions of this table, including the reports in `benchmarks/results/8.0.0-dev/`, added
`arrayBuffers` to `external`, which already includes it, so typed arrays were counted twice. That
inflated every library that keeps typed arrays, Lazy Layers most. The harness is fixed.

| Library | Version | Setting | bytes per entry |
|---|---|---|---:|
| Map | v24.21.0 | no eviction, no TTL (ceiling) | 28.8 |
| lru-cache | 11.5.3 | max | 57.1 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore reference, lru | 74.5 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore reference, sieve | 75.5 |
| quick-lru | 7.3.0 | maxSize | 76.8 |
| @isaacs/ttlcache | 2.1.5 | max, ttl | 77.1 |
| mnemonist | 0.40.8 | LRUCache | 87.0 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore reference, s3fifo | 96.8 |
| tiny-lru | 13.1.1 | lru(max) | 127.1 |
| toad-cache | 3.7.4 | Lru | 143.0 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore encoded, lru | 76.1 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore encoded, sieve | 77.2 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore encoded, s3fifo | 98.4 |

Encoded entries were 276.0 (LRU), 277.1 (SIEVE) and 298.3 (S3-FIFO) bytes before records of up to
2 KiB were kept as one-byte strings instead of one Buffer each (see below).

## Eviction policies

### Miss ratios on synthetic traces

`node --expose-gc benchmarks/policies.mjs`: 400,000 requests per trace over 20,000 keys, seed
`0x5eedc0de`. Miss ratio, lower is better; bold is the best real policy in each row. *Optimal* is
Bélády's offline algorithm, which knows the future. `s3fifo` (the default) promotes after one hit;
`s3fifo-p2` after two. Report: [`policies.md`](benchmarks/results/8.0.0-dev/policies.md).

| Workload | Cache size | Optimal | lru | sieve | sieve-k3 | s3fifo | s3fifo-p2 | fifo |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| zipf-0.6 | 0.10% | 91.74% | 99.44% | 96.29% | 95.91% | **95.76%** | 96.07% | 99.45% |
| zipf-0.6 | 1.00% | 76.90% | 95.32% | 88.21% | 88.36% | **87.65%** | 87.79% | 95.77% |
| zipf-0.6 | 5.00% | 57.56% | 84.47% | 76.39% | 76.79% | **75.30%** | 75.44% | 86.06% |
| zipf-0.6 | 10.00% | 46.19% | 75.35% | 67.79% | 68.14% | **66.72%** | 66.82% | 77.64% |
| zipf-0.6 | 25.00% | 28.59% | 56.02% | 50.81% | 50.89% | **50.49%** | 50.52% | 59.38% |
| zipf-0.8 | 0.10% | 81.55% | 96.17% | 87.14% | **86.44%** | 86.54% | 86.62% | 96.54% |
| zipf-0.8 | 1.00% | 61.47% | 82.64% | **70.86%** | 71.15% | 71.10% | 71.13% | 85.06% |
| zipf-0.8 | 5.00% | 42.29% | 65.52% | 55.66% | 55.98% | **55.23%** | 55.32% | 69.22% |
| zipf-0.8 | 10.00% | 32.70% | 55.23% | 47.26% | 47.37% | **46.77%** | 46.83% | 59.42% |
| zipf-0.8 | 25.00% | 19.48% | 37.96% | **33.23%** | 33.23% | 33.37% | 33.35% | 42.29% |
| zipf-1.0 | 0.10% | 62.39% | 82.36% | 68.77% | **67.92%** | 68.18% | 68.20% | 85.11% |
| zipf-1.0 | 1.00% | 39.36% | 57.45% | 46.12% | **46.10%** | 46.79% | 46.78% | 62.09% |
| zipf-1.0 | 5.00% | 24.17% | 39.23% | 31.90% | 31.93% | **31.81%** | 31.88% | 43.64% |
| zipf-1.0 | 10.00% | 17.94% | 31.03% | 25.68% | 25.68% | **25.44%** | 25.54% | 35.16% |
| zipf-1.0 | 25.00% | 10.57% | 19.82% | **17.01%** | **17.01%** | 17.13% | 17.21% | 23.26% |
| zipf-1.2 | 0.10% | 41.90% | 60.46% | 48.12% | **46.81%** | 47.54% | 47.52% | 66.23% |
| zipf-1.2 | 1.00% | 20.63% | 32.28% | 24.55% | **24.52%** | 25.30% | 25.28% | 37.14% |
| zipf-1.2 | 5.00% | 11.10% | 18.58% | **14.58%** | 14.63% | 14.70% | 14.70% | 21.93% |
| zipf-1.2 | 10.00% | 8.03% | 13.86% | 11.23% | 11.23% | **11.12%** | 11.19% | 16.58% |
| zipf-1.2 | 25.00% | 5.01% | 8.52% | **7.36%** | **7.36%** | 7.36% | 7.46% | 10.44% |
| uniform | 0.10% | 96.11% | 99.90% | 99.90% | 99.90% | **99.90%** | 99.90% | 99.90% |
| uniform | 1.00% | 86.63% | 98.97% | 98.99% | 98.98% | 99.00% | 99.01% | **98.97%** |
| uniform | 5.00% | 70.62% | 94.95% | 94.96% | 94.97% | 95.06% | 95.05% | **94.94%** |
| uniform | 10.00% | 59.48% | 89.97% | **89.96%** | 89.98% | 90.08% | 90.05% | 89.99% |
| uniform | 25.00% | 39.62% | 75.21% | 75.17% | 75.15% | 75.14% | **75.10%** | 75.18% |
| zipf+one-hit-wonders | 0.10% | 59.65% | 76.07% | 64.75% | 64.91% | **64.61%** | 64.69% | 79.40% |
| zipf+one-hit-wonders | 1.00% | 44.58% | 59.29% | 50.59% | 50.59% | **49.91%** | 50.59% | 62.79% |
| zipf+one-hit-wonders | 5.00% | 36.03% | 47.65% | 42.16% | 42.16% | **41.13%** | 43.37% | 50.99% |
| zipf+one-hit-wonders | 10.00% | 34.40% | 42.87% | 39.04% | 39.04% | **38.57%** | 40.68% | 46.13% |
| zipf+one-hit-wonders | 25.00% | 34.40% | 37.58% | 36.10% | 36.10% | **36.02%** | 37.23% | 40.45% |
| zipf+scans | 0.10% | 94.68% | 96.69% | 95.47% | 95.42% | **95.39%** | 95.43% | 97.11% |
| zipf+scans | 1.00% | 92.64% | 95.07% | 93.64% | 93.64% | **93.58%** | 94.02% | 95.18% |
| zipf+scans | 5.00% | 89.11% | 95.00% | **93.48%** | **93.48%** | **93.48%** | 93.95% | 95.00% |
| zipf+scans | 10.00% | 84.69% | 95.00% | **93.48%** | **93.48%** | **93.48%** | 93.95% | 95.00% |
| zipf+scans | 25.00% | 71.43% | 93.65% | 92.96% | 92.96% | **92.96%** | 93.32% | 94.01% |
| loop | 0.10% | 99.91% | **100.00%** | **100.00%** | **100.00%** | **100.00%** | **100.00%** | **100.00%** |
| loop | 1.00% | 99.02% | **100.00%** | **100.00%** | **100.00%** | **100.00%** | **100.00%** | **100.00%** |
| loop | 5.00% | 95.12% | **100.00%** | **100.00%** | **100.00%** | **100.00%** | **100.00%** | **100.00%** |
| loop | 10.00% | 90.25% | **100.00%** | **100.00%** | **100.00%** | **100.00%** | **100.00%** | **100.00%** |
| loop | 25.00% | 75.62% | **100.00%** | **100.00%** | **100.00%** | **100.00%** | **100.00%** | **100.00%** |
| shifting-hot-set | 0.10% | 47.64% | 68.10% | 55.79% | **55.16%** | 55.64% | 55.61% | 72.66% |
| shifting-hot-set | 1.00% | 22.83% | 37.88% | 34.24% | 39.48% | **31.96%** | 32.05% | 42.65% |
| shifting-hot-set | 5.00% | 10.84% | **16.15%** | 24.78% | 29.19% | 18.42% | 19.04% | 18.93% |
| shifting-hot-set | 10.00% | 10.31% | **10.31%** | 20.18% | 23.50% | 14.76% | 15.68% | 10.32% |
| shifting-hot-set | 25.00% | 10.31% | **10.31%** | 13.70% | 16.52% | 12.12% | 12.61% | **10.31%** |

Across every row except the loop, where every policy misses 100%:

| Policy | Mean miss ratio | Mean distance from the best policy | Worst distance from the best policy | Worst against LRU | Best against LRU |
|---|---:|---:|---:|---:|---:|
| lru | 61.31% | 5.23 points | 14.44 points | +0.00 points | +0.00 points |
| sieve | 56.96% | 0.88 points | 9.88 points | +9.88 points | -13.59 points |
| sieve-k3 | 57.30% | 1.23 points | 13.20 points | +13.20 points | -14.44 points |
| s3fifo | 56.39% | 0.31 points | 4.45 points | +4.45 points | -14.18 points |
| s3fifo-p2 | 56.67% | 0.60 points | 5.37 points | +5.37 points | -14.16 points |
| fifo | 63.56% | 7.48 points | 19.42 points | +5.77 points | -0.03 points |

CPU per request, in nanoseconds: the policy's bookkeeping alone / the whole `MemoryStore` request.
Cache size 10% of distinct keys.

| Workload | Cache entries | lru | sieve | sieve-k3 | s3fifo | s3fifo-p2 | fifo |
|---|---:|---:|---:|---:|---:|---:|---:|
| zipf-0.6 | 2,000 | 86 / 1273 | 73 / 1199 | 69 / 1214 | 198 / 1483 | 200 / 1479 | 84 / 1229 |
| zipf-0.8 | 1,996 | 79 / 1148 | 73 / 1084 | 62 / 1080 | 161 / 1276 | 163 / 1312 | 76 / 1171 |
| zipf-1.0 | 1,912 | 64 / 1005 | 53 / 932 | 49 / 933 | 103 / 1056 | 102 / 1057 | 52 / 1010 |
| zipf-1.2 | 1,471 | 44 / 843 | 41 / 834 | 36 / 813 | 60 / 862 | 62 / 863 | 32 / 860 |
| uniform | 2,000 | 93 / 1329 | 84 / 1346 | 76 / 1352 | 254 / 1730 | 251 / 1753 | 89 / 1330 |
| zipf+one-hit-wonders | 13,760 | 75 / 1209 | 71 / 1159 | 69 / 1191 | 139 / 1341 | 144 / 1339 | 64 / 1188 |
| zipf+scans | 8,838 | 88 / 1350 | 99 / 1317 | 92 / 1299 | 246 / 1625 | 248 / 1633 | 88 / 1335 |
| loop | 1,000 | 86 / 1236 | 90 / 1252 | 80 / 1247 | 202 / 1488 | 198 / 1500 | 76 / 1240 |
| shifting-hot-set | 4,123 | 31 / 837 | 41 / 891 | 44 / 928 | 58 / 931 | 63 / 930 | 24 / 814 |

### Through the real store, with admission

`node --expose-gc benchmarks/policies-store.mjs`: the same traces through `MemoryStore`, with
admission on and off. Report: [`policies-store.md`](benchmarks/results/8.0.0-dev/policies-store.md).

| Configuration | Mean miss ratio | Mean regret | Worst regret | Worst vs LRU | Best vs LRU |
|---|---:|---:|---:|---:|---:|
| `lru+admission` | 60.53% | 4.19 | 11.10 | +0.00 | +0.00 |
| `lru` | 60.67% | 4.33 | 12.41 | +2.14 | −3.59 |
| `sieve+admission` | 57.46% | 1.12 | 10.41 | +9.04 | −11.10 |
| `sieve` | 57.20% | 0.86 | 10.29 | +8.92 | −10.63 |
| `s3fifo+admission` | 56.74% | 0.40 | 5.83 | +4.46 | −10.68 |
| `s3fifo` | 56.67% | 0.34 | 4.74 | +3.36 | −10.54 |

S3-FIFO with admission, the default, has the lowest mean miss ratio of the configurations with
admission: 3.8 points below 0.7.0's LRU with admission. Its worst case against LRU is +4.46 points,
when the popular set is replaced at once; SIEVE's is +9.04.

## Memory accounting

### Reference-mode sizes against the real heap

A reference-mode entry is the object itself, so it is charged its heap size, computed from V8's
object layout. Measured by allocating 20,000 copies of each shape with `--expose-gc` and dividing the
growth of the heap; Node 24.21, 64-bit, pointer compression off. `test/size-estimate.test.js`
repeats the check on every test run.

| Shape | Measured bytes | Earlier estimate | Ratio | 8.0.0 model | Ratio |
| --- | ---: | ---: | ---: | ---: | ---: |
| Small object `{ id, name, active }` | 81 | 87 | 1.08 | 80 | 0.99 |
| Database row (strings, a double, a `Date`) | 256 | 186 | 0.73 | 248 | 0.97 |
| Array of 100 integers | 848 | 1,616 | 1.90 | 848 | 1.00 |
| Array of 100 doubles | 848 | 1,616 | 1.91 | 848 | 1.00 |
| 1,000-character string | 1,022 | 1,012 | 0.99 | 1,016 | 0.99 |
| 500-character non-Latin-1 string | 1,021 | 512 | 0.50 | 1,016 | 1.00 |
| `Map` of 100 entries | 6,056 | 4,106 | 0.68 | 6,040 | 1.00 |
| Nested objects | 336 | 274 | 0.81 | 336 | 1.00 |
| `Date` | 96 | 24 | 0.25 | 96 | 1.00 |
| Array of 20 strings | 1,008 | 886 | 0.88 | 1,008 | 1.00 |
| User record (short strings `JSON.parse` shares) | 320 | 389 | 1.21 | 448 | 1.40 |
| 50 small objects (short shared strings) | 4,036 | 5,706 | 1.41 | 5,040 | 1.25 |
| 200 product rows (short shared strings) | 38,481 | 42,245 | 1.10 | 48,048 | 1.25 |
| Object of 4 short strings | 97 | 129 | 1.34 | 168 | 1.74 |
| Object with 40 fields, mostly short strings | 344 | 1,020 | 2.96 | 680 | 1.97 |
| Object with 300 properties (dictionary mode) | 12,377 | 5,906 | 0.48 | 19,482 | 1.57 |

The earlier estimate charged some values a quarter of their size, so a cache could hold several
times its limit. The 8.0.0 model is within 3% for values that own their contents. It runs high,
never more than 3% low, where `JSON.parse` lets values share strings of 10 characters or fewer,
and for dictionary-mode objects, whose property names it charges in full.

### Limits

| Limit | What it counts | Default |
| --- | --- | --- |
| `maxEntries` | entries | 1,000 |
| `maxMemory` | what the caches hold: exact encoded bytes, or the reference-mode model above | 20% of effective memory, at most 75% |
| `maxProcessMemory` | the process's RSS, whatever holds it | effective memory: the cache shrinks at 90% and refuses L1 writes at 100% |
| V8 heap | the heap, as a share of its limit | the cache shrinks at 85% and refuses L1 writes at 95% |

Writes check the heap and RSS every 1,024 reservations or 4 MiB, so a burst between the 5-second
samples cannot exhaust the heap or the container.

## Features compared

Read from each library's own README at the version benchmarked above, on 2026-11-12; the rows new in
9.0 were checked against each library's current README on 2026-12-05. ✓ means its
README describes the feature. "—" means its README does not mention it, which is not proof that the
library lacks it: check the library's full documentation before relying on a "—". Corrections are
welcome, with a link.

| | lazy-layers-cache 9.0.0 | bentocache 1.6.1 | cache-manager 7.2.9 | cacheable 2.5.0 | cachified 5.6.3 | async-cache-dedupe 3.4.0 | layered-loader 17.0.0 |
|---|---|---|---|---|---|---|---|
| In-memory L1 in front of a shared L2 | ✓ Redis, Cloudflare KV, Durable Objects, MongoDB | ✓ Redis, Upstash, SQL, DynamoDB, file, Vercel KV | ✓ any Keyv store, several at once | ✓ primary and secondary (Keyv) | one store per call (adapters: Redis, Cloudflare KV, SQLite) | one store: memory or Redis | ✓ in-memory and Redis |
| Any number of cache layers | ✓ memory tiers, Redis, Cloudflare KV, Durable Objects or your own store | two tiers: L1 and L2 | ✓ several stores at once | two: primary and secondary | — | — | two: in-memory and Redis |
| One load per key per process, however many callers (measured: 1 loader call for 10,000 callers) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| One load per key across processes (distributed lease) | ✓ ownership-checked publish, renewal, loss detection | — | — | — | — | — | — |
| Waiters on other processes woken when that load finishes | ✓ over the event bus, polling as fallback | — | — | — | — | — | — |
| Redis calls made together sent as one Lua script | ✓ one script per 64 keys: 500 keys, 8 calls | — | — | — | — | — | — |
| Peer L1 kept in sync over a bus | ✓ Redis, RabbitMQ, NATS Core, NATS JetStream, Durable Objects, MongoDB | ✓ Redis, RabbitMQ | — | ✓ CacheSync (pub/sub) | — | — | ✓ Redis pub/sub, SQS |
| Peers' L1 warmed with the loaded value | ✓ `set` broadcast, size-capped | — | — | ✓ replicates sets | — | — | — |
| Missed invalidations replayed after an outage | ✓ resent from a retry queue, Redis Streams outbox | — | — | — | — | — | — |
| Serve a stale value when the origin fails | ✓ `failSafe` | ✓ grace periods | — | — | — | — | — |
| Stale-while-revalidate | ✓ | ✓ soft timeouts | — | — | ✓ | ✓ `stale` | ✓ |
| Refresh before expiry | ✓ `earlyRefresh` | — | ✓ `refreshThreshold` | — | — | — | ✓ preemptive refresh |
| Invalidate by tag or group | ✓ tokens, no key scan, safe across clock skew | ✓ tags | — | ✓ tags | — | partial: `references` | ✓ groups |
| Invalidate by pattern | ✓ `deleteByPattern('tenant:42:*')` | — | — | — | — | — | — |
| Fair origin loading across tenants | ✓ round-robin by `originLoad.tenant` | — | — | — | — | — | — |
| Namespaces | ✓ nested, with `clear()` | ✓ | — | ✓ | — | — | Redis key prefix |
| Batch loads | ✓ `getOrSetMany`, one loader call | — | ✓ `mget` | ✓ `setMany` / `getMany` | — | — | ✓ `GroupLoader`, bulk fetch |
| Synchronous L1 read | ✓ `peekLocal` | — | — | — | — | — | ✓ |
| L1 limited by bytes, not only entries | ✓ shared budget, exact for encoded values | — | — | — | — | — | — |
| L1 gives memory back under process pressure (heap, RSS, free memory, Linux PSI) | ✓ on by default | — | — | — | — | — | — |
| Choice of eviction policy | ✓ S3-FIFO (default), LFU, LRU, SIEVE, FIFO, custom | — | — | — | — | — | — |
| Admission control (a new value must beat what it evicts) | ✓ frequency sketch, size-aware | — | — | — | — | — | — |
| Compression | ✓ LZ4, Zstandard, Snappy, gzip, chosen by size | — | — | — | — | — | — |
| Compression off the event loop | ✓ on the libuv pool from 64 KiB: worst stall 461 ms → 169 ms | — | — | — | — | — | — |
| Your own Lua scripts on cache keys | ✓ `cache.runScript`, fenced against loads in flight | — | — | — | — | — | — |
| Limits on hostile or corrupt payloads before decoding | ✓ | — | — | — | — | — | — |
| Circuit breakers for L2 and the bus | ✓ | — | — | — | — | — | — |
| Prometheus metrics | ✓ built in | ✓ with a Grafana dashboard | — | — | — | — | — |
| Live dashboard | ✓ built in, token-protected | — | — | — | — | — | — |
| Cloudflare Workers | ✓ Worker-safe entry, KV store, Durable Object coordination | — | — | — | ✓ KV adapter | — | — |
| Locks, counters and rate limits without Redis | ✓ Durable Objects or MongoDB | — | — | — | — | — | — |

### Where another library is the better choice

- **Smallest, fastest plain LRU map**: `lru-cache`, `quick-lru` or `@isaacs/ttlcache`. They insert
  faster, hold less per entry, and do nothing else. Use them when you need a bounded `Map` and
  nothing more.
- **Most storage drivers**: bentocache ships SQL, DynamoDB, file and Upstash drivers. Lazy Layers
  ships Redis, Cloudflare KV, Durable Objects and MongoDB, and a conformance kit to add others.
- **Lowest-overhead read-through on a single process**: layered-loader and async-cache-dedupe are
  a few hundred nanoseconds per call on misses, where Lazy Layers spends more on bookkeeping that
  only pays off with several processes.

## One million callers on one cold key

`npm run bench:herd-million`, recorded 2026-12-03 (UTC), same machine. Raw output:
[`benchmarks/results/8.0.0/herd-million.json`](benchmarks/results/8.0.0/herd-million.json).

1,000,000 concurrent `getOrSet` calls for one missing key. The loader stands in for a 25 ms query and
counts its calls; every caller checks it received the value from that load.

| Run | Callers | Loader calls | Served that value | All served in |
|---|---|---|---|---|
| 10 processes sharing Redis (lease and event bus), 100,000 callers each | 1,000,000 | 1 | 999,999 | 206.4 ms |
| One process | 1,000,000 | 1 | 999,999 | 293.8 ms |

- Three repeat runs: 133–206 ms across processes and 277–295 ms in one process, one loader call every time,
  no errors.
- `inflight.maxWaiters` was raised to the callers per process. The default, 10,000, bounds memory: at
  1,000,000 callers in one process it rejects the rest with `InflightOverloadError`.
- All processes and Redis 7 (Docker, 1 CPU) ran on one machine, so there is no network latency between
  servers and Redis.

## One million API requests

`npm run bench:api-stress`, recorded 2026-12-03 (UTC) on an Apple M5 (10 logical CPUs, 16 GB),
Node 24.21. Raw output: [`benchmarks/results/8.0.0/api-stress.json`](benchmarks/results/8.0.0/api-stress.json).

One API process (`node:http`, `GET /users/:id` and 1% `PUT`) with `setupCache` and Redis 7 in
Docker capped at 1 CPU. Four load-generator processes on the same machine send 1,000,000 requests
over 256 keep-alive connections, with user ids on a Zipf 0.99 curve over 100,000 users. The database
is simulated: a pool of 10 connections, 2 ms per query. Both runs start cold. CPU and memory are
sampled inside the server process every 250 ms.

| 1,000,000 requests | 8.0.0 | No cache |
|---|---|---|
| Requests per second | 47,058 | 4,394 |
| Latency p50 | 2.01 ms | 58.02 ms |
| Latency p99 | 44.72 ms | 66.02 ms |
| Database queries | 98,515 | 1,000,000 |
| Server CPU per request | 16 µs | 50.1 µs |
| Server CPU, average | 75.5% of one core | 22% of one core |
| Peak RSS | 286.5 MB | 170.2 MB |
| Peak heap | 128.2 MB | 62.6 MB |
| Failed requests | 369 | 0 |

Where reads were answered, counted from cache events: L1 726,388, Redis L2 104,384, joined an
in-flight load 70,683, database 88,363.

What to keep in mind:

- **369 requests (0.04%) failed.** Each was a read whose load raced a `PUT` that deleted the same
  key; the lease correctly refused to publish the old value, and the read threw
  `DistributedLockLostError` instead of returning a value. With writes off, 300,000 requests had no
  failures. Tracked for 8.1.0 in
  [#28](https://github.com/Amon20044/LazyLayers/issues/28).
- The p99 is the cold start: the first read of each user waits for the 10-connection pool.
- L1 holds at most 20,000 entries (64 MB) here, and production setups keep L1 entries for 10 s,
  so some reads go back to Redis.
- The load generator shares the machine with the server and Redis, and the database is simulated.
  The numbers describe the cache and a bare HTTP handler, not your queries or your framework.

### Sizing an instance from this run

These are estimates, not measurements. The website's [benchmarks page](https://layerscache.com/benchmarks/#sizing)
lists them for common AWS EC2, ECS Fargate, Google Cloud and Cloud Run machines.

```
requests/s ≈ vCPUs × (1,000,000 ÷ 16 µs) × core factor × 0.7
```

- One Node.js process per vCPU.
- Core factor, our assumption: 0.5 for an Arm vCPU (Graviton, Axion), 0.4 for an x86 vCPU (one
  hyperthread), each against one Apple M5 core.
- 0.7 keeps 30% CPU in reserve. Burstable machines (t3, t4g, e2-medium) count their baseline.
- Memory: about 290 MB per process with a 64 MB L1.

Your route's own CPU (authentication, logging, a framework, serialisation) adds to the 16 µs, so
measure it first. Without a cache, the database usually sets the limit rather than the instance:
10 connections at 2 ms is about 5,000 queries a second on any machine. Run the script on the
instance you plan to use for a real number:

```sh
docker run -d --rm --name ll-stress-redis -p 127.0.0.1:6390:6379 --cpus 1 --memory 256m redis:7-alpine
npm run bench:api-stress
```

## A fleet of servers under faults

`node fleet/run.mjs` (see [`fleet/README.md`](fleet/README.md)), recorded 2026-12-04 (UTC) on an
Apple M5 (10 logical CPUs, 16 GB), Node 24.22, 9.0.0 as of this release. Raw output:
[`fleet-part1.log`](benchmarks/results/9.0.0/fleet-part1.log) (the first eight scenarios; the runner
then stopped on a bug in its own fault targeting, since fixed) and
[`fleet-part2.log`](benchmarks/results/9.0.0/fleet-part2.log) with
[`fleet-part2.json`](benchmarks/results/9.0.0/fleet-part2.json) (the last three).

Each server is its own Node process in its own Docker container, using `setupCache` and ioredis
with the options `setupCache` gives its own clients (plus `failoverDetector` for Sentinel). A
second Redis plays the database. Writers change an item there, then call `set` or `invalidate`. A
sampled read is **stale** when it returns an older version than the database had when the read
started; its age is how long after the change it happened.

Everything shared the one machine, which also ran a desktop session (load average about 8 on 10
CPUs), so the throughput column says more about the machine than the cache. Errors, origin loads
and stale reads are the numbers to read.

| Scenario | Servers | Reads/s | Errors | Origin loads | Stale reads (sampled) | Worst stale | Stale > 1 s |
|---|---|---|---|---|---|---|---|
| Steady, Stream bus | 6 | 12,482 | 0 | 17,923 | 62 / 8,286 | 95 ms | 0 |
| Stampede: 1,200 callers, 20 cold keys | 6 | 90,550 | 0 | 20 (one per key) | n/a | n/a | n/a |
| Large values, compression inline | 4 | 10,329 | 0 | 4,195 | 243 / 7,747 | 516 ms | 0 |
| Large values, compression off-thread | 4 | 10,936 | 0 | 4,417 | 220 / 8,167 | 145 ms | 0 |
| Redis frozen 4 s, Stream bus | 6 | 15,150 | 0 | 31,095 | 99 / 10,046 | 56 ms | 0 |
| Redis frozen 4 s, pub/sub bus | 6 | 11,114 | 0 | 21,289 | 11 / 6,968 | 1,730 ms | 1 |
| Sentinel: primary stopped, replica promoted | 6 | 14,397 | 0 | 78,966 | 294 / 13,642 | 2,987 ms | 14 |
| Cluster, steady | 6 | 7,677 | 0 | 14,486 | 46 / 4,723 | 261 ms | 0 |
| Cluster: one primary stopped | 6 | 8,601 | 13 | 34,867 | 162 / 7,035 | 4,076 ms | 27 |
| A server killed while holding a lease | 3 of 4 | n/a | 0 | 3 | n/a | n/a | n/a |
| 50 kept-fresh keys expiring every 2 s | 6 | n/a | 0 | 300 for 250 expiries | n/a | n/a | n/a |

- **Without faults, a stale read lasts no longer than the bus takes to deliver the invalidation.**
  The runner checks this for every fault-free scenario; the worst bus delay in those runs was
  0.3 to 1.3 s on this busy machine.
- **Off-thread compression** cut the worst event-loop stall with 256 KiB to 1 MiB values from
  461 ms to 169 ms (p99 97 ms to 66 ms), with 1,397 jobs on the libuv pool.
- **A 4 s Redis freeze costs no errors.** Reads fall back to the origin while the breaker is open
  and use Redis again within about a second of it returning. With the Stream bus no read was more
  than 56 ms stale; pub/sub loses what was published during the freeze, and one sampled read was
  1.7 s stale until the writer's resend arrived.
- **Failovers leave a window as long as the writer is cut off.** A server that changes a key while
  it cannot reach Redis or the bus cannot tell anyone until it reconnects; it remembers the change
  and resends it then, but servers that reconnected sooner can serve the old value meanwhile.
  Sentinel promoted the replica in about 3 s, and the worst stale read was 3.0 s; in the Cluster
  run, 4.1 s. The 13 `DistributedLockTimeoutError`s in the Cluster run were callers waiting on a
  lease held on the stopped node; `distributedLock.onTimeout: 'load'` makes them load instead.
- **A crashed lease holder**: the three waiting servers each got a value, after the 10 s lease
  expired, and each loaded it once: the default wait budget (10,050 ms) ends too soon after the
  lease expires for one waiter to take over and the others to wait for it. Set
  `distributedLock.waitTimeoutMs` well above `ttlMs` (by more than your load time plus
  `reconcileMs`) for one load.
- **keep-fresh** reloaded each expiry once fleet-wide: 250 expiries, 300 loads, 50 of which filled
  the keys at the start.

### What the fleet found

Every row above is after these fixes, all in 9.0.0 (see the [changelog](CHANGELOG.md)). Earlier runs
of the same scenarios, before each fix:

| Problem | Before | After |
|---|---|---|
| Explicit `set`/`delete` dropped when a neighbouring key changed | 41 to 286 stale reads per run on one server | 0 |
| Invalidations queued behind peer `set` hints on the Stream bus | 3.7 s median bus lag, stale up to 5.9 s | 8 ms median at 50,000 reads/s |
| Breaker waited the full 30 s after a short failover | up to 337,000 origin loads per 25 s run | probes after 1 s, backing off |
| Invalidations skipped by an open bus breaker were lost | Sentinel: one read 14.7 s stale; Cluster: 63 reads over 1 s | resent; see the table |
| ioredis waited 10 s to connect to the stopped primary | Redis skipped for about 15 s after a 3 s promotion | `connectTimeout` 2 s and probe on reconnect |
| keep-fresh: late servers reloaded what another just reloaded | 3 loads per expiry | 1 |

## Not measured yet

- Redis over a real network: round trips are counted, not timed, and the lock-wait numbers use an
  in-memory Redis double.
- Rolling deploys under traffic, and a fleet on separate machines over a real network: the
  [fleet runs](#a-fleet-of-servers-under-faults) share one machine.
- Production traces; every trace here is synthetic.
- Throughput under many concurrent connections across several API processes; the
  [one-million-request run](#one-million-api-requests) uses one process on one machine.
- Competitor timings on an idle machine after S3-FIFO became the default and after the
  optimization round of 2026-11-12.

## Adding a result

1. Run the benchmark on an otherwise idle machine. The competitor and policy runners record the
   load average; a run above about 3 on 10 CPUs is too noisy for timings.
2. Save raw output under `benchmarks/results/<version>/`, next to the report the script generates.
3. Add or update the section here: the date, machine, Node version, command, number of runs and
   statistic (median, p95), and a link to the raw data. When a result replaces an older one that
   readers may have quoted, keep the old table, marked with the date it was replaced.
4. Say what is not comparable. A number from another machine, another load or another harness goes
   in its own table, never mixed into one it does not match.
5. For a competitor, cite its own documentation at the version tested; never infer a missing
   feature from silence.
