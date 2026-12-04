import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { notFound } from 'next/navigation';
import { ImageResponse } from 'next/og';
import { getPageImageUrl, source } from '@/lib/source';
import { packageVersion } from '@/lib/seo';

export const revalidate = false;

// The same palette and type as the landing site's cards (site/scripts/make-og.ts).
const INK = '#0B1410';
const TEXT = '#F2F3EC';
const MUTED = '#A9B6A7';
const LIME = '#D3F15D';
const LINE = 'rgba(242, 243, 236, 0.12)';

const fontDir = join(process.cwd(), 'src/app/og/docs/fonts');
const fonts = Promise.all([
  readFile(join(fontDir, 'ArchivoCondensed-Black.ttf')),
  readFile(join(fontDir, 'SpaceGrotesk-Medium.ttf')),
  readFile(join(fontDir, 'JetBrainsMono-Medium.ttf')),
]);

/** Section label from the page path: guides/stampede-protection → "Guides". */
function sectionOf(slugs: string[]): string {
  const first = slugs[0];
  if (!first) return 'Docs';
  return first.charAt(0).toUpperCase() + first.slice(1).replace(/-/g, ' ');
}

/** Long titles step down so they always fit in two lines. */
function titleSize(title: string): number {
  if (title.length <= 18) return 112;
  if (title.length <= 30) return 92;
  return 74;
}

export async function GET(_req: Request, { params }: RouteContext<'/og/docs/[...slug]'>) {
  const { slug } = await params;
  const page = source.getPage(slug.slice(0, -1));
  if (!page) notFound();

  const [display, sans, mono] = await fonts;
  const title = page.data.title;
  const description = page.data.description ?? '';
  const path = `layerscache.com${page.url}`;

  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          padding: 64,
          background: `radial-gradient(circle at 78% 30%, rgba(211, 241, 93, 0.16), transparent 55%), ${INK}`,
          color: TEXT,
          fontFamily: 'Sans',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <div style={{ display: 'flex', width: 36, height: 36, borderRadius: 8, background: LIME }} />
            <span style={{ fontSize: 34, fontFamily: 'Sans' }}>LazyLayers</span>
            <span
              style={{
                display: 'flex',
                padding: '4px 14px',
                border: `1px solid ${LINE}`,
                borderRadius: 999,
                color: MUTED,
                fontSize: 22,
                fontFamily: 'Mono',
              }}
            >
              v{packageVersion}
            </span>
          </div>
          <span style={{ color: MUTED, fontSize: 24, fontFamily: 'Mono' }}>{path}</span>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 22, maxWidth: 1000 }}>
          <span style={{ color: LIME, fontSize: 24, letterSpacing: 4, fontFamily: 'Mono', textTransform: 'uppercase' }}>
            {sectionOf(page.slugs)} · Docs
          </span>
          <span style={{ fontFamily: 'Display', fontSize: titleSize(title), lineHeight: 0.95, letterSpacing: -1 }}>
            {title}
          </span>
          {description ? (
            <span style={{ color: MUTED, fontSize: 30, lineHeight: 1.35, maxWidth: 920 }}>
              {description.length > 150 ? `${description.slice(0, 147).trimEnd()}…` : description}
            </span>
          ) : null}
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 14,
            paddingTop: 22,
            borderTop: `1px solid ${LINE}`,
            fontFamily: 'Mono',
            fontSize: 26,
            color: TEXT,
          }}
        >
          <span style={{ color: '#B79CFF' }}>await</span>
          <span style={{ display: 'flex' }}>
            cache.<span style={{ color: LIME }}>getOrSet</span>(key, () =&gt; load())
          </span>
        </div>
      </div>
    ),
    {
      width: 1200,
      height: 630,
      fonts: [
        { name: 'Display', data: display, weight: 900, style: 'normal' },
        { name: 'Sans', data: sans, weight: 500, style: 'normal' },
        { name: 'Mono', data: mono, weight: 500, style: 'normal' },
      ],
    },
  );
}

export function generateStaticParams() {
  return source.getPages().map((page) => ({
    lang: page.locale,
    slug: getPageImageUrl(page).segments,
  }));
}
