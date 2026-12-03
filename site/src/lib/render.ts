/**
 * Section and page builders. They run at BUILD time inside the vite plugin,
 * so every page ships as complete static markup: charts, tables and
 * illustrations read without JavaScript, and main.ts only adds behaviour.
 *
 * Writing rules for anything added here: lead with the engineering problem,
 * one purpose per section, no feature said twice, every number traceable to
 * BENCHMARKS.md, limits stated openly, details left to the docs.
 */

import { FAILURES, SETUPS, failureArt, heroCluster, readPath, sceneArt, setupArt, syncScene, widthOf } from './art';
import {
  ALTERNATIVES, BENCH_CHARTS, BENCH_SOURCE, COMPARE_LIBS, COMPARE_ROWS, COMPAT, UPGRADE_STATS,
  type BenchChart, type Cell,
} from './benchData';
import { FAQS } from './data';
import { PAGE_FAQS, type QA } from './faqs';
import { firstLabel, sinceLabel, type Downloads } from './downloads';
import { glyph, type GlyphName } from './glyphs';
import { icon, type IconName } from './icons';
import { esc, type Fit } from './iso';

const fmt = (n: number, digits = 0) =>
  n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });

const GITHUB = 'https://github.com/Amon20044/LazyLayers';
const SKILL_CMD = 'npx skills add Amon20044/LazyLayers';

/* ── Shared pieces ───────────────────────────────────────────────────── */

const KEYWORDS = new Set(['import', 'from', 'const', 'let', 'await', 'async', 'new', 'return', 'try', 'finally', 'export', 'default', 'interface', 'false', 'true']);

export function highlight(src: string): string {
  const re = /(\/\/[^\n]*)|('[^'\n]*'|`[^`\n]*`)|(\b\d[\d_]*\b)|([A-Za-z_$][\w$]*)(?=\s*\()|([A-Za-z_$][\w$]*)/g;
  let out = '', last = 0, m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    out += esc(src.slice(last, m.index));
    const [t, com, str, num, fn, word] = m;
    if (com) out += `<span class="c">${esc(t)}</span>`;
    else if (str) out += `<span class="s">${esc(t)}</span>`;
    else if (num) out += `<span class="n">${esc(t)}</span>`;
    else if (fn) out += KEYWORDS.has(fn) ? `<span class="k">${esc(t)}</span>` : `<span class="f">${esc(t)}</span>`;
    else if (word) out += KEYWORDS.has(word) ? `<span class="k">${esc(t)}</span>` : esc(t);
    last = m.index + t.length;
  }
  return out + esc(src.slice(last));
}

const codeBlock = (name: string, src: string, id: string, runtime = '') => `
  <div class="code">
    <div class="code__bar">
      <span class="code__dots" aria-hidden="true"><i></i><i></i><i></i></span>
      <span class="code__name">${esc(name)}</span>
      ${runtime ? `<span class="code__runtime">${esc(runtime)}</span>` : ''}
      <button class="code__copy" type="button" data-copy-from="${id}" aria-label="Copy ${esc(name)}"><span data-copy-label>Copy</span></button>
    </div>
    <pre id="${id}"><code>${highlight(src.trim())}</code></pre>
  </div>`;

/** The animated "Learn more" link: underline draws in, the arrow is replaced by its twin. */
export const learn = (href: string, text = 'Learn more', cls = '') => `
  <a class="learn${cls ? ` ${cls}` : ''}" href="${href}"><span class="learn__t">${esc(text)}</span><span class="learn__i" aria-hidden="true">${glyph('arrow', 15)}${glyph('arrow', 15)}</span></a>`;

const install = (cls = '') => `
  <div class="install${cls ? ` ${cls}` : ''}">
    <code class="install__cmd"><span class="install__prompt" aria-hidden="true">$</span>npm install lazy-layers-cache</code>
    <button class="install__copy" type="button" data-copy="npm install lazy-layers-cache" data-event="install_copy_success" aria-label="Copy install command"><span data-copy-label>Copy</span></button>
  </div>`;

const head = (eyebrow: string, title: string, lead: string, id: string, cls = '') => `
  <div class="head${cls ? ` ${cls}` : ''}">
    <p class="eyebrow"><span class="dot" aria-hidden="true"></span>${eyebrow}</p>
    <h2 id="${id}">${title}</h2>
    ${lead ? `<p class="lead">${lead}</p>` : ''}
  </div>`;

/* ── Navigation and footer, shared by every page ─────────────────────── */

const BRAND = `<svg class="brand__mark" viewBox="95 91 509 509" fill="none" aria-hidden="true">
  <path d="M131 443 L349 559 L568 443 L531 424 L351 520 L170 425 L131 443 Z" fill="currentColor"/>
  <path d="M570 443 L350 561 L129 444 L128 462 L350 584 L563 472 L570 443 Z" fill="var(--logo-lime)"/>
  <path d="M128 378 L349 496 L570 378 L566 405 L351 518 L128 399 L128 378 Z" fill="var(--logo-lime)"/>
  <path d="M207 139 L230 150 L230 349 L207 338 L207 139 Z" fill="var(--logo-lime)"/>
  <path d="M404 107 L426 118 L427 299 L404 287 L404 107 Z" fill="var(--logo-lime)"/>
  <path d="M326 328 L480 411 L447 416 L326 351 L326 328 Z" fill="var(--logo-lime)"/>
  <path d="M403 107 L326 146 L326 326 L481 413 L373 429 L208 341 L205 139 L129 178 L129 377 L347 493 L569 377 L403 288 L403 107 Z" fill="currentColor"/>
</svg>`;

const NAV: Array<[string, string]> = [
  ['/how-it-works/', 'How it works'], ['/#features', 'Features'], ['/benchmarks/', 'Benchmarks'],
  ['/compare/', 'Compare'], ['/cloudflare/', 'Cloudflare'], ['/roadmap/', 'Roadmap'], ['/docs', 'Docs'],
];

export function nav(current = '/'): string {
  return `
<div class="announce">
  <div class="wrap announce__inner">
    <span class="announce__dot" aria-hidden="true"></span>
    <p><b>Introducing LazyLayers 8.0.</b> Faster reads, fewer Redis round trips, and more control over memory.</p>
    <a href="${GITHUB}/blob/main/CHANGELOG.md">Explore what’s new <span aria-hidden="true">→</span></a>
  </div>
</div>
<header class="nav" id="nav">
  <div class="wrap nav__inner">
    <a class="brand" href="/" aria-label="LazyLayers home">${BRAND}<span class="brand__name">LazyLayers</span></a>
    <a class="nav__version" href="${GITHUB}/blob/main/CHANGELOG.md" aria-label="Release notes for version __LAZY_LAYERS_VERSION__" data-npm-version>v__LAZY_LAYERS_VERSION__</a>
    <nav class="nav__menu" id="navmenu" aria-label="Primary">
      ${NAV.map(([h, t]) => `<a class="nav__link" href="${h}"${h === current ? ' aria-current="page"' : ''}>${t}</a>`).join('')}
      <a class="nav__link" href="${GITHUB}" data-event="github_open">GitHub</a>
    </nav>
    <div class="nav__end">
      <button class="iconbtn" id="themetoggle" type="button" aria-label="Switch colour theme">
        <svg class="iconbtn__sun" viewBox="0 0 24 24" width="18" height="18" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="4.2" stroke="currentColor" stroke-width="1.6"/><path d="M12 2.6v2.2M12 19.2v2.2M4.2 12H2M22 12h-2.2M6.3 6.3 4.8 4.8M19.2 19.2l-1.5-1.5M17.7 6.3l1.5-1.5M4.8 19.2l1.5-1.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
        <svg class="iconbtn__moon" viewBox="0 0 24 24" width="18" height="18" fill="none" aria-hidden="true"><path d="M20.5 14.2A8.6 8.6 0 0 1 9.8 3.5a8.7 8.7 0 1 0 10.7 10.7Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>
      </button>
      <a class="btn btn--primary btn--sm nav__cta" href="/#start" data-event="quickstart_open">Get started</a>
      <button class="iconbtn nav__toggle" id="navtoggle" type="button" aria-expanded="false" aria-controls="navmenu" aria-label="Menu">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" aria-hidden="true"><path d="M4 8h16M4 16h16" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
      </button>
    </div>
  </div>
</header>`;
}

export function footer(): string {
  const ext = (h: string) => /^https?:/.test(h);
  const col = (label: string, tone: string, links: Array<[string, string]>) => `
      <nav class="footer__col" aria-label="${label}" style="--tone: var(--${tone})">
        <h2 class="footer__h"><i aria-hidden="true"></i>${label}</h2>
        <ul>${links.map(([h, t]) => `<li><a href="${h}"${ext(h) ? ' rel="noopener"' : ''}>${t}${ext(h) ? '<span class="footer__ext" aria-hidden="true">↗</span>' : ''}</a></li>`).join('')}</ul>
      </nav>`;
  return `
<footer class="footer">
  <div class="wrap">
    <div class="footer__top">
      <div class="footer__brand">
        <a class="brand" href="/" aria-label="LazyLayers home">${BRAND}<span class="brand__name">LazyLayers</span></a>
        <p>Open-source caching for Node.js and Cloudflare Workers. Memory first, a shared L2 when you need it, one <code>getOrSet</code> call.</p>
        ${install('install--foot')}
        <div class="footer__social">
          <a class="footer__icon" href="${GITHUB}" data-event="github_open" aria-label="LazyLayers on GitHub">${icon('github', 18)}</a>
          <a class="footer__icon" href="https://www.npmjs.com/package/lazy-layers-cache" aria-label="lazy-layers-cache on npm">${icon('npm', 18)}</a>
          <a class="footer__icon" href="/llms.txt" aria-label="llms.txt, a summary for language models">${glyph('book', 18)}</a>
        </div>
      </div>
      <div class="footer__cols">
        ${col('Product', 'lime', [['/how-it-works/', 'How it works'], ['/distributed/', 'Distributed caching'], ['/memory/', 'Intelligent eviction'], ['/cloudflare/', 'Cloudflare'], ['/roadmap/', 'Roadmap']])}
        ${col('Evidence', 'violet', [['/benchmarks/', 'Benchmarks'], ['/compare/', 'Compare libraries'], [`${GITHUB}/blob/main/CHANGELOG.md`, 'Changelog'], [`${GITHUB}/tree/main/audit`, 'Engineering audit']])}
        ${col('Learn', 'cyan', [['/docs/quickstart', 'Quickstart'], ['/docs/reference/configuration', 'Configuration'], ['/docs/guides/load-testing', 'Load testing'], [`${GITHUB}/tree/main/skills/lazy-layers-cache`, 'Agent skill']])}
        ${col('Project', 'coral', [[GITHUB, 'GitHub'], ['https://www.npmjs.com/package/lazy-layers-cache', 'npm'], [`${GITHUB}/blob/main/LICENSE`, 'MIT license'], [`${GITHUB}/blob/main/SECURITY.md`, 'Security']])}
      </div>
    </div>
    <div class="footer__bar">
      <p class="footer__status"><span class="footer__dot" aria-hidden="true"></span><span>v__LAZY_LAYERS_VERSION__</span><span>MIT</span><span>Node.js 20+</span><span>Cloudflare Workers</span></p>
      <a class="footer__totop" href="#top">Back to top <span aria-hidden="true">↑</span></a>
    </div>
    <p class="footer__legal">Redis, Cloudflare, MongoDB, RabbitMQ, NATS and Node.js are trademarks of their owners. Naming them here implies no endorsement.</p>
  </div>
  <p class="footer__word" aria-hidden="true">LazyLayers</p>
</footer>
<span class="sr-only" id="status" role="status"></span>`;
}

