/**
 * Isometric drawing kit. Runs at build time only; everything it returns is
 * static SVG markup inlined into index.html.
 *
 * Projection (true isometric, 30° axes), screen y grows downward:
 *   sx = (x - y) · cos30
 *   sy = (x + y) · sin30 - z
 * +x runs right-down, +y runs left-down, +z runs up. Points with the same
 * x + y sit on one screen row, so (t, -t) walks horizontally.
 *
 * Colour is applied by ROLE, never inline: a group carries `t-<tone>`, and
 * CSS gives every tone a top, left and right face colour per theme band.
 */

const C = Math.cos(Math.PI / 6);

export type Pt = [number, number];
export type Tone = 'lime' | 'violet' | 'cyan' | 'coral' | 'amber' | 'rose' | 'base' | 'deep' | 'glass';

export type P3 = [number, number, number];

/* ── Scene bounds ──────────────────────────────────────────────────────
 * While a scene is being drawn, every projected point and every label
 * grows its box, so the viewBox is fitted to the art instead of guessed.
 */
interface Bounds { x0: number; y0: number; x1: number; y1: number }
let bb: Bounds | null = null;
export function growRect(x0: number, y0: number, x1: number, y1: number): void {
  if (!bb) return;
  bb.x0 = Math.min(bb.x0, x0); bb.y0 = Math.min(bb.y0, y0);
  bb.x1 = Math.max(bb.x1, x1); bb.y1 = Math.max(bb.y1, y1);
}
/** Run without growing the scene box (for markup drawn at a local origin). */
function quiet<T>(fn: () => T): T {
  const saved = bb; bb = null;
  try { return fn(); } finally { bb = saved; }
}

export const P = (x: number, y: number, z = 0): Pt => {
  const p: Pt = [(x - y) * C, (x + y) * 0.5 - z];
  growRect(p[0], p[1], p[0], p[1]);
  return p;
};
const f = (n: number) => (Math.round(n * 10) / 10).toString();
export const pts = (ps: Pt[]) => ps.map(([x, y]) => `${f(x)},${f(y)}`).join(' ');
export const path = (ps: Pt[], close = false) =>
  ps.map(([x, y], i) => `${i ? 'L' : 'M'}${f(x)} ${f(y)}`).join(' ') + (close ? 'Z' : '');

export const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/* ── Solids ─────────────────────────────────────────────────────────── */

export interface BoxOpts {
  /** Corner radius-like bevel: a lighter line along the two back top edges. */
  shine?: boolean;
  cls?: string;
  /** Extra markup drawn on the top face after it is painted. */
  top?: string;
}

/** An extruded box centred on (x, y), standing on z. */
export function box(x: number, y: number, z: number, w: number, d: number, h: number, tone: Tone, o: BoxOpts = {}): string {
  const x0 = x - w / 2, x1 = x + w / 2, y0 = y - d / 2, y1 = y + d / 2, zt = z + h;
  const top = [P(x0, y0, zt), P(x1, y0, zt), P(x1, y1, zt), P(x0, y1, zt)];
  const left = [P(x1, y1, zt), P(x0, y1, zt), P(x0, y1, z), P(x1, y1, z)];
  const right = [P(x1, y0, zt), P(x1, y1, zt), P(x1, y1, z), P(x1, y0, z)];
  const shine = o.shine !== false && h > 0
    ? `<path class="f-shine" d="${path([P(x0, y1, zt), P(x0, y0, zt), P(x1, y0, zt)])}"/>` : '';
  return `<g class="t-${tone}${o.cls ? ` ${o.cls}` : ''}">
    ${h > 0 ? `<polygon class="f-l" points="${pts(left)}"/><polygon class="f-r" points="${pts(right)}"/>` : ''}
    <polygon class="f-t" points="${pts(top)}"/>${shine}${o.top ?? ''}</g>`;
}

/** A soft footprint under an object, so it sits on its surface. */
export function shadow(x: number, y: number, z: number, w: number, d: number, spread = 10): string {
  const x0 = x - w / 2 - spread, x1 = x + w / 2 + spread, y0 = y - d / 2 - spread, y1 = y + d / 2 + spread;
  return `<polygon class="f-shadow" points="${pts([P(x0, y0, z), P(x1, y0, z), P(x1, y1, z), P(x0, y1, z)])}"/>`;
}

