/**
 * npm downloads, counted from the 8.0.0 production release. Fetched at build
 * time so the number is in the static page; main.ts refreshes it in the
 * browser (api.npmjs.org allows cross-origin reads). The lifetime count is
 * kept for the tooltip and the accessible label only.
 */

export const PACKAGE = 'lazy-layers-cache';
/** 8.0.0 was published to npm on this day (`npm view lazy-layers-cache time`). */
export const SINCE = '2026-11-12';
/** The first public release, 0.0.1-alpha.0. */
export const FIRST = '2026-04-29';

export interface Downloads { since: number; lifetime: number; week: number }

const today = () => new Date().toISOString().slice(0, 10);

async function count(range: string): Promise<number> {
  const res = await fetch(`https://api.npmjs.org/downloads/point/${range}/${PACKAGE}`, {
    signal: AbortSignal.timeout(5_000),
  });
  if (!res.ok) throw new Error(`npm downloads: HTTP ${res.status}`);
  const body = (await res.json()) as { downloads?: unknown };
  if (typeof body.downloads !== 'number') throw new Error('npm downloads: no count');
  return body.downloads;
}

/** Null when the registry cannot be reached; the page then omits the count. */
export async function fetchDownloads(): Promise<Downloads | null> {
  try {
    const [since, lifetime, week] = await Promise.all([count(`${SINCE}:${today()}`), count(`${FIRST}:${today()}`), count('last-week')]);
    return { since, lifetime, week };
  } catch (err) {
    console.warn(`[lazylayers] ${(err as Error).message}; building without the download count`);
    return null;
  }
}

export const sinceLabel = 'Nov 12, 2026';
export const firstLabel = 'Apr 29, 2026';
