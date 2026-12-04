import packageMetadata from '../../../package.json';

/** The public origin. The docs are served under /docs on this host. */
export const siteUrl = 'https://lazy-layers-cache.vercel.app';
export const packageName = 'lazy-layers-cache';
export const packageVersion: string = packageMetadata.version;
export const repositoryUrl = 'https://github.com/Amon20044/LazyLayers';
export const npmUrl = 'https://www.npmjs.com/package/lazy-layers-cache';

/** One-sentence definition, used wherever a page needs to say what the package is. */
export const definition =
  'lazy-layers-cache is an open-source multi-layer cache for Node.js and Cloudflare Workers: an ordered stack of cache layers (in-process memory, more memory tiers, Redis, Cloudflare KV, a Durable Object tier or a store you write), read through with one getOrSet call, with stampede protection inside one process and across a fleet, and invalidation over an event bus.';

const softwareId = `${siteUrl}/#software`;
const websiteId = `${siteUrl}/#website`;
const authorId = `${siteUrl}/#author`;

const author = {
  '@type': 'Person',
  '@id': authorId,
  name: 'Amon20044',
  url: 'https://github.com/Amon20044',
};

/** A short reference to the package, for pages that are about it. */
export const softwareReference = {
  '@type': 'SoftwareSourceCode',
  '@id': softwareId,
  name: packageName,
  url: `${siteUrl}/`,
};

/** The full description of the package, on the pages that introduce or compare it. */
export const softwareEntity = {
  '@type': ['SoftwareSourceCode', 'SoftwareApplication'],
  '@id': softwareId,
  name: packageName,
  alternateName: ['LazyLayers', 'Lazy Layers'],
  description: definition,
  url: `${siteUrl}/`,
  codeRepository: repositoryUrl,
  downloadUrl: npmUrl,
  installUrl: npmUrl,
  softwareVersion: packageVersion,
  programmingLanguage: ['TypeScript', 'JavaScript'],
  runtimePlatform: ['Node.js 22+', 'Cloudflare Workers'],
  applicationCategory: 'DeveloperApplication',
  applicationSubCategory: 'Caching library',
  operatingSystem: 'Any platform that runs Node.js 22 or later, or Cloudflare Workers',
  license: 'https://opensource.org/licenses/MIT',
  isAccessibleForFree: true,
  offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
  documentation: `${siteUrl}/docs`,
  releaseNotes: `${repositoryUrl}/blob/main/CHANGELOG.md`,
  keywords: [
    'Node.js cache',
    'multi-layer cache',
    'multi-tier cache',
    'L1/L2 cache',
    'Redis cache',
    'in-memory cache',
    'read-through cache',
    'cache stampede protection',
    'cache invalidation',
    'Cloudflare Workers cache',
    'Cloudflare KV',
    'stale-while-revalidate',
    'S3-FIFO',
    'Redis Lua scripts',
    'Redis Streams outbox',
  ],
  featureList: [
    'Any number of cache layers, each with its own eviction policy, byte limit, TTL cap, deadline and circuit breaker',
    'In-process memory in front of Redis, Cloudflare KV, a Durable Object tier, MongoDB coordination or a custom store',
    'getOrSet read-through loading, with batch loads through getOrSetMany',
    'Stampede protection in one process and across a fleet with a Redis lease',
    'Redis calls issued together run as one Lua script per 64 keys; Lua scripts of your own run fenced with runScript',
    'Invalidation by key, pattern or tag over Redis Pub/Sub, a Redis Streams outbox, RabbitMQ, NATS, Durable Objects or MongoDB change streams',
    'Invalidations the bus missed are resent, and writes Redis missed are repaired once it is back',
    'Fail-safe stale serving, stale-while-revalidate, early refresh and adaptive TTL',
    'S3-FIFO eviction by default; LRU, LFU, SIEVE, FIFO and custom policies',
    'Large values compressed off the main thread',
    'Prometheus metrics, a live dashboard, and every cache event on node:diagnostics_channel for tracers',
    'One runtime dependency (msgpackr)',
  ],

  author: { '@id': authorId },
  publisher: { '@id': authorId },
  sameAs: [repositoryUrl, npmUrl],
};

export interface FaqItem {
  q: string;
  a: string;
}

export interface HowToData {
  name: string;
  description?: string;
  steps: { name: string; text: string }[];
}

interface ArticleInput {
  url: string;
  title: string;
  description?: string;
  image: string;
  dateModified?: Date;
  isIndex: boolean;
  includeSoftware: boolean;
  faq?: FaqItem[];
  howto?: HowToData;
}

/** Inline code marks read as noise in structured data. */
export function plainText(text: string): string {
  return text.replace(/`([^`]+)`/g, '$1');
}

export function absoluteUrl(path: string): string {
  return path.startsWith('http') ? path : `${siteUrl}${path}`;
}

/** The JSON-LD graph for one documentation page. */
export function docsPageGraph(input: ArticleInput): Record<string, unknown> {
  const url = absoluteUrl(input.url);
  const graph: Record<string, unknown>[] = [];

  graph.push({
    '@type': 'TechArticle',
    '@id': `${url}#article`,
    headline: input.title.slice(0, 110),
    ...(input.description ? { description: input.description } : {}),
    url,
    mainEntityOfPage: url,
    image: absoluteUrl(input.image),
    inLanguage: 'en',
    ...(input.dateModified ? { dateModified: input.dateModified.toISOString() } : {}),
    author,
    publisher: { '@id': authorId },
    isPartOf: { '@type': 'WebSite', '@id': websiteId, name: packageName, url: `${siteUrl}/` },
    about: input.includeSoftware ? { '@id': softwareId } : softwareReference,
    ...(input.faq?.length ? { hasPart: { '@id': `${url}#faq` } } : {}),
  });

  const crumbs = [
    { name: packageName, item: `${siteUrl}/` },
    { name: 'Docs', item: `${siteUrl}/docs` },
  ];
  if (!input.isIndex) crumbs.push({ name: input.title, item: url });
  graph.push({
    '@type': 'BreadcrumbList',
    '@id': `${url}#breadcrumb`,
    itemListElement: crumbs.map((crumb, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: crumb.name,
      item: crumb.item,
    })),
  });

  if (input.faq?.length) {
    graph.push({
      '@type': 'FAQPage',
      '@id': `${url}#faq`,
      url,
      mainEntity: input.faq.map((item) => ({
        '@type': 'Question',
        name: plainText(item.q),
        acceptedAnswer: { '@type': 'Answer', text: plainText(item.a) },
      })),
    });
  }

  if (input.howto) {
    graph.push({
      '@type': 'HowTo',
      '@id': `${url}#howto`,
      name: input.howto.name,
      ...(input.howto.description ? { description: plainText(input.howto.description) } : {}),
      url,
      step: input.howto.steps.map((step, index) => ({
        '@type': 'HowToStep',
        position: index + 1,
        name: plainText(step.name),
        text: plainText(step.text),
      })),
    });
  }

  if (input.includeSoftware) {
    graph.push({ ...softwareEntity, author, publisher: { '@id': authorId } });
  }

  return { '@context': 'https://schema.org', '@graph': graph };
}

/** Serialize JSON-LD for a script tag, so no value can close the tag early. */
export function serializeJsonLd(data: unknown): string {
  return JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}
