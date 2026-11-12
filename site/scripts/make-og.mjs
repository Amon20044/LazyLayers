/**
 * Generates public/og.png (1200x630) and public/apple-touch-icon.png.
 * Run: node scripts/make-og.mjs
 *
 * Text is rasterised with system fonts, so it is kept to weights/families that
 * exist on any macOS or Linux CI box rather than the webfonts the site uses.
 * Numbers on the card come from BENCHMARKS.md, like everything on the site.
 */
import { Resvg } from '@resvg/resvg-js';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const publicDir = join(here, '..', 'public');
const version = JSON.parse(readFileSync(join(here, '..', '..', 'package.json'), 'utf8')).version;

const LIME = '#D3F15D';
const INK = '#F2F3EC';

const COS30 = Math.cos(Math.PI / 6);
const proj = (x, y, z) => [(x - y) * COS30, (x + y) * 0.5 - z];
const pts = (ps) => ps.map(([a, b]) => `${a.toFixed(1)},${b.toFixed(1)}`).join(' ');

/** The site's isometric block: top and the two faces that face the viewer. */
function block(x, y, w, d, h, tone) {
  const a = -w / 2, b = w / 2, c = -d / 2, e = d / 2;
  return `<g transform="translate(${x} ${y})" stroke="${tone.edge}" stroke-width="1" stroke-linejoin="round">
    <polygon points="${pts([proj(a, e, 0), proj(b, e, 0), proj(b, e, h), proj(a, e, h)])}" fill="${tone.left}"/>
    <polygon points="${pts([proj(b, c, 0), proj(b, e, 0), proj(b, e, h), proj(b, c, h)])}" fill="${tone.right}"/>
    <polygon points="${pts([proj(a, c, h), proj(b, c, h), proj(b, e, h), proj(a, e, h)])}" fill="${tone.top}"/>
  </g>`;
}

const TONE = {
  lime: { top: '#333e21', left: '#1c2417', right: '#29321d', edge: '#b0cc5899' },
  violet: { top: '#302c46', left: '#1d1b2d', right: '#272239', edge: '#a28bd799' },
  cyan: { top: '#253c3b', left: '#142625', right: '#1b302e', edge: '#72c2b899' },
  muted: { top: '#232b29', left: '#121a18', right: '#1a2220', edge: '#54665a88' },
};

function server(x, y) {
  return block(x, y + 7, 64, 56, 5, TONE.muted) +
    [0, 1, 2].map((i) => block(x, y - i * 12, 49, 43, 9, i === 2 ? TONE.lime : TONE.muted)).join('');
}

function chip(x, y) {
  const slots = Array.from({ length: 9 }, (_, i) => {
    const [sx, sy] = proj(((i % 3) - 1) * 43 / 4, (Math.floor(i / 3) - 1) * 43 / 4, 13);
    return block(x + sx, y + sy, 6, 6, 2, i === 2 || i === 6 ? TONE.muted : TONE.lime);
  }).join('');
  return block(x, y, 43, 43, 12, TONE.lime) + slots;
}

function database(x, y) {
  const t = TONE.violet;
  return `<g transform="translate(${x} ${y})" stroke="${t.edge}" stroke-width="1">
    <path d="M-34-56v52a34 17 0 0 0 68 0v-52" fill="${t.left}"/>
    <path d="M-34-38a34 17 0 0 0 68 0M-34-21a34 17 0 0 0 68 0" fill="none"/>
    <ellipse cy="-56" rx="34" ry="17" fill="${t.top}"/>
  </g>`;
}

function pipe(d, width) {
  return `<path d="${d}" fill="none" stroke="#142625" stroke-width="${width + 3}" stroke-linecap="round" stroke-linejoin="round" transform="translate(0 4)"/>
    <path d="${d}" fill="none" stroke="#72c2b8aa" stroke-width="${width + 2}" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="${d}" fill="none" stroke="#253c3b" stroke-width="${width - 1}" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="${d}" fill="none" stroke="#79cfc8" stroke-opacity=".7" stroke-width="1.2" stroke-linecap="round" transform="translate(0 -3)"/>`;
}

/** The brand mark, the same paths as the site header. */
const MARK = `
  <path d="M131 443 L349 559 L568 443 L531 424 L351 520 L170 425 L131 443 Z" fill="${INK}"/>
  <path d="M570 443 L350 561 L129 444 L128 462 L350 584 L563 472 L570 443 Z" fill="${LIME}"/>
  <path d="M128 378 L349 496 L570 378 L566 405 L351 518 L128 399 L128 378 Z" fill="${LIME}"/>
  <path d="M207 139 L230 150 L230 349 L207 338 L207 139 Z" fill="${LIME}"/>
  <path d="M404 107 L426 118 L427 299 L404 287 L404 107 Z" fill="${LIME}"/>
  <path d="M326 328 L480 411 L447 416 L326 351 L326 328 Z" fill="${LIME}"/>
  <path d="M403 107 L326 146 L326 326 L481 413 L373 429 L208 341 L205 139 L129 178 L129 377 L347 493 L569 377 L403 288 L403 107 Z" fill="${INK}"/>`;

