import type { MetadataRoute } from 'next';
import { docsSitemap } from '@/lib/sitemap';

export default function sitemap(): MetadataRoute.Sitemap {
  return docsSitemap();
}
