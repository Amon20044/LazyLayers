# Competitor benchmarks

Generated 2026-11-12 by `node benchmarks/competitors/run.mjs` on Apple M5 (10 logical CPUs), Node v24.21.0, Darwin 27.0.0. Each cell is the median of 5 runs, each in a fresh process; libraries are interleaved within every round. Raw data: [`competitors.json`](competitors.json).

Mean one-minute load average during the run: 2.8 on 10 logical CPUs. The machine was mostly idle.

Each library is configured as its documentation shows for an in-memory cache with an entry limit; where a non-default setting is notably faster it appears as a separate row. lazy-layers `encoded` rows decode a private copy of a ~1 KiB record on every hit; every other in-memory library, and lazy-layers `reference` rows, return the stored object.

## In-memory: warm hit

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

## In-memory: insert into a full cache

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

## In-memory: skewed traffic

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

## In-memory: retained memory

100,000 entries with a small object value; heap, external and array buffers after GC.

| Library | Version | Setting | bytes per entry (median) | min – max | 
|---|---|---|---:|---:|
| Map | v24.21.0 | no eviction, no TTL (ceiling) | 28.7 | 28.7 – 28.7 |
| lru-cache | 11.5.3 | max | 69.1 | 69.1 – 69.3 |
| @isaacs/ttlcache | 2.1.5 | max, ttl | 76.2 | 76.1 – 76.3 |
| quick-lru | 7.3.0 | maxSize | 76.8 | 76.8 – 76.9 |
| mnemonist | 0.40.8 | LRUCache | 95.0 | 95.0 – 95.0 |
| tiny-lru | 13.1.1 | lru(max) | 127 | 127 – 127 |
| toad-cache | 3.7.4 | Lru | 143 | 143 – 143 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore reference, lru | 143 | 143 – 143 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore reference, sieve | 145 | 145 – 145 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore encoded, lru | 345 | 345 – 345 |
| **lazy-layers-cache** | 8.0.0 | MemoryStore encoded, sieve | 347 | 347 – 347 |

## Read-through: warm hit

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

## Read-through: thundering herd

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

## Read-through: skewed traffic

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

## Not measured here

- Shared-tier (Redis) latency and multi-instance behaviour.
- Production traces; all traffic is synthetic.
- Throughput under many concurrent connections.

