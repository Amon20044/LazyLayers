/**
 * The observability dashboard: one self-contained page, no build step and no
 * dependencies. It reads the handler's JSON endpoints and its live event feed.
 *
 * Design: the LazyLayers brand. A deep green canvas, one colour per role (lime
 * memory, violet shared layer, teal coalescing, coral origin, amber stale, rose
 * failure), Archivo for figures, Space Grotesk for text, JetBrains Mono for keys.
 * The overview's centrepiece is the layer stack from the logo, drawn as glass
 * plates; each request the cache answers falls through it and lands on the
 * layer that answered it.
 *
 * Memory: the page keeps at most 400 feed events, 90 chart points and 40
 * points per sparkline, and stops polling while its tab is hidden.
 *
 * The page is a template literal: its client code uses no backticks, no
 * template placeholders and no backslashes.
 */

/** The icon sprite. 24-unit grid, 1.7 stroke, round caps, drawn for this page. */
const ICONS = `
<svg width="0" height="0" style="position:absolute" aria-hidden="true">
  <defs>
    <symbol id="i-stack" viewBox="0 0 24 24"><path d="M12 3.5 20.5 8 12 12.5 3.5 8Z"/><path d="M3.5 12 12 16.5 20.5 12"/><path d="M3.5 16 12 20.5 20.5 16"/></symbol>
    <symbol id="i-memory" viewBox="0 0 24 24"><rect x="5" y="5" width="14" height="14" rx="3.2"/><path d="M12 8.6 15.4 10.4 12 12.2 8.6 10.4Z"/><path d="M8.6 13.4 12 15.2 15.4 13.4"/><path d="M9 2.5V5M15 2.5V5M9 19v2.5M15 19v2.5M2.5 9H5M2.5 15H5M19 9h2.5M19 15h2.5"/></symbol>
    <symbol id="i-shared" viewBox="0 0 24 24"><path d="M12 3 19 6.6 12 10.2 5 6.6Z"/><path d="M5 10.6 12 14.2 19 10.6"/><circle cx="4.5" cy="18.5" r="2"/><circle cx="19.5" cy="18.5" r="2"/><path d="M12 14.2V18.5M6.5 18.5h11"/></symbol>
    <symbol id="i-live" viewBox="0 0 24 24"><path d="M2.5 12.5h3.6l2.3-5.5 3.7 11 2.6-7.2 1.6 1.7h5.2"/></symbol>
    <symbol id="i-setup" viewBox="0 0 24 24"><path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.2"/><circle cx="9" cy="17" r="2.2"/><path d="M4 12h5.5M13.5 12H20"/><circle cx="11.5" cy="12" r="2"/></symbol>
    <symbol id="i-reset" viewBox="0 0 24 24"><path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3"/><path d="M4.2 4.2v3.4h3.4"/><path d="M12 8.5v3.8l2.4 1.5"/></symbol>
    <symbol id="i-gauge" viewBox="0 0 24 24"><path d="M4.2 16.5a8.5 8.5 0 1 1 15.6 0"/><path d="m12 13.2 4-4.6"/><circle cx="12" cy="13.5" r="1.4"/><path d="M7 19.5h10"/></symbol>
    <symbol id="i-sun" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.8v2M12 19.2v2M2.8 12h2M19.2 12h2M5.5 5.5l1.4 1.4M17.1 17.1l1.4 1.4M5.5 18.5l1.4-1.4M17.1 6.9l1.4-1.4"/></symbol>
    <symbol id="i-moon" viewBox="0 0 24 24"><path d="M19.5 14.6A7.8 7.8 0 0 1 9.4 4.5a7.8 7.8 0 1 0 10.1 10.1Z"/></symbol>
    <symbol id="i-pause" viewBox="0 0 24 24"><rect x="6.5" y="5" width="3.6" height="14" rx="1.2"/><rect x="13.9" y="5" width="3.6" height="14" rx="1.2"/></symbol>
    <symbol id="i-play" viewBox="0 0 24 24"><path d="M7.5 5.2v13.6a.8.8 0 0 0 1.2.7l10.6-6.8a.8.8 0 0 0 0-1.4L8.7 4.5a.8.8 0 0 0-1.2.7Z"/></symbol>
    <symbol id="i-search" viewBox="0 0 24 24"><circle cx="10.8" cy="10.8" r="6.3"/><path d="m15.4 15.4 5.1 5.1"/></symbol>
    <symbol id="i-bolt" viewBox="0 0 24 24"><path d="M13.2 2.8 5.5 13.4h5.6l-1.3 7.8 7.7-10.6h-5.6Z"/></symbol>
    <symbol id="i-shield" viewBox="0 0 24 24"><path d="M12 2.8 19.5 6v5.6c0 4.6-3.2 8.3-7.5 9.6-4.3-1.3-7.5-5-7.5-9.6V6Z"/><path d="m8.6 12 2.4 2.4 4.6-4.8"/></symbol>
    <symbol id="i-merge" viewBox="0 0 24 24"><path d="M5 4v3.5c0 3 3 4.5 7 5.5M19 4v3.5c0 3-3 4.5-7 5.5v7"/><path d="m9 17.5 3 3 3-3"/></symbol>
    <symbol id="i-timer" viewBox="0 0 24 24"><circle cx="12" cy="13.5" r="7.5"/><path d="M12 13.5V9.6M9.6 2.8h4.8M18.6 6.2l1.4-1.4"/></symbol>
    <symbol id="i-origin" viewBox="0 0 24 24"><ellipse cx="12" cy="5.8" rx="7.5" ry="2.8"/><path d="M4.5 5.8v12.4c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8V5.8"/><path d="M4.5 12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8"/></symbol>
    <symbol id="i-alert" viewBox="0 0 24 24"><path d="M10.4 4.2 2.9 17.6a1.8 1.8 0 0 0 1.6 2.7h15a1.8 1.8 0 0 0 1.6-2.7L13.6 4.2a1.8 1.8 0 0 0-3.2 0Z"/><path d="M12 9.5v4.2M12 16.8v.1"/></symbol>
    <symbol id="i-clock" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></symbol>
    <symbol id="i-refresh" viewBox="0 0 24 24"><path d="M19.5 12a7.5 7.5 0 0 1-13.2 4.9M4.5 12a7.5 7.5 0 0 1 13.2-4.9"/><path d="M17.9 3.8v3.4h-3.4M6.1 20.2v-3.4h3.4"/></symbol>
    <symbol id="i-tree" viewBox="0 0 24 24"><rect x="3" y="3.5" width="6" height="5" rx="1.4"/><rect x="15" y="9.5" width="6" height="5" rx="1.4"/><rect x="15" y="16" width="6" height="5" rx="1.4"/><path d="M6 8.5V18.5h9M6 12h9"/></symbol>
    <symbol id="i-rows" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="4.5" rx="1.4"/><rect x="3" y="10" width="18" height="4.5" rx="1.4"/><rect x="3" y="16" width="18" height="4.5" rx="1.4"/></symbol>
    <symbol id="i-close" viewBox="0 0 24 24"><path d="m6 6 12 12M18 6 6 18"/></symbol>
    <symbol id="i-trash" viewBox="0 0 24 24"><path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.9 12.2a1.6 1.6 0 0 0 1.6 1.5h6a1.6 1.6 0 0 0 1.6-1.5L17.5 7"/></symbol>
    <symbol id="i-arrow" viewBox="0 0 24 24"><path d="M5 12h14M13.5 6.5 19 12l-5.5 5.5"/></symbol>
    <symbol id="i-key" viewBox="0 0 24 24"><circle cx="8" cy="15.5" r="4.5"/><path d="m11.2 12.3 8.3-8.3M16.5 7l2.5 2.5M14 9.5l2 2"/></symbol>
    <symbol id="i-layers-off" viewBox="0 0 24 24"><path d="M12 3.5 20.5 8 12 12.5 3.5 8Z" opacity=".5"/><path d="M3.5 12 12 16.5 20.5 12" opacity=".5"/><path d="m4 4 16 16"/></symbol>
  </defs>
</svg>`;

/** The brand mark, as on layerscache.com. */
const LOGO = `<svg viewBox="0 0 512 512" class="logo" aria-hidden="true"><rect width="512" height="512" rx="112" fill="var(--logo-tile)"/><g transform="translate(256 256) scale(0.78) translate(-349.5 -337.5)"><path d="M131 443 L349 559 L568 443 L531 424 L351 520 L170 425 L131 443 Z" fill="var(--logo-ink)"/><path d="M570 443 L350 561 L129 444 L128 462 L350 584 L563 472 L570 443 Z" fill="var(--logo-shade)"/><path d="M128 378 L349 496 L570 378 L566 405 L351 518 L128 399 L128 378 Z" fill="var(--logo-shade)"/><path d="M207 139 L230 150 L230 349 L207 338 L207 139 Z" fill="var(--logo-shade)"/><path d="M404 107 L426 118 L427 299 L404 287 L404 107 Z" fill="var(--logo-shade)"/><path d="M326 328 L480 411 L447 416 L326 351 L326 328 Z" fill="var(--logo-shade)"/><path d="M403 107 L326 146 L326 326 L481 413 L373 429 L208 341 L205 139 L129 178 L129 377 L347 493 L569 377 L403 288 L403 107 Z" fill="var(--logo-ink)"/></g></svg>`;

/** The mark with its colours filled in, as a data URL for the tab icon. */
const FAVICON = `data:image/svg+xml,${encodeURIComponent(
  LOGO.replace('class="logo" ', 'xmlns="http://www.w3.org/2000/svg" ')
    .replaceAll('var(--logo-tile)', '#D3F15D')
    .replaceAll('var(--logo-ink)', '#30302C')
    .replaceAll('var(--logo-shade)', '#8FAE2E'),
)}`;

