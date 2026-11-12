/**
 * Build-time builders for the benchmark, comparison and compatibility
 * sections. Static HTML: the charts read without JavaScript, and main.ts only
 * adds tab switching and hover details.
 */

import {
  ALTERNATIVES, BENCH_CHARTS, BENCH_SOURCE, COMPARE_LIBS, COMPARE_ROWS, COMPAT,
  UPGRADE_STATS, type BenchChart, type Cell,
} from './benchData';
import { icon } from './icons';
import { compatGlyph } from './cacheVisuals';

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const fmt = (n: number, digits: number) =>
  n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });

/* ── 8.0.0 against 0.7.0 ─────────────────────────────────────────────── */

export function upgradeStats(): string {
  return `<dl class="upgrade reveal-stagger">${UPGRADE_STATS.map((s) => `
    <div class="upgrade__cell">
      <dt>${esc(s.label)}</dt>
      <dd><b>${s.value}</b><span>${esc(s.unit)}</span></dd>
      <dd class="upgrade__was">${esc(s.was)}</dd>
    </div>`).join('')}</dl>`;
}

/* ── Charts ──────────────────────────────────────────────────────────── */

function chartPanel(c: BenchChart, first: boolean): string {
  const max = Math.max(...c.bars.map((b) => b.value));
  const floor = c.floor ? (c.floor.value / max) * 100 : null;
  const rows = c.bars.map((b) => {
    const pct = Math.max(0.6, (b.value / max) * 100);
    const value = fmt(b.value, c.digits);
    const tip = [b.setting, b.range ? `range ${b.range}` : ''].filter(Boolean).join(' · ');
    return `
      <li class="chart__row${b.ours ? ' is-ours' : ''}" tabindex="0"
          data-lib="${esc(b.lib)}" data-ver="${esc(b.version)}" data-val="${esc(`${value} ${c.unit.split(',')[0]}`)}" data-tip="${esc(tip)}">
        <span class="chart__lib">${esc(b.lib)}${b.note ? ` <em>${esc(b.note)}</em>` : ''}</span>
        <span class="chart__track"${floor !== null ? ` style="--floor:${floor.toFixed(2)}%"` : ''}><i style="--v:${pct.toFixed(2)}%"></i></span>
        <span class="chart__val">${value}</span>
      </li>`;
  }).join('');

  const table = `
    <details class="chart__table">
      <summary>Show as a table</summary>
      <div class="chart__table-scroll">
        <table>
          <caption class="sr-only">${esc(c.title)}, ${esc(c.unit)}</caption>
          <thead><tr><th scope="col">Library</th><th scope="col">Version</th><th scope="col">Setting</th><th scope="col">${esc(c.unit)}</th><th scope="col">min – max</th></tr></thead>
          <tbody>${c.bars.map((b) => `<tr${b.ours ? ' class="is-ours"' : ''}><th scope="row">${esc(b.lib)}</th><td>${b.version}</td><td>${esc(b.setting)}</td><td>${fmt(b.value, c.digits)}</td><td>${esc(b.range ?? '—')}</td></tr>`).join('')}</tbody>
        </table>
      </div>
    </details>`;

  return `
  <div class="chart" role="tabpanel" id="bench-${c.id}" aria-labelledby="bench-tab-${c.id}"${first ? '' : ' hidden'}>
    <header class="chart__head">
      <div>
        <h3 class="chart__title">${esc(c.title)}</h3>
        <p class="chart__question">${esc(c.question)}</p>
      </div>
      <p class="chart__unit">${esc(c.unit)} · <strong>${c.better} is better</strong></p>
    </header>
    <ol class="chart__bars" aria-label="${esc(c.title)}, ${esc(c.unit)}, ${c.better} is better">${rows}</ol>
    ${c.floor ? `<p class="chart__floor"><i aria-hidden="true"></i>Dashed line: ${esc(c.floor.label)}, the least any library can take.</p>` : ''}
    <p class="chart__takeaway">${esc(c.takeaway)}</p>
    <p class="chart__method">${esc(c.method)}</p>
    ${table}
  </div>`;
}

