/**
 * Every isometric illustration on the site, built at build time from iso.ts.
 *
 * Rules every scene follows:
 * - Objects stand on their own contact shadows. The floor slab is optional
 *   (FLOOR in iso.ts) and nothing depends on it.
 * - Routes run along the iso axes only, with rings at their joints.
 * - The event bus is a rail above the instances; invalidations drop into
 *   each L1 chip from it. Data paths stay on the floor.
 * - All motion in a scene shares one loop and tells one story in order.
 * - viewBoxes are measured from the art, so nothing is cropped and every
 *   scene sits centred in its frame.
 */

import {
  box, callout, chip, cue, cylinder, decal, floor, glow, move, no, ok, pipe, port, scene, server, shadow,
  sharedWidth, sign, store, tag, wire, P, growRect, type Fit, type P3, type Tone,
} from './iso';
import { glyphPaths, type GlyphName } from './glyphs';
import { mark, type IconName } from './icons';

/** Height of a server: three blades plus the L1 chip, at size 1. */
const SERVER_TOP = 3 * (11 + 2.2) + 30 * 0.16;
const srv = (s: number) => ({ Z: SERVER_TOP * s, W: 23 * s, D: 20 * s, chipW: 30 * s });

/** A glyph painted flat on a top face. */
const glyphOn = (x: number, y: number, z: number, size: number, g: GlyphName, cls = 'decal') =>
  `<g class="${cls}">${decal(x, y, z, size, glyphPaths(g))}</g>`;

/** A product mark painted flat on a top face. */
const markOn = (x: number, y: number, z: number, size: number, m: IconName, cls = 'decal decal--mark') =>
  `<g class="${cls}">${decal(x, y, z, size, mark(m))}</g>`;

/** Reverse a route. */
const back = (r: P3[]): P3[] => [...r].reverse();

/**
 * The event bus: one shared line above a row of instances at depth y, with a
 * drop into each chip. It ends just past the outer instances, so every part of
 * it carries something. Returns markup and the geometry needed to animate it.
 */
function busRail(xs: number[], y: number, s: number, lift = 50) {
  const { Z } = srv(s);
  const ZB = Z + lift;
  const x0 = xs[0] - 30 * s, x1 = xs[xs.length - 1] + 30 * s;
  let a = xs.map((x) => pipe([[x, y, ZB], [x, y, Z + 1]], 2.6, 'cyan')).join('');
  a += pipe([[x0, y, ZB], [x1, y, ZB]], 5, 'cyan');
  a += xs.map((x) => port(x, y, Z + 0.5, 'cyan', 5)).join('');
  /** A packet from instance i out along the rail and down into instance j. */
  const hop = (i: number, j: number): P3[] => [[xs[i], y, Z + 2], [xs[i], y, ZB], [xs[j], y, ZB], [xs[j], y, Z + 2]];
  return { a, ZB, Z, hop, x0, x1 };
}

/* ── Hero: one cluster, one story ────────────────────────────────────── */

export function heroCluster(): string {
  return scene('hero-art', 'One cache, three app instances',
    'Three app instances each keep a lime L1 memory chip. On the floor, lime paths join them to a shared violet L2, and the L2 to an orange origin database. Above them a teal event bus drops into every chip. In a loop, one value travels the whole way: the middle instance misses its L1 and asks L2, L2 asks the origin, the value is loaded once and comes back to that same instance, which then publishes it on the event bus into the other two, so their next reads are L1 hits.',
    () => {
      const S = 1.15, { Z, D, chipW } = srv(S);
      const xs = [-130, -10, 110], Y = -50, RAIL = 24;
      const L2: [number, number] = [-10, 108], OR: [number, number] = [150, 108];
      let a = floor(560, 440, 40, 0, 30);

      // Data plane on the floor: taps into a rail, the rail into L2, L2 to the origin.
      a += xs.map((x) => wire([[x, Y + D, 0.5], [x, RAIL, 0.5]], 'lime')).join('');
      a += wire([[xs[0], RAIL, 0.5], [xs[2], RAIL, 0.5]], 'lime');
      a += wire([[L2[0], RAIL, 0.5], [L2[0], L2[1] - 55, 0.5]], 'lime');
      a += wire([[L2[0] + 55, L2[1], 0.5], [OR[0] - 28, OR[1], 0.5]], 'coral', { dashed: true });
      a += [...xs, L2[0]].map((x) => port(x, RAIL, 0.5, 'lime', 3.5)).join('');

      a += xs.map((x, i) => server(x, Y, 0, { size: S, accent: i === 1 ? 'lime' : 'cyan', lit: [[0, 1, 4, 5, 8], [0, 1, 3, 4, 5, 7, 8], [1, 2, 4, 6, 7]][i] })).join('');
      const bus = busRail(xs, Y, S, 54);
      a += bus.a;

      // Shared L2: a slab of storage shards.
      a += shadow(L2[0], L2[1], 0, 110, 110, 6) + box(L2[0], L2[1], 0, 110, 110, 12, 'violet');
      for (const [dx, dy] of [[-26, -26], [26, -26], [-26, 26], [26, 26]] as const) a += cylinder(L2[0] + dx, L2[1] + dy, 12, 16, 24, 'violet', 1);
      a += store(OR[0], OR[1], 0, 'coral', 1.4);

      // The story, one value from start to end. The middle instance misses,
      // reads through L2 to the origin, gets the value back, and only then
      // publishes it on the bus, so its peers have it without asking anyone.
      const M = 1, toL2: P3[] = [[xs[M], Y + D + 4, 4], [xs[M], RAIL, 4], [L2[0], L2[1] - 55, 4]];
      const toOrigin: P3[] = [[L2[0] + 55, L2[1], 6], [OR[0] - 28, OR[1], 6]];
      a += glow(xs[M], Y, Z, chipW, chipW, 'rose', 0.01, 0.07);
      a += move(toL2, 'lime', 0.06, 0.18, 9);
      a += move(toOrigin, 'violet', 0.2, 0.28, 8);
      a += move(back(toOrigin), 'coral', 0.31, 0.41, 9) + glow(L2[0], L2[1], 12, 110, 110, 'violet', 0.41, 0.08);
      a += move(back(toL2), 'coral', 0.44, 0.56, 9) + glow(xs[M], Y, Z, chipW, chipW, 'lime', 0.56, 0.08);
      a += move(bus.hop(M, 0), 'cyan', 0.6, 0.78, 9) + move(bus.hop(M, 2), 'cyan', 0.6, 0.78, 9);
      a += glow(xs[0], Y, Z, chipW, chipW, 'cyan', 0.78, 0.1) + glow(xs[2], Y, Z, chipW, chipW, 'cyan', 0.78, 0.1);

      a += cue(tag(xs[M], Y, bus.ZB, 'L1 MISS · ask L2', { anchor: 'start', dx: 16, dy: -16, cls: 'lbl--bad' }), 0.02, 0.18);
      a += cue(tag(OR[0], OR[1], 22, 'LOADED ONCE', { anchor: 'start', dx: 46, dy: 38, cls: 'lbl--warn' }), 0.31, 0.56);
      a += cue(tag(xs[M], Y, bus.ZB, 'set user:42', { anchor: 'start', dx: 16, dy: -16, cls: 'lbl--cyan' }), 0.58, 0.8);
      a += cue(tag(xs[0], Y + D, 0, 'L1 HIT', { dy: 22, cls: 'lbl--good' }) + tag(xs[2], Y + D, 0, 'L1 HIT', { dy: 22, cls: 'lbl--good' }), 0.8, 0.97);

      a += callout(xs[0], Y, Z + 2, 'L1 · in-process memory', { dx: -126, dy: -6 });
      a += tag(bus.x0, Y, bus.ZB, 'EVENT BUS', { anchor: 'start', dx: -6, dy: -34, sub: 'Redis · NATS · RabbitMQ · MongoDB' });
      a += tag(L2[0] + 55, L2[1] + 55, 0, 'SHARED L2', { dy: 30, sub: 'Redis · Cloudflare KV' });
      a += tag(OR[0], OR[1], 22, 'ORIGIN', { anchor: 'start', dx: 46, sub: 'your database or API' });
      return a;
    }, 'iso--hero', { aspect: 1.22, loop: 9 });
}