/* ══ Home ═══════════════════════════════════════════════════════════════ */

export const hero = () => heroCluster();

/* ── A strip that keeps moving: facts, not benchmarks ────────────────── */

/**
 * Stress and fault results for 8.0: the isolated chaos run of 2026-11-12 against
 * the built package and a real Redis in Docker (audit/raw/chaos-current.json).
 * vite.config.ts checks these against that file whenever it is present.
 */
export const STRESS = {
  date: '2026-11-12',
  passed: 15,
  total: 15,
  leaderKilledMs: 191,
  pubsubRecoveryMs: 71,
  instances: 100,
  requests: 200,
  setup: 'Redis 7 in Docker capped at 96 MiB and 1 CPU, Apple M5, Node 24.21',
  source: `${GITHUB}/blob/main/audit/raw/chaos-current.json`,
  method: `${GITHUB}/blob/main/audit/09-chaos-test-results.md`,
};

export function marquee(dl: Downloads | null): string {
  // Compact tiles: a glyph, a number and two or three words. The conditions live in the title.
  type Tile = { ic: string; tone: string; v: string; k: string; full: string; dl?: boolean };
  const fault = `Fault test, ${STRESS.date}: ${STRESS.setup}. Single observations, not production traffic.`;
  const tiles: Tile[] = [];
  if (dl) tiles.push({ ic: icon('npm', 18), tone: 'coral', v: fmt(dl.since), k: 'downloads · v8', dl: true, full: `${fmt(dl.since)} npm downloads since version 8.0.0 on ${sinceLabel}. ${fmt(dl.lifetime)} since the first release on ${firstLabel}.` });
  tiles.push(
    { ic: glyph('shield', 20), tone: 'lime', v: `${STRESS.passed}/${STRESS.total}`, k: 'faults passed', full: `${STRESS.passed} of ${STRESS.total} fault scenarios passed on real Redis. ${fault}` },
    { ic: glyph('fanout', 20), tone: 'violet', v: `${STRESS.instances}→1`, k: 'servers, one load', full: `${STRESS.instances} instances asked for one cold key, and the origin loaded it once. ${fault}` },
    { ic: glyph('refresh', 20), tone: 'cyan', v: `${STRESS.leaderKilledMs} ms`, k: 'leader failover', full: `${STRESS.leaderKilledMs} ms to recover when the server doing the load is killed. ${fault}` },
    { ic: glyph('lease', 20), tone: 'amber', v: '1M→1', k: 'callers, one query', full: `${fmt(HERD.callers)} callers on one cold key across ${HERD.processes} servers sharing Redis: one query, ${fmt(HERD.callers - 1)} served its value, all within ${Math.round(HERD.distributedMs)} ms. ${HERD.date}, one machine.` },
    { ic: glyph('gauge', 20), tone: 'cyan', v: `${Math.round(LOAD.cache.rps / 1000)}k/s`, k: 'one process', full: `${fmt(LOAD.cache.rps)} requests a second over ${fmt(LOAD.requests)} API requests on one Node.js process, against ${fmt(LOAD.none.rps)} without a cache. ${LOAD.setup}.` },
    { ic: glyph('database', 20), tone: 'coral', v: `−${Math.round((1 - LOAD.cache.db / LOAD.none.db) * 100)}%`, k: 'database queries', full: `${fmt(LOAD.cache.db)} database queries instead of ${fmt(LOAD.none.db)} for ${fmt(LOAD.requests)} requests, starting cold.` },
    { ic: glyph('chip', 20), tone: 'violet', v: `${LOAD.cache.usPerReq} µs`, k: 'CPU per request', full: `${LOAD.cache.usPerReq} µs of server CPU per request, cache and a bare HTTP handler, at ${LOAD.cache.cpuPct}% of one core on average.` },
    { ic: glyph('memory', 20), tone: 'lime', v: `${Math.round(LOAD.cache.rssMB)} MB`, k: 'peak memory', full: `${LOAD.cache.rssMB} MB peak RSS for the API process with a 64 MB L1, during ${fmt(LOAD.requests)} requests.` },
    { ic: glyph('broadcast', 20), tone: 'rose', v: `${STRESS.pubsubRecoveryMs} ms`, k: 'bus resync', full: `${STRESS.pubsubRecoveryMs} ms to trust L1 again after a Pub/Sub drop. ${fault}` },
    { ic: glyph('route', 20), tone: 'lime', v: '2', k: 'trips per miss', full: 'Two Redis round trips per miss, lease included.' },
  );
  const li = (hidden: boolean) => tiles.map((t) => `<li class="tile tile--${t.tone}"${hidden ? '' : ` title="${esc(t.full)}"${t.dl ? ' data-dl' : ''}`}><span class="tile__ic" aria-hidden="true">${t.ic}</span><b${t.dl ? ' data-dl-since' : ''}${hidden ? '' : ` aria-label="${esc(t.full)}"`}>${esc(t.v)}</b><span class="tile__k" aria-hidden="true">${esc(t.k)}</span></li>`).join('');
  return `
  <div class="marquee" role="region" aria-label="LazyLayers 8.0 under stress">
    <ul class="marquee__track">${li(false)}</ul>
    <ul class="marquee__track" aria-hidden="true">${li(true)}</ul>
  </div>`;
}

/* ── Live npm numbers under the hero install command ───────────────── */

export function npmStats(dl: Downloads | null): string {
  const label = dl ? `${fmt(dl.since)} downloads since version 8.0.0 on ${sinceLabel}, ${fmt(dl.week)} in the last week. ${fmt(dl.lifetime)} since the first release on ${firstLabel}.` : '';
  return `
      <a class="npm" href="https://www.npmjs.com/package/lazy-layers-cache" data-npm${dl ? ` data-dl aria-label="${esc(`lazy-layers-cache on npm, version __LAZY_LAYERS_VERSION__. ${label}`)}" title="${esc(`${fmt(dl.lifetime)} downloads since the first release, ${firstLabel}`)}"` : ''}>
        ${icon('npm', 16)}
        <span class="npm__v" data-npm-version>v__LAZY_LAYERS_VERSION__</span>
        ${dl ? `<span><b data-dl-since>${fmt(dl.since)}</b> downloads since v8.0</span><span><b data-dl-week>${fmt(dl.week)}</b> last week</span>` : '<span>lazy-layers-cache</span>'}
        <span class="npm__live" aria-hidden="true">live</span>
      </a>
      <a class="proofpill" href="/benchmarks/#herd">${glyph('lease', 16)}<span><b>${fmt(HERD.callers)}</b> callers</span><span class="proofpill__arrow" aria-hidden="true">→</span><span><b>1</b> query</span><span class="proofpill__dim">${HERD.processes} servers · ${Math.round(HERD.distributedMs)} ms</span></a>`;
}

const skillCmd = () => `
      <div class="skill__cmd">
        <code><span class="install__prompt" aria-hidden="true">$</span>${SKILL_CMD}</code>
        <button class="skill__copy" type="button" data-copy="${SKILL_CMD}" data-event="skill_copy_success" aria-label="Copy the agent skill install command">${glyph('copy', 18)}<span data-copy-label class="sr-only">Copy</span></button>
      </div>`;

/* ── Third: start building, by hand or with an agent ──────────────── */

const PROMPTS = [
  'Add LazyLayers with a Redis L2 to my Express API',
  'Stop /products from stampeding the database',
  'Invalidate a tenant’s cached users after a write',
  'Cache Workers KV reads in my Hono app',
];

const FIRST = `import { setupCache } from 'lazy-layers-cache'

const cache = await setupCache({ redis: false })
const user = await cache.getOrSet('user:42',
  () => db.users.find(42))`;

export function startBuilding(): string {
  return `
  <div class="start">
    <article class="start__card start__card--agent">
      <p class="start__label">${glyph('spark', 16)} With your AI coding tool</p>
      ${skillCmd()}
      <p class="start__fine">For Claude Code, Cursor, Codex, GitHub Copilot and other agents that read skills. Then ask:</p>
      <ul class="prompts">${PROMPTS.map((p) => `<li><button type="button" class="prompt" data-copy="${esc(p)}" aria-label="Copy prompt: ${esc(p)}">${glyph('copy', 14)}<span data-copy-label>${esc(p)}</span></button></li>`).join('')}</ul>
      <p class="start__links">${learn(`${GITHUB}/blob/main/skills/lazy-layers-cache/SKILL.md`, 'Read the skill')}${learn('/llms.txt', 'llms.txt')}${learn('/llms-full.txt', 'llms-full.txt')}</p>
    </article>
    <article class="start__card">
      <p class="start__label">${glyph('terminal', 16)} By hand</p>
      ${install('install--block')}
      ${codeBlock('cache.mjs', FIRST, 'start-code', 'no Redis needed')}
      <p class="start__fine">The first call runs your loader. Every call after it reads from memory until the value expires.</p>
      <div class="start__actions">
        <a class="btn btn--primary" href="/docs/quickstart" data-event="docs_quickstart_open">Quick start <span aria-hidden="true">→</span></a>
        ${learn('/how-it-works/', 'How it works')}
      </div>
    </article>
  </div>`;
}

/* ── Fourth: four results ────────────────────────────────────────────── */

/** The libraries chart, with tabs; used on /benchmarks/. */
const benchCharts = (prefix: string) => `
    <div class="bench" data-tabs>
      <div class="bench__bar">
        <div class="bench__tabs" role="tablist" aria-label="Benchmark">
          ${BENCH_CHARTS.map((c, i) => `<button class="chiptab" role="tab" type="button" id="${prefix}-tab-${c.id}" aria-controls="${prefix}-${c.id}" aria-selected="${i === 0}"${i ? ' tabindex="-1"' : ''}>${esc(c.tab)}</button>`).join('')}
        </div>
        <p class="bench__legend" aria-hidden="true"><span><i class="is-ours"></i>LazyLayers</span><span><i></i>Other libraries</span></p>
      </div>
      ${BENCH_CHARTS.map((c, i) => chart(c, i === 0, prefix)).join('')}
    </div>`;

/**
 * One million callers on one cold key, from benchmarks/results/8.0.0/herd-million.json
 * (benchmarks/herd-million.mjs). vite.config.ts checks these against that file.
 */
export const HERD = {
  date: '2026-12-03',
  callers: 1_000_000,
  processes: 10,
  loaderMs: 25,
  loaderCalls: 1,
  distributedMs: 206.4,
  inProcessMs: 293.8,
  source: `${GITHUB}/blob/main/benchmarks/results/8.0.0/herd-million.json`,
  script: `${GITHUB}/blob/main/benchmarks/herd-million.mjs`,
};

/* ── "On your stack": what it runs on, stores in, syncs over, reports to ── */

