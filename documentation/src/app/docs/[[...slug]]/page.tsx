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
import { docsPageGraph, packageName, serializeJsonLd } from '@/lib/seo';
import { JsonLd, PageFaq } from '@/components/page-faq';

/** Pages that introduce or compare the package carry its full description. */
const softwarePages = new Set(['', 'comparison', 'faq']);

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
  const jsonLd = serializeJsonLd(
    docsPageGraph({
      url: page.url,
      title: pageTitle(page),
      description: page.data.description,
      image: getPageImageUrl(page).url,
      dateModified: page.data.lastModified,
      isIndex: page.slugs.length === 0,
      includeSoftware: softwarePages.has(page.slugs.join('/')),
      faq,
      howto: page.data.howto,
      section: parent ? { name: parent.data.title, url: parent.url } : undefined,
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
  const description = page.data.description;
  const image = getPageImageUrl(page).url;

  return {
    // A title that already names the package needs no suffix.
    title: isIndex || title.includes(packageName) ? { absolute: title } : title,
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