/** Vertical cylinder: a database, a queue, a drum of stored values. */
export function cylinder(x: number, y: number, z: number, r: number, h: number, tone: Tone, bands = 2, o: { cls?: string; top?: string } = {}): string {
  const [cx, cy] = P(x, y, z + h);
  const rx = r * Math.SQRT2 * C, ry = r * Math.SQRT2 * 0.5;
  const L = cx - rx, R = cx + rx;
  const half = (side: 'l' | 'r') => {
    const a = side === 'l' ? L : R;
    const sweepTop = side === 'l' ? 0 : 1;
    return `<path class="f-${side}" d="M${f(a)} ${f(cy)}V${f(cy + h)}A${f(rx)} ${f(ry)} 0 0 ${sweepTop} ${f(cx)} ${f(cy + h + ry)}V${f(cy + ry)}A${f(rx)} ${f(ry)} 0 0 ${1 - sweepTop} ${f(a)} ${f(cy)}Z"/>`;
  };
  const rings = Array.from({ length: bands }, (_, i) => {
    const yy = cy + (h * (i + 1)) / (bands + 1);
    return `<path class="f-band" d="M${f(L)} ${f(yy)}A${f(rx)} ${f(ry)} 0 0 0 ${f(R)} ${f(yy)}"/>`;
  }).join('');
  return `<g class="t-${tone}${o.cls ? ` ${o.cls}` : ''}">${half('l')}${half('r')}${rings}
    <ellipse class="f-t" cx="${f(cx)}" cy="${f(cy)}" rx="${f(rx)}" ry="${f(ry)}"/>
    <path class="f-shine" d="M${f(L + rx * 0.18)} ${f(cy - ry * 0.55)}A${f(rx)} ${f(ry)} 0 0 1 ${f(cx + rx * 0.35)} ${f(cy - ry * 0.94)}"/>${o.top ?? ''}</g>`;
}

/**
 * A tube through iso space. Points are [x, y, z]. Painted as nested strokes
 * (shell, body, highlight) so it reads as round.
 */
export function pipe(points: Array<[number, number, number]>, r: number, tone: Tone, o: { flow?: boolean; cls?: string; reverse?: boolean } = {}): string {
  const d = path(points.map(([x, y, z]) => P(x, y, z)));
  return `<g class="t-${tone} pipe${o.cls ? ` ${o.cls}` : ''}">
    <path class="pipe__shell" d="${d}" stroke-width="${f(r * 2 + 2.5)}"/>
    <path class="pipe__body" d="${d}" stroke-width="${f(r * 2)}"/>
    <path class="pipe__shine" d="${d}" stroke-width="${f(Math.max(1.2, r * 0.55))}" transform="translate(0 ${f(-r * 0.42)})"/>
    ${o.flow ? `<path class="pipe__flow${o.reverse ? ' is-rev' : ''}" d="${d}" stroke-width="${f(Math.max(1.4, r * 0.5))}"/>` : ''}
  </g>`;
}

/** A thin wire on the floor or through the air, optionally with travelling dashes. */
export function wire(points: Array<[number, number, number]>, tone: Tone, o: { flow?: boolean; dashed?: boolean; reverse?: boolean; cls?: string } = {}): string {
  const d = path(points.map(([x, y, z]) => P(x, y, z)));
  return `<g class="t-${tone} wire${o.cls ? ` ${o.cls}` : ''}">
    <path class="wire__line${o.dashed ? ' is-dashed' : ''}" d="${d}"/>
    ${o.flow ? `<path class="wire__flow${o.reverse ? ' is-rev' : ''}" d="${d}"/>` : ''}</g>`;
}

/* ── Timeline ──────────────────────────────────────────────────────────
 * Every moving part of a scene shares one loop of T seconds and is placed
 * on it by fractions [s, e]. That keeps a scene to one story told in order
 * (a read, a load, an invalidation) instead of unrelated loops.
 */
let T = 8;
const kt = (...k: number[]) => k.map((v, i) => (i === 0 ? 0 : i === k.length - 1 ? 1 : +Math.min(0.999, Math.max(0.001, v)).toFixed(4))).join(';');

/** A cube that travels a path once per loop, between fractions s and e. */
export function move(points: P3[], tone: Tone, s: number, e: number, size = 8): string {
  const d = path(points.map(([x, y, z]) => P(x, y, z)));
  const r = Math.min(0.02, (e - s) / 4);
  const cube = quiet(() => box(0, 0, -size / 2, size, size, size, tone, { shine: false }));
  return `<g class="pkt t-${tone}" opacity="0">${cube}
    <animateMotion dur="${T}s" repeatCount="indefinite" path="${d}" keyPoints="0;0;1;1" keyTimes="${kt(0, s, e, 1)}" calcMode="linear"/>
    <animate attributeName="opacity" dur="${T}s" repeatCount="indefinite" values="0;0;1;1;0;0" keyTimes="${kt(0, s, s + r, e - r, e, 1)}"/></g>`;
}