function stackGrid(): string {
  return `
  <div class="stack">
    ${COMPAT.map((g) => `
    <div class="stack__col stack__col--${g.id}">
      <p class="stack__h"><i aria-hidden="true"></i>${esc(g.title)}</p>
      <ul>${g.items.map((it) => `<li><span class="stack__ic" aria-hidden="true">${icon(it.icon as IconName, 20)}</span><span class="stack__t"><b>${esc(it.name)}</b><small>${esc(it.note)}</small></span></li>`).join('')}</ul>
    </div>`).join('')}
  </div>
  <p class="links">${learn('/docs/installation', 'Install for your stack')}${learn('/benchmarks/#charts', '8.0 against five other libraries')}</p>`;
}

export function benchHome(): string {
  const before = 6490, after = 1610;
  return `
  <div class="benchsw" data-benchsw="results">
  <div class="benchsw__results" id="bench-home-results">
  <div class="results">
    <article class="result">
      <p class="result__v"><b>4×</b><span>lower warm-hit latency</span></p>
      <div class="result__viz result__viz--bars" aria-hidden="true">
        <span style="--w:100%"><i>0.7</i><em>${fmt(before)} ns</em></span>
        <span class="is-ours" style="--w:${((after / before) * 100).toFixed(1)}%"><i>8.0</i><em>${fmt(after)} ns</em></span>
      </div>
      <p>Compared with v0.7.0, in the default encoded mode: ${fmt(before)} ns down to ${fmt(after)} ns per warm <code>getOrSet</code> hit.</p>
    </article>
    <article class="result">
      <p class="result__v"><b>2</b><span>Redis round trips per miss</span></p>
      <div class="result__viz result__viz--trips" aria-hidden="true">
        <span><i>0.7</i>${'<b></b>'.repeat(7)}</span>
        <span class="is-ours"><i>8.0</i>${'<b></b>'.repeat(2)}</span>
      </div>
      <p>Down from seven on the benchmarked cache-miss path, lease coordination included.</p>
    </article>
    <article class="result">
      <p class="result__v"><b>1</b><span>query for ${fmt(HERD.callers)} callers</span></p>
      <div class="result__viz result__viz--fan" aria-hidden="true">
        <svg viewBox="0 0 240 64">${Array.from({ length: 9 }, (_, i) => `<path d="M4 ${4 + i * 7} C 120 ${4 + i * 7}, 120 32, 196 32"/>`).join('')}<circle cx="212" cy="32" r="12"/></svg>
      </div>
      <p>${HERD.processes} servers sharing Redis, one cold key. The lease let one server run the query. The other ${fmt(HERD.callers - 1)} callers got its value, all within ${Math.round(HERD.distributedMs)} ms.</p>
    </article>
    <article class="result">
      <p class="result__v"><b>${(LOAD.cache.rps / LOAD.none.rps).toFixed(1)}×</b><span>more requests per second</span></p>
      <div class="result__viz result__viz--bars" aria-hidden="true">
        <span style="--w:${((LOAD.none.rps / LOAD.cache.rps) * 100).toFixed(1)}%"><i>none</i><em>${fmt(LOAD.none.rps)}/s</em></span>
        <span class="is-ours" style="--w:100%"><i>8.0</i><em>${fmt(LOAD.cache.rps)}/s</em></span>
      </div>
      <p>${fmt(LOAD.requests)} API requests on one Node.js process, with ${Math.round((1 - LOAD.cache.db / LOAD.none.db) * 100)}% fewer database queries than with no cache.</p>
    </article>
  </div>
  </div>
  <div class="benchsw__charts" id="bench-home-charts" hidden>
    ${stackGrid()}
  </div>
  </div>
  <p class="source">Measured on ${esc(BENCH_SOURCE.machine)} with ${esc(BENCH_SOURCE.node)}. Warm hit and round trips: ${esc(BENCH_SOURCE.date)}, ${esc(BENCH_SOURCE.runs)}. The one-million runs: ${HERD.date}, Redis 7 in Docker on the same machine.</p>
  <p class="links">${learn('/benchmarks/', 'Explore benchmarks')}${learn('/compare/', 'Compare caching libraries')}</p>`;
}

/* ── Problems → fixes (tabbed) ───────────────────────────────────────── */

const PROBLEMS: Array<{
  key: string; tab: string; glyph: GlyphName; eyebrow: string; title: string; body: string; href: string;
  proof: { stat: string; text: string }; code: string;
}> = [
  {
    key: 'memory', tab: 'Intelligent eviction', glyph: 'memory', eyebrow: 'Intelligent eviction memory',
    title: 'Memory that knows what to let go.',
    body: 'Give L1 a **byte budget** and it stays inside it. When the heap or the container gets close to its limit, the cache __gives memory back on its own__: stale fail-safe copies first, then whatever your eviction policy values least. It works the same with **S3-FIFO, SIEVE, LRU and FIFO**.',
    href: '/memory/',
    proof: { stat: '78.2%', text: 'hit ratio on skewed traffic with S3-FIFO, the default policy' },
    code: "levels: { L1: { maxMemory: '256MB' } }",
  },
  {
    key: 'local', tab: 'Repeated queries', glyph: 'database', eyebrow: 'In-memory L1',
    title: 'Stop asking the database the same question.',
    body: 'Keep __frequently requested data in memory__ and avoid querying your database **for every request**.',
    href: '/docs/concepts/layers',
    proof: { stat: '1,610 ns', text: 'per warm hit in the default mode, on an Apple M5' },
    code: 'levels: { L1: { maxEntries: 25_000, ttlMs: 60_000 } }',
  },
  {
    key: 'stampede', tab: 'Cache stampedes', glyph: 'lease', eyebrow: 'Stampede protection',
    title: 'Many misses. One query.',
    body: 'When hundreds of requests miss the same key, they __share the work__ instead of running **hundreds of identical queries**. With Redis, refreshes are coordinated **across servers** too.',
    href: '/distributed/#leases',
    proof: { stat: '30.8 ms', text: 'for 10,000 callers on one cold key, with one 20 ms loader call' },
    code: "await cache.getOrSet(`user:${id}`, () => db.users.findById(id))",
  },
  {
    key: 'pool', tab: 'Connection pools', glyph: 'database', eyebrow: 'Postgres · MySQL · SQLite · MongoDB',
    title: 'Stop draining your connection pool.',
    body: 'Every cache hit is a query that __never borrows a connection__ from your **Postgres, MySQL, SQLite or MongoDB** pool. On a miss, callers for the same key **share one query**, and only a few loads run at once per process, so a traffic spike __waits briefly in your app__ instead of exhausting the pool. After a write, invalidate the key and **every server drops its copy**. If the event bus is down for a moment, the events wait in a bounded queue and go out when it returns.',
    href: '/docs/guides/stampede-protection',
    proof: { stat: '32', text: 'loads at once per process by default. The rest wait up to 1 second.' },
    code: 'originLoad: { maxConcurrent: 10 }  // at most your pool size',
  },
  {
    key: 'coherence', tab: 'Stale data', glyph: 'broadcast', eyebrow: 'Invalidation',
    title: 'Change it once. Every server hears it.',
    body: 'Notify other instances __when cached data changes__, so **each server can drop its local copy**.',
    href: '/distributed/#invalidation',
    proof: { stat: '0.8 ms', text: 'until a waiting server has a value another server loaded' },
    code: "await cache.invalidateTags(['tenant:42'])",
  },
  {
    key: 'fallback', tab: 'Outages', glyph: 'shield', eyebrow: 'Fail-safe',
    title: 'Keep answering when the database can’t.',
    body: 'Serve __eligible stale values__ when **your database is unavailable**, and work around temporary cache failures.',
    href: '/distributed/#failures',
    proof: { stat: '30 s', text: 'past expiry: how long the last good value stays usable by default' },
    code: 'failSafe: { enabled: true }',
  },
];

const PANEL_FIT: Fit = { aspect: 1.32, loop: 8, pad: 10 };

/** Body copy with two marks: **weight** and __a lime underline__ on the phrase that matters. */
const rich = (s: string) => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/__(.+?)__/g, '<u>$1</u>');

export function problems(): string {
  const n = PROBLEMS.length;
  return `
  <div class="probs" data-carousel>
    <div class="probs__bar">
      <div class="probs__tabs" role="group" aria-label="Jump to a problem">
        ${PROBLEMS.map((p, i) => `<button class="chiptab" type="button" data-go="${i}" aria-controls="prob-${i}"${i === 0 ? ' aria-current="true"' : ''}>${glyph(p.glyph, 16)}${esc(p.tab)}</button>`).join('')}
      </div>
    </div>
    <div class="probs__track" role="region" aria-label="Caching problems, scroll sideways" tabindex="0">
    ${PROBLEMS.map((p, i) => `
    <article class="probs__panel${i === 0 ? ' is-current' : ''}" id="prob-${i}" data-i="${i}" aria-label="${i + 1} of ${n}: ${esc(p.tab)}">
      <div class="probs__body">
        <div class="probs__text">
          <h3>${esc(p.title)}</h3>
          <p>${rich(p.body)}</p>
          ${learn(p.href)}
        </div>
        <div class="probs__art">${sceneArt('prob', p.key, 'iso--story', p.key === 'memory' ? { ...PANEL_FIT, loop: 11 } : p.key === 'pool' ? { ...PANEL_FIT, loop: 10 } : PANEL_FIT)}</div>
      </div>
      <div class="probs__proof">
        <p class="proof"><b>${esc(p.proof.stat)}</b><span>${esc(p.proof.text)}</span></p>
        <p class="probs__code"><span aria-hidden="true">›</span><code>${highlight(p.code)}</code></p>
      </div>
    </article>`).join('')}
    </div>
  </div>`;
}

/* ── How it works: the read path ─────────────────────────────────────── */

export function readpath(): string {
  const steps = [
    { id: 'l1', tone: 'lime', name: 'L1', title: 'Local memory', text: 'Return frequently accessed values directly from memory, without a network request.' },
    { id: 'l2', tone: 'violet', name: 'L2', title: 'Shared cache', text: 'When memory misses, check Redis or another configured L2 before reaching your database.' },
    { id: 'origin', tone: 'coral', name: 'Origin', title: 'Your database or API', text: 'When neither cache has the value, your loader runs and fills the cache layers for the next request.' },
  ];
  return `
  <figure class="rp" id="readpath" data-trace="all">
    <div class="rp__art">${readPath()}</div>
    <div class="rp__side">
      <p class="rp__hint" id="rp-hint">${glyph('route', 18)} Pick a layer to trace a read</p>
      <div class="rp__steps" role="group" aria-labelledby="rp-hint">
        ${steps.map((s) => `
        <button class="rp__step rp__step--${s.tone}" type="button" data-trace-to="${s.id}" aria-pressed="false">
          <span class="rp__dot" aria-hidden="true"></span>
          <span class="rp__name">${esc(s.name)}</span>
          <span class="rp__title">${esc(s.title)}</span>
          <span class="rp__text">${esc(s.text)}</span>
        </button>`).join('')}
      </div>
      <figcaption class="sr-only" id="readpath-caption" aria-live="polite">A read goes down only as far as it must: L1, then L2, then your loader.</figcaption>
      ${learn('/docs/concepts/layers', 'Explore how caching works')}
    </div>
  </figure>`;
}

/* ── Quickstart ──────────────────────────────────────────────────────── */

const FIRST_CACHE = `import { setupCache } from 'lazy-layers-cache'

const cache = await setupCache({
  namespace: 'demo',
  redis: false,
})

try {
  const load = async () => ({ name: 'Ada' })

  await cache.getOrSet('user:42', load)
  const user = await cache.getOrSet('user:42', load)

  console.log(user.name)
} finally {
  await cache.close()
}`;