/* ── The read path, interactive ──────────────────────────────────────── */

export function readPath(): string {
  return scene('readpath-art', 'The getOrSet read path',
    'Three stacked layers: a lime L1 memory chip on top, a violet shared L2 below it, and the orange origin at the bottom. A read checks L1, then L2 on a miss, then calls the loader, and the value is returned up the right side.',
    () => {
      const W = 170, zL1 = 228, zL2 = 114;
      const corner = (z: number, side: 'l' | 'r') => side === 'l' ? P(-W / 2, W / 2, z) : P(W / 2, -W / 2, z);
      const fmt = (p: [number, number]) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`;

      let a = `<g data-layer="origin">${shadow(0, 0, 0, W, W, 8)}${box(0, 0, 0, W, W, 12, 'coral')}`;
      for (const [dx, dy] of [[-36, -36], [36, -36], [-36, 36], [36, 36]] as const) a += cylinder(dx, dy, 12, 20, 30, 'coral', 1);
      a += '</g>';
      a += `<g data-layer="l2">${box(0, 0, zL2, W, W, 12, 'violet')}`;
      for (const [dx, dy] of [[-40, -40], [40, -40], [-40, 40], [40, 40]] as const) a += cylinder(dx, dy, zL2 + 12, 16, 16, 'violet', 1);
      a += '</g>';
      a += `<g data-layer="l1">${chip(0, 0, zL1, W, 'lime', [0, 2, 3, 4, 6, 8], 'deep')}</g>`;

      const l1 = corner(zL1, 'l'), l2 = corner(zL2 + 12, 'l'), l2b = corner(zL2, 'l'), o = corner(12, 'l');
      const r1 = corner(zL1 + 6, 'r'), r2 = corner(zL2 + 6, 'r'), ro = corner(6, 'r');
      const off = -26, roff = 26;
      growRect(l1[0] + off - 60, l1[1], r1[0] + roff + 10, o[1]);
      a += `<g class="rp-path">
        <path class="rp-seg" data-seg="l1" d="M${fmt([l1[0] + off, l1[1]])}L${fmt([l2[0] + off, l2[1] - 2])}"/>
        <path class="rp-seg" data-seg="l2" d="M${fmt([l2b[0] + off, l2b[1] + 14])}L${fmt([o[0] + off, o[1] - 2])}"/>
        <text class="rp-miss" data-seg="l1" x="${(l1[0] + off - 10).toFixed(1)}" y="${((l1[1] + l2[1]) / 2).toFixed(1)}" text-anchor="end">miss ↓</text>
        <text class="rp-miss" data-seg="l2" x="${(l2b[0] + off - 10).toFixed(1)}" y="${((l2b[1] + o[1]) / 2 + 6).toFixed(1)}" text-anchor="end">miss ↓</text>
        <path class="rp-ret" data-ret="l1" d="M${fmt([r1[0] + roff, r1[1]])}l0 -64"/>
        <path class="rp-ret" data-ret="l2" d="M${fmt([r2[0] + roff, r2[1]])}L${fmt([r1[0] + roff, r1[1] - 64])}"/>
        <path class="rp-ret" data-ret="origin" d="M${fmt([ro[0] + roff, ro[1]])}L${fmt([r1[0] + roff, r1[1] - 64])}"/>
        <path class="rp-ret-head" d="M${fmt([r1[0] + roff - 6, r1[1] - 56])}l6 -8 6 8"/>
      </g>`;

      a += tag(0, 0, zL1 + 12, 'getOrSet(key, loader)', { cls: 'lbl--code', dy: -112 });
      a += tag(W / 2, -W / 2, zL1 + 12, 'L1', { anchor: 'start', dx: 52, cls: 'lbl--big', sub: 'memory in this process' });
      a += tag(W / 2, -W / 2, zL2 + 12, 'L2', { anchor: 'start', dx: 52, cls: 'lbl--big', sub: 'Redis or Cloudflare KV' });
      a += tag(W / 2, -W / 2, 12, 'ORIGIN', { anchor: 'start', dx: 52, cls: 'lbl--big', sub: 'your database or API' });
      return a;
    }, 'iso--readpath', { pad: 12 });
}

/* ── Six problems, six fixes ─────────────────────────────────────────── */

function stampede(): string {
  const S = 1.1, { Z, W, D, chipW } = srv(S);
  const callers = [-100, -50, 0, 50, 100], CY = 128, MAN = 72, OR: [number, number] = [160, 0];
  let a = floor(420, 340, 40, 20, 50);
  a += callers.map((x) => wire([[x, CY - 9, 0.5], [x, MAN, 0.5]], 'violet')).join('');
  a += wire([[callers[0], MAN, 0.5], [callers[4], MAN, 0.5]], 'violet') + wire([[0, MAN, 0.5], [0, D, 0.5]], 'violet');
  a += wire([[W, 0, 0.5], [OR[0] - 26, 0, 0.5]], 'lime');
  a += callers.map((x) => port(x, MAN, 0.5, 'violet', 3)).join('');
  a += server(0, 0, 0, { size: S, lit: [0, 1, 2, 3, 5, 6, 7, 8] });
  a += `<g class="decal-badge">${sign(-8, D, 26, 24, glyphPaths('lease'))}</g>`;
  a += store(OR[0], OR[1], 0, 'coral', 1.15);
  a += callers.map((x) => shadow(x, CY, 0, 18, 18, 3) + box(x, CY, 0, 18, 18, 18, 'violet')).join('');

  const into = (x: number): P3[] => [[x, CY - 9, 5], [x, MAN, 5], [0, MAN, 5], [0, D + 4, 5]];
  a += callers.map((x, i) => move(into(x), 'violet', 0.03 + i * 0.012, 0.22 + i * 0.012, 8)).join('');
  a += glow(0, 0, Z, chipW, chipW, 'lime', 0.28, 0.1);
  a += move([[W + 4, 0, 5], [OR[0] - 28, 0, 5]], 'lime', 0.3, 0.42, 9);
  a += cue(ok(OR[0], OR[1], 62, 11), 0.42, 0.96);
  a += move([[OR[0] - 28, 0, 5], [W + 4, 0, 5]], 'coral', 0.46, 0.58, 9);
  a += callers.map((x) => move(back(into(x)), 'lime', 0.62, 0.8, 8)).join('');
  a += callers.map((x) => glow(x, CY, 18, 18, 18, 'lime', 0.8, 0.14)).join('');

  a += callout(0, 0, Z, 'one lease, one load', { dy: -44 });
  a += tag(callers[4], CY + 9, 0, '10,000 CALLERS', { dy: 26, cls: 'lbl--dim' });
  a += tag(OR[0], OR[1] + 28, 0, 'LOADER RUNS ONCE', { dy: 26, cls: 'lbl--good' });
  return a;
}

function localHit(): string {
  const S = 1.2, { Z, W, D, chipW } = srv(S);
  const L2: [number, number] = [160, 0], CY = 118;
  let a = floor(400, 320, 40, 40, 40);
  a += wire([[W, 0, 0.5], [L2[0] - 26, 0, 0.5]], 'base', { dashed: true });
  a += wire([[0, D, 0.5], [0, CY - 9, 0.5]], 'violet');
  a += server(0, 0, 0, { size: S, lit: [0, 1, 2, 3, 4, 5, 6, 7, 8] });
  a += `<g class="is-faded">${store(L2[0], L2[1], 0, 'violet', 1.15)}</g>`;
  a += shadow(0, CY, 0, 20, 20, 3) + box(0, CY, 0, 20, 20, 20, 'violet');
  for (const t of [0, 0.5]) {
    a += move([[0, CY - 10, 6], [0, D + 4, 6]], 'violet', t + 0.04, t + 0.16, 8);
    a += glow(0, 0, Z, chipW, chipW, 'lime', t + 0.16, 0.08);
    a += move([[0, D + 4, 6], [0, CY - 10, 6]], 'lime', t + 0.22, t + 0.34, 9);
    a += glow(0, CY, 20, 20, 20, 'lime', t + 0.34, 0.1);
  }
  a += callout(0, 0, Z, 'L1 hit · no network', { dy: -44 });
  a += tag(L2[0], L2[1] + 28, 0, 'L2 NOT NEEDED', { dy: 26, cls: 'lbl--dim' });
  return a;
}

function coherence(): string {
  const S = 1, { Z, chipW } = srv(S), xs = [-120, 0, 120], Y = 0;
  let a = floor(420, 300, 40);
  a += xs.map((x) => server(x, Y, 0, { size: S, accent: 'cyan', lit: [0, 1, 3, 4, 5, 7, 8] })).join('');
  const bus = busRail(xs, Y, S, 48);
  a += bus.a;
  a += glow(xs[0], Y, Z, chipW, chipW, 'lime', 0.06, 0.1);
  a += move(bus.hop(0, 1), 'cyan', 0.12, 0.34, 8) + move(bus.hop(0, 2), 'cyan', 0.12, 0.46, 8);
  a += glow(xs[1], Y, Z, chipW, chipW, 'cyan', 0.34, 0.1) + glow(xs[2], Y, Z, chipW, chipW, 'cyan', 0.46, 0.1);
  a += cue(ok(xs[1], Y, Z + 20, 9), 0.36, 0.96) + cue(ok(xs[2], Y, Z + 20, 9), 0.48, 0.96);
  a += xs.map((x, i) => tag(x, Y + 20, 0, i === 0 ? 'WRITE v2' : 'v2', { dy: 24, cls: 'lbl--good' })).join('');
  a += tag(bus.x1, Y, bus.ZB, 'invalidate · prime · fan out', { anchor: 'start', dx: 16, dy: 4, cls: 'lbl--dim' });
  return a;
}

function negative(): string {
  const S = 1.1, { Z, W, D, chipW } = srv(S);
  const callers = [-60, 0, 60], CY = 120, MAN = 70, OR: [number, number] = [170, 0];
  let a = floor(420, 320, 40, 30, 40);
  a += callers.map((x) => wire([[x, CY - 9, 0.5], [x, MAN, 0.5]], 'violet')).join('');
  a += wire([[callers[0], MAN, 0.5], [callers[2], MAN, 0.5]], 'violet') + wire([[0, MAN, 0.5], [0, D, 0.5]], 'violet');
  a += wire([[W, 0, 0.5], [OR[0] - 26, 0, 0.5]], 'base', { dashed: true });
  a += server(0, 0, 0, { size: S, chipTone: 'amber', lit: [4] });
  a += `<g class="decal-badge decal-badge--warn">${sign(-8, D, 26, 24, glyphPaths('ghost'))}</g>`;
  a += box(92, 0, 0, 8, 60, 40, 'rose');
  a += `<g class="is-faded">${store(OR[0], OR[1], 0, 'coral', 1.1)}</g>`;
  a += callers.map((x) => shadow(x, CY, 0, 18, 18, 3) + box(x, CY, 0, 18, 18, 18, 'violet')).join('');
  const into = (x: number): P3[] => [[x, CY - 9, 5], [x, MAN, 5], [0, MAN, 5], [0, D + 4, 5]];
  for (const t of [0, 0.5]) {
    a += callers.map((x, i) => move(into(x), 'violet', t + 0.03 + i * 0.015, t + 0.2 + i * 0.015, 8)).join('');
    a += glow(0, 0, Z, chipW, chipW, 'amber', t + 0.24, 0.08);
    a += callers.map((x) => move(back(into(x)), 'amber', t + 0.28, t + 0.43, 8)).join('');
  }
  a += callout(0, 0, Z, 'remembered: not found', { dy: -44, tone: 'amber' });
  a += tag(OR[0], OR[1] + 28, 0, 'DATABASE SPARED', { dy: 26, cls: 'lbl--good' });
  return a;
}

function compression(): string {
  let a = floor(440, 260, 40);
  a += wire([[-100, 0, 0.5], [110, 0, 0.5]], 'cyan');
  a += shadow(-130, 0, 0, 60, 60, 4);
  for (let i = 0; i < 4; i++) a += box(-130, 0, i * 15, 60, 60, 13, 'violet');
  a += shadow(0, 0, 0, 36, 36, 4) + box(0, 0, 0, 36, 36, 30, 'cyan') + glyphOn(0, 0, 30, 26, 'compress', 'decal decal--dark');
  a += shadow(130, 0, 0, 30, 30, 4) + box(130, 0, 0, 30, 30, 16, 'lime');
  for (const t of [0, 0.5]) {
    a += move([[-98, 0, 10], [-22, 0, 10]], 'violet', t + 0.04, t + 0.2, 16);
    a += glow(0, 0, 30, 36, 36, 'cyan', t + 0.2, 0.08);
    a += move([[22, 0, 6], [112, 0, 6]], 'lime', t + 0.26, t + 0.4, 7);
    a += glow(130, 0, 16, 30, 30, 'lime', t + 0.4, 0.08);
  }
  a += tag(-130, 0, 74, 'JSON VALUE', { cls: 'lbl--dim' });
  a += tag(0, 0, 52, 'MessagePack + compression', { dy: -6 });
  a += tag(130, 15, 0, 'FEWER BYTES', { dy: 30, cls: 'lbl--good' });
  return a;
}

function telemetry(): string {
  const S = 1.1, { W, Z } = srv(S);
  let a = floor(420, 280, 40, 20, 0);
  a += wire([[-100 + W, 0, 0.5], [80 - 45, 0, 0.5]], 'cyan');
  a += server(-100, 0, 0, { size: S, accent: 'cyan' });
  a += shadow(90, 0, 0, 20, 90, 4) + box(90, 0, 0, 20, 90, 8, 'base');
  a += box(96, 0, 8, 6, 6, 18, 'base');
  const screen = `<rect x="0" y="0" width="24" height="17" rx="1.2" class="screen"/>
    <path d="M2 14h20" class="screen__grid"/><path d="M2 13l4-3 3 1 4-6 4 3 5-5" class="screen__line"/>
    <circle cx="22" cy="3" r=".9" class="screen__dot"/>`;
  // Stand the screen on the x-face plane so it faces down-right, toward the viewer.
  a += `<g class="screen-wrap">${screenOnX(92, 0, 26, 86, screen)}</g>`;
  for (const t of [0, 0.33, 0.66]) a += move([[-100 + W + 4, 0, 5], [80 - 48, 0, 5]], 'cyan', t + 0.04, t + 0.24, 7);
  a += tag(90, 45, 0, 'hits · misses · loads per layer', { dy: 28, cls: 'lbl--good' });
  a += tag(-100, 0, Z + 16, 'CACHE EVENTS', { cls: 'lbl--dim' });
  return a;
}

/** Flat markup stood upright on the x-face plane (x = const), facing down-right. */
function screenOnX(x: number, y: number, z: number, size: number, inner: string): string {
  const [ox, oy] = P(x, y + size / 2, z + size * 0.7);
  P(x, y - size / 2, z);
  const k = size / 24, C = Math.cos(Math.PI / 6);
  return `<g transform="matrix(${(C * k).toFixed(3)} ${(-0.5 * k).toFixed(3)} 0 ${k.toFixed(3)} ${ox.toFixed(1)} ${oy.toFixed(1)})">${inner}</g>`;
}

/**
 * Intelligent eviction memory, told as subtitles in one place: writes fill the
 * byte budget; a full budget lets the policy evict its coldest key; process
 * memory crosses the pressure line; stale fail-safe copies go first, then the
 * policy's pick; the gauge falls back. Works the same with every policy.
 */
function memory(): string {
  const C = 36, CUBE = 22, H = 20, COLS = 6, ROWS = 2, TH = 10;
  const TW = COLS * C + 14, TD = ROWS * C + 14;
  const cx = (c: number) => -((COLS - 1) * C) / 2 + c * C;
  const cy = (r: number) => -((ROWS - 1) * C) / 2 + r * C;
  const G: [number, number] = [TW / 2 + 62, 4], GH = 112, GZ = 6;
  const END = 0.985;

  let a = shadow(0, 0, 0, TW, TD, 8) + box(0, 0, 0, TW, TD, TH, 'base');
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) a += box(cx(c), cy(r), TH, C - 8, C - 8, 0, 'deep');

  // Each slot: what sits there, and when it arrives or leaves.
  type Slot = { c: number; r: number; tone: Tone; in?: number; out?: number };
  const slots: Slot[] = [
    { c: 0, r: 0, tone: 'lime', out: 0.4 },     // the policy's coldest key when the budget is full
    { c: 0, r: 0, tone: 'lime', in: 0.47 },     // the write that needed the room
    { c: 1, r: 0, tone: 'lime' },
    { c: 2, r: 0, tone: 'amber', out: 0.59 },   // stale fail-safe copy
    { c: 3, r: 0, tone: 'lime' },
    { c: 4, r: 0, tone: 'lime', in: 0.07 },
    { c: 5, r: 0, tone: 'lime', in: 0.13 },
    { c: 0, r: 1, tone: 'amber', out: 0.62 },   // stale fail-safe copy
    { c: 1, r: 1, tone: 'lime', out: 0.71 },    // the policy's pick under pressure
    { c: 2, r: 1, tone: 'lime' },
    { c: 3, r: 1, tone: 'lime', in: 0.19 },
    { c: 4, r: 1, tone: 'lime', in: 0.25 },
    { c: 5, r: 1, tone: 'lime', in: 0.31 },
  ];
  const cube = (s: Slot) => box(cx(s.c), cy(s.r), TH, CUBE, CUBE, H, s.tone);
  // Painter's order: back to front.
  for (const sl of [...slots].sort((p, q) => (cx(p.c) + cy(p.r)) - (cx(q.c) + cy(q.r)))) {
    const from = sl.in ?? 0, to = sl.out ?? 1;
    a += from === 0 && to === 1 ? cube(sl) : cue(cube(sl), from, Math.min(to, END));
  }
  const zc = TH + H / 2;
  for (const sl of slots) {
    const x = cx(sl.c), y = cy(sl.r);
    if (sl.in !== undefined) a += move([[x, y, zc + 90], [x, y, zc]], sl.tone, sl.in - 0.06, sl.in, H);
    if (sl.out !== undefined) {
      a += glow(x, y, TH + H, CUBE, CUBE, 'rose', sl.out - 0.05, 0.05);
      a += move([[x, y, zc], [x, y, zc + 80]], 'rose', sl.out, sl.out + 0.08, H);
    }
  }

  // Process memory: a glass column, its fill stepping with every write.
  a += shadow(G[0], G[1], 0, 34, 34, 5) + box(G[0], G[1], 0, 34, 34, GZ, 'base');
  const levels: Array<[number, number, number, Tone]> = [
    [0, 0.07, 0.5, 'lime'], [0.07, 0.13, 0.55, 'lime'], [0.13, 0.19, 0.6, 'lime'], [0.19, 0.25, 0.65, 'lime'],
    [0.25, 0.31, 0.7, 'lime'], [0.31, 0.47, 0.76, 'amber'], [0.47, 0.59, 0.92, 'rose'], [0.59, 0.71, 0.84, 'amber'],
    [0.71, END, 0.6, 'lime'],
  ];
  a += levels.map(([s0, e0, p, t]) => cue(box(G[0], G[1], GZ, 22, 22, GH * p, t, { shine: false }), Math.max(0, s0 - 0.015), Math.min(END, e0 + 0.015))).join('');
  a += box(G[0], G[1], GZ + GH * 0.85, 26, 26, 1.5, 'rose', { shine: false });
  a += box(G[0], G[1], GZ, 26, 26, GH, 'glass');
  a += tag(G[0] + 13, G[1] - 13, GZ + GH * 0.85, '85% heap', { anchor: 'start', dx: 10, dy: 4, cls: 'lbl--bad' });

  // Subtitles, one at a time, always in the same place.
  const say = (t: string, sub: string, cls: string, s0: number, e0: number) =>
    cue(tag(-TW / 2, -TD / 2, 70, t, { anchor: 'start', dx: -30, sub, cls }), s0, e0);
  a += say('1 · WRITES FILL THE BUDGET', 'each entry is charged its real size', 'lbl--good', 0.01, 0.35);
  a += say('2 · BUDGET FULL', 'the policy evicts its coldest key', 'lbl--warn', 0.35, 0.5);
  a += say('3 · MEMORY PRESSURE', 'the V8 heap passed 85% of its limit', 'lbl--bad', 0.5, 0.57);
  a += say('4 · STALE COPIES GO FIRST', 'fail-safe snapshots are the cheapest bytes', 'lbl--warn', 0.57, 0.67);
  a += say('5 · THEN THE POLICY’S PICK', 'the least valuable fresh entry', 'lbl--warn', 0.67, 0.75);
  a += say('6 · MEMORY GIVEN BACK', 'room returns once memory is normal', 'lbl--good', 0.75, END);

  a += tag(-TW / 2, TD / 2, 0, 'L1 · maxMemory', { anchor: 'end', dx: -12, dy: 8, sub: 'any policy: S3-FIFO · SIEVE · LRU · FIFO' });
  a += tag(G[0], G[1] + 17, 0, 'PROCESS MEMORY', { dy: 26, sub: 'heap · RSS · container', cls: 'lbl--dim' });
  return a;
}

/**
 * Connection pools: a hit never borrows a connection; misses pass a gate that
 * caps loads at once, so a spike queues in the app instead of draining the
 * pool; a write invalidates the key. Works with any database.
 */
function pool(): string {
  const S = 1.1, { Z, W, chipW } = srv(S);
  const SV = -150, GT = -6, DB = 150, IN = -300, END = 0.985;
  const lanes = [-22, 0, 22];
  let a = '';
  a += wire([[IN, 0, 0.5], [SV - W, 0, 0.5]], 'base', { dashed: true });
  a += wire([[SV + W, 0, 0.5], [GT - 24, 0, 0.5]], 'violet');
  a += lanes.map((ly) => wire([[GT + 24, ly, 0.5], [DB - 31, ly, 0.5]], 'coral')).join('');
  a += port(GT - 24, 0, 0.5, 'violet', 3.5) + lanes.map((ly) => port(DB - 31, ly, 0.5, 'coral', 3)).join('');
  a += server(SV, 0, 0, { size: S, lit: [0, 1, 2, 4, 5, 6, 8] });
  // The gate: one slot per load allowed at once.
  a += shadow(GT, 0, 0, 44, 80, 5) + box(GT, 0, 0, 44, 80, 24, 'base');
  a += lanes.map((ly) => box(GT, ly, 24, 30, 14, 0, 'deep')).join('');
  a += store(DB, 0, 0, 'coral', 1.3);

  // 1. Hits: in and straight back out, from memory.
  for (const t of [0.03, 0.08, 0.13, 0.18]) {
    a += move([[IN, 0, 6], [SV - W - 2, 0, 6]], 'violet', t, t + 0.06, 8);
    a += glow(SV, 0, Z, chipW, chipW, 'lime', t + 0.06, 0.04);
    a += move([[SV - W - 2, 0, 6], [IN, 0, 6]], 'lime', t + 0.07, t + 0.13, 8);
  }
  // 2. Three misses reach the gate; two slots, so the third waits in the app.
  a += [0, 1, 2].map((i) => move([[SV + W + 2, 0, 6], [GT - 26, 0, 6]], 'violet', 0.29 + i * 0.025, 0.37 + i * 0.025, 8)).join('');
  for (const ly of [-22, 22]) {
    a += glow(GT, ly, 24, 30, 14, 'amber', 0.4, 0.14);
    a += move([[GT + 26, ly, 6], [DB - 33, ly, 6]], 'violet', 0.41, 0.5, 8);
    a += move([[DB - 33, ly, 6], [GT + 26, ly, 6]], 'coral', 0.53, 0.61, 8);
  }
  a += cue(box(GT - 34, 0, 0.5, 11, 11, 11, 'amber'), 0.4, 0.55);
  a += cue(tag(GT - 40, 0, 11, 'QUEUED', { anchor: 'end', dx: -10, dy: -6, cls: 'lbl--warn' }), 0.4, 0.62);
  a += glow(GT, 0, 24, 30, 14, 'amber', 0.56, 0.12);
  a += move([[GT + 26, 0, 6], [DB - 33, 0, 6]], 'violet', 0.56, 0.64, 8);
  a += move([[DB - 33, 0, 6], [GT + 26, 0, 6]], 'coral', 0.66, 0.73, 8);
  // 3. Values come back and are cached.
  a += move([[GT - 26, 0, 6], [SV + W + 2, 0, 6]], 'coral', 0.74, 0.8, 9) + glow(SV, 0, Z, chipW, chipW, 'lime', 0.8, 0.06);
  // 4. A write goes to the database, and the key is invalidated.
  a += move([[SV + W + 2, 0, 6], [GT - 26, 0, 6], [GT + 26, 0, 6], [DB - 33, 0, 6]], 'cyan', 0.84, 0.92, 8);
  a += glow(SV, 0, Z, chipW, chipW, 'cyan', 0.92, 0.06);

  const say = (t: string, sub: string, cls: string, s0: number, e0: number) =>
    cue(tag(IN + 10, -60, 70, t, { anchor: 'start', sub, cls }), s0, e0);
  a += say('1 · HITS NEVER TOUCH THE POOL', 'answered from memory in this process', 'lbl--good', 0.01, 0.27);
  a += say('2 · LOADS ARE CAPPED', 'a full gate queues the rest, so the pool never runs dry', 'lbl--warn', 0.27, 0.74);
  a += say('3 · ONE QUERY, CACHED', 'the next reads are hits again', 'lbl--good', 0.74, 0.83);
  a += say('4 · WRITE, THEN INVALIDATE', 'every server drops its copy of the key', 'lbl--cyan', 0.83, END);

  a += tag(GT, 40, 0, 'originLoad', { dy: 26, sub: 'maxConcurrent · maxQueued', cls: 'lbl--dim' });
  a += tag(DB, 30, 0, 'ANY DATABASE', { dy: 28, sub: 'your loader runs the query' });
  // Logos under the database label.
  const [lx, ly] = P(DB, 30, 0);
  const logos: Array<[IconName, string]> = [['postgres', '#6B9BE0'], ['mysql', '#5B9BC9'], ['sqlite', '#62AEDF'], ['mongodb', '#47A248']];
  const y0 = ly + 56, size = 22, gap = 12, x0 = lx - (logos.length * size + (logos.length - 1) * gap) / 2;
  growRect(x0, y0, x0 + logos.length * (size + gap), y0 + size);
  a += `<g class="dblogos">${logos.map(([n, c], i) => `<g transform="translate(${(x0 + i * (size + gap)).toFixed(1)},${y0.toFixed(1)}) scale(${(size / 24).toFixed(3)})" style="color:${c}">${mark(n)}</g>`).join('')}</g>`;
  return a;
}

/** One instance takes the Redis lease and loads; the others wait and are woken. */
function lease(): string {
  const S = 0.95, { Z, D, chipW } = srv(S), xs = [-110, 0, 110], Y = -50, RAIL = 12, R: [number, number] = [0, 76], O: [number, number] = [150, 76];
  let a = floor(420, 300, 40, 20, 20);
  a += xs.map((x) => wire([[x, Y + D, 0.5], [x, RAIL, 0.5]], 'violet')).join('');
  a += wire([[xs[0], RAIL, 0.5], [O[0], RAIL, 0.5]], 'violet') + wire([[0, RAIL, 0.5], [0, R[1] - 24, 0.5]], 'violet');
  a += wire([[O[0], RAIL, 0.5], [O[0], O[1] - 26, 0.5]], 'coral', { dashed: true });
  a += [...xs, O[0]].map((x) => port(x, RAIL, 0.5, 'violet', 3)).join('');
  a += xs.map((x) => server(x, Y, 0, { size: S, accent: 'cyan' })).join('');
  a += store(R[0], R[1], 0, 'violet', 1.1) + glyphOn(R[0], R[1], 34 * 1.1, 22, 'lease', 'decal decal--dark');
  a += store(O[0], O[1], 0, 'coral', 1.1);
  const toR = (i: number): P3[] => [[xs[i], Y + D + 4, 5], [xs[i], RAIL, 5], [0, RAIL, 5], [0, R[1] - 26, 5]];
  a += xs.map((_, i) => move(toR(i), 'violet', 0.03 + i * 0.02, 0.18 + i * 0.02, 8)).join('');
  a += move(back(toR(0)), 'lime', 0.24, 0.36, 8) + cue(tag(xs[0], Y, Z + 8, 'LEASE', { dy: -6, cls: 'lbl--good' }), 0.34, 0.56);
  a += move([[O[0], O[1] - 28, 5], [O[0], RAIL, 5], [xs[0], RAIL, 5], [xs[0], Y + D + 4, 5]], 'coral', 0.4, 0.56, 9);
  a += glow(xs[0], Y, Z, chipW, chipW, 'lime', 0.56, 0.1);
  a += move(toR(0), 'lime', 0.6, 0.7, 8);
  a += move(back(toR(1)), 'lime', 0.72, 0.84, 8) + move(back(toR(2)), 'lime', 0.72, 0.84, 8);
  a += glow(xs[1], Y, Z, chipW, chipW, 'lime', 0.84, 0.1) + glow(xs[2], Y, Z, chipW, chipW, 'lime', 0.84, 0.1);
  a += tag(R[0], R[1] + 24, 0, 'REDIS LEASE', { dy: 26, cls: 'lbl--dim' });
  a += tag(O[0], O[1] + 28, 0, 'ORIGIN · LOADED ONCE', { dy: 26, cls: 'lbl--good' });
  return a;
}

export const STORIES: Array<{ id: string; draw: () => string; title: string; desc: string }> = [
  { id: 'stampede', draw: stampede, title: 'Many callers, one load', desc: 'Five request cubes send their requests along one manifold into an app instance holding a lease. One lime request reaches the database, one value comes back, and it is sent to all five callers.' },
  { id: 'local', draw: localHit, title: 'An L1 hit stays local', desc: 'A request reaches an app instance and its lime L1 chip answers at once. The shared L2 drum beside it is faded because the read never needed it.' },
  { id: 'coherence', draw: coherence, title: 'Peers kept current', desc: 'Three app instances hang from a teal event bus. A write on the first travels along the bus and drops into the other two, which show a check mark and version v2.' },
  { id: 'negative', draw: negative, title: 'Misses remembered', desc: 'Requests for a missing key reach an instance whose amber chip remembers the miss and answers straight back. A red barrier keeps them away from the faded database.' },
  { id: 'compression', draw: compression, title: 'Smaller values', desc: 'A large violet JSON value passes through a teal codec and comes out as a small lime block: fewer bytes stored and sent.' },
  { id: 'telemetry', draw: telemetry, title: 'Every layer visible', desc: 'An app instance streams cache events to a standing dashboard screen that charts hits, misses and loads per layer.' },
];

const STORY_FIT: Fit = { aspect: 1.32, loop: 8, pad: 14 };
const storyW = sharedWidth(STORIES.map((s) => s.draw), STORY_FIT);
export const storyArt = (i: number) =>
  scene(`story-${STORIES[i].id}`, STORIES[i].title, STORIES[i].desc, STORIES[i].draw, 'iso--story', { ...STORY_FIT, minW: storyW });

/* ── Many servers: without a bus, and with one ───────────────────────── */

export function syncScene(mode: 'off' | 'on'): string {
  return scene(`sync-${mode}`, mode === 'on' ? 'With an event bus, every L1 is updated' : 'Without a bus, peers keep stale copies',
    mode === 'on'
      ? 'Three app instances hang from a teal event bus. The first writes v2. The change travels along the bus and drops into the other two, and all three show v2.'
      : 'Three app instances with no bus. The first has the new v2 value. The other two keep serving the stale v1 value from their own memory.',
    () => {
      const S = 1.1, { Z, chipW } = srv(S), xs = [-150, 0, 150], Y = 0;
      let a = floor(520, 300, 40);
      const tones: Tone[] = mode === 'on' ? ['lime', 'lime', 'lime'] : ['lime', 'rose', 'rose'];
      a += xs.map((x, i) => server(x, Y, 0, { size: S, chipTone: tones[i], accent: mode === 'on' ? 'cyan' : (i ? 'rose' : 'lime') })).join('');
      if (mode === 'on') {
        const bus = busRail(xs, Y, S, 52);
        a += bus.a;
        a += glow(xs[0], Y, Z, chipW, chipW, 'lime', 0.06, 0.1);
        a += move(bus.hop(0, 1), 'cyan', 0.12, 0.36, 9) + move(bus.hop(0, 2), 'cyan', 0.12, 0.5, 9);
        a += glow(xs[1], Y, Z, chipW, chipW, 'cyan', 0.36, 0.1) + glow(xs[2], Y, Z, chipW, chipW, 'cyan', 0.5, 0.1);
        a += xs.map((x) => ok(x, Y, Z + 22, 10)).join('');
        a += xs.map((x, i) => tag(x, Y + 22, 0, i === 0 ? 'WRITES v2' : 'APPLIES v2', { dy: 24, cls: 'lbl--good' })).join('');
        a += tag(bus.x1, Y, bus.ZB, 'EVENT BUS', { anchor: 'start', dx: 18, dy: 0, sub: 'del · pattern · set' });
      } else {
        a += glow(xs[0], Y, Z, chipW, chipW, 'lime', 0.06, 0.12);
        a += xs.slice(1).map((x) => no(x, Y, Z + 22, 10)).join('') + ok(xs[0], Y, Z + 22, 10);
        a += xs.map((x, i) => tag(x, Y + 22, 0, i === 0 ? 'WRITES v2' : 'STILL SERVES v1', { dy: 24, cls: i ? 'lbl--bad' : 'lbl--good' })).join('');
        // Same frame as the "on" scene, so switching does not jump.
        a += tag(200, Y, Z + 52, 'NO BUS', { anchor: 'start', dx: 18, cls: 'lbl--bad', sub: 'stale until the TTL ends' });
        P(-205, Y, Z + 52 + 12);
      }
      return a;
    }, 'iso--sync', { aspect: 2.3, loop: 7, minW: 760 });
}

/* ── Failure paths ───────────────────────────────────────────────────── */

function outage(): string {
  const S = 1.05, { Z, W, chipW } = srv(S), A: [number, number] = [-120, 0], OR: [number, number] = [120, 0], R: [number, number] = [0, -110];
  let a = floor(360, 300, 36, 0, -20);
  a += wire([[A[0] + W, 0, 0.5], [OR[0] - 26, 0, 0.5]], 'lime');
  a += wire([[0, 0, 0.5], [0, R[1] + 24, 0.5]], 'base', { dashed: true });
  a += port(0, 0, 0.5, 'lime', 3.5);
  a += `<g class="is-faded">${store(R[0], R[1], 0, 'violet', 1.1)}</g>`;
  a += server(A[0], A[1], 0, { size: S });
  a += store(OR[0], OR[1], 0, 'coral', 1.1);
  a += no(R[0], R[1], 62, 11);
  a += move([[A[0] + W + 4, 0, 5], [0, 0, 5], [0, -50, 5]], 'lime', 0.04, 0.2, 8);
  a += cue(no(0, -50, 16, 8), 0.2, 0.32);
  a += move([[A[0] + W + 4, 0, 5], [OR[0] - 28, 0, 5]], 'lime', 0.32, 0.5, 8);
  a += cue(ok(OR[0], OR[1], 62, 11), 0.5, 0.96);
  a += move([[OR[0] - 28, 0, 5], [A[0] + W + 4, 0, 5]], 'coral', 0.56, 0.74, 9);
  a += glow(A[0], A[1], Z, chipW, chipW, 'lime', 0.74, 0.12);
  a += tag(R[0], R[1], 78, 'REDIS DOWN', { cls: 'lbl--bad' });
  a += tag(OR[0], OR[1] + 28, 0, 'ORIGIN ANSWERS', { dy: 26, cls: 'lbl--good' });
  return a;
}

function staleFallback(): string {
  const S = 1.05, { Z, W, D, chipW } = srv(S), A: [number, number] = [-90, 0], OR: [number, number] = [120, 0], CY = 110;
  let a = floor(360, 300, 36, 10, 30);
  a += wire([[A[0] + W, 0, 0.5], [OR[0] - 26, 0, 0.5]], 'base', { dashed: true });
  a += wire([[A[0], D, 0.5], [A[0], CY - 9, 0.5]], 'violet');
  a += server(A[0], A[1], 0, { size: S, chipTone: 'amber', lit: [0, 1, 2, 3, 4, 5, 6, 7, 8] });
  a += `<g class="is-faded">${store(OR[0], OR[1], 0, 'coral', 1.1)}</g>`;
  a += `<g class="decal-badge decal-badge--bad">${sign(OR[0], OR[1] + 24, 46, 24, glyphPaths('clock'))}</g>`;
  a += shadow(A[0], CY, 0, 18, 18, 3) + box(A[0], CY, 0, 18, 18, 18, 'violet');
  a += move([[A[0], CY - 9, 5], [A[0], D + 4, 5]], 'violet', 0.04, 0.16, 8);
  a += move([[A[0] + W + 4, 0, 5], [OR[0] - 28, 0, 5]], 'lime', 0.18, 0.36, 8);
  a += cue(tag(OR[0], OR[1], 98, 'TIMEOUT', { cls: 'lbl--bad' }), 0.36, 0.56);
  a += glow(A[0], A[1], Z, chipW, chipW, 'amber', 0.52, 0.12);
  a += move([[A[0], D + 4, 5], [A[0], CY - 9, 5]], 'amber', 0.58, 0.72, 9);
  a += glow(A[0], CY, 18, 18, 18, 'amber', 0.72, 0.14);
  a += ok(A[0], A[1], Z + 22, 10);
  a += tag(OR[0], OR[1] + 28, 0, 'LOADER TIMED OUT', { dy: 26, cls: 'lbl--bad' });
  a += tag(A[0], CY + 9, 0, 'SERVES THE LAST GOOD VALUE', { dy: 26, cls: 'lbl--good' });
  return a;
}

function retries(): string {
  const S = 1, { Z, W, chipW } = srv(S), A = -130, B = 130, Q: [number, number] = [-70, 48];
  let a = floor(380, 260, 38);
  a += pipe([[A + W, 0, 8], [-16, 0, 8]], 4.5, 'rose') + pipe([[16, 0, 8], [B - W, 0, 8]], 4.5, 'rose');
  a += cue(pipe([[-18, 0, 8], [18, 0, 8]], 4.5, 'cyan'), 0.5, 0.98);
  a += wire([[Q[0], Q[1], 0.5], [Q[0], 0, 0.5]], 'amber', { dashed: true });
  a += server(A, 0, 0, { size: S, accent: 'cyan' }) + server(B, 0, 0, { size: S, accent: 'cyan' });
  for (let i = 0; i < 3; i++) a += box(Q[0], Q[1], i * 11, 16, 16, 10, 'amber');
  a += cue(no(0, 0, 24, 10), 0.02, 0.5);
  a += move([[A + W + 4, 0, 8], [-18, 0, 8]], 'amber', 0.06, 0.2, 8);
  a += glow(Q[0], Q[1], 33, 16, 16, 'amber', 0.22, 0.26);
  a += move([[Q[0], Q[1], 36], [Q[0], 0, 8], [B - W - 4, 0, 8]], 'amber', 0.56, 0.78, 8);
  a += glow(B, 0, Z, chipW, chipW, 'lime', 0.78, 0.12);
  a += cue(ok(B, 0, Z + 22, 10), 0.8, 0.98);
  a += tag(Q[0], Q[1], 0, 'QUEUED, RETRIED', { dy: 28, cls: 'lbl--warn' });
  a += tag(0, 0, 40, 'BUS DISCONNECTED', { cls: 'lbl--bad' });
  return a;
}

function ordering(): string {
  const S = 1.05, { Z, W, chipW } = srv(S), SV = 120, GATE = 20;
  let a = floor(400, 240, 40);
  a += wire([[-160, 0, 0.5], [SV - W, 0, 0.5]], 'base');
  const evs: Array<[number, Tone, string]> = [[-160, 'rose', 'v2'], [-130, 'rose', 'v2'], [-100, 'lime', 'v3']];
  a += evs.map(([x, t]) => shadow(x, 0, 0, 18, 18, 3) + box(x, 0, 0, 18, 18, 12, t)).join('');
  a += box(GATE, 0, 0, 10, 80, 46, 'cyan');
  a += server(SV, 0, 0, { size: S, lit: [0, 1, 2, 3, 4, 5, 6, 7, 8] });
  a += move([[-80, 0, 8], [GATE - 10, 0, 8]], 'rose', 0.04, 0.2, 9) + cue(no(GATE - 16, 0, 30, 9), 0.2, 0.34);
  a += move([[-80, 0, 8], [GATE - 10, 0, 8]], 'rose', 0.3, 0.46, 9) + cue(no(GATE - 16, 0, 30, 9), 0.46, 0.6);
  a += move([[-80, 0, 8], [SV - W - 4, 0, 8]], 'lime', 0.58, 0.82, 9);
  a += glow(SV, 0, Z, chipW, chipW, 'lime', 0.82, 0.12) + cue(ok(SV, 0, Z + 22, 10), 0.84, 0.98);
  a += evs.map(([x, , v]) => tag(x, 0, 30, v, { cls: v === 'v3' ? 'lbl--good' : 'lbl--bad' })).join('');
  a += tag(GATE, 40, 0, 'GENERATION + EVENT ID CHECK', { dy: 28 });
  return a;
}

export const FAILURES = [
  { id: 'outage', draw: outage, name: 'Redis goes down', result: 'Requests keep moving', desc: 'A circuit breaker skips the unhealthy L2 and getOrSet falls through to your loader. Your origin still has to be up.', alt: 'A read heads for the Redis drum, which is faded with a red cross, and stops. It goes straight to the origin instead, which shows a check and sends the value back.' },
  { id: 'fallback', draw: staleFallback, name: 'The loader fails or stalls', result: 'Serve the last good value', desc: 'With fail-safe on, a loader error or timeout returns the retained stale value, 30 seconds past expiry by default, instead of an error.', alt: 'The load to the faded origin times out. The app instance answers the caller from its amber stale value and shows a check.' },
  { id: 'retry', draw: retries, name: 'The bus disconnects', result: 'Retry brief outages', desc: 'A bounded queue retries publishes through short event-bus interruptions. Long outages and restarts can still drop events.', alt: 'An event stops at a red broken pipe and waits in an amber queue. When the pipe is joined again, the event reaches the other instance, which shows a check.' },
  { id: 'ordering', draw: ordering, name: 'Events arrive late or twice', result: 'Drop stale and duplicate events', desc: 'Generation checks discard old invalidations and event IDs discard replays. This is per key, not a global ordering guarantee.', alt: 'Two red v2 events are stopped at a teal gate. A lime v3 event passes to the instance, which shows a check.' },
];

const FAIL_FIT: Fit = { aspect: 1.6, loop: 8, pad: 14 };
const failW = sharedWidth(FAILURES.map((f) => f.draw), FAIL_FIT);
export const failureArt = (i: number) =>
  scene(`fail-${FAILURES[i].id}`, FAILURES[i].result, FAILURES[i].alt, FAILURES[i].draw, 'iso--failure', { ...FAIL_FIT, minW: failW });

/* ── Where it runs ───────────────────────────────────────────────────── */

function setupMemory(): string {
  const S = 1.3, { Z, chipW } = srv(S);
  return floor(240, 210, 24) + server(0, 0, 0, { size: S }) +
    glow(0, 0, Z, chipW, chipW, 'lime', 0.2, 0.1) + glow(0, 0, Z, chipW, chipW, 'lime', 0.7, 0.1) +
    tag(0, 26, 0, 'ONE PROCESS', { dy: 26, cls: 'lbl--dim' });
}

/** Two instances above a floor rail that feeds one shared object in front. */
function pair(tone: Tone, dashed: boolean, centre: string, label: string, accent: Tone = 'cyan'): string {
  const S = 0.9, { Z, D, chipW } = srv(S), xs = [-72, 72], Y = -40, RAIL = 18, C: [number, number] = [0, 78];
  let a = floor(300, 260, 30, 0, 20);
  a += xs.map((x) => wire([[x, Y + D, 0.5], [x, RAIL, 0.5]], tone, { dashed })).join('');
  a += wire([[xs[0], RAIL, 0.5], [xs[1], RAIL, 0.5]], tone, { dashed }) + wire([[0, RAIL, 0.5], [0, C[1] - 24, 0.5]], tone, { dashed });
  a += port(0, RAIL, 0.5, tone, 3);
  a += xs.map((x) => server(x, Y, 0, { size: S, accent })).join('');
  a += centre;
  const r = (i: number): P3[] => [[0, C[1] - 26, 5], [0, RAIL, 5], [xs[i], RAIL, 5], [xs[i], Y + D + 4, 5]];
  a += move(r(0), tone, 0.08, 0.3, 8) + glow(xs[0], Y, Z, chipW, chipW, tone, 0.3, 0.1);
  a += move(r(1), tone, 0.56, 0.78, 8) + glow(xs[1], Y, Z, chipW, chipW, tone, 0.78, 0.1);
  a += tag(0, C[1] + 26, 0, label, { dy: 24, cls: 'lbl--dim' });
  return a;
}

function setupRedis(): string {
  return pair('lime', false, store(0, 78, 0, 'violet', 1.15) + markOn(0, 78, 34 * 1.15, 22, 'redis'), 'SHARED L2 + LEASES');
}
function setupCloudflare(): string {
  const xs = [-80, 0, 80], Y = -40, RAIL = 16, C: [number, number] = [0, 78];
  let a = floor(300, 260, 30, 0, 20);
  a += xs.map((x) => wire([[x, Y + 14, 0.5], [x, RAIL, 0.5]], 'amber')).join('');
  a += wire([[xs[0], RAIL, 0.5], [xs[2], RAIL, 0.5]], 'amber') + wire([[0, RAIL, 0.5], [0, C[1] - 24, 0.5]], 'amber');
  a += xs.map((x) => shadow(x, Y, 0, 28, 28, 3) + box(x, Y, 0, 28, 28, 22, 'amber') + box(x, Y, 22, 14, 14, 2, 'lime', { shine: false })).join('');
  a += store(C[0], C[1], 0, 'amber', 1.15) + markOn(C[0], C[1], 34 * 1.15, 22, 'cloudflare', 'decal decal--mark decal--ink');
  const r = (i: number): P3[] => [[0, C[1] - 26, 5], [0, RAIL, 5], [xs[i], RAIL, 5], [xs[i], Y + 18, 5]];
  a += move(r(0), 'amber', 0.06, 0.26, 8) + glow(xs[0], Y, 24, 14, 14, 'lime', 0.26, 0.1);
  a += move(r(2), 'amber', 0.38, 0.58, 8) + glow(xs[2], Y, 24, 14, 14, 'lime', 0.58, 0.1);
  a += move(r(1), 'amber', 0.7, 0.86, 8) + glow(xs[1], Y, 24, 14, 14, 'lime', 0.86, 0.1);
  a += tag(0, C[1] + 26, 0, 'ISOLATES → KV', { dy: 24, cls: 'lbl--dim' });
  return a;
}
function setupMongo(): string {
  return pair('cyan', true, shadow(0, 78, 0, 46, 46, 4) + box(0, 78, 0, 46, 46, 30, 'cyan') + glyphOn(0, 78, 30, 28, 'lease', 'decal decal--dark'),
    'LOCKS · COUNTERS · STREAMS', 'lime');
}

export const SETUPS = [
  { id: 'memory', draw: setupMemory, alt: 'One app instance with its own lime L1 chip.' },
  { id: 'redis', draw: setupRedis, alt: 'Two app instances joined by a lime floor rail to a shared violet Redis drum. Values travel from the drum to each instance in turn.' },
  { id: 'cloudflare', draw: setupCloudflare, alt: 'Three amber Worker isolates, each with a small L1, joined by a rail to a Cloudflare KV drum.' },
  { id: 'mongo', draw: setupMongo, alt: 'Two app instances, each with its own L1, joined by dashed teal change-stream paths to a coordination block.' },
];

const SETUP_FIT: Fit = { aspect: 1.35, loop: 6, pad: 12 };
const setupW = sharedWidth(SETUPS.map((s) => s.draw), SETUP_FIT);
export const setupArt = (i: number, name: string) =>
  scene(`setup-${SETUPS[i].id}`, name, SETUPS[i].alt, SETUPS[i].draw, 'iso--setup', { ...SETUP_FIT, minW: setupW });

/* ── Any scene, under any id ─────────────────────────────────────────── */

type SceneDef = { draw: () => string; title: string; desc: string };
export const SCENES: Record<string, SceneDef> = {
  ...Object.fromEntries(STORIES.map((s) => [s.id, s])),
  ...Object.fromEntries(FAILURES.map((f) => [f.id, { draw: f.draw, title: f.result, desc: f.alt }])),
  memory: { draw: memory, title: 'Intelligent eviction memory', desc: 'An L1 cache drawn as a tray of slots beside a glass column of process memory. Writes drop into free slots and the column rises. When the tray is full, the policy evicts its coldest key to make room. When process memory crosses the 85% heap line, amber stale fail-safe copies leave first, then the policy evicts one more fresh entry, and the column falls back. Captions number each step.' },
  pool: { draw: pool, title: 'Connection pools stay free', desc: 'An app server, a gate with three slots, and a database marked with Postgres, MySQL, SQLite and MongoDB logos. Requests that hit memory bounce straight back without reaching the gate. Three misses reach the gate: two pass through its slots to the database while the third waits in front, then follows. The values come back and are cached. Last, a write travels to the database and the server drops its cached copy. Captions number each step.' },
  lease: { draw: lease, title: 'One instance loads, the others wait', desc: 'Three app instances ask a Redis drum for the lease on one key. The first gets it, loads once from the origin and stores the value. The other two are then woken with that value.' },
};

/** The widest of a set of scenes at one fit, so a set of panels shares a scale. */
export const widthOf = (keys: string[], fit: Fit) => sharedWidth(keys.map((k) => SCENES[k].draw), fit);

/** Render a scene from SCENES with an id unique to where it is placed. */
export const sceneArt = (prefix: string, key: string, cls: string, fit: Fit) =>
  scene(`${prefix}-${key}`, SCENES[key].title, SCENES[key].desc, SCENES[key].draw, cls, fit);