const peers = [-150, 0, 150];
const art = `
  ${peers.map((dx) => `<path d="M${dx} 30V150L0 225" fill="none" stroke="${LIME}" stroke-opacity=".35" stroke-width="1.4"/>`).join('')}
  ${pipe('M-150 52v48l150 86 150-86v-48', 12)}
  ${pipe('M0 52v134', 9)}
  ${block(0, 262, 170, 136, 10, TONE.muted)}
  ${database(0, 250)}
  ${peers.map((dx) => server(dx, 26) + chip(dx, -12)).join('')}
`;

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <radialGradient id="glow" cx="0.74" cy="0.42" r="0.5">
      <stop offset="0%" stop-color="${LIME}" stop-opacity="0.13"/>
      <stop offset="100%" stop-color="${LIME}" stop-opacity="0"/>
    </radialGradient>
  </defs>

  <rect width="1200" height="630" fill="#050605"/>
  <rect width="1200" height="630" fill="url(#glow)"/>
  <g stroke="#FFFFFF" stroke-opacity="0.035" stroke-width="1">
    ${Array.from({ length: 19 }, (_, i) => `<line x1="${i * 64}" y1="0" x2="${i * 64}" y2="630"/>`).join('')}
    ${Array.from({ length: 10 }, (_, i) => `<line x1="0" y1="${i * 64}" x2="1200" y2="${i * 64}"/>`).join('')}
  </g>

  <g transform="translate(80 66)">
    <svg width="40" height="40" viewBox="95 91 509 509">${MARK}</svg>
    <text x="54" y="28" font-family="Helvetica, Arial, sans-serif" font-size="24" font-weight="600" fill="${INK}">LazyLayers</text>
    <rect x="200" y="7" width="${18 + version.length * 10}" height="28" rx="6" fill="none" stroke="#FFFFFF" stroke-opacity=".16"/>
    <text x="210" y="27" font-family="Menlo, monospace" font-size="15" fill="#A9AE9F">v${version}</text>
  </g>

  <text x="80" y="230" font-family="Helvetica, Arial, sans-serif" font-size="78" font-weight="700" fill="#FFFFFF" letter-spacing="-3">Cache in layers.</text>
  <text x="80" y="316" font-family="Helvetica, Arial, sans-serif" font-size="78" font-weight="700" fill="${LIME}" letter-spacing="-3">Run it your way.</text>
  <text x="80" y="376" font-family="Helvetica, Arial, sans-serif" font-size="25" fill="#B3B6AC">L1/L2 cache for Node.js and Cloudflare Workers,</text>
  <text x="80" y="410" font-family="Helvetica, Arial, sans-serif" font-size="25" fill="#B3B6AC">with Redis or Cloudflare KV as the shared layer.</text>

  <g transform="translate(80 458)" font-family="Helvetica, Arial, sans-serif">
    <text x="0" y="30" font-size="34" font-weight="700" fill="#FFFFFF">180 ns</text>
    <text x="0" y="56" font-size="16" fill="#8E9287">warm read-through hit</text>
    <text x="210" y="30" font-size="34" font-weight="700" fill="#FFFFFF">2</text>
    <text x="210" y="56" font-size="16" fill="#8E9287">Redis round trips per miss</text>
    <text x="440" y="30" font-size="34" font-weight="700" fill="#FFFFFF">1</text>
    <text x="440" y="56" font-size="16" fill="#8E9287">runtime dependency</text>
  </g>
  <rect x="80" y="440" width="560" height="1" fill="#FFFFFF" fill-opacity=".12"/>

  <g transform="translate(902 238)">${art}</g>
  <text x="1120" y="604" text-anchor="end" font-family="Menlo, monospace" font-size="16" fill="#8E9287">npm i lazy-layers-cache</text>
</svg>`;

const png = new Resvg(svg, { fitTo: { mode: 'width', value: 1200 }, font: { loadSystemFonts: true } })
  .render()
  .asPng();
writeFileSync(join(publicDir, 'og.png'), png);
console.log(`wrote og.png (${(png.length / 1024).toFixed(1)} kB)`);

// The touch icon is the favicon, rasterised.
const icon = new Resvg(readFileSync(join(publicDir, 'favicon.svg'), 'utf8'), { fitTo: { mode: 'width', value: 180 } })
  .render()
  .asPng();
writeFileSync(join(publicDir, 'apple-touch-icon.png'), icon);
console.log('wrote apple-touch-icon.png');
