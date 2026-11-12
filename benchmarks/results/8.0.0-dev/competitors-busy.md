# Competitor benchmarks

Generated 2026-11-12 by `node benchmarks/competitors/run.mjs` on Apple M5 (10 logical CPUs), Node v24.21.0, Darwin 27.0.0. Each cell is the median of 5 runs, each in a fresh process; libraries are interleaved within every round. Raw data: [`competitors-busy.json`](competitors-busy.json).

Mean one-minute load average during the run: 7.8 on 10 logical CPUs. **The machine was busy with other work: treat absolute numbers as provisional and rerun on an idle machine before quoting them.** Rankings are more robust than absolute values because libraries were interleaved.

Each library is configured as its documentation shows for an in-memory cache with an entry limit; where a non-default setting is notably faster it appears as a separate row. lazy-layers `encoded` rows decode a private copy of a ~1 KiB record on every hit; every other in-memory library, and lazy-layers `reference` rows, return the stored object.

## In-memory: warm hit

100,000 resident entries, 2,000,000 reads in random order. Lower is better.

| Library | Version | Setting | ns per read (median) | min – max | 
|---|---|---|---:|---:|
| @isaacs/ttlcache | 2.1.5 | max, ttl | 139 | 107 – 304 |
| Map | v24.21.0 | no eviction, no TTL (ceiling) | 165 | 54.0 – 1,552 |
| quick-lru | 7.3.0 | maxSize | 230 | 187 – 1,109 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore reference, s3fifo | 252 | 190 – 368 |
| lru-cache | 11.5.3 | max | 285 | 225 – 563 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore reference, lru | 309 | 215 – 908 |
| mnemonist | 0.40.8 | LRUCache | 385 | 199 – 621 |
| tiny-lru | 13.1.1 | lru(max) | 400 | 326 – 882 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore reference, sieve | 404 | 203 – 1,773 |
| toad-cache | 3.7.4 | Lru | 697 | 535 – 920 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore encoded, sieve | 5,192 | 4,156 – 7,108 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore encoded, s3fifo | 6,050 | 3,761 – 8,190 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore encoded, lru | 6,897 | 4,721 – 8,872 |

## In-memory: insert into a full cache

Capacity 10,000; 1,000,000 writes of new keys, so every write evicts. Lower is better.

| Library | Version | Setting | ns per write (median) | min – max | 
|---|---|---|---:|---:|
| lru-cache | 11.5.3 | max | 287 | 271 – 411 |
| quick-lru | 7.3.0 | maxSize | 317 | 278 – 369 |
| mnemonist | 0.40.8 | LRUCache | 715 | 695 – 1,220 |
| toad-cache | 3.7.4 | Lru | 900 | 814 – 1,094 |
| tiny-lru | 13.1.1 | lru(max) | 1,035 | 772 – 1,178 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore reference, sieve | 1,039 | 893 – 1,257 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore reference, lru | 1,273 | 1,025 – 2,256 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore reference, s3fifo | 1,570 | 1,304 – 2,923 |
| @isaacs/ttlcache | 2.1.5 | max, ttl | 1,857 | 1,084 – 2,302 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore encoded, lru | 4,748 | 4,731 – 5,435 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore encoded, sieve | 5,443 | 4,919 – 5,944 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore encoded, s3fifo | 6,049 | 5,561 – 7,218 |

## In-memory: skewed traffic

Zipf α = 1.0 over 100,000 keys, cache holds 10%; get, and set on a miss. Hit ratio: higher is better.

