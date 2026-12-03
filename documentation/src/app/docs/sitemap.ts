import type { MetadataRoute } from 'next';
import { docsSitemap } from '@/lib/sitemap';

// Served at /docs/sitemap.xml, which the public host proxies with the rest of /docs.
export default function sitemap(): MetadataRoute.Sitemap {
  return docsSitemap();
}
