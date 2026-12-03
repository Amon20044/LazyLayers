/**
 * Questions shown at the end of each subpage and emitted as FAQPage data from
 * the same objects, so the visible answer and the structured answer never drift.
 * Answers are taken from the docs' frontmatter FAQs and BENCHMARKS.md.
 * `code` in backticks renders as <code> on the page and as plain text in JSON-LD.
 */
export type QA = { q: string; a: string };

export const PAGE_FAQS: Record<string, QA[]> = {
  benchmarks: [
    {
      q: 'How many requests per second can one Node.js process serve with LazyLayers?',
      a: 'In our run, one process served 1,000,000 requests at 47,058 per second, using 16 µs of server CPU per request and 75.5% of one Apple M5 core on average. Without a cache, the same API managed 4,394 per second because every request waited for a 10-connection database pool. Your route’s own CPU adds to the 16 µs.',
    },
    {
      q: 'How many database queries do one million callers on one cold key cause?',
      a: 'One. 1,000,000 concurrent callers across 10 processes sharing Redis made one loader call, and the other 999,999 received its value within 206.4 ms. Raise `inflight.maxWaiters` above the default of 10,000 per process for herds that large.',
    },
    {
      q: 'How many database queries does the cache save under load?',
      a: 'From a cold start, 1,000,000 requests made 98,515 database queries instead of 1,000,000, which is 90% fewer. 73.4% of reads were answered from L1, 10.5% from Redis, 7.1% by joining a load already in flight, and 8.9% by the database.',
    },
    {
      q: 'How many Redis round trips does a cache miss cost?',
      a: 'Two with RedisStore’s v2 key layout, with or without the lock. One script reads the key and takes its lease when it is empty, and one publishes the value and releases the lease. 0.7.0 took seven with the lock.',
    },
    {
      q: 'How much memory does LazyLayers use under load?',
      a: 'Peak RSS was 286.5 MB with an L1 capped at 20,000 entries and 64 MB, against 170.2 MB without a cache. Budget about 290 MB per process at that L1 size.',
    },
  ],
  compare: [
    {
      q: 'Is LazyLayers faster than bentocache?',
      a: 'On a warm hit and under a herd, yes, in the in-process read-through benchmark in BENCHMARKS.md: 180 ns per hit in reference mode (1,504 ns encoded) against 1,120 ns for bentocache with `serialize: false` (2,429 ns by default), and 30.2 ms against 89.8 ms for 10,000 callers on one cold key. On skewed traffic with misses, bentocache with `serialize: false` was slightly faster per call, 1,936 against 2,011 ns, while LazyLayers hit more keys.',
    },
    {
      q: 'Should I use lru-cache or LazyLayers?',
      a: 'Use lru-cache, quick-lru or @isaacs/ttlcache when you need a bounded in-memory map and nothing more. They insert faster and hold less per entry. Use LazyLayers when you need read-through loading, stampede protection, a shared L2 or invalidation across instances.',
    },
    {
      q: 'Which read-through cache has the lowest overhead on one process?',
      a: 'layered-loader and async-cache-dedupe: 435 and 911 ns per call on skewed traffic in BENCHMARKS.md, against 2,011 ns for LazyLayers in reference mode, which spends more on bookkeeping that pays off with several processes.',
    },
    {
      q: 'What does LazyLayers describe that bentocache’s README does not?',
      a: 'One load per key across processes with a Redis lease, waking waiting servers when that load finishes, warming peers’ L1 with the loaded value, pattern invalidation, batch loads, an L1 limited by bytes that shrinks under memory pressure, a choice of eviction policy, and Cloudflare Workers support. A missing entry in a README is not proof a library lacks the feature. bentocache’s README describes more storage drivers: SQL, DynamoDB, file, Upstash and Vercel KV.',
    },
  ],
  cloudflare: [
    {
      q: 'Does Cloudflare KV give cross-instance stampede protection?',
      a: 'No. KV has no atomic lease, so `getOrSet` deduplicates loads only within one Worker cache object or one Node.js process. Use Redis L2, or Durable Objects through `lazy-layers-cache/coordination`, when one load per key across instances matters.',
    },
    {
      q: 'How fresh is data cached in Cloudflare KV?',
      a: 'KV is eventually consistent. A write or delete can stay invisible in another location for 60 seconds or more, so use this setup for data whose freshness budget allows that delay.',
    },
    {
      q: 'Does a Cloudflare Queue invalidate every Worker’s L1?',
      a: 'No. A Queue delivers each message to one consumer, which repeats the KV deletion and retries failures. Each isolate’s L1 ages out by its own TTL.',
    },
    {
      q: 'Does the coordination entry point work in Cloudflare Workers?',
      a: 'Yes. It loads no Redis, NATS, RabbitMQ or native compression code, so it bundles for Workers as it is, and every operation is atomic.',
    },
  ],
  distributed: [
    {
      q: 'What is a cache stampede?',
      a: 'A cache stampede, or thundering herd, is many concurrent requests missing the same key at once, for example when a popular key expires or after a deploy, and all sending the same query to the database. The extra load slows the origin, which widens the window and lets more callers in.',
    },
    {
      q: 'Does in-flight deduplication work across several servers?',
      a: 'Not on its own. It is per process, so four servers each make one loader call. With Redis L2, `getOrSet` also takes a per-key lease, so one instance loads the key and the others wait. With an event bus they are woken when the load finishes. Without one they poll every `pollMs`.',
    },
    {
      q: 'Is the distributed lease an exactly-once guarantee?',
      a: 'No. It is stampede protection. Redis failover, process pauses and loaders that ignore their abort signal can still allow overlapping origin work, so keep loaders read-only and pass the supplied `AbortSignal` to your database client.',
    },
    {
      q: 'Should I invalidate before or after the database write?',
      a: 'After it commits. Invalidating first lets a concurrent loader read the old row and cache it again. Invalidation is separate from the database transaction, so an application that must retry a failed invalidation needs durable delivery of its own.',
    },
    {
      q: 'Is there a shared L2 cache with MongoDB?',
      a: 'No. With MongoDB each instance keeps its own L1, and change streams carry invalidations between them. The Durable Object backend does provide a shared cache tier.',
    },
  ],
  memory: [
    {
      q: 'Why is S3-FIFO the default instead of LRU?',
      a: 'On the policy matrix in BENCHMARKS.md it had the lowest mean miss ratio of the built-in policies, missed up to 14.18 points less than LRU, and was never more than 4.45 points behind it. Choose `lru` when the whole popular set is replaced at once and fits in the cache.',
    },
    {
      q: 'What hit ratio does it reach on skewed traffic?',
      a: 'On Zipf α = 1.0 traffic over 100,000 keys with room for 10% of them, the in-memory store hit 78.23% with S3-FIFO, against 76.64% for quick-lru, which holds up to twice its configured size, and 73.59% for lru-cache.',
    },
    {
      q: 'Should I use encoded or reference mode?',
      a: 'Encoded, the default, stores bytes and decodes a private copy on every hit, so callers cannot change each other’s values. A warm L1 `get()` measured 1,141 ns. Reference mode stores the object and returns it, 120 ns in the same benchmark. Use it when callers treat values as read-only.',
    },
    {
      q: 'How much memory does each entry use?',
      a: 'In BENCHMARKS.md, 100,000 small entries retained 76.1 bytes each in encoded mode with LRU and 98.4 with S3-FIFO. Reference mode retained 74.5 and 96.8, and lru-cache 57.1. The difference is the expiry time, charged bytes and payload size each LazyLayers entry keeps, and S3-FIFO’s queue state.',
    },
  ],
};