export const quickstart = () => `
  <div class="qs">
    ${codeBlock('cache-demo.mjs', FIRST_CACHE, 'qs-code', 'Node.js · no Redis')}
    <p class="qs__note">${glyph('terminal', 18)}<span>The first request loads the data. The second reads it from memory. Save it and run <code>node cache-demo.mjs</code>.</span></p>
  </div>
  <p class="center">${learn('/docs/quickstart', 'Follow the quickstart')}</p>`;

/* ── Distributed caching: a sticky story ─────────────────────────────── */

const STORY = [
  { key: 'lease', id: 'leases', g: 'lease' as GlyphName, title: 'Coordinate refreshes', text: 'A Redis lease lets one server load a missing key while the others wait, then wakes them with the value. Your database sees one query, not one per server.' },
  { key: 'coherence', id: 'invalidation', g: 'broadcast' as GlyphName, title: 'Share invalidations', text: 'Invalidate a key, a pattern or a tag, and an event bus tells every other instance to drop its local copy.' },
  { key: 'outage', id: 'failures', g: 'shield' as GlyphName, title: 'Handle temporary failures', text: 'Stale values, bounded retries and circuit breakers soften slow or unavailable dependencies. If nothing usable is cached, a request can still fail.' },
];

export function distributed(): string {
  const fit: Fit = { aspect: 1.25, loop: 8, pad: 14 };
  const w = widthOf(STORY.map((s) => s.key), fit);
  return `
  <div class="story" data-story="0">
    <div class="story__stage" aria-hidden="true">
      ${STORY.map((s, i) => `<div class="story__art" data-i="${i}">${sceneArt('dist-stage', s.key, 'iso--story', { ...fit, minW: w })}</div>`).join('')}
    </div>
    <ol class="story__steps">
      ${STORY.map((s, i) => `
      <li class="story__step" data-i="${i}">
        <div class="story__inline">${sceneArt('dist', s.key, 'iso--story', { ...fit, minW: w })}</div>
        <p class="eyebrow">${glyph(s.g, 18)}0${i + 1}</p>
        <h3>${esc(s.title)}</h3>
        <p>${esc(s.text)}</p>
        ${learn(`/distributed/#${s.id}`)}
      </li>`).join('')}
    </ol>
  </div>`;
}

/* ── Deployment and ecosystem ────────────────────────────────────────── */

const DEPLOY = [
  { name: 'In memory', text: 'A lightweight, bounded cache for a single Node.js process.', link: ['/docs/quickstart', 'Get started'] },
  { name: 'Redis', text: 'Shared caching, coordinated refreshes and invalidation across application instances.', link: ['/docs/setups/multi-instance', 'Explore Redis setup'] },
  { name: 'Cloudflare', text: 'Cache at the edge with Workers KV, or use Durable Objects for shared coordination.', link: ['/cloudflare/', 'Explore Cloudflare setup'] },
  { name: 'MongoDB', text: 'Coordinate locks, counters, rate limits and invalidation through the MongoDB you already run.', link: ['/docs/setups/coordination', 'Explore MongoDB coordination'] },
];

const WORKS: Array<[IconName, string]> = [
  ['node', 'Node.js'], ['ts', 'TypeScript'], ['hono', 'Hono'], ['express', 'Express'], ['fastify', 'Fastify'],
  ['redis', 'Redis'], ['cloudflare', 'Cloudflare'], ['nats', 'NATS'], ['rabbit', 'RabbitMQ'], ['mongodb', 'MongoDB'],
  ['prometheus', 'Prometheus'], ['otel', 'OpenTelemetry'],
];

export const deploy = () => `
  <div class="setups">
    ${SETUPS.map((_, i) => {
      const d = DEPLOY[i];
      return `
    <article class="setup">
      <div class="setup__art">${setupArt(i, d.name)}</div>
      <h3>${esc(d.name)}</h3>
      <p>${esc(d.text)}</p>
      ${learn(d.link[0], d.link[1])}
    </article>`;
    }).join('')}
  </div>
  <div class="works">
    <p>Works with</p>
    <ul aria-label="Works with">${WORKS.map(([i, n]) => `<li>${icon(i, 20)}<span>${esc(n)}</span></li>`).join('')}</ul>
  </div>`;

/* ── Fifth: features, each in a few lines ───────────────────────────── */

const FEATURES: Array<{ g: GlyphName; t: string; p: string; code: string; href: string }> = [
  { g: 'layers', t: 'Read-through, in layers', p: 'Memory first, then Redis or KV, then your loader.', code: "l2: new RedisStore(redis)", href: '/docs/concepts/layers' },
  { g: 'lease', t: 'Stampede protection', p: 'On by default. One load per key in a process, and across servers with Redis.', code: "await cache.getOrSet(key, load)", href: '/docs/guides/stampede-protection' },
  { g: 'tag', t: 'Tags and patterns', p: 'Invalidate a group of keys without scanning for them.', code: "await cache.invalidateTags(['tenant:42'])", href: '/docs/concepts/invalidation' },
  { g: 'broadcast', t: 'Event buses', p: 'Redis Pub/Sub, NATS, RabbitMQ, Durable Objects or MongoDB change streams.', code: "eventBus: new RedisEventBus(redis, 'cache')", href: '/distributed/#invalidation' },
  { g: 'shield', t: 'Fail-safe and timeouts', p: 'Serve the last good value instead of waiting on a slow loader.', code: "timeouts: { softMs: 200, hardMs: 2_000 }", href: '/docs/guides/failure-handling' },
  { g: 'refresh', t: 'Early refresh', p: 'Reload hot keys in the background before they expire.', code: "earlyRefresh: 0.8", href: '/docs/guides/batches-and-freshness' },
  { g: 'memory', t: 'Intelligent eviction', p: 'A byte budget that gives memory back under pressure, with any policy: S3-FIFO by default, SIEVE, LRU or FIFO.', code: "L1: { maxMemory: '256MB' }", href: '/memory/' },
  { g: 'route', t: 'Namespaces', p: 'Prefixed views that share layers and connections, each with its own clear().', code: "const users = cache.namespace('users')", href: '/docs/guides/batches-and-freshness' },
  { g: 'gauge', t: 'Observability', p: 'Prometheus metrics and a token-protected live dashboard.', code: "observability: true", href: '/docs/guides/observability' },
];

export const features = () => `
  <div class="feats">
    ${FEATURES.map((f) => `
    <article class="feat">
      <h3>${glyph(f.g, 18)}${esc(f.t)}</h3>
      <p>${esc(f.p)}</p>
      <pre class="feat__code"><code>${highlight(f.code)}</code></pre>
      ${learn(f.href, 'Configure')}
    </article>`).join('')}
  </div>`;

/* ── Sixth, last before the footer: the comparison table ─────────────── */

function cell(c: Cell): string {
  if (c === true) return `<span class="mx mx--yes">${glyph('check', 16, 'Yes')}</span>`;
  if (c === false) return '<span class="mx mx--no" aria-label="Not in its README">·</span>';
  return `<span class="mx mx--part">${esc(c)}</span>`;
}

function matrix(): string {
  const totals = COMPARE_LIBS.map((_, i) => COMPARE_ROWS.filter((r) => r.cells[i] === true).length);
  return `
    <div class="table-wrap table-wrap--matrix" role="region" aria-label="Feature comparison table, scrolls sideways" tabindex="0">
      <table class="matrix">
        <thead><tr><th scope="col">Feature</th>${COMPARE_LIBS.map((l, i) => `<th scope="col"${i === 0 ? ' class="is-ours"' : ''}>${esc(l.name)}<small>${l.version}</small></th>`).join('')}</tr></thead>
        <tbody>${COMPARE_ROWS.map((r) => `<tr><th scope="row">${esc(r.feature)}</th>${r.cells.map((c, i) => `<td${i === 0 ? ' class="is-ours"' : ''}>${cell(c)}</td>`).join('')}</tr>`).join('')}</tbody>
        <tfoot><tr><th scope="row">Rows fully covered</th>${totals.map((t, i) => `<td${i === 0 ? ' class="is-ours"' : ''}>${t}/${COMPARE_ROWS.length}</td>`).join('')}</tr></tfoot>
      </table>
    </div>
    <p class="source">Read from each library’s README at the version benchmarked, on ${BENCH_SOURCE.date}. A dash means the README does not mention it, which is not proof the library lacks it. <a href="${BENCH_SOURCE.url}#features-compared">Full table with sources</a></p>`;
}

export const compareHome = () => `
  ${matrix()}
  <div class="closer">
    <h3 class="closer__t">Cache your next database query.</h3>
    <p>Add LazyLayers to your application and make the most of every read.</p>
    <div class="closer__ways">
      <div class="closer__way">
        <p class="start__label">${glyph('terminal', 16)} By hand</p>
        ${install('install--block')}
      </div>
      <div class="closer__way closer__way--agent">
        <p class="start__label">${glyph('spark', 16)} With your AI coding tool</p>
        ${skillCmd()}
      </div>
    </div>
    <div class="actions">
      <a class="btn btn--primary" href="/docs/quickstart" data-event="docs_quickstart_open">Get started <span aria-hidden="true">→</span></a>
      <a class="btn btn--ghost" href="${GITHUB}" data-event="github_open">View on GitHub</a>
    </div>
    <p class="links">${learn('/compare/', 'When to pick something else')}</p>
  </div>`;

/* ── FAQ ─────────────────────────────────────────────────────────────── */

export const faq = () => FAQS.map((f, i) => `
  <details class="qa"${i === 0 ? ' open' : ''}>
    <summary><h3>${esc(f.q)}</h3><span class="qa__icon" aria-hidden="true"></span></summary>
    <p>${esc(f.a)}</p>
  </details>`).join('');

export function faqJsonLd(): string {
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: FAQS.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
  });
}

/* ══ Subpages ═══════════════════════════════════════════════════════════ */

/** Date shown on every subpage and used as dateModified in its structured data. */
export const SITE_UPDATED = '2026-12-04';
const updatedLabel = () => new Date(`${SITE_UPDATED}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** `code` in backticks becomes <code> on the page and plain text in JSON-LD. */
const inlineCode = (t: string) => esc(t).replace(/`([^`]+)`/g, '<code>$1</code>');
const plain = (t: string) => t.replace(/`([^`]+)`/g, '$1');

const FAQ_TOPIC: Record<string, string> = {
  benchmarks: 'the numbers',
  compare: 'choosing a cache',
  cloudflare: 'Workers and KV',
  distributed: 'many servers',
  memory: 'eviction',
};

/** Visible questions at the end of a subpage. The same objects feed pageFaqJsonLd. */
const pageFaq = (page: string) => {
  const list: QA[] = PAGE_FAQS[page] ?? [];
  if (!list.length) return '';
  return `
<section class="section section--alt" id="faq" aria-labelledby="faq-title">
  <div class="wrap faq">
    <div class="head faq__head">
      <p class="eyebrow"><span class="dot" aria-hidden="true"></span>FAQ</p>
      <h2 id="faq-title">Questions about <em>${esc(FAQ_TOPIC[page] ?? page)}</em></h2>
      ${learn('/docs/faq', 'Read all FAQs')}
    </div>
    <div class="faq__list">${list.map((f, i) => `
      <details class="qa"${i === 0 ? ' open' : ''}>
        <summary><h3>${esc(f.q)}</h3><span class="qa__icon" aria-hidden="true"></span></summary>
        <p>${inlineCode(f.a)}</p>
      </details>`).join('')}
    </div>
  </div>
</section>`;
};

export function pageFaqJsonLd(page: string): object | null {
  const list = PAGE_FAQS[page];
  if (!list?.length) return null;
  return {
    '@type': 'FAQPage',
    '@id': `https://lazy-layers-cache.vercel.app/${page}/#faq`,
    mainEntity: list.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: plain(f.a) } })),
  };
}

