import type { MetadataRoute } from 'next';
import { source } from './source';
import { siteUrl } from './seo';

/** Every documentation page, at its canonical URL on the public host. */
export function docsSitemap(): MetadataRoute.Sitemap {
  return source.getPages().map((page) => ({
    url: `${siteUrl}${page.url}`,
    ...(page.data.lastModified ? { lastModified: page.data.lastModified } : {}),
    changeFrequency: page.slugs.length === 0 ? ('weekly' as const) : ('monthly' as const),
    priority: page.slugs.length === 0 ? 0.9 : 0.7,
  }));
}