const STYLES = `
:root {
  --bg: #08110D; --bg-2: #0B1712; --card: #0E1A15; --card-2: #12211B; --card-3: #172A22;
  --line: rgba(214, 240, 200, 0.08); --line-2: rgba(214, 240, 200, 0.16);
  --text: #EEF3EA; --text-2: #A9B6A7; --text-3: #6F7D6E;
  --lime: #D3F15D; --violet: #B3A8FF; --teal: #6FE7D8; --coral: #FF9673; --amber: #FFC65C; --rose: #FF7E93;
  --accent: var(--lime); --on-accent: #0B1408;
  --logo-tile: #D3F15D; --logo-ink: #30302C; --logo-shade: #8FAE2E;
  --grid: rgba(220, 255, 210, 0.045); --shadow: 0 1px 0 rgba(255,255,255,0.03) inset, 0 24px 60px -32px rgba(0,0,0,0.7);
  --glow-1: rgba(211, 241, 93, 0.10); --glow-2: rgba(179, 168, 255, 0.08);
  --display: "Archivo", "Arial Narrow", system-ui, sans-serif;
  --sans: "Space Grotesk", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  --mono: "JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace;
  --r: 22px; --r-sm: 12px;
  color-scheme: dark;
}
:root[data-theme="light"] {
  --bg: #F4F7EF; --bg-2: #EAEFE2; --card: #FFFFFF; --card-2: #F6F9F1; --card-3: #EDF2E6;
  --line: rgba(14, 30, 20, 0.09); --line-2: rgba(14, 30, 20, 0.17);
  --text: #0E1712; --text-2: #4B574A; --text-3: #7A8678;
  --lime: #6E8F10; --violet: #6A5AE0; --teal: #0E9F8E; --coral: #E2643C; --amber: #C98A0C; --rose: #D9415E;
  --accent: #4C6A08; --on-accent: #F6FBE8;
  --logo-tile: #D3F15D;
  --grid: rgba(15, 35, 22, 0.05); --shadow: 0 1px 2px rgba(20,40,25,0.05), 0 22px 50px -30px rgba(20,40,25,0.28);
  --glow-1: rgba(160, 200, 40, 0.16); --glow-2: rgba(106, 90, 224, 0.08);
  color-scheme: light;
}
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; }
body {
  background: var(--bg); color: var(--text); font: 400 14px/1.5 var(--sans);
  -webkit-font-smoothing: antialiased; min-height: 100vh;
  background-image:
    radial-gradient(900px 520px at 12% -8%, var(--glow-1), transparent 62%),
    radial-gradient(800px 600px at 100% 10%, var(--glow-2), transparent 60%),
    linear-gradient(var(--grid) 1px, transparent 1px), linear-gradient(90deg, var(--grid) 1px, transparent 1px);
  background-size: auto, auto, 32px 32px, 32px 32px;
  background-attachment: fixed;
}
svg.i { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; flex: none; }
button { font: inherit; color: inherit; }
.mono { font-family: var(--mono); }

.app { display: grid; grid-template-columns: 84px minmax(0, 1fr); min-height: 100vh; }
.rail {
  position: sticky; top: 0; height: 100vh; display: flex; flex-direction: column; align-items: center;
  gap: 6px; padding: 18px 0; border-right: 1px solid var(--line);
  background: color-mix(in srgb, var(--bg) 82%, transparent); backdrop-filter: blur(14px); z-index: 20;
}
.logo { width: 40px; height: 40px; display: block; margin-bottom: 18px; filter: drop-shadow(0 8px 18px rgba(211,241,93,0.18)); }
.rail nav { display: flex; flex-direction: column; gap: 6px; }
.rail button.tab {
  width: 60px; padding: 10px 0 8px; border: 0; background: transparent; border-radius: 16px; cursor: pointer;
  display: flex; flex-direction: column; align-items: center; gap: 5px; color: var(--text-3);
  font-size: 10.5px; font-weight: 600; letter-spacing: 0.02em; transition: color .2s, background .2s;
}
.rail button.tab svg.i { width: 21px; height: 21px; }
.rail button.tab:hover { color: var(--text); background: var(--card-2); }
.rail button.tab.active { color: var(--on-accent); background: var(--accent); box-shadow: 0 10px 24px -12px var(--accent); }
.rail .spacer { flex: 1; }
.icon-btn {
  width: 40px; height: 40px; display: grid; place-items: center; border-radius: 13px; cursor: pointer;
  border: 1px solid var(--line); background: var(--card); color: var(--text-2); transition: color .2s, border-color .2s;
}
.icon-btn:hover { color: var(--text); border-color: var(--line-2); }

main { padding: 26px clamp(16px, 3vw, 36px) 60px; max-width: 1500px; width: 100%; }
.top { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 22px; }
.eyebrow { font: 600 11px/1 var(--mono); letter-spacing: 0.16em; text-transform: uppercase; color: var(--text-3); display: flex; gap: 10px; align-items: center; }
.eyebrow b { color: var(--accent); font-weight: 600; }
h1 { font: 800 clamp(26px, 3.2vw, 38px)/1.05 var(--display); letter-spacing: -0.025em; margin: 10px 0 0; }
h1 em { font-style: normal; color: var(--accent); }
.meta { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 12px; }
.chip {
  display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 10px; border-radius: 999px;
  border: 1px solid var(--line); background: var(--card); color: var(--text-2); font: 500 11.5px/1 var(--mono); white-space: nowrap;
}
.chip svg.i { width: 13px; height: 13px; }
.actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.btn {
  display: inline-flex; align-items: center; gap: 8px; height: 38px; padding: 0 14px; border-radius: 12px; cursor: pointer;
  border: 1px solid var(--line); background: var(--card); color: var(--text); font-weight: 600; font-size: 13px; text-decoration: none;
  transition: border-color .2s, transform .15s;
}
.btn:hover { border-color: var(--line-2); }
.btn:active { transform: translateY(1px); }
.btn.primary { background: var(--accent); color: var(--on-accent); border-color: transparent; }
.btn svg.i { width: 16px; height: 16px; }
.live {
  display: inline-flex; align-items: center; gap: 8px; height: 38px; padding: 0 14px; border-radius: 12px;
  border: 1px solid var(--line); background: var(--card); font: 600 12px/1 var(--mono); color: var(--text-2);
}
.dot { width: 8px; height: 8px; border-radius: 50%; background: var(--text-3); flex: none; }
.live.on .dot { background: var(--lime); box-shadow: 0 0 0 0 var(--lime); animation: ping 1.8s infinite; }
.live.wait .dot { background: var(--amber); }
@keyframes ping { 0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--lime) 60%, transparent); } 80%, 100% { box-shadow: 0 0 0 9px transparent; } }

.page { display: none; }
.page.active { display: block; animation: rise .45s cubic-bezier(.2,.8,.2,1); }
@keyframes rise { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }

.bento { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); gap: 16px; }
.card {
  position: relative; border: 1px solid var(--line); border-radius: var(--r); padding: 20px;
  background: linear-gradient(180deg, var(--card-2), var(--card)); box-shadow: var(--shadow); min-width: 0;
}
.card-h { display: flex; align-items: center; gap: 10px; margin-bottom: 16px; }
.card-h h2 { font: 600 12px/1 var(--sans); letter-spacing: 0.1em; text-transform: uppercase; color: var(--text-2); margin: 0; }
.card-h .aside { margin-left: auto; color: var(--text-3); font: 500 11.5px/1 var(--mono); }
.badge {
  width: 30px; height: 30px; border-radius: 10px; display: grid; place-items: center; flex: none;
  background: color-mix(in srgb, var(--c, var(--accent)) 14%, transparent); color: var(--c, var(--accent));
  border: 1px solid color-mix(in srgb, var(--c, var(--accent)) 26%, transparent);
}
.badge svg.i { width: 16px; height: 16px; }

.s-stack { grid-column: span 7; grid-row: span 2; display: flex; flex-direction: column; overflow: hidden; }
.s-kpis { grid-column: span 5; grid-row: span 2; display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
.s-flow { grid-column: span 8; }
.s-lat { grid-column: span 4; }
.s-mem, .s-res, .s-feed { grid-column: span 4; }

.stack-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; flex-wrap: wrap; }
.hero-num { font: 800 clamp(54px, 7vw, 92px)/0.9 var(--display); letter-spacing: -0.045em; }
.hero-num small { font-size: 0.42em; letter-spacing: -0.02em; color: var(--text-2); margin-left: 4px; }
.hero-label { color: var(--text-2); margin-top: 10px; font-size: 13px; }
.hero-label b { color: var(--text); font-weight: 600; }
.stack-body { display: grid; grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr); gap: 12px; align-items: center; flex: 1; margin-top: 6px; }
.stack-svg { width: 100%; height: auto; display: block; overflow: visible; }
.plate-top { transition: fill-opacity .35s; }
.plate.flash .plate-top { fill-opacity: 0.5; }
.legend { display: flex; flex-direction: column; gap: 10px; }
.lrow { display: grid; grid-template-columns: 34px 1fr auto; gap: 12px; align-items: center; padding: 12px; border-radius: 16px; border: 1px solid var(--line); background: color-mix(in srgb, var(--card) 70%, transparent); }
.lrow .badge { width: 34px; height: 34px; border-radius: 11px; }
.lname { font-weight: 600; font-size: 13.5px; }
.lsub { color: var(--text-3); font: 500 11px/1.3 var(--mono); margin-top: 2px; }
.lval { text-align: right; font: 700 22px/1 var(--display); letter-spacing: -0.02em; }
.lval small { display: block; color: var(--text-3); font: 500 11px/1.4 var(--mono); letter-spacing: 0; margin-top: 4px; }
.bar { grid-column: 1 / -1; height: 4px; border-radius: 4px; background: var(--line); overflow: hidden; }
.bar i { display: block; height: 100%; width: 0; border-radius: 4px; background: var(--c); transition: width .6s cubic-bezier(.2,.8,.2,1); }

.kpi { display: flex; flex-direction: column; gap: 6px; padding: 18px; }
.kpi .card-h { margin-bottom: 6px; }
.kpi-val { font: 800 34px/1 var(--display); letter-spacing: -0.03em; font-variant-numeric: tabular-nums; }
.kpi-sub { color: var(--text-3); font: 500 11.5px/1.35 var(--mono); }
.spark { width: 100%; height: 38px; margin-top: auto; display: block; overflow: visible; }

.chart-wrap { position: relative; height: 250px; }
.chart-wrap canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
.keys { display: flex; gap: 14px; flex-wrap: wrap; }
.key { display: inline-flex; align-items: center; gap: 7px; color: var(--text-2); font: 500 11.5px/1 var(--mono); }
.key i { width: 10px; height: 10px; border-radius: 3px; background: var(--c); }
.tip {
  position: absolute; pointer-events: none; opacity: 0; transition: opacity .15s; z-index: 3; min-width: 168px;
  padding: 10px 12px; border-radius: 12px; border: 1px solid var(--line-2); background: color-mix(in srgb, var(--card) 92%, transparent);
  backdrop-filter: blur(10px); font: 500 11.5px/1.6 var(--mono); box-shadow: 0 18px 40px -18px rgba(0,0,0,.6);
}
.tip .t { color: var(--text-3); margin-bottom: 4px; }
.tip .r { display: flex; justify-content: space-between; gap: 14px; }
.tip .r span:first-child::before { content: ""; display: inline-block; width: 8px; height: 8px; border-radius: 2px; margin-right: 7px; background: var(--c); }

.pcts { display: flex; gap: 8px; margin-bottom: 14px; }
.pct { flex: 1; padding: 10px 12px; border-radius: 14px; background: var(--card-3); border: 1px solid var(--line); }
.pct span { display: block; color: var(--text-3); font: 600 10.5px/1 var(--mono); letter-spacing: .08em; text-transform: uppercase; }
.pct b { display: block; font: 700 20px/1.2 var(--display); margin-top: 6px; letter-spacing: -0.02em; }
.hist { display: flex; align-items: flex-end; gap: 5px; height: 112px; }
.hist div { flex: 1; display: flex; flex-direction: column; justify-content: flex-end; align-items: center; gap: 6px; height: 100%; min-width: 0; }
.hist i { display: block; width: 100%; border-radius: 6px 6px 3px 3px; background: linear-gradient(180deg, var(--coral), color-mix(in srgb, var(--coral) 35%, transparent)); min-height: 3px; transition: height .5s cubic-bezier(.2,.8,.2,1); }
.hist span { font: 500 9.5px/1 var(--mono); color: var(--text-3); white-space: nowrap; }

.ring-row { display: flex; gap: 18px; align-items: center; }
.ring { width: 118px; height: 118px; flex: none; }
.ring .track { stroke: var(--line); }
.ring .val { stroke: var(--lime); transition: stroke-dashoffset .8s cubic-bezier(.2,.8,.2,1); }
.ring text { fill: var(--text); font: 800 22px var(--display); }
.ring text.s { fill: var(--text-3); font: 500 9px var(--mono); letter-spacing: .1em; }
.kv { display: grid; grid-template-columns: 1fr auto; gap: 8px 14px; font-size: 12.5px; flex: 1; }
.kv dt { color: var(--text-3); }
.kv dd { margin: 0; text-align: right; font-family: var(--mono); font-size: 12px; }
.state { display: inline-flex; align-items: center; gap: 7px; }
.state .dot { width: 7px; height: 7px; }
.state.ok .dot { background: var(--lime); } .state.warn .dot { background: var(--amber); } .state.bad .dot { background: var(--rose); }
.list { display: flex; flex-direction: column; }
.list .row { display: flex; align-items: center; gap: 10px; padding: 10px 0; border-bottom: 1px dashed var(--line); font-size: 13px; }
.list .row:last-child { border-bottom: 0; }
.list .row .v { margin-left: auto; font-family: var(--mono); font-size: 12px; color: var(--text-2); }
.reasons { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 10px; }

.feed { display: flex; flex-direction: column; gap: 2px; font: 500 12px/1.4 var(--mono); }
.ev { display: grid; grid-template-columns: 88px 128px minmax(0, 1fr) auto; gap: 12px; align-items: center; padding: 8px 10px; border-radius: 10px; }
.ev:hover { background: var(--card-3); }
.ev .ts { color: var(--text-3); font-size: 11px; }
.ev .ty { display: inline-flex; align-items: center; gap: 7px; color: var(--c); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ev .ty::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: var(--c); flex: none; box-shadow: 0 0 10px var(--c); }
.ev .k { color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ev .x { color: var(--text-3); font-size: 11px; white-space: nowrap; }
.mini .ev { grid-template-columns: 132px minmax(0, 1fr) auto; padding: 7px 4px; }
.mini .ev .ts { display: none; }
.mini .ev .x { font-size: 10.5px; }
.link { display: inline-flex; gap: 6px; align-items: center; margin-top: 12px; color: var(--accent); font-weight: 600; font-size: 12.5px; cursor: pointer; background: none; border: 0; padding: 0; }
.link svg.i { width: 15px; height: 15px; }

.toolbar { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-bottom: 14px; }
.search { position: relative; flex: 1; min-width: 220px; max-width: 460px; }
.search svg.i { position: absolute; left: 13px; top: 50%; transform: translateY(-50%); width: 16px; height: 16px; color: var(--text-3); }
.search input {
  width: 100%; height: 40px; padding: 0 14px 0 38px; border-radius: 12px; border: 1px solid var(--line); outline: none;
  background: var(--card); color: var(--text); font: 500 13px var(--mono); transition: border-color .2s, box-shadow .2s;
}
.search input:focus { border-color: color-mix(in srgb, var(--accent) 55%, transparent); box-shadow: 0 0 0 4px color-mix(in srgb, var(--accent) 14%, transparent); }
.seg { display: inline-flex; padding: 3px; border-radius: 12px; border: 1px solid var(--line); background: var(--card); }
.seg button { height: 32px; padding: 0 12px; border: 0; border-radius: 9px; background: transparent; color: var(--text-3); cursor: pointer; display: inline-flex; gap: 6px; align-items: center; font-weight: 600; font-size: 12.5px; }
.seg button.on { background: var(--card-3); color: var(--text); }
.seg svg.i { width: 15px; height: 15px; }
.table { width: 100%; border-collapse: separate; border-spacing: 0; }
.table th { text-align: left; font: 600 10.5px/1 var(--mono); letter-spacing: .12em; text-transform: uppercase; color: var(--text-3); padding: 12px 14px; border-bottom: 1px solid var(--line); }
.table td { padding: 12px 14px; border-bottom: 1px solid var(--line); font-size: 12.5px; vertical-align: middle; }
.table tr.rowlink { cursor: pointer; transition: background .15s; }
.table tr.rowlink:hover td { background: var(--card-3); }
.table tr:last-child td { border-bottom: 0; }
.tkey { font-family: var(--mono); color: var(--text); word-break: break-all; }
.tkey .ns { color: var(--text-3); }
.enc { display: inline-flex; height: 22px; align-items: center; padding: 0 8px; border-radius: 7px; font: 600 10.5px/1 var(--mono); background: color-mix(in srgb, var(--c) 14%, transparent); color: var(--c); border: 1px solid color-mix(in srgb, var(--c) 24%, transparent); }
.size { display: flex; align-items: center; gap: 10px; font-family: var(--mono); font-size: 12px; }
.size .bar { width: 70px; flex: none; grid-column: auto; }
.ttl { display: inline-flex; align-items: center; gap: 8px; font-family: var(--mono); font-size: 12px; color: var(--text-2); }
.ttl svg { width: 18px; height: 18px; }
.empty { display: grid; place-items: center; gap: 10px; padding: 56px 20px; color: var(--text-3); text-align: center; }
.empty svg.i { width: 34px; height: 34px; color: var(--text-3); }
.more { display: flex; justify-content: center; padding: 14px; }
.tree { padding: 8px 4px; font: 500 12.5px/1.7 var(--mono); }
.tree details { margin-left: 14px; }
.tree summary { cursor: pointer; color: var(--text-2); list-style: none; display: flex; align-items: center; gap: 8px; padding: 2px 6px; border-radius: 8px; }
.tree summary:hover { background: var(--card-3); }
.tree summary::before { content: ""; width: 6px; height: 6px; border-right: 1.6px solid currentColor; border-bottom: 1.6px solid currentColor; transform: rotate(-45deg); transition: transform .2s; }
.tree details[open] > summary::before { transform: rotate(45deg); }
.tree .leaf { margin-left: 28px; display: flex; gap: 10px; align-items: center; padding: 2px 6px; border-radius: 8px; cursor: pointer; }
.tree .leaf:hover { background: var(--card-3); }
.tree .count { color: var(--text-3); font-size: 11px; }

.chips { display: flex; gap: 6px; flex-wrap: wrap; }
.fchip { display: inline-flex; align-items: center; gap: 7px; height: 32px; padding: 0 12px; border-radius: 10px; border: 1px solid var(--line); background: var(--card); color: var(--text-2); cursor: pointer; font-weight: 600; font-size: 12.5px; }
.fchip::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: var(--c, var(--text-3)); }
.fchip b { font: 500 11px var(--mono); color: var(--text-3); }
.fchip.on { border-color: color-mix(in srgb, var(--c, var(--accent)) 55%, transparent); color: var(--text); background: color-mix(in srgb, var(--c, var(--accent)) 10%, var(--card)); }

.cfg { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 16px; }
.cfg .kv { font-size: 12.5px; }
.cfg dd { word-break: break-all; }
.layer-card .label { font: 700 18px/1.25 var(--display); letter-spacing: -0.01em; margin: 2px 0 12px; }

.drawer-bg { position: fixed; inset: 0; background: rgba(2, 6, 4, 0.5); backdrop-filter: blur(3px); opacity: 0; pointer-events: none; transition: opacity .25s; z-index: 40; }
.drawer {
  position: fixed; top: 12px; right: 12px; bottom: 12px; width: min(520px, calc(100vw - 24px)); z-index: 41;
  border: 1px solid var(--line-2); border-radius: 24px; background: var(--card); box-shadow: -30px 0 80px -30px rgba(0,0,0,.6);
  transform: translateX(110%); transition: transform .35s cubic-bezier(.2,.8,.2,1); display: flex; flex-direction: column; overflow: hidden;
}
.drawer.open { transform: none; }
.drawer-bg.open { opacity: 1; pointer-events: auto; }
.drawer header { padding: 20px 22px; border-bottom: 1px solid var(--line); display: flex; gap: 12px; align-items: flex-start; }
.drawer header h3 { margin: 6px 0 0; font: 600 15px/1.4 var(--mono); word-break: break-all; }
.drawer .body { padding: 18px 22px; overflow: auto; flex: 1; }
.drawer .kv { margin-bottom: 18px; }
pre.json { margin: 0; padding: 16px; border-radius: 14px; background: var(--bg-2); border: 1px solid var(--line); font: 500 12px/1.65 var(--mono); overflow: auto; white-space: pre-wrap; word-break: break-word; }
.j-k { color: var(--violet); } .j-s { color: var(--lime); } .j-n { color: var(--coral); } .j-b { color: var(--teal); } .j-z { color: var(--text-3); }

#toast {
  position: fixed; left: 50%; bottom: 28px; transform: translate(-50%, 20px); opacity: 0; transition: all .3s cubic-bezier(.2,.8,.2,1);
  padding: 12px 18px; border-radius: 14px; background: var(--accent); color: var(--on-accent); font-weight: 700; font-size: 13px; z-index: 60; pointer-events: none;
}
#toast.show { opacity: 1; transform: translate(-50%, 0); }

@media (max-width: 1180px) {
  .s-stack, .s-kpis, .s-flow { grid-column: span 12; }
  .s-kpis { grid-template-columns: repeat(3, 1fr); grid-row: auto; }
  .s-stack { grid-row: auto; }
  .s-lat, .s-mem, .s-res { grid-column: span 6; }
  .s-feed { grid-column: span 6; }
}
@media (max-width: 760px) {
  .app { grid-template-columns: 1fr; }
  .rail { position: fixed; top: auto; bottom: 0; left: 0; right: 0; height: auto; flex-direction: row; justify-content: space-around; padding: 8px 10px calc(8px + env(safe-area-inset-bottom)); border-right: 0; border-top: 1px solid var(--line); }
  .rail .logo, .rail .spacer { display: none; }
  .rail nav { flex-direction: row; gap: 2px; }
  .rail button.tab { width: 58px; }
  main { padding: 20px 16px 110px; }
  .s-kpis { grid-template-columns: 1fr 1fr; }
  .s-lat, .s-mem, .s-res, .s-feed { grid-column: span 12; }
  .stack-body { grid-template-columns: 1fr; }
  .ev { grid-template-columns: 74px minmax(0, 1fr); }
  .ev .k { grid-column: 1 / -1; }
  .ev .x { display: none; }
  .hide-sm { display: none; }
}
[data-l1="off"] .needs-l1, [data-l2="off"] .needs-l2 { display: none !important; }
@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation: none !important; transition: none !important; } }
`;

