import './styles/site.css';
import { inject, track } from '@vercel/analytics';
import { PACKAGE, SINCE, FIRST, sinceLabel, firstLabel } from './lib/downloads';

// Vercel Web Analytics: page views, plus the few events listed in data-event.
inject({ framework: 'vite' });

const $ = <T extends Element = HTMLElement>(s: string, r: ParentNode = document) => r.querySelector<T>(s);
const $$ = <T extends Element = HTMLElement>(s: string, r: ParentNode = document) => [...r.querySelectorAll<T>(s)];
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

const status = (message: string) => {
  const el = $('#status');
  if (!el) return;
  el.textContent = '';
  requestAnimationFrame(() => { el.textContent = message; });
};

/* ── Theme: dark by default, light on request ────────────────────────── */

function initTheme() {
  const btn = $<HTMLButtonElement>('#themetoggle');
  if (!btn) return;
  const root = document.documentElement;
  const isLight = () => root.getAttribute('data-theme') === 'light';
  const label = () => btn.setAttribute('aria-label', `Switch to ${isLight() ? 'dark' : 'light'} theme`);
  label();
  btn.addEventListener('click', () => {
    if (isLight()) root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', 'light');
    // The docs (same origin) read "theme", so one choice carries across the whole site.
    try { const t = isLight() ? 'light' : 'dark'; localStorage.setItem('ll-theme', t); localStorage.setItem('theme', t); } catch { /* private mode */ }
    label();
  });
}

/* ── Mobile menu ─────────────────────────────────────────────────────── */

function initMenu() {
  const toggle = $<HTMLButtonElement>('#navtoggle');
  const menu = $('#navmenu');
  if (!toggle || !menu) return;
  const open = () => toggle.getAttribute('aria-expanded') === 'true';
  const set = (value: boolean, returnFocus = false) => {
    toggle.setAttribute('aria-expanded', String(value));
    menu.classList.toggle('is-open', value);
    if (!value && returnFocus) toggle.focus();
  };
  toggle.addEventListener('click', () => set(!open()));
  menu.addEventListener('click', (e) => { if ((e.target as Element).closest('a')) set(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && open()) set(false, true); });
  document.addEventListener('click', (e) => {
    const t = e.target as Node;
    if (open() && !menu.contains(t) && !toggle.contains(t)) set(false);
  });
}

/* ── Tabs (WAI-ARIA pattern, arrow keys move between tabs) ───────────── */

function initTabs() {
  $$('[data-tabs]').forEach((root) => {
    const tabs = $$<HTMLButtonElement>('[role="tab"]', root).filter((t) => t.closest('[data-tabs]') === root);
    const select = (tab: HTMLButtonElement, focus = false) => {
      tabs.forEach((t) => {
        const on = t === tab;
        t.setAttribute('aria-selected', String(on));
        t.tabIndex = on ? 0 : -1;
        const panel = document.getElementById(t.getAttribute('aria-controls') ?? '');
        if (panel) panel.hidden = !on;
      });
      if (focus) tab.focus();
      tab.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
    };
    tabs.forEach((tab, i) => {
      tab.addEventListener('click', () => select(tab));
      tab.addEventListener('keydown', (e) => {
        const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (step) { e.preventDefault(); select(tabs[(i + step + tabs.length) % tabs.length], true); }
        if (e.key === 'Home') { e.preventDefault(); select(tabs[0], true); }
        if (e.key === 'End') { e.preventDefault(); select(tabs[tabs.length - 1], true); }
      });
    });
  });
}

/* ── Read-path trace ─────────────────────────────────────────────────── */

const TRACE: Record<string, string> = {
  l1: 'L1 hit. The value is already in this process, so getOrSet returns it without a network call.',
  l2: 'L1 miss, L2 hit. The shared copy in Redis or KV is returned and kept in L1 for the next read.',
  origin: 'Miss in both. Your loader runs once for the key and the value fills L2 and L1 on the way back.',
};

