import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const siteRoot = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(siteRoot, '..');

/** Every page of the site. The landing page is short; depth lives in these. */
const PAGES = ['benchmarks', 'compare', 'cloudflare', 'distributed', 'memory', 'how-it-works', 'roadmap'] as const;

async function packageVersion(): Promise<string> {
  const packageJson = JSON.parse(await readFile(resolve(repoRoot, 'package.json'), 'utf8')) as { version?: unknown };
  const version = packageJson.version;
  const semver = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
  if (typeof version !== 'string' || !semver.test(version)) {
    throw new Error('Root package.json must provide a valid semver version.');
  }
  return version;
}

/** Every number on the site must still be a row of BENCHMARKS.md. */
async function checkEvidence(rows: string[]): Promise<void> {
  const report = await readFile(resolve(repoRoot, 'BENCHMARKS.md'), 'utf8');
  const missing = rows.filter((row) => !report.includes(row));
  if (missing.length) throw new Error(`Site evidence no longer matches BENCHMARKS.md:\n${missing.join('\n')}`);
}

/** The stress numbers must match the 8.0 fault-test run, when its raw file is present. */
async function checkStress(stress: { passed: number; total: number; leaderKilledMs: number; pubsubRecoveryMs: number; instances: number; requests: number; date: string }): Promise<void> {
  let raw: string;
  try { raw = await readFile(resolve(repoRoot, 'audit/raw/chaos-current.json'), 'utf8'); } catch { return; }
  const run = JSON.parse(raw) as { metadata: { generatedAt: string }; rows: Array<Record<string, unknown>> };
  const row = (n: string) => run.rows.find((r) => r.name === n) ?? {};
  const matrix = (row('distributed-coalescing-simulated-instance-matrix').matrix ?? []) as Array<{ instances: number; concurrentRequests: number; originLoads: number }>;
  const last = matrix[matrix.length - 1];
  const checks: Array<[string, boolean]> = [
    ['date', run.metadata.generatedAt.startsWith(stress.date)],
    ['passed', run.rows.filter((r) => r.status === 'PASS').length === stress.passed && run.rows.length === stress.total],
    ['leaderKilledMs', Math.round(Number(row('leader-process-killed-mid-refresh').faultRecoveryMs)) === stress.leaderKilledMs],
    ['pubsubRecoveryMs', Math.round(Number(row('pubsub-disconnect-missed-event-reconciliation').faultRecoveryMs)) === stress.pubsubRecoveryMs],
    ['instances', last?.instances === stress.instances && last?.concurrentRequests === stress.requests && matrix.every((m) => m.originLoads === 1)],
  ];
  const bad = checks.filter(([, ok]) => !ok).map(([k]) => k);
  if (bad.length) throw new Error(`Stress numbers no longer match audit/raw/chaos-current.json: ${bad.join(', ')}`);
}

type LoadRun = { mode: string; rps: number; failed: number; latencyMs: { p50: number; p99: number }; dbQueries: number; dbReads: number; hitsByLayer: Record<string, number>; server: { cpu: { microsPerRequest: number; avgPctOfOneCore: number }; memory: { peakRssMB: number; peakHeapMB: number } } };
type LoadSide = { rps: number; p50: number; p99: number; db: number; usPerReq: number; cpuPct: number; rssMB: number; heapMB: number; failed: number; l1?: number; l2?: number; joined?: number; dbReads?: number };