export function benchCharts(): string {
  return `
  <div class="bench-card reveal" data-bench>
    <div class="bench-card__bar">
      <div class="bench-card__tabs" role="tablist" aria-label="Benchmark">
        ${BENCH_CHARTS.map((c, i) => `<button class="bench-tab" role="tab" type="button" id="bench-tab-${c.id}" aria-controls="bench-${c.id}" aria-selected="${i === 0}"${i ? ' tabindex="-1"' : ''}>${esc(c.tab)}</button>`).join('')}
      </div>
      <div class="chart__legend" aria-hidden="true">
        <span><i class="is-ours"></i>Lazy Layers</span><span><i></i>Other libraries</span>
      </div>
    </div>
    ${BENCH_CHARTS.map((c, i) => chartPanel(c, i === 0)).join('')}
    <div class="chart__tip" role="status" aria-live="polite" hidden></div>
  </div>
  <p class="bench-source reveal">${esc(BENCH_SOURCE.machine)} · ${esc(BENCH_SOURCE.node)} · ${esc(BENCH_SOURCE.date)} · ${esc(BENCH_SOURCE.runs)} ·
    <a href="${BENCH_SOURCE.url}" target="_blank" rel="noopener">Every number, command and raw file ↗</a></p>`;
}

/* ── Features compared ───────────────────────────────────────────────── */

function cell(c: Cell, ours: boolean): string {
  const cls = ours ? ' class="is-ours"' : '';
  if (c === true) return `<td${cls}><span class="mx-yes" aria-label="Yes">✓</span></td>`;
  if (c === false) return `<td${cls}><span class="mx-no" aria-label="Not in its README">—</span></td>`;
  return `<td${cls}><span class="mx-part">${esc(c)}</span></td>`;
}

export function compareMatrix(): string {
  const totals = COMPARE_LIBS.map((_, i) => COMPARE_ROWS.filter((r) => r.cells[i] === true).length);
  return `
  <p class="matrix-hint" aria-hidden="true">Swipe the table to see all seven libraries →</p>
  <div class="matrix-wrap reveal" role="region" aria-label="Feature comparison table, scrolls sideways" tabindex="0">
    <table class="matrix">
      <thead>
        <tr>
          <th scope="col" class="matrix__corner">Feature</th>
          ${COMPARE_LIBS.map((l, i) => `<th scope="col"${i === 0 ? ' class="is-ours"' : ''}>${esc(l.name)}<small>${l.version}</small></th>`).join('')}
        </tr>
      </thead>
      <tbody>
        ${COMPARE_ROWS.map((r) => `<tr><th scope="row">${esc(r.feature)}</th>${r.cells.map((c, i) => cell(c, i === 0)).join('')}</tr>`).join('')}
      </tbody>
      <tfoot>
        <tr><th scope="row">Rows fully covered</th>${totals.map((t, i) => `<td${i === 0 ? ' class="is-ours"' : ''}>${t} / ${COMPARE_ROWS.length}</td>`).join('')}</tr>
      </tfoot>
    </table>
  </div>
  <p class="matrix-note reveal">Read from each library’s README at the version benchmarked, on ${BENCH_SOURCE.date}. A dash means its README does not mention the feature, which is not proof it lacks it. <a href="${BENCH_SOURCE.url}#features-compared" target="_blank" rel="noopener">Full table with sources ↗</a></p>`;
}

export function alternatives(): string {
  return `
  <div class="alts reveal-stagger">
    ${ALTERNATIVES.map((a) => `
      <article class="alt">
        <p class="alt__when">${esc(a.when)}</p>
        <p class="alt__pick">Pick <strong>${esc(a.pick)}</strong></p>
        <p class="alt__why">${esc(a.why)}</p>
      </article>`).join('')}
  </div>`;
}

/* ── Works with ──────────────────────────────────────────────────────── */

export function compatGrid(): string {
  return `
  <div class="compat reveal-stagger">
    ${COMPAT.map((g) => `
      <section class="compat__group" aria-labelledby="compat-${g.id}">
        ${compatGlyph(g.id as 'run' | 'store' | 'sync' | 'observe')}
        <h3 class="compat__title" id="compat-${g.id}">${esc(g.title)}</h3>
        <p class="compat__lead">${esc(g.lead)}</p>
        <ul class="compat__list">
          ${g.items.map((it) => `<li>${icon(it.icon, 18)}<span><b>${esc(it.name)}</b><small>${esc(it.note)}</small></span></li>`).join('')}
        </ul>
      </section>`).join('')}
  </div>`;
}

/* ── What travels on the bus ─────────────────────────────────────────── */

export function busEvents(): string {
  const events = [
    { type: 'del', text: 'Drop one key on every server.' },
    { type: 'pattern', text: 'Drop every key matching tenant:42:*.' },
    { type: 'set', text: 'Send the loaded value, so peers skip the database.' },
  ];
  return `
  <ul class="bus-events reveal-stagger">
    ${events.map((e) => `<li><code>${e.type}</code><span>${esc(e.text)}</span></li>`).join('')}
  </ul>`;
}