function initTrace() {
  const fig = $('#readpath');
  const caption = $('#readpath-caption');
  if (!fig || !caption) return;
  const initial = caption.textContent ?? '';
  const buttons = $$<HTMLButtonElement>('[data-trace-to]', fig);
  buttons.forEach((btn) => btn.addEventListener('click', () => {
    const to = btn.dataset.traceTo ?? 'all';
    const same = fig.dataset.trace === to;
    fig.dataset.trace = same ? 'all' : to;
    buttons.forEach((b) => b.setAttribute('aria-pressed', String(!same && b === btn)));
    caption.textContent = same ? initial : TRACE[to] ?? '';
  }));
}

/* ── Many servers: with and without a bus ────────────────────────────── */

function initSync() {
  const root = $('.sync');
  if (!root) return;
  const buttons = $$<HTMLButtonElement>('[data-sync-to]', root);
  buttons.forEach((btn) => btn.addEventListener('click', () => {
    root.dataset.sync = btn.dataset.syncTo ?? 'on';
    buttons.forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
    status(btn.dataset.syncTo === 'off'
      ? 'Without a bus: the other servers keep serving the stale v1 value.'
      : 'With LazyLayers: the bus carries the write and every server applies v2.');
  }));
}

/* ── Copy ────────────────────────────────────────────────────────────── */

function initCopy() {
  $$<HTMLButtonElement>('[data-copy], [data-copy-from]').forEach((btn) => {
    const label = btn.querySelector('[data-copy-label]') ?? btn;
    const original = label.textContent;
    let reset: ReturnType<typeof setTimeout> | undefined;
    btn.addEventListener('click', async () => {
      const source = btn.dataset.copyFrom ? document.getElementById(btn.dataset.copyFrom) : null;
      const text = btn.dataset.copy ?? source?.textContent ?? '';
      clearTimeout(reset);
      try {
        await navigator.clipboard.writeText(text);
        label.textContent = 'Copied';
        btn.classList.add('is-done');
        status(source ? 'Example code copied.' : btn.classList.contains('prompt') ? 'Prompt copied.' : 'Command copied.');
        // Count a copy only once the clipboard has actually accepted it.
        if (btn.dataset.event) track(btn.dataset.event);
      } catch {
        const target = source ?? btn.parentElement?.querySelector('code');
        if (target) {
          const range = document.createRange();
          range.selectNodeContents(target);
          const sel = getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
        }
        label.textContent = 'Selected';
        status('Clipboard unavailable. The text is selected; copy it with your keyboard.');
      }
      reset = setTimeout(() => { label.textContent = original; btn.classList.remove('is-done'); }, 2000);
    });
  });
}

/* ── Reveal on scroll (content is visible without JS) ────────────────── */

function initReveal() {
  if (reduced || !('IntersectionObserver' in window)) return;
  const targets = $$('.head, .probs__bar, .rp, .sync, .fail, .setup, .start__card, .result, .feat, .closer, .upgrade > div, .bench, .table-wrap--matrix, .alt, .qa, .limits li, .policy, .split > *');
  const io = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      if (!e.isIntersecting) return;
      e.target.classList.add('is-in');
      io.unobserve(e.target);
    });
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.05 });
  targets.forEach((t, i) => {
    // Anything already on screen stays put; only what is below the fold animates in.
    if (t.getBoundingClientRect().top < innerHeight) return;
    t.setAttribute('data-reveal', '');
    (t as HTMLElement).style.transitionDelay = `${(i % 4) * 60}ms`;
    io.observe(t);
  });
  document.documentElement.classList.add('js');
}

/* ── Animated diagrams: stop under reduced motion, pause off-screen ──── */

function initArt() {
  const svgs = $$<SVGSVGElement>('svg.iso');
  if (reduced) { svgs.forEach((s) => s.pauseAnimations?.()); return; }
  if (!('IntersectionObserver' in window)) return;
  const io = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      const svg = e.target as SVGSVGElement;
      if (e.isIntersecting) svg.unpauseAnimations?.(); else svg.pauseAnimations?.();
    });
  });
  svgs.forEach((s) => io.observe(s));
}

/* ── Distributed story: the art follows the step in view ─────────────── */