/** The one-million-request numbers on /benchmarks/ must match benchmarks/results/8.0.0/api-stress.json. */
async function checkLoad(load: { date: string; requests: number; cache: LoadSide; none: LoadSide }): Promise<void> {
  let raw: string;
  try { raw = await readFile(resolve(repoRoot, 'benchmarks/results/8.0.0/api-stress.json'), 'utf8'); } catch { return; }
  const file = JSON.parse(raw) as { metadata: { date: string; config: { requests: number } }; runs: LoadRun[] };
  const bad: string[] = [];
  if (!file.metadata.date.startsWith(load.date)) bad.push('date');
  if (file.metadata.config.requests !== load.requests) bad.push('requests');
  for (const [mode, side] of [['lazylayers', load.cache], ['no-cache', load.none]] as const) {
    const r = file.runs.find((x) => x.mode === mode);
    if (!r) { bad.push(mode); continue; }
    const pairs: Array<[string, number, number | undefined]> = [
      ['rps', r.rps, side.rps], ['p50', r.latencyMs.p50, side.p50], ['p99', r.latencyMs.p99, side.p99], ['db', r.dbQueries, side.db],
      ['usPerReq', r.server.cpu.microsPerRequest, side.usPerReq], ['cpuPct', r.server.cpu.avgPctOfOneCore, side.cpuPct],
      ['rssMB', r.server.memory.peakRssMB, side.rssMB], ['heapMB', r.server.memory.peakHeapMB, side.heapMB], ['failed', r.failed, side.failed],
    ];
    if (mode === 'lazylayers') pairs.push(['l1', r.hitsByLayer.L1, side.l1], ['l2', r.hitsByLayer.L2, side.l2], ['joined', r.hitsByLayer.joined, side.joined], ['dbReads', r.dbReads, side.dbReads]);
    for (const [k, a, b] of pairs) if (a !== b) bad.push(`${mode}.${k} (${a} vs ${b})`);
  }
  if (bad.length) throw new Error(`Load-test numbers no longer match benchmarks/results/8.0.0/api-stress.json: ${bad.join(', ')}`);
}

/** The one-million-callers numbers must match benchmarks/results/8.0.0/herd-million.json. */
async function checkHerd(herd: { date: string; callers: number; processes: number; loaderMs: number; loaderCalls: number; distributedMs: number; inProcessMs: number }): Promise<void> {
  let raw: string;
  try { raw = await readFile(resolve(repoRoot, 'benchmarks/results/8.0.0/herd-million.json'), 'utf8'); } catch { return; }
  const file = JSON.parse(raw) as { metadata: { date: string; config: { loaderMs: number } }; runs: Array<{ mode: string; callers: number; processes?: number; loaderCalls: number; distinctValues: number; fulfilled: number; allServedMs: number }> };
  const d = file.runs.find((r) => r.mode === 'distributed');
  const p = file.runs.find((r) => r.mode === 'in-process');
  const checks: Array<[string, boolean]> = [
    ['date', file.metadata.date.startsWith(herd.date)],
    ['loaderMs', file.metadata.config.loaderMs === herd.loaderMs],
    ['distributed', !!d && d.callers === herd.callers && d.processes === herd.processes && d.loaderCalls === herd.loaderCalls && d.distinctValues === 1 && d.fulfilled === herd.callers && d.allServedMs === herd.distributedMs],
    ['in-process', !!p && p.callers === herd.callers && p.loaderCalls === herd.loaderCalls && p.distinctValues === 1 && p.fulfilled === herd.callers && p.allServedMs === herd.inProcessMs],
  ];
  const bad = checks.filter(([, ok]) => !ok).map(([k]) => k);
  if (bad.length) throw new Error(`Herd numbers no longer match benchmarks/results/8.0.0/herd-million.json: ${bad.join(', ')}`);
}

/** Head markup shared by every page: theme before paint, icons, fonts. */
const HEAD_COMMON = `
<meta name="theme-color" content="#08110D" />
<meta name="color-scheme" content="light dark" />
<script>
  // Runs before first paint so the page never flashes the wrong theme.
  // A saved choice wins (ours, or the docs' "theme" key on the same origin); otherwise follow the system.
  (function () {
    var t;
    try { t = localStorage.getItem('ll-theme') || localStorage.getItem('theme'); } catch (e) {}
    if (t !== 'light' && t !== 'dark') t = window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    if (t === 'light') document.documentElement.setAttribute('data-theme', 'light');
  })();
</script>
<link rel="icon" href="/favicon.svg" type="image/svg+xml" />
<link rel="apple-touch-icon" href="/apple-touch-icon.png" />
<link rel="manifest" href="/site.webmanifest" />
<link rel="alternate" type="text/plain" href="/llms.txt" title="lazy-layers-cache summary for language models" />
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@62..100,700..900&family=Space+Grotesk:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&display=swap" />`;

