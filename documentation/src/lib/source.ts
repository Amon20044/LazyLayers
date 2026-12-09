import { loader } from 'fumadocs-core/source';
import { lucideIconsPlugin } from 'fumadocs-core/source/lucide-icons';
import { docsContentRoute, docsImageRoute, docsRoute } from './shared';
import { defineDocs } from 'fumadocs-mdx/macro';
import { metaSchema, pageSchema } from 'fumadocs-core/source/schema';
import { z } from 'zod';
import { siteUrl } from './seo';

/**
 * Page frontmatter. On top of the Fumadocs fields:
 * - `seoTitle`: the document title and structured-data headline when the
 *   sidebar title is too short to say what the page answers.
 * - `seoDescription`: the meta and structured-data description, when the
 *   subtitle shown on the page is too short for a search result.
 * - `faq`: questions rendered at the end of the page and as FAQPage data.
 * - `howto`: steps for HowTo data, on pages that are a procedure.
 */
const docsPageSchema = pageSchema.extend({
  seoTitle: z.string().optional(),
  /** The meta description, when the visible subtitle is too short or too terse for a search result. */
  seoDescription: z.string().optional(),
  faq: z.array(z.object({ q: z.string(), a: z.string() })).optional(),
  howto: z
    .object({
      name: z.string(),
      description: z.string().optional(),
      steps: z.array(z.object({ name: z.string(), text: z.string() })).min(2),
    })
    .optional(),
});

const docs = defineDocs({
  dir: 'content/docs',
  docs: {
    schema: docsPageSchema,
    // Dates come from git history, so the build needs a full clone, not a shallow one.
    lastModified: true,
    postprocess: {
      includeProcessedMarkdown: true,
    },
  },
  meta: {
    schema: metaSchema,
  },
});

// See https://fumadocs.dev/docs/headless/source-api for more info
export const source = loader({
  baseUrl: docsRoute,
  source: docs.toFumadocsSource(),
  plugins: [lucideIconsPlugin()],
});

export function getPageImageUrl(page: (typeof source)['$inferPage']) {
  const segments = [...page.slugs, 'image.png'];

  return {
    segments,
    url: '/' + [page.locale, ...docsImageRoute.split('/'), ...segments].filter(Boolean).join('/'),
  };
}

export function getPageMarkdownUrl(page: (typeof source)['$inferPage']) {
  const segments = [...page.slugs, 'content.md'];

  return {
    segments,
    url: '/' + [page.locale, ...docsContentRoute.split('/'), ...segments].filter(Boolean).join('/'),
  };
}

export async function getLLMText(page: (typeof source)['$inferPage']) {
  const processed = await page.data.getText('processed');
  const faq = page.data.faq?.length
    ? `\n\n## Questions\n\n${page.data.faq.map((item) => `### ${item.q}\n\n${item.a}`).join('\n\n')}`
    : '';

  return `# ${page.data.title} (${siteUrl}${page.url})

${page.data.description ? `> ${page.data.description}\n\n` : ''}${processed}${faq}`;
}