function initStory() {
  const story = $('.story');
  if (!story || !('IntersectionObserver' in window)) return;
  const steps = $$('.story__step', story);
  story.classList.add('is-live');
  const activate = (i: string) => {
    story.dataset.story = i;
    steps.forEach((s) => s.classList.toggle('is-active', s.dataset.i === i));
  };
  activate('0');
  const io = new IntersectionObserver((entries) => {
    entries.forEach((e) => { if (e.isIntersecting) activate((e.target as HTMLElement).dataset.i ?? '0'); });
  }, { rootMargin: '-45% 0px -45% 0px' });
  steps.forEach((s) => io.observe(s));
}

/* ── npm, live: version, downloads since 8.0, last week; lifetime only in labels ── */

async function initNpm() {
  if (!$('[data-npm-version], [data-dl-since]')) return;
  const n = (x: number) => x.toLocaleString('en-US');
  const today = new Date().toISOString().slice(0, 10);
  const get = async <T,>(url: string): Promise<T> => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`npm: HTTP ${res.status}`);
    return res.json() as Promise<T>;
  };
  const count = (range: string) => get<{ downloads?: unknown }>(`https://api.npmjs.org/downloads/point/${range}/${PACKAGE}`)
    .then((b) => { if (typeof b.downloads !== 'number') throw new Error('npm: no count'); return b.downloads; });

  const [latest, since, lifetime, week] = await Promise.allSettled([
    get<{ version?: unknown }>(`https://registry.npmjs.org/${PACKAGE}/latest`),
    count(`${SINCE}:${today}`), count(`${FIRST}:${today}`), count('last-week'),
  ]);
  let live = false;
  let version = $('[data-npm-version]')?.textContent?.replace(/^v/, '') ?? '';

  if (latest.status === 'fulfilled' && typeof latest.value.version === 'string') {
    version = latest.value.version;
    $$('[data-npm-version]').forEach((el) => { el.textContent = `v${version}`; });
    $$('a.nav__version').forEach((el) => el.setAttribute('aria-label', `Release notes for version ${version}`));
    live = true;
  }
  if (since.status === 'fulfilled') {
    // npm lags a day or two; never replace the build-time number with a smaller one.
    const built = Number(($('[data-dl-since]')?.textContent ?? '').replace(/\D/g, '')) || 0;
    if (since.value >= built) $$('[data-dl-since]').forEach((el) => { el.textContent = n(since.value); });
    live = true;
  }
  if (week.status === 'fulfilled') $$('[data-dl-week]').forEach((el) => { el.textContent = n(week.value); });
  if (since.status === 'fulfilled' && lifetime.status === 'fulfilled') {
    const s = $('[data-dl-since]')?.textContent ?? n(since.value), l = n(lifetime.value);
    const w = week.status === 'fulfilled' ? `, ${n(week.value)} in the last week` : '';
    $$('[data-dl]').forEach((el) => {
      el.setAttribute('title', `${l} downloads since the first release, ${firstLabel}`);
      const prefix = el.matches('[data-npm]') ? `lazy-layers-cache on npm, version ${version}. ` : '';
      el.setAttribute('aria-label', `${prefix}${s} downloads since version 8.0.0 on ${sinceLabel}${w}. ${l} since the first release on ${firstLabel}.`);
    });
  }
  if (live) $$('[data-npm]').forEach((el) => el.classList.add('is-live'));
}

/* ── Problems: a sideways carousel; the chips follow the card in view ── */