/** Show markup only between fractions s and e of the loop. */
export function cue(markup: string, s: number, e: number, cls = 'cue'): string {
  const r = Math.min(0.03, (e - s) / 3);
  return `<g class="${cls}" opacity="0">${markup}<animate attributeName="opacity" dur="${T}s" repeatCount="indefinite" values="0;0;1;1;0;0" keyTimes="${kt(0, s, s + r, e - r, e, 1)}"/></g>`;
}

/** A glowing top face that lights up when something arrives. */
export function glow(x: number, y: number, z: number, w: number, d: number, tone: Tone, at: number, len = 0.1): string {
  const x0 = x - w / 2, x1 = x + w / 2, y0 = y - d / 2, y1 = y + d / 2;
  return cue(`<polygon class="glow t-${tone}" points="${pts([P(x0, y0, z), P(x1, y0, z), P(x1, y1, z), P(x0, y1, z)])}"/>`, at, at + len, 'cue cue--glow');
}

/** A connector ring lying on the plane at (x, y, z). */
export function port(x: number, y: number, z: number, tone: Tone, r = 4): string {
  const [cx, cy] = P(x, y, z);
  return `<ellipse class="port t-${tone}" cx="${f(cx)}" cy="${f(cy)}" rx="${f(r * Math.SQRT2 * C)}" ry="${f(r * Math.SQRT2 * 0.5)}"/>`;
}

/** Right-angle route between two floor points, along the iso axes. */
export function orth(a: [number, number], b: [number, number], z: number, first: 'x' | 'y' = 'x'): P3[] {
  const mid: P3 = first === 'x' ? [b[0], a[1], z] : [a[0], b[1], z];
  return [[a[0], a[1], z], mid, [b[0], b[1], z]];
}

/* ── Composite objects ──────────────────────────────────────────────── */

/** A grid of value slots painted onto a top face: L1 holding entries. */
export function slots(x: number, y: number, z: number, w: number, n: number, lit: number[], litTone: Tone = 'lime'): string {
  const inset = w * 0.14, cell = (w - inset * 2) / n, s = cell * 0.74;
  let out = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    const ax = x - w / 2 + inset + c * cell + (cell - s) / 2;
    const ay = y - w / 2 + inset + r * cell + (cell - s) / 2;
    const on = lit.includes(r * n + c);
    out += on
      ? box(ax + s / 2, ay + s / 2, z, s, s, 2.2, litTone, { shine: false })
      : `<polygon class="slot" points="${pts([P(ax, ay, z), P(ax + s, ay, z), P(ax + s, ay + s, z), P(ax, ay + s, z)])}"/>`;
  }
  return out;
}

/** The L1 memory chip that sits on top of an app instance. */
export function chip(x: number, y: number, z: number, w: number, tone: Tone = 'lime', lit = [0, 1, 3, 4, 5, 7, 8], slotTone: Tone = 'deep'): string {
  return box(x, y, z, w, w, w * 0.16, tone) + slots(x, y, z + w * 0.16, w, 3, lit, slotTone);
}

/** LED strip on the screen-left face of a blade. */
function leds(x: number, y: number, z: number, w: number, d: number, h: number, tone: Tone): string {
  const yy = y + d / 2;
  const a = P(x + w / 2 - 6, yy, z + h / 2), b = P(x + w / 2 - 12, yy, z + h / 2);
  const c = P(x - w / 2 + 6, yy, z + h / 2), e = P(x - w / 2 + 22, yy, z + h / 2);
  return `<g class="t-${tone}"><path class="led" d="M${f(a[0])} ${f(a[1])}L${f(b[0])} ${f(b[1])}"/></g>
    <path class="vent" d="M${f(c[0])} ${f(c[1])}L${f(e[0])} ${f(e[1])}"/>`;
}