const pageHead = (eyebrow: string, title: string, lead: string, art = '') => `
<section class="phero">
  <div class="wrap phero__grid${art ? '' : ' phero__grid--solo'}">
    <div>
      <p class="crumbs"><a href="/">LazyLayers</a> <span aria-hidden="true">/</span> ${esc(eyebrow)}<span class="crumbs__date">Updated <time datetime="${SITE_UPDATED}">${updatedLabel()}</time></span></p>
      <h1 class="phero__title">${title}</h1>
      <p class="lead">${lead}</p>
    </div>
    ${art ? `<div class="phero__art">${art}</div>` : ''}
  </div>
</section>`;

const nextSteps = (links: Array<[string, string]>) => `
<section class="section section--tight">
  <div class="wrap"><p class="links links--big">${links.map(([h, t]) => learn(h, t)).join('')}</p></div>
</section>`;

/* ── /how-it-works ──────────────────────────────────────────────────── */

export function pageHow(): string {
  return `
${pageHead('How it works', 'Every read takes <em>the shortest path.</em>', 'Call getOrSet with a key and a loader. LazyLayers handles the rest: memory first, then the shared cache, then your loader, and the value fills every layer on the way back.')}
<section class="section section--tight" id="read-path" aria-labelledby="rp-title">
  <div class="wrap">
    <h2 class="sr-only" id="rp-title">The read path</h2>
    ${readpath()}
  </div>
</section>
<section class="section section--alt" id="distributed" aria-labelledby="dist-title">
  <div class="wrap">
    ${head('Distributed caching', 'More servers. <em>Less repeated work.</em>', 'As your application grows, every instance gets its own local cache. LazyLayers connects those instances through shared storage and an event bus.', 'dist-title')}
    ${distributed()}
  </div>
</section>
<section class="section" id="deploy" aria-labelledby="deploy-title">
  <div class="wrap">
    ${head('Deployment', 'Caching that fits <em>your stack.</em>', 'Start with the infrastructure you already have.', 'deploy-title')}
    ${deploy()}
  </div>
</section>
<section class="section section--alt" id="faq" aria-labelledby="faq-title">
  <div class="wrap faq">
    <div class="head faq__head">
      <p class="eyebrow"><span class="dot" aria-hidden="true"></span>FAQ</p>
      <h2 id="faq-title">Before you <em>get started</em></h2>
      ${learn('/docs/faq', 'Read all FAQs')}
    </div>
    <div class="faq__list">${faq()}</div>
  </div>
</section>
${nextSteps([['/docs/quickstart', 'Quick start'], ['/distributed/', 'Distributed caching in depth'], ['/', 'Back to LazyLayers']])}`;
}

/* ── /benchmarks ─────────────────────────────────────────────────────── */

const upgrade = () => `
  <dl class="upgrade">${UPGRADE_STATS.map((s) => `
    <div>
      <dt>${esc(s.label)}</dt>
      <dd class="upgrade__v">${s.value}<small>${esc(s.unit)}</small></dd>
      <dd class="upgrade__was">${esc(s.was)}</dd>
    </div>`).join('')}
  </dl>`;

function chart(c: BenchChart, first: boolean, prefix = 'bench'): string {
  const max = Math.max(...c.bars.map((b) => b.value));
  const floorAt = c.floor ? (c.floor.value / max) * 100 : null;
  return `
  <div class="chart" role="tabpanel" id="${prefix}-${c.id}" aria-labelledby="${prefix}-tab-${c.id}"${first ? '' : ' hidden'}>
    <div class="chart__head">
      <div><h3>${esc(c.title)}</h3><p>${esc(c.question)}</p></div>
      <p class="chart__unit">${esc(c.unit)} · <b>${c.better} is better</b></p>
    </div>
    <ol class="bars"${floorAt !== null ? ` style="--floor:${floorAt.toFixed(2)}%"` : ''}>
      ${c.bars.map((b) => `
      <li class="bar${b.ours ? ' is-ours' : ''}">
        <span class="bar__lib">${esc(b.lib)}${b.note ? ` <em>${esc(b.note)}</em>` : ''}<small>${esc(b.setting)}</small></span>
        <span class="bar__track"><i style="--v:${Math.max(0.8, (b.value / max) * 100).toFixed(2)}%"></i></span>
        <span class="bar__val">${fmt(b.value, c.digits)}</span>
      </li>`).join('')}
    </ol>
    ${c.floor ? `<p class="chart__floor"><i aria-hidden="true"></i>Dashed line: ${esc(c.floor.label)}, the least any library can take.</p>` : ''}
    <p class="chart__take">${glyph('spark', 16)}<span>${esc(c.takeaway)}</span></p>
    <p class="chart__method">${esc(c.method)}</p>
  </div>`;
}

const STRESS_ROWS: Array<[string, string]> = [
  ['Loading server killed mid-refresh', `SIGKILL on the lease holder. A replacement loaded after the lease expired, ${STRESS.leaderKilledMs} ms later. The origin saw one load.`],
  ['Process frozen past its lease', 'SIGSTOP beyond the lease TTL. A replacement won, and the resumed process could not overwrite the newer value.'],
  ['Redis stopped while taking a lease', 'The fallback kept the winning value and suppressed the stale publication to peers.'],
  ['Redis paused during a publish', 'One publication sent, no blind replay, no L1 or peer priming on an unknown outcome.'],
  ['Redis restarted', 'Leases taken before the restart were rejected afterwards.'],
  ['Pub/Sub connection dropped', `The missed event was detected, and L1 was trusted again after reconnecting, ${STRESS.pubsubRecoveryMs} ms after the fault cleared.`],
  ['Origin overloaded', '32 requests against 2 active and 4 queued loads: 6 loads ran, 26 were rejected at once, and the queue drained.'],
  [`${STRESS.instances} cache instances, one cold key`, `2, 10, 50 and ${STRESS.instances} instances sharing Redis, up to ${STRESS.requests} requests: one origin load each time.`],
  ['Corrupt or oversized records', 'A corrupt record became a miss. An 8,199-byte record over the size limit became a miss after 29 bytes were read.'],
];

/**
 * One million HTTP requests against a small user API, from
 * benchmarks/results/8.0.0/api-stress.json (benchmarks/api-stress.mjs).
 * vite.config.ts checks these against that file whenever it is present.
 */
export const LOAD = {
  date: '2026-12-03',
  requests: 1_000_000,
  keys: 100_000,
  connections: 256,
  writePct: 1,
  dbPool: 10,
  dbMs: 2,
  l1Entries: 20_000,
  setup: 'Apple M5, Node 24.21, one API server process, Redis 7 in Docker capped at 1 CPU, load generators on the same machine',
  cache: { rps: 47_058, p50: 2.01, p99: 44.72, db: 98_515, usPerReq: 16, cpuPct: 75.5, rssMB: 286.5, heapMB: 128.2, failed: 369, l1: 726_388, l2: 104_384, joined: 70_683, dbReads: 88_363 },
  none: { rps: 4_394, p50: 58.02, p99: 66.02, db: 1_000_000, usPerReq: 50.1, cpuPct: 22, rssMB: 170.2, heapMB: 62.6, failed: 0 },
  source: `${GITHUB}/blob/main/benchmarks/results/8.0.0/api-stress.json`,
  script: `${GITHUB}/blob/main/benchmarks/api-stress.mjs`,
};

/**
 * Sizing estimates, not measurements. Scaled from the measured server CPU per
 * request with three stated assumptions: one Node.js process per vCPU, a cloud
 * vCPU does ARM_CORE (Graviton, Axion) or X86_THREAD (Intel and AMD hyperthread)
 * of an M5 core's work, and the fleet runs at TARGET of its CPU.
 */
export const SIZING = { ARM_CORE: 0.5, X86_THREAD: 0.4, TARGET: 0.7 };
type Inst = { cloud: string; name: string; vcpu: number; ramGB: number; arch: 'arm' | 'x86'; sustained?: number; note?: string };
export const INSTANCES: Inst[] = [
  { cloud: 'AWS EC2', name: 't4g.medium', vcpu: 2, ramGB: 4, arch: 'arm', sustained: 0.4, note: 'burstable, 20% baseline per vCPU' },
  { cloud: 'AWS EC2', name: 't3.medium', vcpu: 2, ramGB: 4, arch: 'x86', sustained: 0.4, note: 'burstable, 20% baseline per vCPU' },
  { cloud: 'AWS EC2', name: 'm7g.large', vcpu: 2, ramGB: 8, arch: 'arm' },
  { cloud: 'AWS EC2', name: 'm7i.large', vcpu: 2, ramGB: 8, arch: 'x86' },
  { cloud: 'AWS EC2', name: 'c7g.xlarge', vcpu: 4, ramGB: 8, arch: 'arm' },
  { cloud: 'AWS EC2', name: 'c7i.2xlarge', vcpu: 8, ramGB: 16, arch: 'x86' },
  { cloud: 'AWS ECS Fargate', name: '0.5 vCPU · 1 GB', vcpu: 0.5, ramGB: 1, arch: 'x86' },
  { cloud: 'AWS ECS Fargate', name: '1 vCPU · 2 GB', vcpu: 1, ramGB: 2, arch: 'x86' },
  { cloud: 'AWS ECS Fargate', name: '2 vCPU · 4 GB', vcpu: 2, ramGB: 4, arch: 'x86' },
  { cloud: 'Google Cloud', name: 'e2-medium', vcpu: 2, ramGB: 4, arch: 'x86', sustained: 1, note: 'shared core, 1 vCPU sustained' },
  { cloud: 'Google Cloud', name: 'e2-standard-2', vcpu: 2, ramGB: 8, arch: 'x86' },
  { cloud: 'Google Cloud', name: 'n2-standard-4', vcpu: 4, ramGB: 16, arch: 'x86' },
  { cloud: 'Google Cloud', name: 'c4a-standard-2', vcpu: 2, ramGB: 8, arch: 'arm', note: 'Axion' },
  { cloud: 'Google Cloud Run', name: '1 vCPU · 512 MiB', vcpu: 1, ramGB: 0.5, arch: 'x86' },
];
export function estimate(i: Inst) {
  const perCore = 1e6 / LOAD.cache.usPerReq; // requests a fully busy M5 core carries on this path
  const cpus = i.sustained ?? i.vcpu;
  const factor = i.arch === 'arm' ? SIZING.ARM_CORE : SIZING.X86_THREAD;
  const rps = cpus * perCore * factor * SIZING.TARGET;
  const procs = Math.max(1, Math.ceil(i.vcpu));
  const memMB = procs * Math.ceil(LOAD.cache.rssMB / 10) * 10;
  const round = (n: number) => { const p = 10 ** Math.max(0, Math.floor(Math.log10(n)) - 1); return Math.round(n / p) * p; };
  return { rps: round(rps), procs, memMB, memPct: Math.round((memMB / (i.ramGB * 1024)) * 100), dbQps: round(rps * (LOAD.cache.db / LOAD.requests)) };
}