const BODY = `
<div class="app">
  <aside class="rail">
    ${LOGO}
    <nav>
      <button class="tab active" data-tab="overview"><svg class="i"><use href="#i-stack"/></svg>Overview</button>
      <button class="tab needs-l1" data-tab="l1"><svg class="i"><use href="#i-memory"/></svg>Memory</button>
      <button class="tab needs-l2" data-tab="l2"><svg class="i"><use href="#i-shared"/></svg>Shared</button>
      <button class="tab" data-tab="events"><svg class="i"><use href="#i-live"/></svg>Live</button>
      <button class="tab" data-tab="config"><svg class="i"><use href="#i-setup"/></svg>Setup</button>
    </nav>
    <div class="spacer"></div>
    <button class="icon-btn" id="theme" title="Switch theme" aria-label="Switch theme"><svg class="i"><use id="theme-use" href="#i-sun"/></svg></button>
  </aside>

  <main>
    <div class="top">
      <div>
        <div class="eyebrow"><b>lazy-layers-cache</b><span>observability</span></div>
        <h1 id="title">Every lookup, <em>layer by layer</em></h1>
        <div class="meta">
          <span class="chip" title="Server and process"><svg class="i"><use href="#i-memory"/></svg><span id="m-host">…</span></span>
          <span class="chip" title="Cache source id"><svg class="i"><use href="#i-key"/></svg><span id="m-source">…</span></span>
          <span class="chip"><svg class="i"><use href="#i-clock"/></svg><span id="m-uptime">…</span></span>
          <span class="chip"><svg class="i"><use href="#i-stack"/></svg><span id="m-layers">…</span></span>
        </div>
      </div>
      <div class="actions">
        <span class="live wait" id="live"><span class="dot"></span><span id="live-text">connecting</span></span>
        <a class="btn hide-sm" id="metrics-link" href="#" target="_blank" rel="noopener" style="display:none"><svg class="i"><use href="#i-gauge"/></svg>Metrics</a>
        <button class="btn" id="reset"><svg class="i"><use href="#i-reset"/></svg>Reset counters</button>
      </div>
    </div>

    <section class="page active" id="p-overview">
      <div class="bento">
        <div class="card s-stack">
          <div class="stack-top">
            <div>
              <div class="eyebrow">hit rate · per lookup</div>
              <div class="hero-num" id="hit-rate">–<small>%</small></div>
              <div class="hero-label" id="hit-label">Waiting for the first lookup</div>
            </div>
            <div class="keys" style="margin-top:6px">
              <span class="key needs-l1" style="--c:var(--lime)"><i></i>memory</span>
              <span class="key needs-l2" style="--c:var(--violet)"><i></i>shared</span>
              <span class="key" style="--c:var(--teal)"><i></i>coalesced</span>
              <span class="key" style="--c:var(--coral)"><i></i>origin</span>
            </div>
          </div>
          <div class="stack-body">
            <svg class="stack-svg" id="stack" viewBox="0 0 540 430" role="img" aria-label="Requests landing on the layer that answered them"></svg>
            <div class="legend">
              <div class="lrow needs-l1" style="--c:var(--lime)"><span class="badge"><svg class="i"><use href="#i-memory"/></svg></span><div><div class="lname">Memory · L1</div><div class="lsub" id="lg-l1-sub">in-process</div></div><div class="lval" id="lg-l1">0%<small>0 hits</small></div><div class="bar"><i id="lb-l1"></i></div></div>
              <div class="lrow needs-l2" style="--c:var(--violet)"><span class="badge"><svg class="i"><use href="#i-shared"/></svg></span><div><div class="lname">Shared · L2</div><div class="lsub" id="lg-l2-sub">not configured</div></div><div class="lval" id="lg-l2">0%<small>0 hits</small></div><div class="bar"><i id="lb-l2"></i></div></div>
              <div class="lrow" style="--c:var(--teal)"><span class="badge"><svg class="i"><use href="#i-merge"/></svg></span><div><div class="lname">Coalesced</div><div class="lsub">shared one load</div></div><div class="lval" id="lg-co">0%<small>0 callers</small></div><div class="bar"><i id="lb-co"></i></div></div>
              <div class="lrow" style="--c:var(--coral)"><span class="badge"><svg class="i"><use href="#i-origin"/></svg></span><div><div class="lname">Origin</div><div class="lsub" id="lg-or-sub">loader calls</div></div><div class="lval" id="lg-or">0%<small>0 loads</small></div><div class="bar"><i id="lb-or"></i></div></div>
            </div>
          </div>
        </div>

        <div class="s-kpis" id="kpis"></div>

        <div class="card s-flow">
          <div class="card-h"><span class="badge" style="--c:var(--lime)"><svg class="i"><use href="#i-bolt"/></svg></span><h2>Answers per second, by layer</h2>
            <div class="keys" style="margin-left:auto">
              <span class="key needs-l1" style="--c:var(--lime)"><i></i>L1</span><span class="key needs-l2" style="--c:var(--violet)"><i></i>L2</span><span class="key" style="--c:var(--teal)"><i></i>coalesced</span><span class="key" style="--c:var(--coral)"><i></i>origin</span>
            </div>
          </div>
          <div class="chart-wrap" id="flow-wrap"><canvas id="flow"></canvas><div class="tip" id="flow-tip"></div></div>
        </div>

        <div class="card s-lat">
          <div class="card-h"><span class="badge" style="--c:var(--coral)"><svg class="i"><use href="#i-timer"/></svg></span><h2>Loader latency</h2><span class="aside" id="lat-count">0 calls</span></div>
          <div class="pcts"><div class="pct"><span>p50</span><b id="p50">–</b></div><div class="pct"><span>p95</span><b id="p95">–</b></div><div class="pct"><span>p99</span><b id="p99">–</b></div></div>
          <div class="hist" id="hist"></div>
        </div>

        <div class="card s-mem needs-l1">
          <div class="card-h"><span class="badge" style="--c:var(--lime)"><svg class="i"><use href="#i-memory"/></svg></span><h2>Memory layer</h2><span class="aside" id="mem-policy"></span></div>
          <div class="ring-row">
            <svg class="ring" viewBox="0 0 120 120"><circle class="track" cx="60" cy="60" r="50" fill="none" stroke-width="10"/><circle class="val" id="ring" cx="60" cy="60" r="50" fill="none" stroke-width="10" stroke-linecap="round" stroke-dasharray="314.16" stroke-dashoffset="314.16" transform="rotate(-90 60 60)"/><text x="60" y="62" text-anchor="middle" id="ring-num">0%</text><text class="s" x="60" y="80" text-anchor="middle">FULL</text></svg>
            <dl class="kv" id="mem-kv"></dl>
          </div>
        </div>

        <div class="card s-res">
          <div class="card-h"><span class="badge" style="--c:var(--violet)"><svg class="i"><use href="#i-shield"/></svg></span><h2>Resilience</h2></div>
          <div class="list" id="res"></div>
          <div class="reasons" id="reasons"></div>
        </div>

        <div class="card s-feed">
          <div class="card-h"><span class="badge" style="--c:var(--teal)"><svg class="i"><use href="#i-live"/></svg></span><h2>Latest events</h2><span class="aside" id="feed-rate"></span></div>
          <div class="feed mini" id="mini"></div>
          <button class="link" data-go="events">Open the live feed <svg class="i"><use href="#i-arrow"/></svg></button>
        </div>
      </div>
    </section>

    <section class="page" id="p-l1">
      <div class="toolbar">
        <label class="search"><svg class="i"><use href="#i-search"/></svg><input id="l1-q" placeholder="Filter keys, e.g. user:" autocomplete="off" spellcheck="false"/></label>
        <span class="chip" id="l1-info">–</span>
        <button class="btn" data-refresh="l1"><svg class="i"><use href="#i-refresh"/></svg>Refresh</button>
      </div>
      <div class="card" style="padding:6px" id="l1-box"></div>
    </section>

    <section class="page" id="p-l2">
      <div class="toolbar">
        <label class="search"><svg class="i"><use href="#i-search"/></svg><input id="l2-q" placeholder="Match a pattern, e.g. product:*" autocomplete="off" spellcheck="false"/></label>
        <div class="seg"><button class="on" data-view="table"><svg class="i"><use href="#i-rows"/></svg>Rows</button><button data-view="tree"><svg class="i"><use href="#i-tree"/></svg>Tree</button></div>
        <span class="chip" id="l2-info">–</span>
        <button class="btn" data-refresh="l2"><svg class="i"><use href="#i-refresh"/></svg>Refresh</button>
      </div>
      <div class="card" style="padding:6px" id="l2-box"></div>
    </section>

    <section class="page" id="p-events">
      <div class="toolbar">
        <div class="chips" id="filters"></div>
        <div style="margin-left:auto; display:flex; gap:8px">
          <button class="btn" id="pause"><svg class="i"><use id="pause-use" href="#i-pause"/></svg><span id="pause-text">Pause</span></button>
          <button class="btn" id="clear"><svg class="i"><use href="#i-trash"/></svg>Clear</button>
        </div>
      </div>
      <div class="card" style="padding:10px"><div class="feed" id="feed"></div></div>
    </section>

    <section class="page" id="p-config"><div class="cfg" id="cfg"></div></section>
  </main>
</div>

<div class="drawer-bg" id="drawer-bg"></div>
<aside class="drawer" id="drawer" aria-hidden="true">
  <header><span class="badge" id="d-badge"><svg class="i"><use href="#i-key"/></svg></span><div style="flex:1; min-width:0"><div class="eyebrow" id="d-layer">key</div><h3 id="d-key"></h3></div><button class="icon-btn" id="d-close" aria-label="Close"><svg class="i"><use href="#i-close"/></svg></button></header>
  <div class="body"><dl class="kv" id="d-kv"></dl><div class="eyebrow" style="margin-bottom:10px">value</div><div id="d-val"></div></div>
</aside>
<div id="toast"></div>
`;