function initCarousel() {
  $$('[data-carousel]').forEach((root) => {
    const track = $('.probs__track', root);
    if (!track) return;
    const panels = $$('.probs__panel', track);
    const chips = $$<HTMLButtonElement>('[data-go]', root);
    let current = 0;
    const go = (i: number) => {
      const p = panels[(i + panels.length) % panels.length];
      track.scrollTo({ left: p.offsetLeft - panels[0].offsetLeft, behavior: reduced ? 'auto' : 'smooth' });
    };
    const mark = (i: number) => {
      current = i;
      chips.forEach((c, k) => {
        if (k !== i) { c.removeAttribute('aria-current'); return; }
        c.setAttribute('aria-current', 'true');
        // Only on narrow screens does the chip row scroll; keep the current chip fully in view.
        const bar = c.parentElement;
        if (!bar || bar.scrollWidth <= bar.clientWidth) return;
        const pad = parseFloat(getComputedStyle(bar).paddingLeft) || 0;
        if (c.offsetLeft - bar.scrollLeft < pad || c.offsetLeft + c.offsetWidth - bar.scrollLeft > bar.clientWidth - pad) {
          bar.scrollTo({ left: c.offsetLeft - pad, behavior: reduced ? 'auto' : 'smooth' });
        }
      });
      panels.forEach((p, k) => p.classList.toggle('is-current', k === i));
    };
    chips.forEach((c) => c.addEventListener('click', () => go(Number(c.dataset.go))));
    // Click the dimmed card that peeks in to bring it forward.
    panels.forEach((p, k) => p.addEventListener('click', (e) => {
      if (k === current || moved) return;
      e.preventDefault();
      go(k);
    }, true));
    // Drag sideways with a mouse; touch and trackpads already scroll natively.
    let startX = 0;
    let startLeft = 0;
    let moved = false;
    let down = false;
    track.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      down = true;
      moved = false;
      startX = e.clientX;
      startLeft = track.scrollLeft;
    });
    track.addEventListener('pointermove', (e) => {
      if (!down) return;
      const dx = e.clientX - startX;
      if (!moved && Math.abs(dx) < 6) return;
      if (!moved) { moved = true; track.classList.add('is-dragging'); track.setPointerCapture(e.pointerId); }
      track.scrollLeft = startLeft - dx;
    });
    const end = () => {
      if (!down) return;
      down = false;
      if (!moved) return;
      track.classList.remove('is-dragging');
      const w = panels[1] ? panels[1].offsetLeft - panels[0].offsetLeft : track.clientWidth;
      go(Math.max(0, Math.min(panels.length - 1, Math.round(track.scrollLeft / w))));
      setTimeout(() => { moved = false; }, 0);
    };
    track.addEventListener('pointerup', end);
    track.addEventListener('pointercancel', end);
    if (!('IntersectionObserver' in window)) return;
    const io = new IntersectionObserver((entries) => {
      entries.forEach((e) => { if (e.isIntersecting) mark(Number((e.target as HTMLElement).dataset.i)); });
    }, { root: track, threshold: 0.6 });
    panels.forEach((p) => io.observe(p));
  });
}

/* ── Benchmarks on the home page: 8.0 results, or the libraries chart ── */

function initBenchSwitch() {
  const btn = $<HTMLButtonElement>('[data-benchsw-toggle]');
  const results = $('#bench-home-results');
  const charts = $('#bench-home-charts');
  const sub = $('[data-benchsw-sub]');
  if (!btn || !results || !charts) return;
  const idle = sub?.textContent ?? '';
  btn.addEventListener('click', () => {
    const on = btn.getAttribute('aria-pressed') !== 'true';
    btn.setAttribute('aria-pressed', String(on));
    results.hidden = on;
    charts.hidden = !on;
    if (sub) sub.textContent = on ? 'Back to what changed in 8.0' : idle;
    status(on ? 'Showing the runtimes, stores, buses and tools LazyLayers works with.' : 'Showing what changed in 8.0.');
    if (on) track('bench_stack_open');
  });
}

/* ── Link events ─────────────────────────────────────────────────────── */

function initEvents() {
  document.addEventListener('click', (e) => {
    const link = (e.target as Element).closest<HTMLAnchorElement>('a[data-event]');
    if (link?.dataset.event) track(link.dataset.event);
  });
}

for (const [name, fn] of Object.entries({ initTheme, initMenu, initTabs, initTrace, initSync, initCopy, initStory, initReveal, initArt, initEvents, initNpm, initCarousel, initBenchSwitch })) {
  try { fn(); } catch (err) { console.error(`[lazylayers] ${name} failed`, err); }
}