const ms = (n: number) => `${n.toFixed(n < 10 ? 2 : 1)} ms`;
const loadRows = (): Array<[string, string, string]> => [
  ['Requests per second', fmt(LOAD.cache.rps), fmt(LOAD.none.rps)],
  ['Latency p50', ms(LOAD.cache.p50), ms(LOAD.none.p50)],
  ['Latency p99', ms(LOAD.cache.p99), ms(LOAD.none.p99)],
  ['Database queries', fmt(LOAD.cache.db), fmt(LOAD.none.db)],
  ['Server CPU per request', `${LOAD.cache.usPerReq} µs`, `${LOAD.none.usPerReq} µs`],
  ['Server CPU, average', `${LOAD.cache.cpuPct}% of a core`, `${LOAD.none.cpuPct}% of a core`],
  ['Peak memory (RSS)', `${LOAD.cache.rssMB} MB`, `${LOAD.none.rssMB} MB`],
  ['Peak heap', `${LOAD.cache.heapMB} MB`, `${LOAD.none.heapMB} MB`],
  ['Failed requests', fmt(LOAD.cache.failed), fmt(LOAD.none.failed)],
];

function herdMillion(): string {
  return `
<section class="section" id="herd" aria-labelledby="herd-title">
  <div class="wrap">
    ${head('One cold key', `${fmt(HERD.callers)} callers. <em>One query.</em>`, `Every caller asks for the same missing key at the same moment. The loader stands in for a ${HERD.loaderMs} ms database query and counts each call. Each caller checks that it got the value from that one load.`, 'herd-title')}
    <dl class="upgrade">
      <div><dt>database query for ${fmt(HERD.callers)} callers, in both runs</dt><dd class="upgrade__v">${HERD.loaderCalls}</dd></div>
      <div><dt>callers served the value of that one query</dt><dd class="upgrade__v">${fmt(HERD.callers - HERD.loaderCalls)}</dd></div>
      <div><dt>until all were served, across ${HERD.processes} servers sharing Redis</dt><dd class="upgrade__v">${Math.round(HERD.distributedMs)}<small>ms</small></dd></div>
      <div><dt>until all were served, in one process</dt><dd class="upgrade__v">${Math.round(HERD.inProcessMs)}<small>ms</small></dd></div>
    </dl>
    <p class="note">${glyph('lease', 18)}<span><b>How it works.</b> Inside a process, callers for the same key join the load already running. Across servers, a Redis lease lets one of them run the query. The others wait, and the event bus wakes them when the value is published. <b>Setting:</b> <code>inflight.maxWaiters</code> was raised to the callers per process. The default of 10,000 caps memory and rejects the rest with <code>InflightOverloadError</code>. All ${HERD.processes} processes ran on one machine with Redis 7 in Docker. Three repeat runs took 133 to 206 ms across servers and 277 to 295 ms in one process.</span></p>
    <p class="links">${learn(HERD.script, 'The herd script')}${learn(HERD.source, 'Raw results')}${learn('/docs/guides/stampede-protection', 'Stampede protection')}</p>
  </div>
</section>`;
}

function loadTest(): string {
  const c = LOAD.cache;
  const parts: Array<[string, number, string]> = [
    ['L1 memory', c.l1, 'lime'],
    ['Redis L2', c.l2, 'cyan'],
    ['Joined a load', c.joined, 'violet'],
    ['Database', c.dbReads, 'coral'],
  ];
  const reads = parts.reduce((a, [, n]) => a + n, 0);
  const pct = (n: number) => `${((n / reads) * 100).toFixed(1)}%`;
  return `
<section class="section section--alt" id="load" aria-labelledby="load-title">
  <div class="wrap">
    ${head('One million requests', '1,000,000 requests. <em>One process.</em>', `A user API (<code>GET /users/:id</code>, 1% <code>PUT</code>) on one Node.js process, hit with ${fmt(LOAD.requests)} requests over ${LOAD.connections} keep-alive connections. User ids follow a Zipf curve over ${fmt(LOAD.keys)} users. The database is simulated: ${LOAD.dbPool} connections, ${LOAD.dbMs} ms per query. Same run with and without LazyLayers, starting cold.`, 'load-title')}
    <dl class="upgrade">
      <div><dt>requests per second, against ${fmt(LOAD.none.rps)} without a cache</dt><dd class="upgrade__v">${fmt(c.rps)}</dd></div>
      <div><dt>fewer database queries: ${fmt(c.db)} instead of ${fmt(LOAD.none.db)}</dt><dd class="upgrade__v">${Math.round((1 - c.db / LOAD.none.db) * 100)}<small>%</small></dd></div>
      <div><dt>median latency, against ${ms(LOAD.none.p50)}</dt><dd class="upgrade__v">${c.p50.toFixed(1)}<small>ms</small></dd></div>
      <div><dt>server CPU per request, ${c.cpuPct}% of one core on average</dt><dd class="upgrade__v">${c.usPerReq}<small>µs</small></dd></div>
    </dl>
    <div class="served" role="img" aria-label="${esc(`Where ${fmt(reads)} reads were answered: ${parts.map(([l, n]) => `${l} ${fmt(n)}`).join(', ')}`)}">
      <p class="served__t">Where each read was answered</p>
      <div class="served__bar">${parts.map(([l, n, t]) => `<i class="tone-${t}" style="--w:${((n / reads) * 100).toFixed(2)}%" title="${esc(`${l}: ${fmt(n)}`)}"></i>`).join('')}</div>
      <ul class="served__key">${parts.map(([l, n, t]) => `<li><i class="tone-${t}"></i><b>${pct(n)}</b> ${esc(l)} <span>${fmt(n)}</span></li>`).join('')}</ul>
    </div>
    <div class="table-wrap" role="region" aria-label="One million requests, with and without LazyLayers" tabindex="0">
      <table class="table table--load">
        <thead><tr><th scope="col">${fmt(LOAD.requests)} requests</th><th scope="col" class="is-ours">LazyLayers 8.0</th><th scope="col">No cache</th></tr></thead>
        <tbody>${loadRows().map(([k, a, b]) => `<tr><th scope="row">${esc(k)}</th><td class="is-ours">${esc(a)}</td><td>${esc(b)}</td></tr>`).join('')}</tbody>
      </table>
    </div>
    <p class="note">${glyph('shield', 18)}<span><b>Read this before quoting it.</b> ${fmt(c.failed)} requests (${((c.failed / LOAD.requests) * 100).toFixed(2)}%) failed: each was a read that raced a <code>PUT</code> to the same key, and the lease refused to publish the old value. With writes switched off, 300,000 requests had no failures. It is on the <a href="/roadmap/">roadmap</a>. The p99 comes from the cold start: the first read of each user waits for the ${LOAD.dbPool}-connection pool. The load generator ran on the same machine (${esc(LOAD.setup)}). The database is simulated, so the numbers describe the cache and the server, not your queries.</span></p>
  </div>
</section>
<section class="section" id="sizing" aria-labelledby="sizing-title">
  <div class="wrap">
    ${head('Per instance', 'What one instance <em>could carry</em>', `Estimates, not measurements. We take the measured ${c.usPerReq} µs of server CPU per request and scale it to common cloud machines.`, 'sizing-title')}
    <div class="formula">
      <code>req/s ≈ vCPUs × (1,000,000 ÷ ${c.usPerReq} µs) × core factor × ${SIZING.TARGET}</code>
      <p>One Node.js process per vCPU. Core factor: ${SIZING.ARM_CORE} for an Arm vCPU (Graviton, Axion), ${SIZING.X86_THREAD} for an x86 vCPU (one hyperthread), each against one Apple M5 core. These are our assumptions. ${SIZING.TARGET} keeps 30% CPU in reserve. Burstable machines count their baseline, not their peak. Memory is ${Math.ceil(c.rssMB / 10) * 10} MB per process, the measured peak with a 64 MB L1.</p>
    </div>
    <div class="table-wrap" role="region" aria-label="Estimated capacity per instance" tabindex="0">
      <table class="table table--sizing">
        <thead><tr><th scope="col">Instance</th><th scope="col">vCPU · RAM</th><th scope="col">Requests / s</th><th scope="col">Database queries / s</th><th scope="col">Memory used</th></tr></thead>
        <tbody>${INSTANCES.map((i) => { const e = estimate(i); return `<tr><th scope="row"><span class="inst__cloud">${esc(i.cloud)}</span>${esc(i.name)}${i.note ? `<small>${esc(i.note)}</small>` : ''}</th><td>${i.vcpu} · ${i.ramGB < 1 ? `${i.ramGB * 1024} MiB` : `${i.ramGB} GB`}</td><td class="is-ours">~${fmt(e.rps)}</td><td>~${fmt(e.dbQps)}</td><td>${fmt(e.memMB)} MB <span class="dim">(${e.memPct}%)</span></td></tr>`; }).join('')}</tbody>
      </table>
    </div>
    <p class="note">${glyph('gauge', 18)}<span><b>Your handler adds to this.</b> The ${c.usPerReq} µs covers a bare <code>node:http</code> handler and the cache. Authentication, logging, a framework and real serialisation all cost CPU, so measure your own route and add it before you size anything. Without a cache, the limit is usually the database rather than the instance: ${LOAD.dbPool} connections at ${LOAD.dbMs} ms is about ${fmt(LOAD.dbPool * (1000 / LOAD.dbMs))} queries a second, whatever the machine. Run <code>node benchmarks/api-stress.mjs</code> on your own instance for a real number.</span></p>
    <p class="links">${learn(LOAD.script, 'The load test script')}${learn(LOAD.source, 'Raw results')}</p>
  </div>
</section>`;
}

const stressStats = () => `
  <dl class="upgrade">
    <div><dt>fault scenarios passed, against a real Redis</dt><dd class="upgrade__v">${STRESS.passed}<small>/ ${STRESS.total}</small></dd></div>
    <div><dt>to recover after the loading server is killed</dt><dd class="upgrade__v">${STRESS.leaderKilledMs}<small>ms</small></dd></div>
    <div><dt>cache instances on one cold key, one origin load</dt><dd class="upgrade__v">${STRESS.instances}<small>→ 1</small></dd></div>
    <div><dt>to trust L1 again after a Pub/Sub drop</dt><dd class="upgrade__v">${STRESS.pubsubRecoveryMs}<small>ms</small></dd></div>
  </dl>`;