const ORIGIN = 'https://lazy-layers-cache.vercel.app';

/**
 * Per-page search and answer-engine data, added at build time:
 * a page-specific social image, and for subpages one JSON-LD graph with a
 * TechArticle (dates, author, image), the page's FAQPage (built from the same
 * objects as the visible FAQ) and, on /benchmarks/, a Dataset for the raw results.
 */
function seoHead(html: string, page: string, r: typeof import('./src/lib/render')): string {
  if (page === 'home') return html.replaceAll(`${ORIGIN}/og.png`, `${ORIGIN}/og/home.png`);
  const meta = (re: RegExp) => html.match(re)?.[1] ?? '';
  const title = meta(/<title>([^<]*)<\/title>/);
  const description = meta(/<meta name="description" content="([^"]*)"/);
  const url = meta(/<link rel="canonical" href="([^"]*)"/);
  const image = `${ORIGIN}/og/${page}.png`;
  const alt = `${title}. LazyLayers, the multi-tier cache for Node.js and Cloudflare Workers.`;
  const out = html.replace(
    `<meta property="og:image" content="${ORIGIN}/og.png" />`,
    [
      `<meta property="og:image" content="${image}" />`,
      '<meta property="og:image:width" content="1200" />',
      '<meta property="og:image:height" content="630" />',
      `<meta property="og:image:alt" content="${alt}" />`,
      `<meta name="twitter:image" content="${image}" />`,
      `<meta name="twitter:title" content="${title}" />`,
      `<meta name="twitter:description" content="${description}" />`,
    ].join('\n'),
  );

  const author = { '@type': 'Person', '@id': `${ORIGIN}/#author`, name: 'Amon20044', url: 'https://github.com/Amon20044' };
  const graph: object[] = [{
    '@type': 'TechArticle',
    '@id': `${url}#article`,
    headline: title,
    description,
    url,
    mainEntityOfPage: url,
    image: { '@type': 'ImageObject', url: image, width: 1200, height: 630 },
    datePublished: r.SITE_UPDATED,
    dateModified: r.SITE_UPDATED,
    inLanguage: 'en',
    author,
    publisher: author,
    isPartOf: { '@type': 'WebSite', '@id': `${ORIGIN}/#website`, name: 'lazy-layers-cache', url: `${ORIGIN}/` },
    about: { '@type': 'SoftwareSourceCode', '@id': `${ORIGIN}/#software`, name: 'lazy-layers-cache', codeRepository: 'https://github.com/Amon20044/LazyLayers', programmingLanguage: 'TypeScript' },
  }];
  const faq = r.pageFaqJsonLd(page);
  if (faq) graph.push(faq);
  if (page === 'benchmarks') {
    const raw = 'https://github.com/Amon20044/LazyLayers/blob/main/benchmarks/results/8.0.0';
    graph.push({
      '@type': 'Dataset',
      '@id': `${url}#dataset`,
      name: 'LazyLayers 8.0.0 benchmark results',
      description: 'Raw results behind the LazyLayers 8.0.0 benchmarks: warm read-through hits against five other Node.js caches, Redis round trips per miss, one million callers on one cold key, and one million HTTP requests with CPU, memory and database queries. Measured on an Apple M5 with Node.js 24.21 and Redis 7 in Docker.',
      url,
      creator: author,
      license: 'https://opensource.org/licenses/MIT',
      isAccessibleForFree: true,
      dateModified: r.SITE_UPDATED,
      temporalCoverage: '2026-11-12/2026-12-03',
      variableMeasured: ['nanoseconds per getOrSet call', 'Redis round trips per miss', 'requests per second', 'latency percentiles', 'database queries', 'server CPU per request', 'peak RSS'],
      measurementTechnique: 'Fresh Node.js process per run, median of 5 for microbenchmarks. Scripts in the repository benchmarks folder.',
      isBasedOn: 'https://github.com/Amon20044/LazyLayers/blob/main/BENCHMARKS.md',
      distribution: [
        { '@type': 'DataDownload', encodingFormat: 'application/json', contentUrl: `${raw}/api-stress.json`, name: 'One million API requests' },
        { '@type': 'DataDownload', encodingFormat: 'application/json', contentUrl: `${raw}/herd-million.json`, name: 'One million callers on one cold key' },
      ],
    });
  }
  const ld = `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': graph })}</script>\n</head>`;
  return out.replace('</head>', ld);
}

