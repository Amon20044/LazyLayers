/**
 * Landing-page FAQ. Rendered as HTML and as FAQPage JSON-LD at build time.
 * Numbers quoted here come from BENCHMARKS.md at the repository root.
 */

export const FAQS = [
  {
    q: 'Does getOrSet handle a thundering herd after cache expiry?',
    a: 'Yes. Cold starts and expired keys use the same protection. Concurrent callers share an in-flight load, and with Redis L2 one server loads while the others wait, at two Redis round trips per miss. With an event bus, waiting servers get the value about 0.8 ms after the load ends. If only L1 expires, a live L2 value refills it without calling your loader. No lock configuration is required.',
  },
  {
    q: 'What if refreshing a key takes longer than expected?',
    a: 'Redis locks renew automatically while the load is active. Other instances wait for the shared result, with a budget derived from the lock TTL and loader timeout. If that wait expires, getOrSet serves eligible stale data or throws DistributedLockTimeoutError instead of starting an unlocked load. Detected lock loss aborts the loader signal. This reduces duplicate work but cannot guarantee exactly-once execution during outages or when a loader ignores cancellation.',
  },
  {
    q: 'What problem does cross-instance invalidation solve?',
    a: 'Every application instance keeps its own fast in-process L1 cache. When one instance updates or deletes a record, other instances would otherwise continue serving their stale local copy until its TTL expires. An invalidation bus notifies peer instances immediately, reducing the stale window to network propagation latency.',
  },
  {
    q: 'What is the difference between invalidation and L1 priming?',
    a: 'Invalidation is delete-only: peers receive a key deletion event, drop the local entry, and reload it from L2 or database on their next read. Priming goes further: when a getOrSet loader resolves, the loaded value is broadcast so peers can warm their local L1 directly without executing the database loader. Set broadcastSet: false if you prefer delete-only fanout.',
  },
  {
    q: 'How does LazyLayers handle out-of-order and duplicate events?',
    a: 'LazyLayers uses three distinct checks: (1) Event deduplication by ID with an LRU ring-buffer catches redeliveries on durable brokers; (2) Source filtering ignores self-broadcasts; (3) Per-key generation counters reject incoming events that are older than the local state, preventing stale sets from overwriting newer deletes.',
  },
  {
    q: 'What is the difference between encoded and reference mode?',
    a: 'Encoded mode, the default, keeps each L1 value as MessagePack and decodes a private copy on every hit, about 1.5 µs for a 1 KiB record, so a caller can never change the cached value by accident. Reference mode keeps the object itself and returns it as is: a warm read-through hit costs about 180 ns, the fastest of the libraries benchmarked. Use reference mode when callers do not modify values; freezeValues makes that a guarantee.',
  },
  {
    q: 'How does size-tiered compression decide which codec to use?',
    a: 'Under 256 bytes: plain MessagePack, because compression makes small values bigger. From 256 bytes to 4 KB: LZ4, which is fast and stores fewer bytes than Zstd at that size. From 4 KB: Zstd, where the extra savings are worth the CPU. On Node 20, which has no built-in Zstd, the top tier falls back to LZ4.',
  },
  {
    q: 'Do I have to run Redis or an event bus to use LazyLayers?',
    a: 'No. Start with an in-process cache, which evicts with S3-FIFO by default. Node.js can add Redis or Cloudflare KV as a shared L2; Workers can use a KV binding. Redis L2 adds one load per key across servers and, with a bus, peer priming. KV has no cross-instance loader lease; an optional Queue retries invalidation in KV. For several instances without Redis, use lazy-layers-cache/coordination.',
  },
  {
    q: 'Can I run several instances without Redis?',
    a: 'Yes. The lazy-layers-cache/coordination entry point keeps shared keys, locks, counters and fixed-window rate limits in Cloudflare Durable Objects (SQLite, strongly consistent) or in MongoDB, and invalidates peer caches over Durable Object RPC or MongoDB change streams. On Workers it also gives a shared L2 cache tier. It loads no Redis, NATS or RabbitMQ code, and the existing API is unchanged.',
  },
  {
    q: 'How do I access the live observability dashboard?',
    a: 'Set observability: true in cache options. LazyLayers serves a lightweight, zero-dependency dashboard at /__lazylayers, protected by a random token printed at startup unless you configure credentials. It includes real-time L1/L2 inspection, an engine panel (eviction policy, memory budget, loads in flight, loader latency), compression savings, and Prometheus metrics at /__lazylayers/metrics.',
  },
  {
    q: 'How does LazyLayers compare with bentocache, cache-manager and cacheable?',
    a: 'In one harness on 2026-11-12, a warm read-through hit cost 180 ns in reference mode, against 220 ns for layered-loader, 1,120 ns for bentocache and over 9,000 ns for cache-manager and cacheable. On skewed traffic the default S3-FIFO policy made 11% fewer loader calls than every other library. It is the only one of them that runs one load per key across servers and wakes the waiting servers when it finishes. Plain LRU maps such as lru-cache insert faster and hold less per entry.',
  },
  {
    q: 'Are the published benchmark numbers reproducible?',
    a: 'Yes. Every number is in BENCHMARKS.md in the repository, with the command, machine, Node version, date and raw output behind it. Competitor runs use pinned versions, a fresh process per measurement, libraries interleaved within each round, and the median of five runs.',
  },
];