export function pageBenchmarks(): string {
  return `
${pageHead('Benchmarks', 'Performance you can <em>reproduce.</em>', 'Six libraries, one harness, a fresh process for every run. Every timing is a row of BENCHMARKS.md, with the command that produced it, and the fault tests ran against a real Redis. We show where we lose, too.')}
<section class="section section--tight" id="upgrade" aria-labelledby="upgrade-title">
  <div class="wrap">
    ${head('8.0 against 0.7', 'What changed in <em>8.0</em>', 'The same machine, 0.7.0 rebuilt from its tag, paired runs.', 'upgrade-title')}
    ${upgrade()}
  </div>
</section>
<section class="section section--ink" id="charts" aria-labelledby="charts-title">
  <div class="wrap">
    ${head('Against other libraries', 'Three workloads, <em>six libraries</em>', '', 'charts-title')}
    ${benchCharts('bench')}
    <p class="source">${esc(BENCH_SOURCE.machine)} · ${esc(BENCH_SOURCE.node)} · ${esc(BENCH_SOURCE.date)} · ${esc(BENCH_SOURCE.runs)} · <a href="${BENCH_SOURCE.url}">Every number, command and raw file</a></p>
  </div>
</section>
${herdMillion()}
${loadTest()}
<section class="section section--alt" id="stress" aria-labelledby="stress-title">
  <div class="wrap">
    ${head('Stress and failure', 'Break things. <em>Watch it recover.</em>', `Fifteen fault scenarios against a real Redis in Docker: workers frozen and killed mid-refresh, Redis stopped, paused and restarted, Pub/Sub cut, the origin overloaded. LazyLayers 8.0 passed all fifteen on ${STRESS.date}.`, 'stress-title')}
    ${stressStats()}
    <div class="table-wrap" role="region" aria-label="Fault scenarios and what happened" tabindex="0">
      <table class="table">
        <thead><tr><th scope="col">Fault</th><th scope="col">What happened</th><th scope="col">Result</th></tr></thead>
        <tbody>${STRESS_ROWS.map(([f, o]) => `<tr><th scope="row">${esc(f)}</th><td>${esc(o)}</td><td><span class="mx mx--yes">${glyph('check', 16, 'Passed')}</span></td></tr>`).join('')}</tbody>
      </table>
    </div>
    <p class="note">${glyph('shield', 18)}<span><b>Not measured yet:</b> production traffic, many physical instances under load, rolling deploys, Redis failover and Cluster resharding, packet loss. Recovery times are single observations on one machine (${esc(STRESS.setup)}), not latency distributions.</span></p>
    <p class="links">${learn(STRESS.method, 'How the fault tests work')}${learn(STRESS.source, 'Raw results for 8.0')}</p>
  </div>
</section>
<section class="section" id="run" aria-labelledby="run-title">
  <div class="wrap narrow">
    ${head('Run them yourself', 'Same harness, <em>your machine</em>', 'Clone the repository and run any workload. Results land in benchmarks/results with the machine and Node.js version recorded.', 'run-title')}
    ${codeBlock('terminal', `git clone ${GITHUB}
cd LazyLayers && npm install
npm run bench:herd        // 10,000 callers on one cold key
npm run bench:representations`, 'bench-run', 'shell')}
  </div>
</section>
${pageFaq('benchmarks')}
${nextSteps([['/compare/', 'Compare features'], [BENCH_SOURCE.url, 'Read BENCHMARKS.md'], ['/', 'Back to LazyLayers']])}`;
}

/* ── /compare ────────────────────────────────────────────────────────── */

export function pageCompare(): string {
  return `
${pageHead('Compare', 'How LazyLayers <em>compares.</em>', 'The same six libraries as the benchmarks, feature by feature, read from each README at the version benchmarked. Pick the one that fits, even when it is not us.')}
<section class="section section--tight" id="matrix" aria-labelledby="matrix-title">
  <div class="wrap">
    <h2 class="sr-only" id="matrix-title">Feature comparison</h2>
    ${matrix()}
  </div>
</section>
<section class="section section--alt" id="alternatives" aria-labelledby="alt-title">
  <div class="wrap">
    ${head('Honest picks', 'When to pick <em>something else</em>', '', 'alt-title')}
    <div class="alts">
      ${ALTERNATIVES.map((a) => `
      <article class="alt">
        <p class="alt__when">${esc(a.when)}</p>
        <p class="alt__pick">Pick <b>${esc(a.pick)}</b></p>
        <p>${esc(a.why)}</p>
      </article>`).join('')}
    </div>
  </div>
</section>
${pageFaq('compare')}
${nextSteps([['/benchmarks/', 'See the benchmarks'], ['/docs/comparison', 'Comparison in the docs'], ['/', 'Back to LazyLayers']])}`;
}

/* ── /cloudflare ─────────────────────────────────────────────────────── */

const WORKER = `import { CloudflareWorkerCache, CloudflareWorkerMemoryStore } from 'lazy-layers-cache/cloudflare'

// Reused across requests in this isolate.
const l1 = new CloudflareWorkerMemoryStore(1_000)

export default {
  async fetch(request, env) {
    const cache = new CloudflareWorkerCache(env.CACHE, {
      prefix: 'users-api:',
      l1,
      invalidationPublisher: queuePublisher(env),
    })
    const user = await cache.getOrSet('user:42', () => loadUser(env, 42))
    return Response.json(user)
  },
}`;

export function pageCloudflare(): string {
  const rows = [
    ['Shared cache', 'Workers KV stores and reads keys across locations.', 'One L2 adapter for Worker bindings and Node.js REST, in the same MessagePack format as Redis.'],
    ['Lazy loading', 'KV reads and writes. Your application owns the origin.', 'getOrSet runs your loader on a miss and fills KV and the isolate’s L1 for the next read.'],
    ['Thundering herd', 'KV has no per-key loader lease.', 'Callers in one isolate share one load. Misses on different isolates can still each load.'],
    ['Invalidation', 'Queues deliver messages to a consumer, with retries.', 'invalidate and invalidateByPattern publish to the Queue, and the consumer deletes from KV.'],
  ];
  const limits = [
    ['KV is eventually consistent.', 'A write can take time to reach every location. Until then, reads elsewhere may see the old value.'],
    ['No lease across isolates.', 'Different isolates can each load the same missing key. For a lock every isolate shares, use the Durable Objects coordination entry.'],
    ['The isolate L1 is small on purpose.', 'An isolate has 128 MB of memory in total. The Worker L1 is bounded by entry count, 1,000 by default, and keeps values for 10 seconds by default, so size maxEntries to your values.'],
    ['Queue retries do not reach every L1.', 'The consumer clears KV. Other isolates drop their copies when their short L1 TTL ends.'],
  ];
  return `
${pageHead('Cloudflare', 'Cache at <em>the edge.</em>', 'The same getOrSet in Workers. Workers KV holds the shared values. LazyLayers adds lazy loading, a per-isolate L1, local dedupe and invalidation over Queues.', sceneArtSetup(2))}
<section class="section section--tight" id="worker" aria-labelledby="worker-title">
  <div class="wrap narrow">
    ${head('Hono or plain Workers', 'One cache per <em>request.</em>', 'Import from lazy-layers-cache/cloudflare: it loads no Redis, NATS or native code, so it bundles for Workers.', 'worker-title')}
    ${codeBlock('worker.ts', WORKER, 'cf-code', 'Workers KV · Queue')}
  </div>
</section>
<section class="section section--alt" id="layers" aria-labelledby="layers-title">
  <div class="wrap">
    ${head('Who does what', 'Cloudflare stores. <em>LazyLayers reads through.</em>', '', 'layers-title')}
    <div class="table-wrap" role="region" aria-label="What Cloudflare and LazyLayers each provide" tabindex="0">
      <table class="table">
        <thead><tr><th scope="col">Concern</th><th scope="col">Cloudflare provides</th><th scope="col">LazyLayers adds</th></tr></thead>
        <tbody>${rows.map(([c, p, l]) => `<tr><th scope="row">${esc(c)}</th><td>${esc(p)}</td><td>${esc(l)}</td></tr>`).join('')}</tbody>
      </table>
    </div>
  </div>
</section>
<section class="section" id="limits" aria-labelledby="limits-title">
  <div class="wrap">
    ${head('Know the limits', 'What the edge <em>does not</em> give you', '', 'limits-title')}
    <ul class="limits">${limits.map(([t, d]) => `<li>${glyph('shield', 20)}<div><h3>${esc(t)}</h3><p>${esc(d)}</p></div></li>`).join('')}</ul>
  </div>
</section>
<section class="section section--alt" id="durable-objects" aria-labelledby="do-title">
  <div class="wrap narrow">
    ${head('Durable Objects', 'Coordination every isolate <em>shares.</em>', 'The coordination entry point keeps locks, counters, rate limits and invalidation in a Durable Object, and can serve as a cache tier. It is the answer when KV’s eventual consistency is not enough.', 'do-title')}
    ${learn('/docs/setups/coordination', 'Read the coordination guide')}
  </div>
</section>
${pageFaq('cloudflare')}
${nextSteps([['/docs/setups/cloudflare-kv', 'Cloudflare KV guide'], ['/memory/', 'Intelligent eviction'], ['/', 'Back to LazyLayers']])}`;
}

const sceneArtSetup = (i: number) => setupArt(i, 'Cloudflare Workers and KV').replace('iso--setup', 'iso--setup iso--phero');

/* ── /distributed ────────────────────────────────────────────────────── */

export function pageDistributed(): string {
  const events = [
    { type: 'del', text: 'Drop one key on every server.' },
    { type: 'pattern', text: 'Drop every key matching tenant:42:*.' },
    { type: 'set', text: 'Send the loaded value, so peers skip the database.' },
  ];
  const buses: Array<[IconName, string, string]> = [
    ['redis', 'Redis Pub/Sub', 'at most once'], ['nats', 'NATS Core · JetStream', 'at most once · durable'],
    ['rabbit', 'RabbitMQ', 'durable queues'], ['do', 'Durable Object RPC', 'no broker'], ['mongodb', 'MongoDB change streams', 'gaps reconciled'],
  ];
  const fit: Fit = { aspect: 1.45, loop: 8, pad: 14 };
  return `
${pageHead('Distributed caching', 'More servers. <em>Less repeated work.</em>', 'As your application grows, every instance gets its own local cache. LazyLayers connects those instances through shared storage and an event bus.', sceneArt('dhero', 'lease', 'iso--phero', fit))}
<section class="section section--tight" id="leases" aria-labelledby="leases-title">
  <div class="wrap split">
    <div>
      ${head('Coordinate refreshes', 'One server loads. <em>The rest wait.</em>', 'With Redis L2, a per-key lease lets one instance run the loader while the others wait. They are woken over the event bus when the load finishes, and polling only covers a lost notification. The lease renews itself while a slow loader runs.', 'leases-title')}
      ${learn('/docs/guides/stampede-protection', 'Stampede protection in depth')}
    </div>
    ${codeBlock('cache.ts', `const cache = new LazyLayersCache({
  l2: new RedisStore(redis),
  eventBus: new RedisEventBus(redis, 'cache.invalidate'),
})

// 10,000 callers, one loader call
await cache.getOrSet(\`user:\${id}\`, () => db.users.findById(id))`, 'dist-lease', 'Redis')}
  </div>
</section>
<section class="section section--alt" id="invalidation" aria-labelledby="invalidation-title">
  <div class="wrap">
    ${head('Share invalidations', 'Every server keeps its own memory. <em>One bus keeps it current.</em>', 'Without a bus, other servers serve their old copy until it expires. With one, they hear about the write and drop or replace it. Delivery depends on the bus you choose.', 'invalidation-title')}
    <div class="sync" data-sync="on">
      <div class="switch" role="group" aria-label="Show the cluster">
        <button type="button" data-sync-to="off" aria-pressed="false">Without a bus</button>
        <button type="button" data-sync-to="on" aria-pressed="true">With LazyLayers</button>
      </div>
      <div class="sync__stage">
        <div class="sync__scene sync__scene--off">${syncScene('off')}</div>
        <div class="sync__scene sync__scene--on">${syncScene('on')}</div>
      </div>
      <div class="sync__foot">
        <ul class="events">${events.map((e) => `<li><code>${e.type}</code><span>${esc(e.text)}</span></li>`).join('')}</ul>
        <ul class="buses" aria-label="Supported event buses">${buses.map(([i, n, s]) => `<li>${icon(i, 18)}<span>${esc(n)}<small>${esc(s)}</small></span></li>`).join('')}</ul>
      </div>
    </div>
    ${learn('/docs/architecture/event-ordering', 'Read the consistency model')}
  </div>
