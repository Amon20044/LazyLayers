import { RootProvider } from 'fumadocs-ui/provider/next';
import './global.css';
import { Inter } from 'next/font/google';
import type { Metadata } from 'next';
import { Analytics } from '@vercel/analytics/next';
import { packageName, packageVersion, siteUrl } from '@/lib/seo';

const defaultTitle = 'lazy-layers-cache: multi-layer cache for Node.js and Cloudflare Workers';
const defaultDescription = `Docs for lazy-layers-cache ${packageVersion}, a multi-layer cache for Node.js and Cloudflare Workers: memory tiers over Redis or Cloudflare KV, getOrSet, stampede protection, invalidation.`;

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: {
    default: defaultTitle,
    template: '%s | lazy-layers-cache docs',
  },
  description: defaultDescription,
  applicationName: packageName,
  authors: [{ name: 'Amon20044', url: 'https://github.com/Amon20044' }],
  creator: 'Amon20044',
  generator: 'Next.js',
  referrer: 'strict-origin-when-cross-origin',
  alternates: {
    canonical: '/docs',
    types: {
      'text/plain': [{ url: '/llms.txt' }, { url: '/llms-full.txt' }],
    },
  },
  robots: {
    index: true,
    follow: true,
    'max-image-preview': 'large',
    'max-snippet': -1,
    'max-video-preview': -1,
  },
  openGraph: {
    type: 'website',
    siteName: packageName,
    title: defaultTitle,
    description: defaultDescription,
    url: `${siteUrl}/docs`,
    locale: 'en_US',
    images: [{ url: `${siteUrl}/og.png`, width: 1200, height: 630, alt: 'lazy-layers-cache' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: defaultTitle,
    description: defaultDescription,
    images: [`${siteUrl}/og.png`],
  },
};

const inter = Inter({
  subsets: ['latin'],
});

export default function Layout({ children }: LayoutProps<'/'>) {
  return (
    <html lang="en" className={inter.className} suppressHydrationWarning>
      <body className="flex flex-col min-h-screen">
        <RootProvider>{children}</RootProvider>
        <Analytics />
      </body>
    </html>
  );
}
