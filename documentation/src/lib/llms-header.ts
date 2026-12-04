import { definition, npmUrl, packageVersion, repositoryUrl, siteUrl } from './seo';

/** The opening of /llms.txt and /llms-full.txt: what the package is, in a form that can be quoted. */
export function llmsHeader(): string {
  return `# lazy-layers-cache

> ${definition}

- Current release: ${packageVersion}. MIT license. TypeScript, ESM and CommonJS. One runtime dependency (msgpackr).
- Runs on Node.js 22 or later and on Cloudflare Workers (\`lazy-layers-cache/cloudflare\`).
- Install: \`npm install lazy-layers-cache\`. Redis (\`ioredis\`), RabbitMQ, NATS and native codecs are optional peer dependencies.
- Build a cache from layers, nearest first: \`createCache({ layers: [memory(), memory({ name: 'warm' }), redisLayer({ client })] })\`. Each layer has its own eviction policy, byte limit, TTL cap, deadline and circuit breaker; a slow or failing layer is skipped.
- Read through with \`getOrSet(key, loader)\`; invalidate with \`invalidate(key)\`, \`invalidateByPattern('tenant:42:*')\` or \`invalidateTags([...])\`.
- With Redis, reads, writes and deletes issued together run as one Lua script per 64 keys; \`cache.runScript(name, keys, args)\` runs Lua scripts of your own on cache keys.
- Invalidations a failed bus did not deliver are resent, and writes an unreachable Redis missed are repaired once it is back. Tested with six servers under Redis pauses, Sentinel and Cluster failovers, and a crashed lease holder.
- Eviction is S3-FIFO by default (LRU, LFU, SIEVE, FIFO available), bounded by entries and bytes, and memory shrinks under process memory pressure.
- Every benchmark number, with how it was measured, is in BENCHMARKS.md: ${repositoryUrl}/blob/main/BENCHMARKS.md

Links: [Website](${siteUrl}/) · [Docs](${siteUrl}/docs) · [GitHub](${repositoryUrl}) · [npm](${npmUrl}) · [Full docs as text](${siteUrl}/llms-full.txt)

Append \`.md\` to a docs page URL to read it as Markdown.
`;
}

/** Fumadocs writes links relative to the docs host; make them absolute on the public host. */
export function absoluteLinks(markdown: string): string {
  return markdown.replace(/\]\(\/docs/g, `](${siteUrl}/docs`);
}