| Library | Version | Setting | ns per request (median) | min – max | hit ratio |
|---|---|---|---:|---:|---:|
| quick-lru | 7.3.0 | maxSize | 199 | 194 – 419 | 76.64% |
| lru-cache | 11.5.3 | max | 222 | 188 – 360 | 73.59% |
| mnemonist | 0.40.8 | LRUCache | 376 | 236 – 523 | 73.59% |
| toad-cache | 3.7.4 | Lru | 385 | 333 – 682 | 73.59% |
| tiny-lru | 13.1.1 | lru(max) | 421 | 273 – 669 | 73.59% |
| **lazy-layers-cache** | 8.0.0 | MemoryStore reference, sieve | 669 | 537 – 998 | 78.01% |
| @isaacs/ttlcache | 2.1.5 | max, ttl | 883 | 548 – 1,459 | 70.01% |
| **lazy-layers-cache** | 8.0.0 | MemoryStore reference, lru | 1,124 | 745 – 1,338 | 73.59% |
| **lazy-layers-cache** | 8.0.0 | MemoryStore reference, s3fifo | 1,141 | 741 – 1,463 | 78.23% |
| **lazy-layers-cache** | 8.0.0 | MemoryStore encoded, sieve | 3,982 | 3,122 – 4,897 | 78.01% |
| **lazy-layers-cache** | 8.0.0 | MemoryStore encoded, lru | 4,015 | 3,369 – 4,187 | 73.59% |
| **lazy-layers-cache** | 8.0.0 | MemoryStore encoded, s3fifo | 4,262 | 3,322 – 5,902 | 78.23% |

## In-memory: retained memory

100,000 entries with a small object value; heap, external and array buffers after GC.

| Library | Version | Setting | bytes per entry (median) | min – max | 
|---|---|---|---:|---:|
| Map | v24.21.0 | no eviction, no TTL (ceiling) | 28.8 | 28.8 – 28.8 |
| lru-cache | 11.5.3 | max | 69.2 | 69.1 – 69.3 |
| @isaacs/ttlcache | 2.1.5 | max, ttl | 76.0 | 75.7 – 76.4 |
| quick-lru | 7.3.0 | maxSize | 76.9 | 76.8 – 76.9 |
| mnemonist | 0.40.8 | LRUCache | 95.0 | 95.0 – 95.0 |
| tiny-lru | 13.1.1 | lru(max) | 127 | 127 – 127 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore reference, lru | 128 | 127 – 128 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore reference, sieve | 130 | 130 – 130 |
| toad-cache | 3.7.4 | Lru | 143 | 143 – 143 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore reference, s3fifo | 156 | 156 – 156 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore encoded, lru | 329 | 329 – 329 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore encoded, sieve | 331 | 331 – 331 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore encoded, s3fifo | 357 | 357 – 357 |

## Read-through: warm hit

10,000 resident keys, 500,000 awaited getOrSet calls in random order. Lower is better.

| Library | Version | Setting | ns per call (median) | min – max | 
|---|---|---|---:|---:|
| layered-loader | 17.0.0 | Loader with in-memory cache | 262 | 231 – 516 |
| **lazy-layers-cache** | 8.0.0 | getOrSet, L1 reference, s3fifo | 278 | 182 – 625 |
| **lazy-layers-cache** | 8.0.0 | getOrSet, L1 reference, sieve | 379 | 188 – 516 |
| **lazy-layers-cache** | 8.0.0 | getOrSet, L1 reference, lru | 424 | 212 – 704 |
| async-cache-dedupe | 3.4.0 | defined function, memory storage | 1,038 | 680 – 2,057 |
| @epic-web/cachified | 5.6.3 | cachified with an lru-cache store | 1,209 | 835 – 3,087 |
| bentocache | 1.6.1 | getOrSet, memory driver, serialize: false | 1,594 | 1,293 – 4,051 |
| **lazy-layers-cache** | 8.0.0 | getOrSet, L1 encoded, s3fifo | 3,023 | 1,904 – 4,923 |
| bentocache | 1.6.1 | getOrSet, memory driver (default: serialized) | 4,659 | 2,857 – 5,702 |
| cacheable | 2.5.0 | getOrSet, in-memory primary | 13,764 | 9,925 – 16,303 |
| cache-manager | 7.2.9 | wrap, Keyv in-memory store | 13,934 | 10,246 – 18,100 |

