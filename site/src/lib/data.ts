/**
 * Landing-page FAQ. Rendered as HTML and as FAQPage JSON-LD at build time, so
 * the structured data always matches the visible text. Numbers quoted here
 * come from BENCHMARKS.md at the repository root.
 */

export const FAQS = [
  {
    q: 'What is lazy-layers-cache?',
    a: 'lazy-layers-cache is an open-source L1/L2 cache for Node.js and Cloudflare Workers: an in-process L1 in front of a shared L2 (Redis, Cloudflare KV, Durable Objects or MongoDB), read through with getOrSet. It protects the origin from stampedes inside one process and across processes, and tells other instances about invalidations over an event bus. It is MIT-licensed, written in TypeScript, and has one runtime dependency.',
  },
  {
    q: 'How do I prevent cache stampedes in Node.js?',
    a: 'Read through getOrSet(key, loader). Concurrent callers for the same missing key share one loader call in the process, and with Redis L2 a per-key lease lets one instance load the key while the others wait to be woken over the event bus. In BENCHMARKS.md, 10,000 concurrent callers on one cold key with a 20 ms loader ran it once and were all served in 30.8 ms.',
  },
  {
    q: 'How do I cache with Redis and an in-memory L1 in Node.js?',
    a: 'Install lazy-layers-cache and ioredis, set REDIS_URL, and create one cache per process with setupCache({ namespace, redis: { required: true } }). That gives each instance its own in-memory L1 in front of a shared Redis L2, with Redis Pub/Sub carrying invalidations. Read with getOrSet and call invalidate(key) after each committed database write.',
  },
  {
    q: 'Do I need Redis to use it?',
    a: 'No. In one process, setupCache({ namespace, redis: false }) runs an in-memory L1 only. For several instances you can use Redis, Cloudflare KV, or the coordination entry point, which keeps locks, counters, rate limits and invalidation in Cloudflare Durable Objects or MongoDB.',
  },
  {
    q: 'How do other servers learn that a cached value changed?',
    a: 'invalidate, invalidateByPattern and invalidateTags publish a delete on an event bus, and every peer drops its own L1 copy. Supported buses are Redis Pub/Sub, RabbitMQ, NATS Core, NATS JetStream, Durable Object RPC and MongoDB change streams. A freshly loaded value can also be broadcast, so peers serve it without querying the database.',
  },
  {
    q: 'Does it work on Cloudflare Workers and Cloudflare KV?',
    a: 'Yes. lazy-layers-cache/cloudflare is a Worker-safe entry point: getOrSet checks an optional isolate L1, then a KV binding, then your loader, and works with Hono. A Node.js service reads the same KV records through Cloudflare\'s REST API. KV is eventually consistent and has no atomic lease, so loads are deduplicated only within one Worker cache object or process.',
  },
  {
    q: 'What happens when Redis or the database fails?',
    a: 'The cache fails open: a Redis error becomes a miss and the loader runs, and circuit breakers stop repeated calls to the failing dependency. When the loader itself fails or times out, fail-safe serves a recent value, for 30 seconds past expiry by default. A request still fails when no eligible stale value exists.',
  },
  {
    q: 'Which eviction policy does it use, and how much memory does it take?',
    a: 'S3-FIFO by default, with LRU, SIEVE and FIFO available; on Zipf traffic the in-memory store hit 78.23% with S3-FIFO against 73.59% for lru-cache. L1 is limited by entries and by bytes (20% of effective memory by default) and gives memory back when the heap or the process nears its limit. A small encoded entry retained 76.1 bytes with LRU and 98.4 with S3-FIFO.',
  },
  {
    q: 'Does it support stale-while-revalidate, early refresh and tag invalidation?',
    a: 'Yes. staleWhileRevalidate returns a recently expired value at once and refreshes the key in the background, and earlyRefresh reloads a popular key before it expires. Values stored with { tags } are invalidated together with invalidateTags, in every layer and on every instance, without scanning keys.',
  },
  {
    q: 'How does it compare with bentocache, cache-manager and lru-cache?',
    a: 'In the read-through benchmark in BENCHMARKS.md, a warm hit cost 180 ns in reference mode against 1,120 ns for bentocache with serialize: false and 9,337 ns for cache-manager. Of the libraries compared, it is the only one whose README describes a cross-process load lease and an L1 limited by bytes. lru-cache and quick-lru insert faster and hold less per entry, and are the better choice when you need only a bounded in-memory map.',
  },
  {
    q: 'Which Node.js versions and module formats does it support?',
    a: 'Node.js 20 or 22+; use 22+ with NATS, because its current transitive dependency declares that minimum. The package ships ESM, CommonJS and TypeScript declarations. Redis, RabbitMQ, NATS and native compression are optional peer dependencies you install only when you use them.',
  },
  {
    q: 'How do I upgrade from 0.7 to 8.0?',
    a: 'Wire formats are unchanged, so 0.7 and 8.0 instances can share Redis and an event bus during a rolling deploy. Install the integrations you use, such as ioredis, because they are now optional peer dependencies, and configure dashboard credentials if you relied on the old defaults. MIGRATION.md lists every change.',
  },
];
