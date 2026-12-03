/**
 * LazyLayers glyphs: a small custom icon set drawn for this site on a 24px
 * grid, 1.75px strokes, round joins. Each glyph has a line layer (`l`) and an
 * optional duotone fill layer (`f`) painted in the accent at low opacity.
 *
 * These are not logos. Product marks for Redis, Node.js and the rest live in
 * icons.ts and come from simple-icons.
 */

interface Glyph { l: string; f?: string }

const G = {
  layers: {
    f: 'M12 3 21 8 12 13 3 8z',
    l: 'M12 3 21 8 12 13 3 8zM3 12.5l9 5 9-5M3 16.8l9 5 9-5',
  },
  bolt: {
    f: 'M13.5 2.5 5 13.5h6l-1 8 8.5-11h-6z',
    l: 'M13.5 2.5 5 13.5h6l-1 8 8.5-11h-6z',
  },
  lease: {
    f: 'M5 11h14v10H5z',
    l: 'M5 11h14v10H5zM8 11V7.5a4 4 0 0 1 8 0V11M12 14.5v3',
  },
  broadcast: {
    f: 'M12 10a2 2 0 1 1 0 4 2 2 0 0 1 0-4z',
    l: 'M12 10a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM7.8 7.8a6 6 0 0 0 0 8.4M16.2 7.8a6 6 0 0 1 0 8.4M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14',
  },
  tag: {
    f: 'M3 3h8l10 10-8 8L3 11z',
    l: 'M3 3h8l10 10-8 8L3 11zM7.5 7.5h.01',
  },
  clock: {
    f: 'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18z',
    l: 'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18zM12 7v5l3.5 2',
  },
  shield: {
    f: 'M12 2.5 20 5.5v6c0 5-3.4 8.6-8 10-4.6-1.4-8-5-8-10v-6z',
    l: 'M12 2.5 20 5.5v6c0 5-3.4 8.6-8 10-4.6-1.4-8-5-8-10v-6zM8.5 12l2.5 2.5 4.5-5',
  },
  gauge: {
    f: 'M3 15a9 9 0 0 1 18 0z',
    l: 'M3 15a9 9 0 0 1 18 0M12 15l4-5M3 19h18',
  },
  compress: {
    f: 'M8 9h8v6H8z',
    l: 'M8 9h8v6H8zM12 2v4.5M9.5 4.5 12 7l2.5-2.5M12 22v-4.5M9.5 19.5 12 17l2.5 2.5M3 12h2M19 12h2',
  },
  ghost: {
    f: 'M5 21V10a7 7 0 0 1 14 0v11l-2.3-1.8L14.3 21 12 19.2 9.7 21l-2.4-1.8z',
    l: 'M5 21V10a7 7 0 0 1 14 0v11l-2.3-1.8L14.3 21 12 19.2 9.7 21l-2.4-1.8zM9.5 10h.01M14.5 10h.01',
  },
  chip: {
    f: 'M7 7h10v10H7z',
    l: 'M5 5h14v14H5zM9 9h6v6H9zM9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3',
  },
  database: {
    f: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3v12c0 1.7-3.6 3-8 3s-8-1.3-8-3z',
    l: 'M4 6c0 1.7 3.6 3 8 3s8-1.3 8-3-3.6-3-8-3-8 1.3-8 3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  },
  cloud: {
    f: 'M7 19a4.5 4.5 0 0 1-.6-9 6 6 0 0 1 11.5 1.5A3.8 3.8 0 0 1 17.5 19z',
    l: 'M7 19a4.5 4.5 0 0 1-.6-9 6 6 0 0 1 11.5 1.5A3.8 3.8 0 0 1 17.5 19z',
  },
  server: {
    f: 'M4 4h16v7H4z',
    l: 'M4 4h16v7H4zM4 13h16v7H4zM7.5 7.5h.01M7.5 16.5h.01M11 7.5h6M11 16.5h6',
  },
  fanout: {
    f: 'M10 3h4v4h-4z',
    l: 'M10 3h4v4h-4zM3 17h4v4H3zM10 17h4v4h-4zM17 17h4v4h-4zM12 7v10M5 17v-3h14v3',
  },
  refresh: {
    l: 'M20 11a8 8 0 0 0-14.3-4.6L4 8.5M4 4v4.5h4.5M4 13a8 8 0 0 0 14.3 4.6l1.7-2.1M20 20v-4.5h-4.5',
  },
  memory: {
    f: 'M3 7h18v10H3z',
    l: 'M3 7h18v10H3zM7 10v4M11 10v4M15 10v4M6 17v3M10 17v3M14 17v3M18 17v3',
  },
  terminal: {
    f: 'M3 4h18v16H3z',
    l: 'M3 4h18v16H3zM7 9l3 3-3 3M12.5 15H17',
  },
  book: {
    f: 'M4 4h6a2 2 0 0 1 2 2v14a2 2 0 0 0-2-2H4z',
    l: 'M4 4h6a2 2 0 0 1 2 2v14a2 2 0 0 0-2-2H4zM20 4h-6a2 2 0 0 0-2 2v14a2 2 0 0 1 2-2h6z',
  },
  scale: {
    l: 'M12 3v18M7 21h10M5 7h14M5 7l-3 7a3.5 3.5 0 0 0 6 0zM19 7l-3 7a3.5 3.5 0 0 0 6 0z',
  },
  route: {
    f: 'M4 17a2 2 0 1 1 0 4 2 2 0 0 1 0-4z',
    l: 'M4 17a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM20 3a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM6 19h9.5a3.5 3.5 0 0 0 0-7h-7a3.5 3.5 0 0 1 0-7H18',
  },
  check: { l: 'M4.5 12.5 9.5 17.5 19.5 6.5' },
  cross: { l: 'M6 6l12 12M18 6 6 18' },
  arrow: { l: 'M4 12h15M13 6l6 6-6 6' },
  copy: {
    f: 'M9 9h11v11H9z',
    l: 'M9 9h11v11H9zM15 9V4H4v11h5',
  },
  spark: {
    f: 'M12 2.5c.6 4.6 2.9 6.9 7.5 7.5-4.6.6-6.9 2.9-7.5 7.5-.6-4.6-2.9-6.9-7.5-7.5 4.6-.6 6.9-2.9 7.5-7.5z',
    l: 'M12 2.5c.6 4.6 2.9 6.9 7.5 7.5-4.6.6-6.9 2.9-7.5 7.5-.6-4.6-2.9-6.9-7.5-7.5 4.6-.6 6.9-2.9 7.5-7.5zM19 17v4M17 19h4',
  },
} satisfies Record<string, Glyph>;

export type GlyphName = keyof typeof G;

/** Inner markup only, for decals and composites (24×24 space). */
export function glyphPaths(name: GlyphName, stroke = 'currentColor', fill = 'currentColor'): string {
  const g: Glyph = G[name];
  return `${g.f ? `<path d="${g.f}" fill="${fill}" fill-opacity=".18" stroke="none"/>` : ''}<path d="${g.l}" fill="none" stroke="${stroke}" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>`;
}

/** Standalone inline SVG; decorative unless a label is given. */
export function glyph(name: GlyphName, size = 24, label?: string, cls = 'glyph'): string {
  const a11y = label ? `role="img" aria-label="${label}"` : 'aria-hidden="true" focusable="false"';
  return `<svg class="${cls}" viewBox="0 0 24 24" width="${size}" height="${size}" ${a11y}>${glyphPaths(name)}</svg>`;
}