const SCRIPT = `
(function () {
  "use strict";
  var BASE = window.__OBS_BASE__;
  var doc = document;
  var $ = function (id) { return doc.getElementById(id); };
  var root = doc.documentElement;
  var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
  var whole = new Intl.NumberFormat("en");
  var tab = "overview";
  // What this cache is built from; the page shows only those layers.
  var hasL1 = true, hasL2 = false, hasBus = false;

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : "&#39;";
    });
  }
  function icon(name) { return '<svg class="i"><use href="#i-' + name + '"/></svg>'; }
  function num(n) { return n == null ? "–" : n >= 10000 ? compact.format(n) : whole.format(Math.round(n)); }
  function pct(r) { return r == null || !isFinite(r) ? "–" : (r * 100).toFixed(r >= 0.995 || r === 0 ? 0 : 1); }
  function bytes(n) {
    if (n == null) return "–";
    if (n < 1024) return n + " B";
    if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
    if (n < 1073741824) return (n / 1048576).toFixed(1) + " MB";
    return (n / 1073741824).toFixed(2) + " GB";
  }
  function dur(ms) {
    if (ms == null) return "–";
    if (ms < 0) return "no expiry";
    if (ms < 1000) return Math.round(ms) + " ms";
    if (ms < 60000) return (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + " s";
    if (ms < 3600000) return Math.round(ms / 60000) + " min";
    if (ms < 86400000) return (ms / 3600000).toFixed(1) + " h";
    return Math.round(ms / 86400000) + " d";
  }
  function secs(s) { return s == null ? "–" : s < 0.001 ? (s * 1e6).toFixed(0) + " µs" : s < 1 ? (s * 1000).toFixed(s < 0.01 ? 1 : 0) + " ms" : s.toFixed(2) + " s"; }
  function cssVar(name) { return getComputedStyle(root).getPropertyValue(name).trim(); }
  function api(path, init) {
    return fetch(BASE + path, Object.assign({ credentials: "same-origin" }, init || {})).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    });
  }
  function toast(msg) {
    var t = $("toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toast.timer);
    toast.timer = setTimeout(function () { t.classList.remove("show"); }, 2200);
  }

  // ── Theme ──
  function store(key, value) { try { if (value === undefined) return localStorage.getItem(key); localStorage.setItem(key, value); } catch (e) { return null; } }
  function setTheme(theme) {
    root.setAttribute("data-theme", theme);
    $("theme-use").setAttribute("href", theme === "light" ? "#i-moon" : "#i-sun");
    store("lazylayers-theme", theme);
    drawFlow();
  }
  $("theme").onclick = function () { setTheme(root.getAttribute("data-theme") === "light" ? "dark" : "light"); };

  // ── Tabs ──
  var titles = {
    overview: 'Every lookup, <em>layer by layer</em>',
    l1: 'Memory <em>· L1</em>',
    l2: 'Shared layer <em>· L2</em>',
    events: 'Live <em>event feed</em>',
    config: 'How this cache <em>is set up</em>'
  };
  function go(name) {
    tab = name;
    doc.querySelectorAll(".rail .tab").forEach(function (b) { b.classList.toggle("active", b.getAttribute("data-tab") === name); });
    doc.querySelectorAll(".page").forEach(function (p) { p.classList.toggle("active", p.id === "p-" + name); });
    $("title").innerHTML = titles[name];
    if (name === "l1") loadKeys("l1", true);
    if (name === "l2") loadKeys("l2", true);
    if (name === "config") loadConfig();
    if (name === "events") renderFeed();
    if (name === "overview") requestAnimationFrame(sizeFlow);
  }
  doc.querySelectorAll("[data-tab]").forEach(function (b) { b.onclick = function () { go(b.getAttribute("data-tab")); }; });
  doc.querySelectorAll("[data-go]").forEach(function (b) { b.onclick = function () { go(b.getAttribute("data-go")); }; });

  // ── The layer stack ──
  var SVGNS = "http://www.w3.org/2000/svg";
  var CX = 270, W = 160, H = 80, T = 15;
  var PLATES = [];
  var stack = $("stack");
  var groups = {};
  function el(name, attrs, parent) {
    var node = doc.createElementNS(SVGNS, name);
    for (var k in attrs) node.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(node);
    return node;
  }
  function pts(list) { return list.map(function (p) { return p[0].toFixed(1) + "," + p[1].toFixed(1); }).join(" "); }
  // Only the layers this cache has, bottom first, centred in the drawing.
  function buildStack(hasL1, hasL2) {
    var all = [
      { id: "or", color: "--coral", label: "origin" },
      { id: "l2", color: "--violet", label: "L2 · shared", on: hasL2 },
      { id: "l1", color: "--lime", label: "L1 · memory", on: hasL1 }
    ];
    PLATES = all.filter(function (p) { return p.on !== false; });
    var gap = PLATES.length > 2 ? 96 : 120;
    var span = (PLATES.length - 1) * gap + 2 * H + T;
    var bottom = (430 - span) / 2 + H + (PLATES.length - 1) * gap;
    PLATES.forEach(function (p, i) { p.y = bottom - i * gap; });
    drops.forEach(function (d) { d.node.remove(); });
    drops = []; queue = []; groups = {};
    stack.textContent = "";
    var defs = el("defs", {}, stack);
    PLATES.forEach(function (p) {
      var g = el("linearGradient", { id: "g-" + p.id, x1: "0", y1: "0", x2: "1", y2: "1" }, defs);
      el("stop", { offset: "0", "stop-color": "var(" + p.color + ")", "stop-opacity": "0.55" }, g);
      el("stop", { offset: "1", "stop-color": "var(" + p.color + ")", "stop-opacity": "0.12" }, g);
    });
    // A faint drop line down the middle, like a shaft through the layers.
    el("line", { x1: CX, y1: 6, x2: CX, y2: bottom + H + T, stroke: "var(--line-2)", "stroke-dasharray": "2 6" }, stack);
    PLATES.forEach(function (p) {
      var y = p.y;
      var g = el("g", { class: "plate", id: "plate-" + p.id }, stack);
      el("polygon", { points: pts([[CX - W, y], [CX, y + H], [CX, y + H + T], [CX - W, y + T]]), fill: "var(" + p.color + ")", "fill-opacity": "0.30" }, g);
      el("polygon", { points: pts([[CX, y + H], [CX + W, y], [CX + W, y + T], [CX, y + H + T]]), fill: "var(" + p.color + ")", "fill-opacity": "0.18" }, g);
      el("polygon", { class: "plate-top", points: pts([[CX, y - H], [CX + W, y], [CX, y + H], [CX - W, y]]), fill: "url(#g-" + p.id + ")", "fill-opacity": "0.32", stroke: "var(" + p.color + ")", "stroke-opacity": "0.85", "stroke-width": "1.2" }, g);
      // Engraved grid on the top face.
      for (var i = 1; i < 4; i++) {
        var f = i / 4;
        el("line", { x1: CX - W * (1 - f), y1: y - H * f, x2: CX + W * f, y2: y + H * (1 - f), stroke: "var(" + p.color + ")", "stroke-opacity": "0.16" }, g);
        el("line", { x1: CX + W * (1 - f), y1: y - H * f, x2: CX - W * f, y2: y + H * (1 - f), stroke: "var(" + p.color + ")", "stroke-opacity": "0.16" }, g);
      }
      var label = el("text", { x: CX - W - 14, y: y + 4, fill: "var(--text-3)", "font-family": "var(--mono)", "font-size": "10.5", "letter-spacing": "1.4", "text-anchor": "end" }, g);
      label.textContent = p.label.toUpperCase();
      var count = el("text", { x: CX + W + 14, y: y + 7, fill: "var(" + p.color + ")", "font-family": "var(--display)", "font-weight": "800", "font-size": "19", id: "pc-" + p.id }, g);
      count.textContent = "0";
      // Drops that land on this plate are drawn right after it, so the plates
      // above hide them as they fall through.
      groups[p.id] = el("g", {}, stack);
    });
  }

  var drops = [];
  var queue = [];
  var raf = 0;
  buildStack(true, false);
  var COLORS = { l1: "--lime", l2: "--violet", co: "--teal", or: "--coral" };
  function plateFor(kind) {
    for (var i = 0; i < PLATES.length; i++) if (PLATES[i].id === kind) return PLATES[i];
    return PLATES[0];
  }
  function spawn(kind, at) { if (!reduced && queue.length < 200) queue.push({ kind: kind, at: at }); }
  function launch(kind) {
    if (drops.length > 70) return;
    var p = plateFor(kind);
    var spread = (Math.random() * 2 - 1) * 0.62;
    var x = CX + spread * W;
    var room = H * (1 - Math.abs(spread)) * 0.62;
    var y = p.y + (Math.random() * 2 - 1) * room;
    var color = "var(" + COLORS[kind] + ")";
    var node = el("circle", { cx: x, cy: -12, r: kind === "co" ? 2.6 : 3.4, fill: color }, groups[p.id]);
    var trail = el("line", { x1: x, y1: -12, x2: x, y2: -12, stroke: color, "stroke-opacity": "0.5", "stroke-width": "1.6", "stroke-linecap": "round" }, groups[p.id]);
    drops.push({ node: node, trail: trail, x: x, y: -12, to: y, v: 1.2 + Math.random() * 0.8, plate: p.id, color: color, landed: 0 });
  }
  function frame(now) {
    raf = 0;
    while (queue.length && queue[0].at <= now) launch(queue.shift().kind);
    for (var i = drops.length - 1; i >= 0; i--) {
      var d = drops[i];
      if (!d.landed) {
        d.v += 0.42;
        d.y = Math.min(d.to, d.y + d.v);
        d.node.setAttribute("cy", d.y.toFixed(1));
        d.trail.setAttribute("y1", Math.max(-12, d.y - d.v * 5).toFixed(1));
        d.trail.setAttribute("y2", d.y.toFixed(1));
        if (d.y >= d.to) {
          d.landed = now;
          d.trail.remove();
          d.node.remove();
          d.ring = el("ellipse", { cx: d.x, cy: d.to, rx: 2, ry: 1, fill: "none", stroke: d.color, "stroke-width": "1.5" }, groups[d.plate]);
          flash(d.plate);
        }
      } else {
        var t = (now - d.landed) / 650;
        if (t >= 1) { d.ring.remove(); drops.splice(i, 1); continue; }
        var r = 2 + 20 * t;
        d.ring.setAttribute("rx", r.toFixed(1));
        d.ring.setAttribute("ry", (r / 2).toFixed(1));
        d.ring.setAttribute("stroke-opacity", (1 - t).toFixed(2));
      }
    }
    if (drops.length || queue.length) raf = requestAnimationFrame(frame);
  }
  var flashTimers = {};
  function flash(id) {
    var g = $("plate-" + id);
    g.classList.add("flash");
    clearTimeout(flashTimers[id]);
    flashTimers[id] = setTimeout(function () { g.classList.remove("flash"); }, 140);
  }
  function rain(delta, span) {
    var total = delta.l1 + delta.l2 + delta.co + delta.or;
    if (!total || reduced || doc.hidden) return;
    var budget = Math.min(36, total);
    var now = performance.now();
    ["l1", "l2", "co", "or"].forEach(function (kind) {
      var n = Math.round((delta[kind] / total) * budget);
      if (delta[kind] > 0 && n === 0) n = 1;
      for (var i = 0; i < n; i++) spawn(kind, now + Math.random() * span);
    });
    queue.sort(function (a, b) { return a.at - b.at; });
    if (!raf) raf = requestAnimationFrame(frame);
  }

  // ── Overview ──
  var POLL = 1500;
  var last = null;
  var series = [];
  var spark = { hit: [], off: [], rps: [], p95: [], co: [], err: [] };
  function push(list, v, max) { list.push(v); if (list.length > max) list.shift(); }
  var KPIS = [
    { id: "hit", label: "Hit rate", icon: "stack", c: "--lime" },
    { id: "off", label: "Origin offload", icon: "shield", c: "--teal" },
    { id: "rps", label: "Lookups / s", icon: "bolt", c: "--text" },
    { id: "p95", label: "Loader p95", icon: "timer", c: "--coral" },
    { id: "co", label: "Coalesced", icon: "merge", c: "--teal" },
    { id: "err", label: "Load errors", icon: "alert", c: "--rose" }
  ];
  $("kpis").innerHTML = KPIS.map(function (k) {
    return '<div class="card kpi" style="--c:var(' + k.c + ')"><div class="card-h"><span class="badge">' + icon(k.icon) + '</span><h2>' + k.label + '</h2></div>' +
      '<div class="kpi-val" id="k-' + k.id + '">–</div><div class="kpi-sub" id="ks-' + k.id + '">&nbsp;</div>' +
      '<svg class="spark" viewBox="0 0 100 38" preserveAspectRatio="none" id="sp-' + k.id + '"></svg></div>';
  }).join("");
  function drawSpark(id, values) {
    var svg = $("sp-" + id);
    if (!svg || values.length < 2) return;
    var max = Math.max.apply(null, values), min = Math.min.apply(null, values);
    if (max === min) { max += 1; min -= 1; }
    var step = 100 / (values.length - 1);
    var line = values.map(function (v, i) { return (i * step).toFixed(1) + "," + (34 - ((v - min) / (max - min)) * 30).toFixed(1); });
    svg.innerHTML = '<defs><linearGradient id="sg-' + id + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--c)" stop-opacity=".28"/><stop offset="1" stop-color="var(--c)" stop-opacity="0"/></linearGradient></defs>' +
      '<polygon points="0,38 ' + line.join(" ") + ' 100,38" fill="url(#sg-' + id + ')"/>' +
      '<polyline points="' + line.join(" ") + '" fill="none" stroke="var(--c)" stroke-width="1.6" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>';
  }
  function setText(id, text) { var n = $(id); if (n && n.textContent !== text) n.textContent = text; }

  function loadOverview() {
    if (doc.hidden) return;
    api("/api/overview").then(function (o) {
      var c = o.counters;
      var now = { t: Date.now(), l1: c.hitsL1, l2: c.hitsL2, co: c.inflightReuse, or: c.loaderSuccess + c.loaderError + c.loaderTimeout, hits: o.hits, misses: o.misses, err: c.loaderError + c.loaderTimeout };
      var delta = null, rate = null;
      if (last && now.t > last.t && now.hits >= last.hits) {
        var s = (now.t - last.t) / 1000;
        delta = { l1: now.l1 - last.l1, l2: now.l2 - last.l2, co: now.co - last.co, or: now.or - last.or };
        rate = { l1: delta.l1 / s, l2: delta.l2 / s, co: delta.co / s, or: delta.or / s, lookups: (now.hits + now.misses - last.hits - last.misses) / s, t: now.t };
        push(series, rate, 90);
        rain(delta, POLL);
      }
      last = now;

      var lookups = o.hits + o.misses;
      $("hit-rate").innerHTML = (lookups ? pct(o.hitRatio) : "–") + "<small>%</small>";
      $("hit-label").innerHTML = lookups
        ? "<b>" + num(o.hits) + "</b> of <b>" + num(lookups) + "</b> lookups answered without the origin"
        : "Waiting for the first lookup";
      setText("m-uptime", "up " + dur(o.uptimeMs));

      var answered = c.hitsL1 + c.hitsL2 + c.inflightReuse + c.loaderSuccess;
      var share = function (n) { return answered ? n / answered : 0; };
      var rows = [["l1", c.hitsL1, "hits"], ["l2", c.hitsL2, "hits"], ["co", c.inflightReuse, "callers"], ["or", c.loaderSuccess, "loads"]];
      rows.forEach(function (r) {
        $("lg-" + r[0]).innerHTML = pct(share(r[1])) + "%<small>" + num(r[1]) + " " + r[2] + "</small>";
        $("lb-" + r[0]).style.width = (share(r[1]) * 100).toFixed(1) + "%";
      });
      setText("pc-l1", num(c.hitsL1));
      setText("pc-l2", num(c.hitsL2));
      setText("pc-or", num(c.loaderSuccess));
      setText("lg-or-sub", c.loaderError ? num(c.loaderError) + " failed" : "loader calls");

      push(spark.hit, o.hitRatio * 100, 40);
      push(spark.off, o.originOffloadRatio * 100, 40);
      push(spark.co, c.inflightReuse, 40);
      push(spark.err, now.err, 40);
      if (rate) push(spark.rps, rate.lookups, 40);
      setText("k-hit", lookups ? pct(o.hitRatio) + "%" : "–");
      setText("ks-hit", num(o.hits) + " hits · " + num(o.misses) + " misses");
      setText("k-off", answered ? pct(o.originOffloadRatio) + "%" : "–");
      setText("ks-off", "answered without a load");
      setText("k-rps", rate ? num(rate.lookups) : "–");
      setText("ks-rps", rate ? num(rate.l1 + rate.l2) + "/s from cache" : "measuring");
      setText("k-co", num(c.inflightReuse));
      setText("ks-co", "callers joined a running load");
      setText("k-err", num(now.err));
      setText("ks-err", c.loaderTimeout ? num(c.loaderTimeout) + " timed out" : c.staleHit ? num(c.staleHit) + " stale served" : "loader throws and timeouts");
      ["hit", "off", "rps", "co", "err"].forEach(function (id) { drawSpark(id, spark[id]); });
      drawFlow();
    }).catch(function () {});
  }

  // ── Flow chart ──
  var canvas = $("flow"), ctx = canvas.getContext("2d"), hover = -1;
  var STACK = [["l1", "--lime"], ["l2", "--violet"], ["co", "--teal"], ["or", "--coral"]];
  function shown(s) { return (s[0] !== "l1" || hasL1) && (s[0] !== "l2" || hasL2); }
  function sizeFlow() {
    var r = canvas.parentNode.getBoundingClientRect();
    var dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(r.width * dpr));
    canvas.height = Math.max(1, Math.round(r.height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawFlow();
  }
  function drawFlow() {
    if (!canvas.width) return;
    var w = canvas.clientWidth, h = canvas.clientHeight;
    var padL = 44, padR = 8, padT = 10, padB = 24;
    ctx.clearRect(0, 0, w, h);
    var data = series;
    var max = 1;
    data.forEach(function (d) { max = Math.max(max, d.l1 + d.l2 + d.co + d.or); });
    var mag = Math.pow(10, Math.floor(Math.log10(max)));
    max = Math.ceil(max / mag) * mag;
    var line = cssVar("--line"), text3 = cssVar("--text-3");
    ctx.font = "500 10.5px " + cssVar("--mono");
    ctx.fillStyle = text3;
    ctx.textAlign = "right";
    for (var g = 0; g <= 4; g++) {
      var gy = padT + (h - padT - padB) * (g / 4);
      ctx.strokeStyle = line;
      ctx.setLineDash(g === 4 ? [] : [3, 5]);
      ctx.beginPath(); ctx.moveTo(padL, gy); ctx.lineTo(w - padR, gy); ctx.stroke();
      ctx.fillText(num(max * (1 - g / 4)), padL - 8, gy + 3.5);
    }
    ctx.setLineDash([]);
    if (data.length < 2) {
      ctx.textAlign = "center";
      ctx.fillText("collecting a few seconds of traffic…", (w + padL) / 2, h / 2);
      return;
    }
    var n = 90;
    var xAt = function (i) { return padL + (w - padL - padR) * ((n - data.length + i) / (n - 1)); };
    var yAt = function (v) { return padT + (h - padT - padB) * (1 - v / max); };
    var base = data.map(function () { return 0; });
    STACK.forEach(function (s) {
      var color = cssVar(s[1]);
      var top = data.map(function (d, i) { return base[i] + d[s[0]]; });
      var grad = ctx.createLinearGradient(0, padT, 0, h - padB);
      grad.addColorStop(0, color + "AA");
      grad.addColorStop(1, color + "22");
      ctx.beginPath();
      top.forEach(function (v, i) { var x = xAt(i), y = yAt(v); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
      for (var i = data.length - 1; i >= 0; i--) ctx.lineTo(xAt(i), yAt(base[i]));
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.beginPath();
      top.forEach(function (v, i) { var x = xAt(i), y = yAt(v); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      ctx.stroke();
      base = top;
    });
    ctx.fillStyle = text3;
    ctx.textAlign = "left";
    ctx.fillText(Math.round(((n - 1) * POLL) / 1000) + "s ago", padL, h - 6);
    ctx.textAlign = "right";
    ctx.fillText("now", w - padR, h - 6);
    var tip = $("flow-tip");
    if (hover >= 0) {
      var idx = Math.round(((hover - padL) / (w - padL - padR)) * (n - 1)) - (n - data.length);
      if (idx >= 0 && idx < data.length) {
        var d = data[idx], x = xAt(idx);
        ctx.strokeStyle = cssVar("--line-2");
        ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, h - padB); ctx.stroke();
        tip.innerHTML = '<div class="t">' + new Date(d.t).toLocaleTimeString() + '</div>' + STACK.filter(shown).map(function (s) {
          return '<div class="r" style="--c:var(' + s[1] + ')"><span>' + (s[0] === "co" ? "coalesced" : s[0] === "or" ? "origin" : s[0].toUpperCase()) + '</span><span>' + num(d[s[0]]) + '/s</span></div>';
        }).join("");
        tip.style.opacity = "1";
        tip.style.left = Math.min(w - 180, x + 12) + "px";
        tip.style.top = "8px";
        return;
      }
    }
    tip.style.opacity = "0";
  }
  canvas.addEventListener("mousemove", function (e) { hover = e.clientX - canvas.getBoundingClientRect().left; drawFlow(); });
  canvas.addEventListener("mouseleave", function () { hover = -1; drawFlow(); });
  window.addEventListener("resize", function () { clearTimeout(sizeFlow.t); sizeFlow.t = setTimeout(sizeFlow, 120); });

  // ── Gauges: latency, memory, resilience ──
  var BUCKET = ["0.5ms", "1ms", "2.5ms", "5ms", "10ms", "25ms", "50ms", "100ms", "250ms", "500ms", "1s", "2.5s", "5s", "10s", "more"];
  var maxEntries = null;
  function state(ok, warn, text) { return '<span class="state ' + (ok ? "ok" : warn ? "warn" : "bad") + '"><span class="dot"></span>' + esc(text) + '</span>'; }
  function breaker(s) { return state(s === "closed" || s == null, s === "half-open", s == null ? "n/a" : s); }
  function loadGauges() {
    if (doc.hidden) return;
    api("/api/gauges").then(function (g) {
      var lat = g.loaderLatency || {};
      setText("p50", lat.count ? secs(lat.p50) : "–");
      setText("p95", lat.count ? secs(lat.p95) : "–");
      setText("p99", lat.count ? secs(lat.p99) : "–");
      setText("k-p95", lat.count ? secs(lat.p95) : "–");
      setText("ks-p95", lat.count ? "p50 " + secs(lat.p50) + " · " + num(lat.count) + " calls" : "no loads yet");
      setText("lat-count", num(lat.count || 0) + " calls");
      if (lat.count) { push(spark.p95, lat.p95 * 1000, 40); drawSpark("p95", spark.p95); }
      var cum = lat.cumulativeCounts || [];
      var counts = cum.map(function (v, i) { return v - (i ? cum[i - 1] : 0); });
      var lastUsed = 0;
      counts.forEach(function (v, i) { if (v > 0) lastUsed = i; });
      var shown = counts.slice(0, Math.max(8, Math.min(counts.length, lastUsed + 2)));
      var peak = Math.max.apply(null, shown.concat([1]));
      $("hist").innerHTML = shown.map(function (v, i) {
        return '<div title="' + num(v) + ' calls up to ' + BUCKET[i] + '"><i style="height:' + Math.max(3, (v / peak) * 100).toFixed(1) + '%; opacity:' + (v ? 1 : 0.35) + '"></i><span>' + BUCKET[i] + '</span></div>';
      }).join("");

      var l1 = g.l1 || {};
      var entries = l1.entries != null ? l1.entries : g.l1Size;
      var budget = l1.budget || {};
      var fill = maxEntries ? entries / maxEntries : budget.target ? budget.accountedBytes / budget.target : 0;
      fill = Math.max(0, Math.min(1, fill || 0));
      $("ring").setAttribute("stroke-dashoffset", (314.16 * (1 - fill)).toFixed(1));
      setText("ring-num", Math.round(fill * 100) + "%");
      setText("mem-policy", (l1.policy || "") + (l1.valueMode ? " · " + l1.valueMode : ""));
      var pressure = budget.pressureState || "normal";
      $("mem-kv").innerHTML =
        "<dt>Entries</dt><dd>" + num(entries) + (maxEntries ? " / " + num(maxEntries) : "") + "</dd>" +
        "<dt>Held</dt><dd>" + bytes(l1.retainedBytes) + "</dd>" +
        "<dt>Evictions</dt><dd>" + num((l1.policyStats && l1.policyStats.evictions) || budget.evictions || 0) + "</dd>" +
        "<dt>Rejected</dt><dd>" + num(l1.rejected || 0) + "</dd>" +
        "<dt>Pressure</dt><dd>" + state(pressure === "normal", pressure === "elevated", pressure) + "</dd>";

      var rt = g.runtime || {};
      var res = [
        hasL2 ? ["shared", "L2 circuit", breaker(cfgCache && cfgCache.resilience && cfgCache.resilience.l2CircuitBreaker)] : null,
        hasBus ? ["live", "Event bus circuit", breaker(cfgCache && cfgCache.resilience && cfgCache.resilience.eventBusCircuitBreaker)] : null,
        ["shield", "Invalidations trusted", state(rt.invalidationTrusted !== false, false, rt.invalidationTrusted === false ? "no, memory bypassed" : "yes")],
        ["merge", "Loads in flight", '<span class="v">' + num(rt.inflightKeys || 0) + " keys · " + num(rt.inflightFollowers || 0) + " waiting</span>"],
        ["layers-off", "Remembered misses", '<span class="v">' + num(rt.negativeEntries || 0) + "</span>"],
        ["clock", "Stale copies kept", '<span class="v">' + num(rt.staleEntries || 0) + " · " + bytes(rt.staleBytes || 0) + "</span>"]
      ];
      $("res").innerHTML = res.filter(Boolean).map(function (r) { return '<div class="row">' + icon(r[0]) + "<span>" + r[1] + '</span><span class="v">' + r[2] + "</span></div>"; }).join("");
      var reasons = g.staleHitsByReason || {};
      $("reasons").innerHTML = Object.keys(reasons).map(function (k) { return '<span class="chip" style="color:var(--amber)">stale · ' + esc(k) + " " + num(reasons[k]) + "</span>"; }).join("");
    }).catch(function () {});
  }

  // ── Live feed ──
  var events = [];
  var paused = false;
  var filter = "all";
  var seen = 0, seenAt = Date.now();
  var KINDS = {
    hit: { c: "--lime", group: "hits" }, miss: { c: "--text-3", group: "misses" },
    set: { c: "--violet", group: "writes" }, "set:received": { c: "--violet", group: "writes" }, "set:broadcast": { c: "--violet", group: "writes" },
    delete: { c: "--amber", group: "invalidations" }, "delete-pattern": { c: "--amber", group: "invalidations" }, "delete-tags": { c: "--amber", group: "invalidations" },
    "invalidation:received": { c: "--amber", group: "invalidations" },
    "loader:start": { c: "--coral", group: "loads" }, "loader:success": { c: "--coral", group: "loads" },
    "inflight:reuse": { c: "--teal", group: "loads" }, "refresh:early": { c: "--teal", group: "loads" }, "stale:hit": { c: "--amber", group: "loads" }
  };
  function kind(e) {
    var k = KINDS[e.type];
    if (k) return k;
    if (/error|timeout|untrusted|skipped|fenced/.test(e.type)) return { c: "--rose", group: "errors" };
    return { c: "--text-2", group: "other" };
  }
  var FILTERS = [["all", "All", "--accent"], ["hits", "Hits", "--lime"], ["misses", "Misses", "--text-3"], ["loads", "Loads", "--coral"], ["writes", "Writes", "--violet"], ["invalidations", "Invalidations", "--amber"], ["errors", "Errors", "--rose"]];
  var groupCount = {};
  function renderFilters() {
    $("filters").innerHTML = FILTERS.map(function (f) {
      var n = f[0] === "all" ? events.length : groupCount[f[0]] || 0;
      return '<button class="fchip' + (filter === f[0] ? " on" : "") + '" style="--c:var(' + f[2] + ')" data-f="' + f[0] + '">' + f[1] + " <b>" + num(n) + "</b></button>";
    }).join("");
  }
  $("filters").onclick = function (e) {
    var b = e.target.closest("[data-f]");
    if (!b) return;
    filter = b.getAttribute("data-f");
    renderFeed();
  };
  function detail(e) {
    var d = e.data || {};
    if (d.level) return d.level;
    if (d.durationMs != null) return Math.round(d.durationMs) + " ms";
    if (d.reason) return d.reason;
    if (d.levels) return d.levels.join("+");
    if (d.error) return String(d.error).slice(0, 60);
    return "";
  }
  function keyOf(e) {
    var d = e.data || {};
    var k = d.key != null ? d.key : d.pattern != null ? d.pattern : d.tags ? d.tags.join(", ") : d.layer || d.eventType || "";
    return typeof k === "string" ? k : JSON.stringify(k);
  }
  function evRow(e) {
    var k = kind(e);
    var t = new Date(e.ts);
    var ts = t.toLocaleTimeString([], { hour12: false }) + "." + String(t.getMilliseconds()).padStart(3, "0");
    return '<div class="ev" style="--c:var(' + k.c + ')"><span class="ts">' + ts + '</span><span class="ty">' + esc(e.type) + '</span><span class="k">' + esc(keyOf(e)) + '</span><span class="x">' + esc(detail(e)) + "</span></div>";
  }
  var feedQueued = false;
  function renderFeed() {
    feedQueued = false;
    $("mini").innerHTML = events.slice(-7).reverse().map(evRow).join("") || '<div class="empty" style="padding:24px">' + icon("live") + "No events yet</div>";
    if (tab !== "events") return;
    renderFilters();
    var rows = events.filter(function (e) { return filter === "all" || kind(e).group === filter; }).slice(-250).reverse();
    $("feed").innerHTML = rows.map(evRow).join("") || '<div class="empty">' + icon("live") + "Nothing here yet. Events appear as the cache works.</div>";
  }
  function queueFeed() { if (!feedQueued) { feedQueued = true; requestAnimationFrame(renderFeed); } }
  function addEvent(e) {
    seen++;
    if (paused) return;
    events.push(e);
    var g = kind(e).group;
    groupCount[g] = (groupCount[g] || 0) + 1;
    if (events.length > 400) {
      var old = events.shift();
      var og = kind(old).group;
      groupCount[og] = Math.max(0, (groupCount[og] || 0) - 1);
    }
    queueFeed();
  }
  setInterval(function () {
    var s = (Date.now() - seenAt) / 1000;
    setText("feed-rate", num(seen / s) + " events/s");
    seen = 0; seenAt = Date.now();
  }, 3000);
  $("pause").onclick = function () {
    paused = !paused;
    $("pause-use").setAttribute("href", paused ? "#i-play" : "#i-pause");
    setText("pause-text", paused ? "Resume" : "Pause");
  };
  $("clear").onclick = function () { events = []; groupCount = {}; renderFeed(); };
  function connect() {
    var es = new EventSource(BASE + "/stream", { withCredentials: true });
    es.onopen = function () { $("live").className = "live on"; setText("live-text", "live"); };
    es.onerror = function () { $("live").className = "live wait"; setText("live-text", "reconnecting"); };
    es.onmessage = function (m) { try { addEvent(JSON.parse(m.data)); } catch (e) {} };
  }

  // ── Key explorers ──
  var ENC = { reference: "--teal", msgpack: "--lime", json: "--amber", legacy: "--text-3" };
  var pages = { l1: { keys: [], cursor: null }, l2: { keys: [], cursor: null } };
  var l2View = "table";
  function keyHtml(k) {
    var i = k.lastIndexOf(":");
    return i > 0 ? '<span class="ns">' + esc(k.slice(0, i + 1)) + "</span>" + esc(k.slice(i + 1)) : esc(k);
  }
  function ttlRing(ms) {
    if (ms == null || ms < 0) return '<span class="ttl">' + icon("clock") + (ms < 0 ? "no expiry" : "–") + "</span>";
    var f = Math.max(0.04, Math.min(1, ms / 3600000));
    var color = ms < 10000 ? "var(--rose)" : ms < 60000 ? "var(--amber)" : "var(--lime)";
    return '<span class="ttl"><svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="7.5" fill="none" stroke="var(--line-2)" stroke-width="3"/><circle cx="10" cy="10" r="7.5" fill="none" stroke="' + color + '" stroke-width="3" stroke-dasharray="47.1" stroke-dashoffset="' + (47.1 * (1 - f)).toFixed(1) + '" transform="rotate(-90 10 10)" stroke-linecap="round"/></svg>' + dur(ms) + "</span>";
  }
  function encPill(e) { return '<span class="enc" style="--c:var(' + (ENC[e] || "--violet") + ')">' + esc(e) + "</span>"; }
  function table(layer) {
    var list = pages[layer].keys;
    var big = Math.max.apply(null, list.map(function (k) { return k.serializedBytes || 0; }).concat([1]));
    return '<table class="table"><thead><tr><th>Key</th><th>Encoding</th><th>Size</th><th class="hide-sm">Saved</th><th>Expires in</th></tr></thead><tbody>' +
      list.map(function (k, i) {
        return '<tr class="rowlink" data-i="' + i + '"><td class="tkey">' + keyHtml(k.key) + "</td><td>" + encPill(k.encoding) + '</td><td><div class="size"><div class="bar" style="--c:var(' + (layer === "l1" ? "--lime" : "--violet") + ')"><i style="width:' + ((k.serializedBytes / big) * 100).toFixed(1) + '%"></i></div>' + bytes(k.serializedBytes) + '</div></td><td class="hide-sm mono">' + (k.compressionRatio ? Math.round(k.compressionRatio * 100) + "%" : "–") + "</td><td>" + ttlRing(k.ttlRemainingMs) + "</td></tr>";
      }).join("") + "</tbody></table>";
  }
  function tree(layer) {
    var rootNode = { kids: {}, leaves: [] };
    pages[layer].keys.forEach(function (k, i) {
      var parts = k.key.split(":");
      var node = rootNode;
      parts.slice(0, -1).forEach(function (p) { node = node.kids[p] = node.kids[p] || { kids: {}, leaves: [] }; });
      node.leaves.push({ name: parts[parts.length - 1], i: i, k: k });
    });
    function count(node) { var n = node.leaves.length; for (var c in node.kids) n += count(node.kids[c]); return n; }
    function render(node) {
      return Object.keys(node.kids).sort().map(function (name) {
        return "<details open><summary>" + esc(name) + ':<span class="count">' + count(node.kids[name]) + "</span></summary>" + render(node.kids[name]) + "</details>";
      }).join("") + node.leaves.map(function (l) {
        return '<div class="leaf" data-i="' + l.i + '">' + esc(l.name) + " " + encPill(l.k.encoding) + ' <span class="count">' + bytes(l.k.serializedBytes) + "</span></div>";
      }).join("");
    }
    return '<div class="tree">' + render(rootNode) + "</div>";
  }
  function renderKeys(layer, missing) {
    var box = $(layer + "-box");
    if (missing) {
      box.innerHTML = '<div class="empty">' + icon("layers-off") + "<div>" + (layer === "l1" ? "Memory is off, or its store cannot be inspected." : "No shared layer, or its store cannot be inspected.") + "</div></div>";
      return;
    }
    var page = pages[layer];
    if (!page.keys.length) { box.innerHTML = '<div class="empty">' + icon("search") + "<div>No keys match.</div></div>"; return; }
    box.innerHTML = (layer === "l2" && l2View === "tree" ? tree(layer) : table(layer)) +
      (page.cursor && page.cursor !== "0" ? '<div class="more"><button class="btn" data-more="' + layer + '">Load more</button></div>' : "");
  }
  function loadKeys(layer, reset) {
    var q = $(layer + "-q").value.trim();
    var page = pages[layer];
    if (reset) { page.keys = []; page.cursor = null; }
    var path = "/api/" + layer + "?limit=50" + (q ? "&match=" + encodeURIComponent(layer === "l1" && q.indexOf("*") < 0 ? "*" + q + "*" : q) : "") + (page.cursor ? "&cursor=" + encodeURIComponent(page.cursor) : "");
    return api(path).then(function (r) {
      if (!r) { renderKeys(layer, true); setText(layer + "-info", "unavailable"); return; }
      page.keys = page.keys.concat(r.keys || []);
      page.cursor = r.cursor;
      setText(layer + "-info", num(page.keys.length) + " shown · " + num(r.size) + " stored");
      renderKeys(layer);
    }).catch(function () { renderKeys(layer, true); });
  }
  ["l1", "l2"].forEach(function (layer) {
    var t;
    $(layer + "-q").addEventListener("input", function () { clearTimeout(t); t = setTimeout(function () { loadKeys(layer, true); }, 220); });
    $(layer + "-box").addEventListener("click", function (e) {
      var more = e.target.closest("[data-more]");
      if (more) { loadKeys(layer, false); return; }
      var row = e.target.closest("[data-i]");
      if (row) openDrawer(layer, pages[layer].keys[+row.getAttribute("data-i")]);
    });
  });
  doc.querySelectorAll("[data-refresh]").forEach(function (b) { b.onclick = function () { loadKeys(b.getAttribute("data-refresh"), true); }; });
  doc.querySelectorAll("[data-view]").forEach(function (b) {
    b.onclick = function () {
      l2View = b.getAttribute("data-view");
      doc.querySelectorAll("[data-view]").forEach(function (x) { x.classList.toggle("on", x === b); });
      renderKeys("l2");
    };
  });

  // ── Value drawer ──
  function jsonHtml(v, depth) {
    var pad = "  ".repeat(depth);
    if (v === null) return '<span class="j-z">null</span>';
    if (typeof v === "string") return '<span class="j-s">"' + esc(v) + '"</span>';
    if (typeof v === "number") return '<span class="j-n">' + v + "</span>";
    if (typeof v === "boolean") return '<span class="j-b">' + v + "</span>";
    if (Array.isArray(v)) {
      if (!v.length) return "[]";
      return "[" + String.fromCharCode(10) + v.map(function (x) { return pad + "  " + jsonHtml(x, depth + 1); }).join("," + String.fromCharCode(10)) + String.fromCharCode(10) + pad + "]";
    }
    if (typeof v === "object") {
      var keys = Object.keys(v);
      if (!keys.length) return "{}";
      return "{" + String.fromCharCode(10) + keys.map(function (k) { return pad + '  <span class="j-k">"' + esc(k) + '"</span>: ' + jsonHtml(v[k], depth + 1); }).join("," + String.fromCharCode(10)) + String.fromCharCode(10) + pad + "}";
    }
    return esc(String(v));
  }
  function openDrawer(layer, k) {
    if (!k) return;
    $("d-layer").textContent = layer === "l1" ? "memory · L1" : "shared · L2";
    $("d-badge").style.setProperty("--c", layer === "l1" ? "var(--lime)" : "var(--violet)");
    $("d-key").textContent = k.key;
    $("d-kv").innerHTML =
      "<dt>Encoding</dt><dd>" + encPill(k.encoding) + "</dd>" +
      "<dt>Stored</dt><dd>" + bytes(k.serializedBytes) + "</dd>" +
      "<dt>Decoded</dt><dd>" + bytes(k.deserializedBytes) + "</dd>" +
      "<dt>Saved by compression</dt><dd>" + (k.compressionRatio ? Math.round(k.compressionRatio * 100) + "%" : "–") + "</dd>" +
      "<dt>Expires in</dt><dd>" + ttlRing(k.ttlRemainingMs) + "</dd>";
    $("d-val").innerHTML = k.truncated
      ? '<div class="empty" style="padding:28px">' + icon("alert") + (k.deserializedBytes > 0 && k.encoding !== "legacy"
          ? "<div>Too large to preview (" + bytes(k.deserializedBytes) + "). Raise observability.maxValueBytes to see it.</div></div>"
          : "<div>No preview for this entry: its stored format is not decoded here.</div></div>")
      : '<pre class="json">' + (k.value === undefined ? '<span class="j-z">no preview</span>' : jsonHtml(k.value, 0)) + "</pre>";
    $("drawer").classList.add("open");
    $("drawer").setAttribute("aria-hidden", "false");
    $("drawer-bg").classList.add("open");
  }
  function closeDrawer() {
    $("drawer").classList.remove("open");
    $("drawer").setAttribute("aria-hidden", "true");
    $("drawer-bg").classList.remove("open");
  }
  $("d-close").onclick = closeDrawer;
  $("drawer-bg").onclick = closeDrawer;
  doc.addEventListener("keydown", function (e) { if (e.key === "Escape") closeDrawer(); });

  // ── Setup ──
  var cfgCache = null;
  function val(v) {
    if (v === true) return state(true, false, "on");
    if (v === false) return state(false, true, "off");
    if (v == null) return "–";
    if (typeof v === "object") return esc(JSON.stringify(v));
    return esc(String(v));
  }
  function kvList(obj) {
    return '<dl class="kv">' + Object.keys(obj || {}).map(function (k) {
      var v = obj[k];
      if (v && typeof v === "object" && !Array.isArray(v)) {
        return Object.keys(v).map(function (s) { return "<dt>" + esc(k + "." + s) + "</dt><dd>" + val(v[s]) + "</dd>"; }).join("");
      }
      return "<dt>" + esc(k) + "</dt><dd>" + val(v) + "</dd>";
    }).join("") + "</dl>";
  }
  function layerCard(name, l, color, ic) {
    if (!l || !l.enabled) {
      return '<div class="card layer-card"><div class="card-h"><span class="badge" style="--c:var(' + color + ')">' + icon(ic) + "</span><h2>" + name + '</h2></div><div class="label" style="color:var(--text-3)">Not configured</div></div>';
    }
    var d = l.description || {};
    return '<div class="card layer-card"><div class="card-h"><span class="badge" style="--c:var(' + color + ')">' + icon(ic) + "</span><h2>" + name + '</h2><span class="aside">' + esc(d.kind || "") + '</span></div><div class="label">' + esc(d.label || "custom store") + "</div>" +
      kvList(Object.assign({ "default TTL": l.ttlMs != null ? dur(l.ttlMs) : "–", inspectable: !!l.inspectable }, d.details || {})) + "</div>";
  }
  function loadConfig() {
    return api("/api/config").then(function (c) {
      cfgCache = c;
      var layers = c.layers || {};
      setText("m-source", (c.source || "").replace(/^cache-/, "").slice(0, 8) || "cache");
      var inst = c.instance || {};
      setText("m-host", (inst.hostname || "server") + " · pid " + (inst.pid != null ? inst.pid : "–") + (inst.rssBytes ? " · " + bytes(inst.rssBytes) + " RSS" : ""));
      var l1On = !!(layers.l1 && layers.l1.enabled), l2On = !!(layers.l2 && layers.l2.enabled);
      hasBus = !!(c.eventBus && c.eventBus.configured);
      if (l1On !== hasL1 || l2On !== hasL2) { hasL1 = l1On; hasL2 = l2On; buildStack(hasL1, hasL2); }
      root.setAttribute("data-l1", hasL1 ? "on" : "off");
      root.setAttribute("data-l2", hasL2 ? "on" : "off");
      if ((tab === "l1" && !hasL1) || (tab === "l2" && !hasL2)) go("overview");
      setText("m-layers", [hasL1 ? "memory" : "", hasL2 ? ((layers.l2.description && layers.l2.description.kind) || "shared") : "", hasBus ? "event bus" : ""].filter(Boolean).join(" + ") || "no layers");
      if (layers.l1 && layers.l1.description && layers.l1.description.details) maxEntries = layers.l1.description.details.maxEntries || null;
      setText("lg-l1-sub", (layers.l1 && layers.l1.description && layers.l1.description.details && layers.l1.description.details.policy) || "in-process");
      setText("lg-l2-sub", layers.l2 && layers.l2.enabled ? ((layers.l2.description && layers.l2.description.kind) || "shared store") : "not configured");
      if (c.prometheus && c.prometheus.enabled) { var a = $("metrics-link"); a.href = c.prometheus.endpoint; a.style.display = ""; }
      if (tab !== "config") return;
      $("cfg").innerHTML =
        layerCard("Memory · L1", layers.l1, "--lime", "memory") +
        layerCard("Shared · L2", layers.l2, "--violet", "shared") +
        '<div class="card"><div class="card-h"><span class="badge" style="--c:var(--teal)">' + icon("shield") + "</span><h2>Resilience</h2></div>" + kvList(c.resilience) + "</div>" +
        '<div class="card"><div class="card-h"><span class="badge" style="--c:var(--amber)">' + icon("live") + "</span><h2>Event bus</h2></div>" + kvList(c.eventBus) + "</div>" +
        '<div class="card"><div class="card-h"><span class="badge" style="--c:var(--coral)">' + icon("gauge") + "</span><h2>Metrics &amp; telemetry</h2></div>" + kvList({ prometheus: c.prometheus, telemetry: c.telemetry }) + "</div>" +
        '<div class="card"><div class="card-h"><span class="badge" style="--c:var(--lime)">' + icon("memory") + "</span><h2>Instance</h2></div>" + kvList(c.instance ? { host: c.instance.hostname, pid: c.instance.pid, runtime: c.instance.runtime, platform: c.instance.platform, "process memory": bytes(c.instance.rssBytes) } : {}) + "</div>" +
        '<div class="card"><div class="card-h"><span class="badge">' + icon("setup") + "</span><h2>Features</h2></div>" + (Object.keys(c.features || {}).length ? kvList(c.features) : '<div class="kpi-sub">Defaults only.</div>') +
        '<div class="kpi-sub" style="margin-top:14px">source <span class="mono">' + esc(c.source || "") + "</span></div></div>";
    }).catch(function () {});
  }

  // ── Reset ──
  $("reset").onclick = function () {
    api("/api/reset", { method: "POST" }).then(function () {
      last = null; series = []; Object.keys(spark).forEach(function (k) { spark[k] = []; });
      toast("Counters reset");
      loadOverview(); loadGauges();
    }).catch(function () { toast("Reset failed"); });
  };

  // ── Start ──
  var saved = store("lazylayers-theme");
  setTheme(saved === "light" || saved === "dark" ? saved : window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
  sizeFlow();
  loadConfig().then(function () { loadGauges(); });
  loadOverview();
  connect();
  setInterval(loadOverview, POLL);
  setInterval(loadGauges, 4000);
  setInterval(function () { if (!doc.hidden && tab === "overview") loadConfig(); }, 15000);
  doc.addEventListener("visibilitychange", function () { if (!doc.hidden) { last = null; loadOverview(); loadGauges(); } });
})();
`;

export function renderDashboard(base: string): string {
  // The route goes into a script: keep "</script>" and friends out of it.
  const baseJson = JSON.stringify(base).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="color-scheme" content="dark light" />
<title>lazy-layers-cache · observability</title>
<link rel="icon" href="${FAVICON}" />
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="https://fonts.googleapis.com/css2?family=Archivo:wght@600;700;800&family=JetBrains+Mono:wght@400;500;600&family=Space+Grotesk:wght@400;500;600;700&display=swap" rel="stylesheet" />
<style>${STYLES}</style>
</head>
<body>
${ICONS}
${BODY}
<script>window.__OBS_BASE__ = ${baseJson};</script>
<script>${SCRIPT}</script>
</body>
</html>`;
}