## Read-through: thundering herd

10,000 concurrent callers ask for one cold key; the loader takes 20 ms, so 20 ms is the floor.

| Library | Version | Setting | ms until every caller has a value (median) | min – max | loader calls |
|---|---|---|---:|---:|---:|
| async-cache-dedupe | 3.4.0 | defined function, memory storage | 25.0 | 24.0 – 26.8 | 1 |
| layered-loader | 17.0.0 | Loader with in-memory cache | 26.5 | 24.4 – 30.0 | 1 |
| **lazy-layers-cache** | 8.0.0 | getOrSet, L1 reference, s3fifo | 31.2 | 30.5 – 38.3 | 1 |
| **lazy-layers-cache** | 8.0.0 | getOrSet, L1 reference, lru | 31.3 | 31.1 – 41.5 | 1 |
| **lazy-layers-cache** | 8.0.0 | getOrSet, L1 reference, sieve | 32.7 | 31.1 – 37.0 | 1 |
| **lazy-layers-cache** | 8.0.0 | getOrSet, L1 encoded, s3fifo | 32.9 | 31.1 – 38.6 | 1 |
| cache-manager | 7.2.9 | wrap, Keyv in-memory store | 43.3 | 35.8 – 108 | 1 |
| @epic-web/cachified | 5.6.3 | cachified with an lru-cache store | 62.7 | 45.4 – 97.0 | 1 |
| bentocache | 1.6.1 | getOrSet, memory driver (default: serialized) | 135 | 130 – 251 | 1 |
| bentocache | 1.6.1 | getOrSet, memory driver, serialize: false | 142 | 92.4 – 329 | 1 |
| cacheable | 2.5.0 | getOrSet, in-memory primary | 210 | 102 – 3,072 | 1 |

## Read-through: skewed traffic

Zipf α = 1.0 over 100,000 keys, capacity 10%; 300,000 awaited getOrSet calls with an instant loader.

| Library | Version | Setting | ns per call (median) | min – max | hit ratio | loader calls |
|---|---|---|---:|---:|---:|---:|
| layered-loader | 17.0.0 | Loader with in-memory cache | 1,273 | 874 – 1,452 | 72.85% | 81,442 |
| @epic-web/cachified | 5.6.3 | cachified with an lru-cache store | 2,278 | 2,130 – 2,753 | 72.85% | 81,442 |
| async-cache-dedupe | 3.4.0 | defined function, memory storage | 2,978 | 1,844 – 3,698 | 72.85% | 81,442 |
| **lazy-layers-cache** | 8.0.0 | getOrSet, L1 reference, sieve | 3,998 | 3,489 – 4,591 | 75.41% | 73,757 |
| bentocache | 1.6.1 | getOrSet, memory driver, serialize: false | 4,658 | 4,059 – 6,398 | 72.85% | 81,442 |
| **lazy-layers-cache** | 8.0.0 | getOrSet, L1 reference, lru | 4,733 | 3,755 – 5,585 | 72.85% | 81,442 |
| **lazy-layers-cache** | 8.0.0 | getOrSet, L1 reference, s3fifo | 6,096 | 3,691 – 7,559 | 75.89% | 72,341 |
| bentocache | 1.6.1 | getOrSet, memory driver (default: serialized) | 7,823 | 6,473 – 10,563 | 72.85% | 81,442 |
| **lazy-layers-cache** | 8.0.0 | getOrSet, L1 encoded, s3fifo | 7,887 | 6,912 – 8,312 | 75.89% | 72,341 |
| cacheable | 2.5.0 | getOrSet, in-memory primary | 23,854 | 23,169 – 29,707 | 72.85% | 81,442 |
| cache-manager | 7.2.9 | wrap, Keyv in-memory store | 24,605 | 23,039 – 26,832 | 72.85% | 81,442 |

## Not measured here

- Shared-tier (Redis) latency and multi-instance behaviour.
- Production traces; all traffic is synthetic.
- Throughput under many concurrent connections.

