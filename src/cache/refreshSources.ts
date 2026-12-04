/**
 * Event-driven refresh: sources that tell the cache a key should be reloaded
 * now, such as a Redis keyspace notification that the key expired, a
 * database change stream, or a webhook.
 *
 * A source only names keys. The cache reloads a key only when it was
 * registered with `cache.keepFresh(key, loader)`, through the same path as an
 * early refresh: one reload per key at a time, through the origin gate, and,
 * with a shared layer that leases, one reload per fleet while the other
 * servers wait for its result.
 */
import { settleWithin } from '../utils/failOpen.js';

/** Stops a source. May return a promise; the cache waits for it at most one second. */
export type RefreshStop = () => unknown;

export interface RefreshSource {
  /** Shown in logs. */
  readonly name?: string;
  /**
   * True when every key the source names has just left the shared layer: it
   * expired or was evicted there. A value found in that layer afterwards was
   * then stored since, by another server reloading the key for the same
   * signal, and a server whose signal arrived later uses it instead of
   * loading the key again. Leave it unset for sources that report changes,
   * such as a change stream: the shared layer still holds the old value, so
   * every signal reloads.
   */
  readonly reportsRemovals?: boolean;
  /** Start calling `onKey` with keys to reload. Returns how to stop. */
  subscribe(onKey: (key: string) => void): RefreshStop | Promise<RefreshStop>;
}

export interface RefreshOptions {
  /** Where reload signals come from. `cache.refresh(key)` works without any. */
  sources?: RefreshSource | readonly RefreshSource[];
  /** Keys `keepFresh` may register. Default 10,000. */
  maxKeys?: number;
}

/** Type a refresh source and check its shape. */
export function defineRefreshSource<T extends RefreshSource>(source: T): T {
  if (typeof source?.subscribe !== 'function') {
    throw new TypeError('A refresh source needs a subscribe(onKey) function');
  }
  return source;
}

const STOP_DEADLINE_MS = 1_000;

type Report = (message: string, fields: Record<string, unknown>) => void;

/**
 * Subscribe to every source. A source that throws, rejects or returns no stop
 * function is reported and left out; the cache works without it. Returns a
 * function that stops every source, each bounded to one second.
 */
export function startRefreshSources(
  sources: RefreshOptions['sources'],
  onKey: (key: string, source: RefreshSource) => void,
  report: Report,
): () => Promise<void> {
  const list: readonly RefreshSource[] =
    sources === undefined ? [] : Array.isArray(sources) ? sources : [sources as RefreshSource];
  for (const source of list) defineRefreshSource(source);
  const stops = new Map<RefreshStop, RefreshSource>();
  let closed = false;
  const deliverFrom =
    (source: RefreshSource) =>
    (key: unknown): void => {
      if (closed || typeof key !== 'string') return;
      try {
        onKey(key, source);
      } catch (error) {
        report('refresh signal could not be handled', { key, error });
      }
    };
  const stopOne = (source: RefreshSource, stop: RefreshStop): Promise<unknown> =>
    settleWithin(stop, STOP_DEADLINE_MS, (error) =>
      report('refresh source failed to stop', { source: source.name, error }),
    );
  const pending = list.map((source) =>
    Promise.resolve()
      .then(() => source.subscribe(deliverFrom(source)))
      .then(
        (stop) => {
          if (typeof stop !== 'function') {
            report('refresh source returned no stop function', { source: source.name });
            return;
          }
          if (closed) return stopOne(source, stop);
          stops.set(stop, source);
        },
        (error: unknown) =>
          report('refresh source failed to start; keys it names are not reloaded early', {
            source: source.name,
            error,
          }),
      ),
  );
  return async () => {
    closed = true;
    await Promise.all(pending);
    await Promise.all([...stops].map(([stop, source]) => stopOne(source, stop)));
    stops.clear();
  };
}