/**
 * Injects generated markup into each page at build time (and in dev), so the
 * shipped documents are fully static. Numbers come from src/lib/benchData.ts
 * and render.ts, checked against BENCHMARKS.md; downloads come from npm.
 */
function staticContent(): Plugin {
  let downloads: Promise<import('./src/lib/downloads').Downloads | null> | undefined;
  return {
    name: 'lazylayers-static-content',
    async transformIndexHtml(html, ctx) {
      const version = await packageVersion();
      const r = await import('./src/lib/render');
      const d = await import('./src/lib/downloads');
      await checkEvidence(r.REPORT_ROWS);
      await checkStress(r.STRESS);
      await checkLoad(r.LOAD);
      await checkHerd(r.HERD);
      downloads ??= d.fetchDownloads();

      const page = ctx.path.replace(/^\/|\/?index\.html$/g, '') || 'home';
      const builders: Record<string, () => string | Promise<string>> = {
        home: () => '',
        benchmarks: r.pageBenchmarks,
        compare: r.pageCompare,
        cloudflare: r.pageCloudflare,
        distributed: r.pageDistributed,
        memory: r.pageMemory,
        'how-it-works': r.pageHow,
        roadmap: r.pageRoadmap,
      };
      const navFor: Record<string, string> = { benchmarks: '/benchmarks/', compare: '/compare/', cloudflare: '/cloudflare/', 'how-it-works': '/how-it-works/', roadmap: '/roadmap/' };

      const slots: Record<string, () => string | Promise<string>> = {
        '<!--@head-common-->': () => HEAD_COMMON,
        '<!--@nav-->': () => r.nav(navFor[page] ?? ''),
        '<!--@footer-->': r.footer,
        '<!--@page-->': builders[page] ?? (() => { throw new Error(`No builder for page "${page}"`); }),
        '<!--@hero-art-->': r.hero,
        '<!--@marquee-->': async () => r.marquee(await downloads!),
        '<!--@npm-->': async () => r.npmStats(await downloads!),
        '<!--@start-->': r.startBuilding,
        '<!--@bench-home-->': r.benchHome,
        '<!--@problems-->': r.problems,
        '<!--@features-->': r.features,
        '<!--@compare-home-->': r.compareHome,
        '<!--@faq-jsonld-->': r.faqJsonLd,
      };
      let out = html;
      for (const [k, build] of Object.entries(slots)) if (out.includes(k)) out = out.split(k).join(await build());
      out = out.replaceAll('__LAZY_LAYERS_VERSION__', version);
      out = seoHead(out, page, r);

      const leftover = out.match(/<!--@[\w-]+-->|__LAZY_LAYERS_\w+__/);
      if (leftover) throw new Error(`Unfilled placeholder in ${ctx.path}: ${leftover[0]}`);
      return out;
    },
  };
}

export default defineConfig({
  plugins: [staticContent()],
  build: {
    target: 'es2020',
    cssCodeSplit: false,
    assetsInlineLimit: 8192,
    reportCompressedSize: true,
    rollupOptions: {
      input: {
        home: resolve(siteRoot, 'index.html'),
        ...Object.fromEntries(PAGES.map((p) => [p, resolve(siteRoot, p, 'index.html')])),
      },
    },
  },
});
