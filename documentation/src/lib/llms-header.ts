import { definition, npmUrl, packageVersion, repositoryUrl, siteUrl } from './seo';

/** The opening of /llms.txt and /llms-full.txt: what the package is, in a form that can be quoted. */
export function llmsHeader(): string {
  return `# lazy-layers-cache

> ${definition}

- Current release: ${packageVersion}. MIT license. TypeScript, ESM and CommonJS. One runtime dependency (msgpackr).
- Runs on Node.js 20 or 22+ and on Cloudflare Workers (\`lazy-layers-cache/cloudflare\`).
- Install: \`npm install lazy-layers-cache\`. Redis (\`ioredis\`), RabbitMQ, NATS and native codecs are optional peer dependencies.
- Read through with \`getOrSet(key, loader)\`; invalidate with \`invalidate(key)\`, \`invalidateByPattern('tenant:42:*')\` or \`invalidateTags([...])\`.
- L1 eviction is S3-FIFO by default (LRU, SIEVE, FIFO available), bounded by entries and bytes, and shrinks under process memory pressure.
- Every benchmark number, with how it was measured, is in BENCHMARKS.md: ${repositoryUrl}/blob/main/BENCHMARKS.md

Links: [Website](${siteUrl}/) · [Docs](${siteUrl}/docs) · [GitHub](${repositoryUrl}) · [npm](${npmUrl}) · [Full docs as text](${siteUrl}/llms-full.txt)

Append \`.md\` to a docs page URL to read it as Markdown.
`;
}

/** Fumadocs writes links relative to the docs host; make them absolute on the public host. */
export function absoluteLinks(markdown: string): string {
  return markdown.replace(/\]\(\/docs/g, `](${siteUrl}/docs`);
}