/** An app instance: three server blades, an accent LED each, optional L1 chip on top. */
export function server(x: number, y: number, z: number, o: { accent?: Tone; chipTone?: Tone | null; lit?: number[]; size?: number; slotTone?: Tone } = {}): string {
  const s = o.size ?? 1, w = 46 * s, d = 40 * s, h = 11 * s, gap = 2.2 * s;
  let out = shadow(x, y, z, w, d, 6 * s);
  for (let i = 0; i < 3; i++) {
    const zz = z + i * (h + gap);
    out += box(x, y, zz, w, d, h, 'base') + leds(x, y, zz, w, d, h, o.accent ?? 'lime');
  }
  if (o.chipTone !== null) out += chip(x, y, z + 3 * (h + gap), 30 * s, o.chipTone ?? 'lime', o.lit, o.slotTone);
  return out;
}

/** A database / store drum. */
export function store(x: number, y: number, z: number, tone: Tone, s = 1, top = ''): string {
  return shadow(x, y, z, 40 * s, 40 * s, 4 * s) + cylinder(x, y, z, 20 * s, 34 * s, tone, 2, { top });
}

/** A floor plate with a fine grid scored into its top. */
export function platform(x: number, y: number, z: number, w: number, d: number, h: number, tone: Tone, grid = 0): string {
  let lines = '';
  if (grid) {
    const zt = z + h;
    for (let gx = x - w / 2 + grid; gx < x + w / 2 - 1; gx += grid) lines += `M${pts([P(gx, y - d / 2, zt)])}L${pts([P(gx, y + d / 2, zt)])}`;
    for (let gy = y - d / 2 + grid; gy < y + d / 2 - 1; gy += grid) lines += `M${pts([P(x - w / 2, gy, zt)])}L${pts([P(x + w / 2, gy, zt)])}`;
  }
  return box(x, y, z, w, d, h, tone, { top: grid ? `<path class="grid" d="${lines.replace(/,/g, ' ')}"/>` : '' });
}

/**
 * The floor slab under a scene. It is decoration only: every scene is
 * composed to stand without it (contact shadows ground each object), so
 * turning it off is one switch. It is also wrapped in `.floor` for CSS.
 */
export const FLOOR = false;
export function floor(w: number, d: number, grid = 40, x = 0, y = 0): string {
  return FLOOR ? `<g class="floor">${platform(x, y, -12, w, d, 12, 'deep', grid)}</g>` : '';
}

/**
 * Lay flat markup (drawn in a 24×24 box) onto the top plane at (x, y, z),
 * `size` iso units across. Used for logos and glyphs painted on a surface.
 */
export function decal(x: number, y: number, z: number, size: number, inner: string): string {
  const [ox, oy] = P(x - size / 2, y - size / 2, z);
  const k = size / 24;
  return `<g transform="matrix(${f(C * k)} ${f(0.5 * k)} ${f(-C * k)} ${f(0.5 * k)} ${f(ox)} ${f(oy)})">${inner}</g>`;
}

/** Flat markup stood upright facing the viewer on the screen-left face plane (y = const). */
export function sign(x: number, y: number, z: number, size: number, inner: string): string {
  const [ox, oy] = P(x - size / 2, y, z + size);
  const k = size / 24;
  return `<g transform="matrix(${f(C * k)} ${f(0.5 * k)} 0 ${f(k)} ${f(ox)} ${f(oy)})">${inner}</g>`;
}

/** Status badges, drawn flat so they read instantly. */
export const ok = (x: number, y: number, z: number, r = 9) => {
  const [cx, cy] = P(x, y, z);
  return `<g class="badge badge--ok" transform="translate(${f(cx)} ${f(cy)})"><circle r="${r}"/><path d="M${f(-r * 0.42)} 0l${f(r * 0.3)} ${f(r * 0.32)}l${f(r * 0.55)} ${f(-r * 0.62)}"/></g>`;
};
export const no = (x: number, y: number, z: number, r = 9) => {
  const [cx, cy] = P(x, y, z);
  const k = r * 0.36;
  return `<g class="badge badge--no" transform="translate(${f(cx)} ${f(cy)})"><circle r="${r}"/><path d="M${f(-k)} ${f(-k)}l${f(2 * k)} ${f(2 * k)}M${f(k)} ${f(-k)}l${f(-2 * k)} ${f(2 * k)}"/></g>`;
};

