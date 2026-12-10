/** The public origin. The docs are served under /docs on this host. */
export const siteUrl = 'https://layerscache.com';
export const packageName = 'lazy-layers-cache';
/** Set in next.config.mjs from the repository's package.json. */
export const packageVersion: string = process.env.PACKAGE_VERSION ?? '';
export const repositoryUrl = 'https://github.com/Amon20044/LazyLayers';
export const npmUrl = 'https://www.npmjs.com/package/lazy-layers-cache';

/** Appended to a page title when the result still fits in a search result. */
export const titleSuffix = ' | LazyLayers';
/** Google shows about 60 characters of a title before cutting it. */
const TITLE_BUDGET = 60;

/** The document title: the page title, branded only when the brand still fits. */
export function documentTitle(title: string): string {
  return title.includes(packageName) || title.includes('LazyLayers') || title.length + titleSuffix.length > TITLE_BUDGET
    ? title
    : `${title}${titleSuffix}`;
}

/** One-sentence definition, used wherever a page needs to say what the package is. */
export const definition =
  'lazy-layers-cache is an open-source multi-layer cache for Node.js and Cloudflare Workers: getOrSet(key, loader) reads memory, then Redis or Cloudflare KV, then your loader, with stampede protection in one process and across a fleet, and invalidateByPattern, invalidate and tags clear stale copies on every instance over an event bus.';

const softwareId = `${siteUrl}/#software`;
const websiteId = `${siteUrl}/#website`;
const authorId = `${siteUrl}/#author`;

const author = {
  '@type': 'Person',
  '@id': authorId,
  name: 'Amon20044',
  url: 'https://github.com/Amon20044',
  sameAs: ['https://github.com/Amon20044'],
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
    'getOrSet',
    'invalidateByPattern',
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
    'Redis alternative',
    'self-hosted cache',
    'distributed in-memory cache',
    'Kubernetes cache',
    'SIEVE',
  ],
  featureList: [
    'getOrSet(key, loader) reads every layer nearest first, then calls your loader on a miss and fills the layers; getOrSetMany does the same for a batch',
    'invalidateByPattern("tenant:42:*"), invalidate(key) and invalidateTags clear a key family from every layer and every instance over an event bus',
    'Redis reads, writes, deletes and pattern invalidations issued together run as one Lua script per 64 keys',
    'Stampede protection in one process and across a fleet with a Redis lease',
    'Any number of cache layers (memory, a compressed warm tier, Redis, Cloudflare KV, a Durable Object tier or a custom store), each with its own eviction policy, byte limit, TTL cap, deadline and circuit breaker',
    'Event buses: Redis Pub/Sub, a Redis Streams outbox, RabbitMQ, NATS, Durable Objects or MongoDB change streams',
    'Invalidations the bus missed are resent, and writes Redis missed are repaired once it is back',
    'Fail-safe stale serving, stale-while-revalidate, early refresh and adaptive TTL',
    'S3-FIFO eviction by default; LRU, LFU, SIEVE, FIFO and custom policies, bounded by entries and bytes',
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
  /** The section index this page sits under, such as Learn caching for /docs/learn/lru-cache. */
  section?: { name: string; url: string };
  /** When the page was first committed (src/generated/published.json). */
  datePublished?: Date;
  /** A Learn caching lesson: typed as a LearningResource too, with its level. */
  lesson?: { level?: string };
  /** The Learn caching index: a free online Course made of these lessons. */
  course?: { name: string; url: string; description?: string }[];
}

/** The course's own level words, mapped to the terms schema.org consumers expect. */
const LEVELS: Record<string, string> = {
  'zero to one': 'Beginner',
  'one to ten': 'Intermediate',
  'ten to a hundred': 'Advanced',
  'all levels': 'All levels',
};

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
    '@type': input.lesson ? ['TechArticle', 'LearningResource'] : 'TechArticle',
    '@id': `${url}#article`,
    headline: input.title.slice(0, 110),
    ...(input.description ? { description: input.description } : {}),
    url,
    mainEntityOfPage: url,
    image: absoluteUrl(input.image),
    inLanguage: 'en',
    ...(input.datePublished ? { datePublished: input.datePublished.toISOString() } : {}),
    ...(input.dateModified ? { dateModified: input.dateModified.toISOString() } : {}),
    ...(input.lesson
      ? {
          learningResourceType: 'Tutorial',
          educationalUse: 'Self-study',
          isAccessibleForFree: true,
          ...(input.lesson.level && LEVELS[input.lesson.level] ? { educationalLevel: LEVELS[input.lesson.level] } : {}),
          isPartOf: { '@id': `${siteUrl}/docs/learn#course` },
        }
      : {}),
    author,
    publisher: { '@id': authorId },
    ...(input.lesson ? {} : { isPartOf: { '@type': 'WebSite', '@id': websiteId, name: packageName, url: `${siteUrl}/` } }),
    about: input.includeSoftware ? { '@id': softwareId } : softwareReference,
    ...(input.faq?.length ? { hasPart: { '@id': `${url}#faq` } } : {}),
  });

  const crumbs = [
    { name: packageName, item: `${siteUrl}/` },
    { name: 'Docs', item: `${siteUrl}/docs` },
  ];
  if (input.section) crumbs.push({ name: input.section.name, item: absoluteUrl(input.section.url) });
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

  if (input.course?.length) {
    graph.push({
      '@type': 'Course',
      '@id': `${url}#course`,
      name: plainText(input.title),
      ...(input.description ? { description: plainText(input.description) } : {}),
      url,
      inLanguage: 'en',
      isAccessibleForFree: true,
      educationalLevel: 'Beginner to advanced',
      teaches: [
        'Cache hits, misses and TTLs',
        'Cache-aside, read-through, write-through and write-back strategies',
        'Cache invalidation',
        'Cache stampede protection',
        'LRU eviction',
        'Redis caching in Node.js',
        'Distributed cache system design',
      ],
      provider: author,
      author,
      offers: { '@type': 'Offer', category: 'Free', price: '0', priceCurrency: 'USD' },
      hasCourseInstance: { '@type': 'CourseInstance', courseMode: 'Online', courseWorkload: 'Self-paced' },
      hasPart: input.course.map((lesson) => ({
        '@type': 'LearningResource',
        name: plainText(lesson.name),
        url: absoluteUrl(lesson.url),
        ...(lesson.description ? { description: plainText(lesson.description) } : {}),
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
