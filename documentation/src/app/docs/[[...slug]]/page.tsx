import { getPageImageUrl, getPageMarkdownUrl, source } from '@/lib/source';
import {
  DocsBody,
  DocsDescription,
  DocsPage,
  DocsTitle,
  MarkdownCopyButton,
  ViewOptionsPopover,
} from 'fumadocs-ui/layouts/docs/page';
import { notFound } from 'next/navigation';
import { getMDXComponents } from '@/components/mdx';
import type { Metadata } from 'next';
import { createRelativeLink } from 'fumadocs-ui/mdx';
import { gitConfig } from '@/lib/shared';
import { docsPageGraph, documentTitle, packageName, serializeJsonLd } from '@/lib/seo';
import { JsonLd, PageFaq } from '@/components/page-faq';
import publishedDates from '@/generated/published.json';

/** Pages that introduce or compare the package carry its full description. */
const softwarePages = new Set(['', 'comparison', 'faq']);

/** Each lesson states its level in a `**Level:** zero to one · ...` line. */
async function lessonLevel(page: NonNullable<ReturnType<typeof source.getPage>>) {
  if (!('getText' in page.data)) return undefined;
  const raw = await page.data.getText('raw');
  return raw.match(/^\*\*Level:\*\*\s*([^·\n]+?)\s*(?:·|$)/m)?.[1]?.toLowerCase();
}

function pageTitle(page: NonNullable<ReturnType<typeof source.getPage>>) {
  return page.data.seoTitle ?? page.data.title;
}

export default async function Page(props: PageProps<'/docs/[[...slug]]'>) {
  const params = await props.params;
  const page = source.getPage(params.slug);
  if (!page) notFound();

  const MDX = page.data.body;
  // `/docs/<page>.md` is rewritten by src/proxy.ts and travels through the public
  // host's /docs rewrite; the docs index has no such path there.
  const markdownUrl = page.slugs.length === 0 ? getPageMarkdownUrl(page).url : `${page.url}.md`;
  const faq = page.data.faq ?? [];
  const parent = page.slugs.length > 1 ? source.getPage(page.slugs.slice(0, 1)) : undefined;
  const toc = faq.length
    ? [...page.data.toc, { title: 'Questions', url: '#questions', depth: 2 }]
    : page.data.toc;
  const isLearn = page.slugs[0] === 'learn';
  const isLesson = isLearn && page.slugs.length > 1 && page.slugs[1] !== 'references';
  const published = (publishedDates as Record<string, string>)[page.path];
  const course =
    isLearn && page.slugs.length === 1
      ? source
          .getPages()
          .filter((p) => p.slugs[0] === 'learn' && p.slugs.length > 1 && p.slugs[1] !== 'references')
          .map((p) => ({ name: p.data.title, url: p.url, description: p.data.description }))
      : undefined;
  const jsonLd = serializeJsonLd(
    docsPageGraph({
      url: page.url,
      title: pageTitle(page),
      description: page.data.seoDescription ?? page.data.description,
      image: getPageImageUrl(page).url,
      dateModified: page.data.lastModified,
      isIndex: page.slugs.length === 0,
      includeSoftware: softwarePages.has(page.slugs.join('/')),
      faq,
      howto: page.data.howto,
      section: parent ? { name: parent.data.title, url: parent.url } : undefined,
      datePublished: published ? new Date(published) : undefined,
      lesson: isLesson ? { level: await lessonLevel(page) } : undefined,
      course,
    }),
  );

  return (
    <DocsPage toc={toc} full={page.data.full}>
      <JsonLd data={jsonLd} />
      <DocsTitle>{page.data.title}</DocsTitle>
      <DocsDescription className="mb-0">{page.data.description}</DocsDescription>
      <div className="flex flex-row gap-2 items-center border-b pb-6">
        <MarkdownCopyButton markdownUrl={markdownUrl} />
        <ViewOptionsPopover
          markdownUrl={markdownUrl}
          githubUrl={`https://github.com/${gitConfig.user}/${gitConfig.repo}/blob/${gitConfig.branch}/documentation/content/docs/${page.path}`}
        />
      </div>
      <DocsBody>
        <MDX
          components={getMDXComponents({
            // this allows you to link to other pages with relative file paths
            a: createRelativeLink(source, page),
          })}
        />
        <PageFaq items={faq} />
      </DocsBody>
    </DocsPage>
  );
}

export async function generateStaticParams() {
  return source.generateParams();
}

export async function generateMetadata(props: PageProps<'/docs/[[...slug]]'>): Promise<Metadata> {
  const params = await props.params;
  const page = source.getPage(params.slug);
  if (!page) notFound();

  const isIndex = page.slugs.length === 0;
  const title = pageTitle(page);
  const description = page.data.seoDescription ?? page.data.description;
  const image = getPageImageUrl(page).url;

  return {
    // The brand is added only when it fits in the ~60 characters a result shows.
    title: { absolute: isIndex ? title : documentTitle(title) },
    description,
    alternates: {
      canonical: page.url,
      types: {
        ...(isIndex ? {} : { 'text/markdown': `${page.url}.md` }),
        'text/plain': [{ url: '/llms.txt' }, { url: '/llms-full.txt' }],
      },
    },
    openGraph: {
      url: page.url,
      type: 'article',
      siteName: packageName,
      locale: 'en_US',
      title,
      description,
      ...((publishedDates as Record<string, string>)[page.path]
        ? { publishedTime: (publishedDates as Record<string, string>)[page.path] }
        : {}),
      ...(page.data.lastModified ? { modifiedTime: page.data.lastModified.toISOString() } : {}),
      images: [{ url: image, width: 1200, height: 630, alt: title }],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [image],
    },
  };
}