/** A label anchored at an iso point, nudged in screen space. */
export function tag(x: number, y: number, z: number, text: string, o: { dx?: number; dy?: number; anchor?: 'start' | 'middle' | 'end'; cls?: string; sub?: string } = {}): string {
  const [sx, sy] = quiet(() => P(x, y, z));
  const tx = sx + (o.dx ?? 0), ty = sy + (o.dy ?? 0);
  const cls = o.cls ?? '';
  const big = cls.includes('lbl--big'), code = cls.includes('lbl--code');
  const w = Math.max(text.length * (big ? 12.5 : code ? 7.9 : 7.4), (o.sub?.length ?? 0) * 6.6);
  const a = o.anchor ?? 'middle';
  const lx = a === 'start' ? tx : a === 'end' ? tx - w : tx - w / 2;
  growRect(lx, ty - (big ? 22 : 10), lx + w, ty + (o.sub ? (big ? 23 : 19) : 3));
  return `<g class="lbl${o.cls ? ` ${o.cls}` : ''}" transform="translate(${f(tx)} ${f(ty)})" text-anchor="${o.anchor ?? 'middle'}">
    <text class="lbl__t">${esc(text)}</text>${o.sub ? `<text class="lbl__s" y="15">${esc(o.sub)}</text>` : ''}</g>`;
}

/** A pill-shaped callout with a leader line down to its point. */
export function callout(x: number, y: number, z: number, text: string, o: { dx?: number; dy?: number; tone?: Tone } = {}): string {
  const [sx, sy] = P(x, y, z);
  const dx = o.dx ?? 0, dy = o.dy ?? -34;
  const w = text.length * 6.9 + 20;
  growRect(sx + dx - w / 2, sy + dy - 11, sx + dx + w / 2, sy + dy + 11);
  return `<g class="callout t-${o.tone ?? 'lime'}">
    <path class="callout__lead" d="M${f(sx)} ${f(sy)}L${f(sx + dx)} ${f(sy + dy + 11)}"/>
    <rect class="callout__bg" x="${f(sx + dx - w / 2)}" y="${f(sy + dy - 11)}" width="${f(w)}" height="22" rx="11"/>
    <text class="callout__t" x="${f(sx + dx)}" y="${f(sy + dy + 4)}" text-anchor="middle">${esc(text)}</text></g>`;
}

export interface Fit {
  /** Width / height of the viewBox; the art is centred inside it. */
  aspect?: number;
  /** Breathing room around the art, in scene units. */
  pad?: number;
  /** Seconds in one loop of the scene's timeline. */
  loop?: number;
  /** Minimum viewBox width, so a set of cards can share one scale. */
  minW?: number;
}

/** Draw a scene, measuring it, and return its art and a fitted viewBox. */
export function measure(draw: () => string, o: Fit = {}): { art: string; vb: Bounds } {
  T = o.loop ?? 8;
  bb = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  let art: string;
  try { art = draw(); } finally { /* keep bb for reading below */ }
  const b = bb; bb = null;
  const pad = o.pad ?? 16;
  let x0 = b.x0 - pad, y0 = b.y0 - pad, w = b.x1 - b.x0 + pad * 2, h = b.y1 - b.y0 + pad * 2;
  if (o.minW && w < o.minW) { x0 -= (o.minW - w) / 2; w = o.minW; }
  if (o.aspect) {
    if (w / h < o.aspect) { const nw = h * o.aspect; x0 -= (nw - w) / 2; w = nw; }
    else { const nh = w / o.aspect; y0 -= (nh - h) / 2; h = nh; }
  }
  return { art, vb: { x0, y0, x1: x0 + w, y1: y0 + h } };
}

/** Wrap a scene in an accessible SVG, fitted to its own art. */
export function scene(id: string, title: string, desc: string, draw: () => string, cls = '', o: Fit = {}): string {
  const { art, vb } = measure(draw, o);
  const viewBox = [vb.x0, vb.y0, vb.x1 - vb.x0, vb.y1 - vb.y0].map((n) => f(n)).join(' ');
  // aria-label rather than <title>: same accessible name, no browser tooltip on hover.
  return `<svg class="iso${cls ? ` ${cls}` : ''}" viewBox="${viewBox}" role="img" aria-label="${esc(title)}" aria-describedby="${id}-d" xmlns="http://www.w3.org/2000/svg">
    <desc id="${id}-d">${esc(desc)}</desc>${art}</svg>`;
}

/** The widest of several scenes at one aspect, so a row of cards shares a scale. */
export function sharedWidth(draws: Array<() => string>, o: Fit = {}): number {
  return Math.max(...draws.map((d) => { const { vb } = measure(d, { ...o, minW: 0 }); return vb.x1 - vb.x0; }));
}
