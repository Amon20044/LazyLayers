import { definition, npmUrl, packageVersion, repositoryUrl, siteUrl } from './seo';

/** The opening of /llms.txt and /llms-full.txt: what the package is, in a form that can be quoted. */
export function llmsHeader(): string {
  return `# lazy-layers-cache

> ${definition}

## getOrSet

\`\`\`ts
import { setupCache } from 'lazy-layers-cache';

interface User {
  id: string;
  name: string;
}

// Memory only. Use redis: { required: true } with REDIS_URL to share values across servers.
const cache = await setupCache<string, User>({ namespace: 'users-api', redis: false });

// Reads memory, then any warm tier, then Redis or KV, then calls the loader on a miss.
const user = await cache.getOrSet('tenant:42:user:7', () => db.users.findById('7'));
\`\`\`

\`getOrSet(key, loader, options?)\` returns \`Promise<V | undefined>\`. Concurrent callers for one key share one loader call in a process, and with Redis one server loads for the fleet. \`getOrSetMany\`, \`getMany\`, \`setMany\` and \`deleteMany\` batch the same work.

## Pattern invalidation

\`\`\`ts
await cache.invalidateByPattern('tenant:42:*'); // every layer, every instance on the event bus
await cache.invalidate('tenant:42:user:7');
await cache.invalidateTags(['tenant:42']);
\`\`\`

With Redis, 500 keys cost 8 script calls instead of 500 (one Lua script per 64 keys), and a pattern invalidation of 500 keys took 1.9 ms instead of 36.3 ms in 9.0 (BENCHMARKS.md).

## Facts

- Current release: ${packageVersion}. MIT license. TypeScript, ESM and CommonJS. One runtime dependency (msgpackr).
- Runs on Node.js 22 or later and on Cloudflare Workers (\`lazy-layers-cache/cloudflare\`).
- Install: \`npm install lazy-layers-cache\`. Redis (\`ioredis\`), RabbitMQ, NATS and native codecs are optional peer dependencies.
- Layers are ordered nearest first, for example \`createCache({ layers: [memory(), memory({ name: 'warm' }), redisLayer({ client })] })\`. Each layer has its own eviction policy, byte limit, TTL cap, deadline and circuit breaker; a slow or failing layer is skipped.
- Invalidations a failed bus did not deliver are resent, and writes an unreachable Redis missed are repaired once it is back.
- Eviction is S3-FIFO by default (LRU, LFU, SIEVE and FIFO available), bounded by entries and bytes.
- Every benchmark number, with how it was measured, is in BENCHMARKS.md: ${repositoryUrl}/blob/main/BENCHMARKS.md

## Key pages

- [Quickstart](${siteUrl}/docs/quickstart): the first getOrSet call, then Redis and invalidation
- [Multi-layer cache](${siteUrl}/docs/concepts/multi-tier): layers, promotion, limits and failure handling
- [Invalidation](${siteUrl}/docs/concepts/invalidation): by key, pattern or tag, across instances
- [Stampede protection](${siteUrl}/docs/guides/stampede-protection): in-flight dedupe and the Redis lease
- [Redis Lua scripts](${siteUrl}/docs/guides/redis-lua-scripts): batching and scripts of your own
- [Cloudflare KV](${siteUrl}/docs/setups/cloudflare-kv): Workers and Node.js with Hono
- [API reference](${siteUrl}/docs/reference/api) and [configuration reference](${siteUrl}/docs/reference/configuration)
- [Comparison with other caches](${siteUrl}/docs/comparison) and [FAQ](${siteUrl}/docs/faq)

Links: [Website](${siteUrl}/) · [Docs](${siteUrl}/docs) · [GitHub](${repositoryUrl}) · [npm](${npmUrl}) · [Full docs as text](${siteUrl}/llms-full.txt)

Append \`.md\` to a docs page URL to read it as Markdown.
`;
}

/** Fumadocs writes links relative to the docs host; make them absolute on the public host. */
export function absoluteLinks(markdown: string): string {
  return markdown.replace(/\]\(\/docs/g, `](${siteUrl}/docs`);
}