</section>
<section class="section" id="failures" aria-labelledby="failures-title">
  <div class="wrap">
    ${head('Handle temporary failures', 'Built for <em>bad days.</em>', 'Dependencies fail. Here is what each failure does to a request, and the path LazyLayers takes instead.', 'failures-title')}
    <div class="fails">
      ${FAILURES.map((f, i) => `
      <article class="fail">
        <div class="fail__art">${failureArt(i)}</div>
        <p class="fail__when">${glyph('cross', 14)}${esc(f.name)}</p>
        <h3>${esc(f.result)}</h3>
        <p>${esc(f.desc)}</p>
      </article>`).join('')}
    </div>
    ${learn('/docs/guides/failure-handling', 'Failure handling in depth')}
  </div>
</section>
${pageFaq('distributed')}
${nextSteps([['/memory/', 'Intelligent eviction'], ['/cloudflare/', 'Cloudflare'], ['/', 'Back to LazyLayers']])}`;
}

/* ── /memory ─────────────────────────────────────────────────────────── */

export function pageMemory(): string {
  const policies = [
    ['S3-FIFO', 'Default', 'New keys wait in a small queue. Only keys read again move to the main queue, and recently evicted keys are remembered as ghosts. Best mean miss ratio in our policy matrix.'],
    ['SIEVE', 'Simple, scan-resistant', 'One queue and a moving hand that skips recently used entries. 78.0% hits on the skewed workload.'],
    ['LRU', 'Familiar', 'Evicts the least recently used entry. Good when recent use predicts the next read.'],
    ['FIFO', 'Cheapest', 'Evicts in insertion order, with no bookkeeping on reads.'],
  ];
  const signals = [
    ['V8 heap', 'Pressure at 85% of the heap limit, critical at 95%.'],
    ['Process memory', 'Pressure at 90% of maxProcessMemory, which defaults to the container limit or host memory, so Buffers outside the heap count too.'],
    ['Your cap', 'maxMemory above 75% of effective memory is lowered to 75%, with a warning.'],
    ['Shrinking', 'Under sustained pressure the target drops to 90% of what the caches hold per sample, 70% when critical. Stale fail-safe copies go first.'],
  ];
  return `
${pageHead('Intelligent eviction', 'Memory that knows <em>what to let go.</em>', 'Give the L1 a byte budget and pick an eviction policy. When the heap or the container gets close to its limit, the cache gives memory back on its own: stale fail-safe copies first, then whatever your policy values least.', sceneArt('mhero', 'memory', 'iso--phero', { aspect: 1.45, loop: 11, pad: 14 }))}
<section class="section section--tight" id="limits" aria-labelledby="mlimits-title">
  <div class="wrap split">
    <div>
      ${head('Limits', 'Entries and <em>bytes.</em>', 'Values are charged their real size: the exact encoded bytes by default, or a model of V8’s object layout in reference mode, within 3% of measured heap use on the shapes we test.', 'mlimits-title')}
      ${learn('/docs/concepts/eviction', 'Eviction in the docs')}
    </div>
    ${codeBlock('cache.ts', `const cache = new LazyLayersCache({
  levels: {
    L1: {
      maxEntries: 50_000,
      maxMemory: '256MB',      // or '10%' of effective memory
      policy: 's3fifo',        // 'lru' | 'sieve' | 'fifo'
      valueMode: 'encoded',    // 'reference' skips the copy
    },
  },
})`, 'mem-code', 'Node.js')}
  </div>
</section>
<section class="section section--alt" id="policies" aria-labelledby="policies-title">
  <div class="wrap">
    ${head('Eviction policies', 'Four policies. <em>S3-FIFO by default.</em>', 'On skewed traffic (Zipf α = 1.0, 100,000 keys, cache at 10%), S3-FIFO kept 78.23% hits, against 76.64% for quick-lru and 73.59% for lru-cache.', 'policies-title')}
    <div class="policies">
      ${policies.map(([n, t, d]) => `<article class="policy"><p class="policy__tag">${esc(t)}</p><h3>${esc(n)}</h3><p>${esc(d)}</p></article>`).join('')}
    </div>
  </div>
</section>
<section class="section" id="pressure" aria-labelledby="pressure-title">
  <div class="wrap">
    ${head('Memory pressure', 'Gives memory back <em>before it runs out.</em>', 'A shared budget samples memory every five seconds and on writes. With nothing configured, a process nearing its container limit makes the cache shrink.', 'pressure-title')}
    <ul class="limits">${signals.map(([t, d]) => `<li>${glyph('gauge', 20)}<div><h3>${esc(t)}</h3><p>${esc(d)}</p></div></li>`).join('')}</ul>
    <p class="note">${glyph('cloud', 18)} On Cloudflare Workers the isolate L1 is a separate, smaller store bounded by entry count. See <a href="/cloudflare/#limits">Cloudflare limits</a>.</p>
  </div>
</section>
${pageFaq('memory')}
${nextSteps([['/benchmarks/', 'See the benchmarks'], ['/docs/concepts/eviction', 'Eviction in the docs'], ['/', 'Back to LazyLayers']])}`;
}


/* ── /roadmap ────────────────────────────────────────────────────────── */

const ROADMAP: Array<{ id: string; name: string; tone: string; lead: string; items: Array<[string, string]> }> = [
  {
    id: 'shipped', name: 'Shipped in 8.0', tone: 'lime', lead: 'On npm today.',
    items: [
      ['Intelligent eviction memory', 'A byte budget that gives memory back under heap or container pressure, with S3-FIFO by default and SIEVE, LRU or FIFO.'],
      ['Two Redis round trips per miss', 'Down from seven, lease included. Waiting servers are woken over the bus instead of polling.'],
      ['One runtime dependency', 'Redis, NATS, RabbitMQ and native codecs are optional peers you install only if you use them.'],
      ['Batches, namespaces, stale-while-revalidate', 'getMany, setMany, getOrSetMany, prefixed namespaces and TTL jitter.'],
      ['Conformance kits', 'Test suites for your own store, event bus or eviction policy. Every built-in adapter passes them.'],
      ['Fault-tested on real Redis', 'Fifteen fault scenarios, from a killed loader to a dropped Pub/Sub connection, all passing.'],
    ],
  },
  {
    id: 'next', name: 'Next', tone: 'violet', lead: 'Being designed or built.',
    items: [
      ['A read that races a write returns a value', 'Today a load whose key is deleted mid-flight throws DistributedLockLostError. That hit 0.04% of a million requests with 1% writes. 8.1 returns the fresh value instead.'],
      ['Byte limits for the Workers L1', 'Size the per-isolate cache in bytes, not only entries, so it stays well inside a Worker’s 128 MB.'],
      ['Redis Cluster and failover', 'Leases checked against replica failover and Cluster resharding, including a failover mid-publish.'],
      ['Durable invalidation', 'An outbox or reconciliation, so an event lost while the bus was down is still applied.'],
      ['Benchmarks at fleet scale', 'Many physical instances under load, rolling deploys, Redis over a real network, hours-long runs.'],
      ['L2 read batching', 'Concurrent reads for different keys grouped into one Redis round trip.'],
      ['OpenTelemetry package', 'Traces and metrics through OpenTelemetry, next to the Prometheus endpoint.'],
      ['Fair loads across tenants', 'Shared limits so one tenant cannot take every loader slot or database connection.'],
    ],
  },
  {
    id: 'exploring', name: 'Exploring', tone: 'cyan', lead: 'Kept only if it measures better.',
    items: [
      ['Adaptive TTL', 'TTLs that follow how often a key actually changes.'],
      ['Off-thread compression', 'Compress large values without blocking the event loop.'],
      ['More eviction policies', 'CLOCK, segmented LRU and W-TinyLFU, kept only if they win on reproducible traces.'],
      ['More stores', 'Additional shared L2 stores, each passing the conformance kit.'],
      ['Framework recipes', 'Ready-made setups for NestJS, Next.js route handlers, Express and Fastify.'],
      ['An interactive policy visual', 'Watch S3-FIFO, SIEVE and LRU handle the same trace, side by side.'],
    ],
  },
];

export function pageRoadmap(): string {
  return `
${pageHead('Roadmap', 'What we’re building <em>next.</em>', 'No dates. An item ships when it has tests, a benchmark and documentation, and we publish where it loses next to where it wins.')}
<section class="section section--tight" id="board" aria-labelledby="board-title">
  <div class="wrap">
    <h2 class="sr-only" id="board-title">Roadmap board</h2>
    <div class="road">
      ${ROADMAP.map((col) => `
      <section class="road__col road__col--${col.tone}" id="${col.id}" aria-labelledby="road-${col.id}">
        <header class="road__head">
          <h3 id="road-${col.id}"><span class="road__dot" aria-hidden="true"></span>${esc(col.name)}</h3>
          <span class="road__count">${col.items.length}</span>
        </header>
        <p class="road__lead">${esc(col.lead)}</p>
        <ol class="road__items">${col.items.map(([t, d]) => `<li class="road__item"><h4>${esc(t)}</h4><p>${esc(d)}</p></li>`).join('')}</ol>
      </section>`).join('')}
    </div>
  </div>
</section>
<section class="section section--alt" id="suggest" aria-labelledby="suggest-title">
  <div class="wrap narrow center">
    ${head('Have a use case?', 'Tell us what <em>you need.</em>', 'Open an issue with your workload: what you cache, how many instances, which store and bus. Real workloads decide what moves up.', 'suggest-title', 'head--center')}
    <div class="actions" style="justify-content:center">
      <a class="btn btn--primary" href="${GITHUB}/issues/new" data-event="roadmap_issue_open">Open an issue <span aria-hidden="true">→</span></a>
      <a class="btn btn--ghost" href="${GITHUB}/blob/main/CHANGELOG.md">Read the changelog</a>
    </div>
  </div>
</section>
${nextSteps([['/benchmarks/', 'What is measured today'], ['/memory/', 'Intelligent eviction'], ['/', 'Back to LazyLayers']])}`;
}

/** Rows of BENCHMARKS.md that the numbers on these pages depend on. */
export const REPORT_ROWS = [
  '| Read-through warm hit (`getOrSet`, 10,000 keys) | 6,490 ns | 1,610 ns | 180 ns |',
  '| Redis round trips per miss, with the lock | 7 | 2 | 2 |',
  '| 10,000 concurrent callers on one cold key (20 ms loader) | 72.9 ms | 30.8 ms | 30.2 ms |',
  '| Delay before a waiting server has the value (with a bus) | 36 ms | 0.8 ms | 0.8 ms |',
  '78.2% with S3-FIFO',
  '| **lazy-layers-cache** | 8.0.0 | MemoryStore reference, s3fifo | 78.23% |',
  '| **lazy-layers-cache** | 8.0.0 | MemoryStore reference, sieve | 78.01% |',
  '| quick-lru | 7.3.0 | maxSize | 76.64% |',
  '| lru-cache | 11.5.3 | max | 73.59% |',
];
