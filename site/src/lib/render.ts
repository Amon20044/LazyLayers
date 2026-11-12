/**
 * HTML fragment builders. These run at BUILD time (see the vite plugin in
 * vite.config.ts) so the shipped index.html is fully static — crawlers and the
 * first paint both get real content, no hydration required.
 */

import { FAQS } from './data';
import { icon, BRAND, TITLE, type IconName } from './icons';
export { cacheHero, cacheScale, cacheResilience, cacheSync } from './cacheVisuals';
export { upgradeStats, benchCharts, compareMatrix, alternatives, compatGrid, busEvents } from './sections';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/* ── FAQ ─────────────────────────────────────────────────────────────── */

export function faq(): string {
  return `<div class="faq reveal">${FAQS.map((f, i) => `
    <div class="faq__item" data-faq>
      <h3 style="margin:0">
        <button class="faq__q" aria-expanded="false" aria-controls="faq-a-${i}" id="faq-q-${i}">
          <span>${esc(f.q)}</span><span class="faq__icon" aria-hidden="true"></span>
        </button>
      </h3>
      <div class="faq__a" id="faq-a-${i}" role="region" aria-labelledby="faq-q-${i}">
        <div><p>${esc(f.a)}</p></div>
      </div>
    </div>`).join('')}</div>`;
}

export function faqJsonLd(): string {
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: FAQS.map((f) => ({
      '@type': 'Question', name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: f.a },
    })),
  });
}

/* ── Integration strip ───────────────────────────────────────────────── */

const STACK: Array<{ id: IconName; name?: string; role: string }> = [
  { id: 'node',    name: 'Node.js 20+', role: 'runtime' },
  { id: 'cloudflare', name: 'Cloudflare', role: 'Workers · KV · Durable Objects' },
  { id: 'ts',                           role: 'types built in' },
  { id: 'redis',                        role: 'L2 store · pub/sub' },
  { id: 'nats',                         role: 'core · JetStream' },
  { id: 'rabbit',                       role: 'durable bus' },
  { id: 'mongodb',                      role: 'store · change streams' },
];

export function stack(): string {
  return `
  <div class="stack reveal" aria-label="Technologies LazyLayers integrates with">
    <span class="stack__lede">Works with</span>
    <ul class="stack__list">
      ${STACK.map((t) => `
        <li class="stack__item" style="--brand:${BRAND[t.id]}">
          ${icon(t.id, 20)}
          <span class="stack__name">${esc(t.name ?? TITLE[t.id])}</span>
          <span class="stack__role">${esc(t.role)}</span>
        </li>`).join('')}
    </ul>
  </div>`;
}

/* ── Cloudflare integration ───────────────────────────────────────────── */

export function cloudflareSection(): string {
  const rows = [
    {
      capability: 'Shared cache',
      platform: 'Workers KV stores and reads keys across locations.',
      library: 'One L2 adapter for Worker bindings and Node.js REST, in the same MessagePack format as Redis.',
    },
    {
      capability: 'Lazy loading',
      platform: 'KV reads and writes. Your application owns the origin.',
      library: 'getOrSet runs your loader on a miss and fills KV and the isolate’s L1 for the next read.',
    },
    {
      capability: 'Thundering herd',
      platform: 'KV has no per-key loader lease.',
      library: 'Callers in one isolate or process share one load. Misses on different isolates can still each load.',
    },
    {
      capability: 'Invalidation',
      platform: 'Queues deliver messages to a consumer, with retries.',
      library: 'invalidate and invalidateByPattern publish to the Queue; the consumer deletes from KV.',
    },
  ];
  return `
  <div class="cf-shell">
    <div class="cf-intro">
      <div class="cf-brand">${icon('cloudflare', 38)}<span>Cloudflare KV + LazyLayers</span></div>
      <h2 id="cloudflare-title">Global KV storage.<br><span>A complete cache read path.</span></h2>
      <p>The same cache API in Hono on Workers, Hono on Node.js, or any Node.js server. Cloudflare stores the shared values. LazyLayers adds lazy loads, local dedupe, compact encoding, TTLs, pattern deletion and invalidation messages.</p>
      <div class="cf-actions">
        <a class="btn btn--primary btn--lg" href="/docs/setups/cloudflare-kv">Set up Cloudflare KV <span class="btn__arrow" aria-hidden="true">→</span></a>
        <a class="btn btn--secondary btn--lg" href="https://developers.cloudflare.com/kv/concepts/how-kv-works/" target="_blank" rel="noopener">KV docs ↗</a>
      </div>
    </div>
    <div class="cf-code" aria-label="Cloudflare Worker cache example">
      <div class="cf-code__top"><span class="cf-code__dot" aria-hidden="true"></span><span>worker.ts</span><span class="cf-code__runtime">Hono · Workers</span></div>
      <pre><code><span class="t-key">const</span> cache = <span class="t-key">new</span> <span class="t-fn">CloudflareWorkerCache</span>(env.CACHE, {
  prefix: <span class="t-str">'users-api:'</span>,
  l1, <span class="t-com">// optional: this isolate's short-lived memory</span>
  compression: <span class="t-str">'auto'</span>,
  invalidationPublisher: queuePublisher,
})

<span class="t-key">const</span> user = <span class="t-key">await</span> cache.<span class="t-fn">getOrSet</span>(key, loadUser)

<span class="t-com">// After the database write commits:</span>
<span class="t-key">await</span> cache.<span class="t-fn">invalidateByPattern</span>(<span class="t-str">'tenant:42:user:*'</span>)</code></pre>
      <div class="cf-code__foot"><span>optional isolate L1</span><b aria-hidden="true">→</b><span>Cloudflare KV</span><b aria-hidden="true">→</b><span>origin loader</span></div>
      <p class="cf-code__note">L1 lasts only while that Worker isolate is reused. Another isolate starts empty, and Cloudflare may evict it at any time.</p>
    </div>
    <div class="cf-comparison">
      <div class="cf-comparison__head"><h3>What each layer does</h3><p>Cloudflare provides the platform primitives. LazyLayers supplies the cache behavior your app calls.</p></div>
      <div class="cf-table-wrap"><table class="cf-table">
        <thead><tr><th scope="col">Concern</th><th scope="col">Cloudflare provides</th><th scope="col">LazyLayers adds</th></tr></thead>
        <tbody>${rows.map((r) => `<tr><th scope="row">${esc(r.capability)}</th><td data-label="Cloudflare provides">${esc(r.platform)}</td><td data-label="LazyLayers adds">${esc(r.library)}</td></tr>`).join('')}</tbody>
      </table></div>
      <p class="cf-limit">KV is eventually consistent, and Queue retries do not reach every isolate’s L1. For locks and counters shared by every isolate, use the Durable Objects coordination entry. <a href="https://developers.cloudflare.com/kv/platform/pricing/" target="_blank" rel="noopener">KV pricing ↗</a></p>
    </div>
  </div>`;
}
