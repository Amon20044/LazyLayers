# What the faster libraries do, and what we took from them

The libraries that beat Lazy Layers somewhere in [BENCHMARKS.md](../../BENCHMARKS.md), read at the
versions the benchmarks pin. `node research/competitors/sync.mjs` copies their source into
`./packages` (gitignored) after `npm ci` in `benchmarks/competitors`.

Each entry says how the library does the operation it is fast at, its cost in time and memory, and
what Lazy Layers did with the idea. Complexity is per operation, *n* entries resident.

## In-memory caches

### quick-lru 7.3.0: fastest insert

- **How:** two `Map`s, "new" and "old" (the hashlru scheme). A write goes into the new map; when it
  reaches `maxSize`, the old map is dropped whole and the new one becomes old. A read found in the
  old map moves the key to the new one.
- **Cost:** O(1) per write with no per-entry eviction work at all: the garbage collector frees a
  whole generation at once.
- **Catch:** it holds up to **2 × `maxSize`** entries (both generations), and eviction is by
  generation, not by recency. Its 76.6% hit ratio against LRU's 73.6% on the Zipf benchmark comes
  from holding up to twice as many entries, not from a better policy.
- **Taken:** nothing directly. A cache with a byte budget cannot hold twice its limit, and bulk
  generation drops would make memory accounting jump by half the cache at a time.

### lru-cache 11.5.3: fast, small LRU

- **How:** one `Map` from key to an integer index; keys, values and the two links live in arrays
  indexed by it (`Uint32Array` links sized to `max`), and a free-index stack reuses slots.
- **Cost:** O(1) get and set, about 69 bytes per entry, no object per entry.
- **Taken:** this is the design of the Lazy Layers slot table, with typed-array links shared by
  every policy. 8.0 went further on memory: the free list now lives in a freed slot's own
  byte-count field instead of a separate array, and S3-FIFO's two queues share one pair of link
  arrays, since an entry is only ever in one.

### @isaacs/ttlcache 2.1.5: fastest hit

- **How:** a `Map` lookup plus a TTL check; expiry is bucketed by time rather than tracked per read.
- **Cost:** a hit is one map lookup. It keeps no recency order at all, so it evicts by insertion
  time, which is why its hit ratio is the lowest measured (70.0%).
- **Taken:** the Lazy Layers hit path already does only a map lookup, an expiry check and a one-bit
  or two-bit counter update (S3-FIFO and SIEVE move nothing on a hit).

### mnemonist, tiny-lru, toad-cache

Linked LRUs, with typed-array links (mnemonist) or object nodes (tiny-lru, toad-cache). Nothing
here that lru-cache does not do at least as well.

## Read-through caches

### layered-loader 17.0.0: fastest miss

- **How:** a miss checks the in-memory cache (toad-cache), then a `runningLoads` map. A new load
  stores its promise there and attaches one `.then` that writes the value to memory and deletes
  the map entry, unless the entry was replaced meanwhile (an invalidation during the load).
- **Cost:** about two map operations and one promise chain per miss. No timeout, abort, origin
  limit, memory accounting, stale fallback, cross-process lock or event bus on the path.
- **Taken:**
  - **Fewer promises.** A Lazy Layers miss went through about fifteen async functions; it now goes
    through three, plus the timeout's own promise. `getOrSet` hands back the leader's own promise instead of wrapping it, the
    leader's cleanup moved into the load itself, and writes to the built-in L1 complete
    synchronously instead of through four awaited functions.
  - **No L2, no L2 work.** With no shared tier, a key just missed in L1 is not "read" again and
    takes no guard.
  - **Supersession without a map per key.** layered-loader compares its running-load entry; Lazy
    Layers now notes a per-key counter in a fixed hashed table (`KeyRevisions`) instead of
    creating and deleting a map entry, and charging memory for it, around every operation.
- **Not taken:** dropping timeouts, the origin gate, fail-safe snapshots or memory accounting.
  They are what a production cache needs and layered-loader's in-memory path does not provide.

### async-cache-dedupe 3.4.0: fastest herd

- **How:** a `Map` from a serialized key to the pending promise; followers return that promise.
- **Cost:** one map lookup per follower.
- **Taken:** a Lazy Layers follower already allocates nothing (it is counted in blocks). 8.0 stopped
  allocating a fresh options object for calls that pass none, and stopped validating it.

## Timeouts without timers

No competitor puts a timeout on every load. Lazy Layers does (10 s by default), so it needs one
that costs nothing when the load is fast. The earlier attempt waited up to 16 microtask turns
before arming a timer; measured, the turns cost more than the timer. Loads are now noted in an
array and one shared `setImmediate` arms a timer and an abort listener only for those still running
when the event loop turns, for whatever time each has left (`src/cache/loadTimeout.ts`). A load from
memory costs one array slot.

## Data structures replaced in 8.0

| Structure | Was | Now | Why |
| --- | --- | --- | --- |
| S3-FIFO ghost queue | JS arrays plus `Map<number, number>` | ring buffer and open-addressing table in typed arrays, backward-shift deletion | No boxing of 32-bit hashes, no allocation, O(1); and the old arrays grew without bound when ghost hits kept the live count low |
| Fail-safe snapshot order | the map's own iteration order | a ring of (key, sequence) beside the map | Reading a FIFO map's oldest entry skips every deleted hole V8 has not compacted: O(n) per eviction |
| Key supersession | `Map` entry per key in flight, charged to the budget | fixed table of 4,096 counters indexed by a hash of the key | One hash and one array read; a shared counter can only make the cache more conservative |
| Loader timeout | 16 microtask turns, then a timer | shared `setImmediate` arming | Turns cost 440–800 ns; arming none costs an array push |
| Reference-mode sizing | rough walk, 0.25×–3× off | V8 layout model, within 3% | Accurate, and with the type checks reordered, also faster than the rough walk |
