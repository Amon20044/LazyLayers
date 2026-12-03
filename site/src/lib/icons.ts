/**
 * Brand marks, taken from `simple-icons` (CC0-1.0) so these are the projects'
 * real logos rather than approximations.
 *
 * simple-icons is a devDependency and this module is only ever imported by the
 * build-time renderers, so the paths are inlined into the static HTML and none
 * of the icon set reaches the client bundle.
 *
 * The icons are CC0, but the *trademarks* they represent are not — see the
 * notice in the footer. Use here is nominative: naming the technologies this
 * library talks to, with no claim of affiliation or endorsement.
 */

import {
  siNodedotjs,
  siTypescript,
  siRedis,
  siRabbitmq,
  siNatsdotio,
  siCloudflare,
  siMongodb,
  siHono,
  siExpress,
  siFastify,
  siPrometheus,
  siOpentelemetry,
  siNpm,
  siGithub,
  siPostgresql,
  siMysql,
  siSqlite,
} from 'simple-icons';

interface Mark {
  title: string;
  /** Single path, drawn for a 24x24 viewBox. */
  path: string;
  colour: string;
}

const si = (i: { title: string; path: string; hex: string }, colour = `#${i.hex}`): Mark => ({
  title: i.title,
  path: i.path,
  colour,
});

/** Black marks would vanish on the dark theme, so they take the text colour. */
const INK = 'currentColor';

/** Generic glyphs, not logos: memory chips, a coordination object, a dashboard. */
const MEMORY_GLYPH =
  'M6 5h12a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Zm2.5 3.5v7h7v-7h-7ZM8 1.5h1.6V4H8zm3.2 0h1.6V4h-1.6zm3.2 0H16V4h-1.6zM8 20h1.6v2.5H8zm3.2 0h1.6v2.5h-1.6zm3.2 0H16v2.5h-1.6zM1.5 8H4v1.6H1.5zm0 3.2H4v1.6H1.5zm0 3.2H4V16H1.5zM20 8h2.5v1.6H20zm0 3.2h2.5v1.6H20zm0 3.2h2.5V16H20z';
const OBJECT_GLYPH =
  'M12 1.8 21 7v10l-9 5.2L3 17V7l9-5.2Zm0 2.3L5 8.1v7.8l7 4 7-4V8.1l-7-4Zm0 3.4 4.4 2.5v5l-4.4 2.5-4.4-2.5v-5L12 7.5Z';
const DASHBOARD_GLYPH =
  'M3 4h18a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm1 4v10h16V8H4Zm2 7.5 3.2-3.6 2.6 2 4.2-5 1.5 1.3-5.4 6.4-2.6-2-2 2.2L6 15.5Z';

/**
 * MessagePack has no entry in simple-icons and no widely-recognised mark, so
 * this one is a generic "packed bytes" glyph — deliberately abstract, and not
 * presented as a logo.
 */
const MSGPACK_GLYPH =
  'M2.4 8h4a1.2 1.2 0 0 1 1.2 1.2v5.6A1.2 1.2 0 0 1 6.4 16h-4a1.2 1.2 0 0 1-1.2-1.2V9.2A1.2 1.2 0 0 1 2.4 8Z'
  + 'M10 6h4a1.2 1.2 0 0 1 1.2 1.2v9.6A1.2 1.2 0 0 1 14 18h-4a1.2 1.2 0 0 1-1.2-1.2V7.2A1.2 1.2 0 0 1 10 6Z'
  + 'M17.6 9.4h4a1.2 1.2 0 0 1 1.2 1.2v2.8a1.2 1.2 0 0 1-1.2 1.2h-4a1.2 1.2 0 0 1-1.2-1.2v-2.8a1.2 1.2 0 0 1 1.2-1.2Z';

const MARKS = {
  node:    si(siNodedotjs),
  ts:      si(siTypescript),
  redis:   si(siRedis),
  rabbit:  si(siRabbitmq),
  nats:    si(siNatsdotio),
  cloudflare: si(siCloudflare),
  mongodb: si(siMongodb),
  msgpack: { title: 'MessagePack', path: MSGPACK_GLYPH, colour: '#22D3EE' },
  hono:    si(siHono),
  express: si(siExpress, INK),
  fastify: si(siFastify, INK),
  prometheus: si(siPrometheus),
  otel:    si(siOpentelemetry, INK),
  npm:     si(siNpm),
  github:  si(siGithub, INK),
  postgres: si(siPostgresql, '#6B9BE0'),
  mysql:   si(siMysql, '#5B9BC9'),
  sqlite:  si(siSqlite, '#62AEDF'),
  memory:  { title: 'In-memory L1', path: MEMORY_GLYPH, colour: 'var(--lime)' },
  do:      { title: 'Durable Objects', path: OBJECT_GLYPH, colour: '#F38020' },
  dashboard: { title: 'Live dashboard', path: DASHBOARD_GLYPH, colour: 'var(--cyan)' },
} satisfies Record<string, Mark>;

export type IconName = keyof typeof MARKS;

export const BRAND = Object.fromEntries(
  Object.entries(MARKS).map(([k, v]) => [k, v.colour]),
) as Record<IconName, string>;

export const TITLE = Object.fromEntries(
  Object.entries(MARKS).map(([k, v]) => [k, v.title]),
) as Record<IconName, string>;

/** Bare <g> for embedding in an existing SVG. Colour via `currentColor`. */
export const mark = (name: IconName): string =>
  `<path d="${MARKS[name].path}" fill="currentColor"/>`;

/** Standalone <svg> for HTML. `size` is CSS px. */
export function icon(name: IconName, size = 20, colour = MARKS[name].colour): string {
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" role="img"
    aria-label="${MARKS[name].title}" style="color:${colour}">${mark(name)}</svg>`;
}

/** Positioned mark for use inside a diagram's own coordinate space. */
export function markAt(name: IconName, x: number, y: number, size: number, colour: string): string {
  const s = size / 24;
  return `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)}) scale(${s.toFixed(3)})"
    style="color:${colour}">${mark(name)}</g>`;
}
