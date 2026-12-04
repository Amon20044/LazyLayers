/**
 * Telemetry adapters: send the cache's event stream anywhere (OpenTelemetry,
 * StatsD, a log pipeline, a test spy) without the cache depending on it.
 *
 * A telemetry adapter can never hurt the cache:
 * - Exceptions are caught, and a returned promise's rejection is handled, so
 *   nothing becomes an unhandled rejection.
 * - An adapter that keeps failing is suspended, then retried after a cooldown.
 * - `flush` and `close` run once on cache close, each bounded by a deadline.
 */
import type { CacheEvent, CacheEventHandler } from '../cache/events.js';

export type CacheEventType = CacheEvent['type'];

type MaybePromise<T> = T | Promise<T>;

/** Where cache events go. Only `name` and `onEvent` are required. */
export interface TelemetryAdapter {
  /** Shown in logs when the adapter fails. */
  name: string;
  /** Event types to receive. Default: every event. Filtering happens before `onEvent`. */
  events?: readonly CacheEventType[];
  /** Receives each event synchronously. Keep it fast: buffer and send in the background. */
  onEvent(event: CacheEvent): MaybePromise<void>;
  /** Send anything buffered. Called on cache close, with a deadline. */
  flush?(): MaybePromise<void>;
  /** Release resources. Called on cache close, after `flush`. */
  close?(): MaybePromise<void>;
}

/** Failures in a row before an adapter is suspended. */
const SUSPEND_AFTER_FAILURES = 50;
const SUSPEND_MS = 30_000;
const CLOSE_DEADLINE_MS = 1_000;

/**
 * Check a telemetry adapter's shape and freeze it. Throws `TypeError` for a
 * malformed one, at the call site, so a typo never reaches production silently.
 */
export function defineTelemetry(adapter: TelemetryAdapter): TelemetryAdapter {
  if (typeof adapter?.name !== 'string' || adapter.name === '') {
    throw new TypeError('defineTelemetry: name must be a non-empty string');
  }
  if (typeof adapter.onEvent !== 'function') {
    throw new TypeError(`defineTelemetry(${adapter.name}): onEvent must be a function`);
  }
  if (adapter.events !== undefined && !Array.isArray(adapter.events)) {
    throw new TypeError(`defineTelemetry(${adapter.name}): events must be an array of event types`);
  }
  return Object.freeze({ ...adapter });
}

export interface GuardedTelemetry {
  handler: CacheEventHandler;
  /** Flush and close the adapter, each bounded by a deadline. Never rejects. */
  shutdown(): Promise<void>;
}

/** Wrap an adapter so it is filtered, fault-isolated and suspendable. */
export function guardTelemetry(
  adapter: TelemetryAdapter,
  report: (message: string, error: unknown) => void,
): GuardedTelemetry {
  const wanted = adapter.events ? new Set<string>(adapter.events) : undefined;
  let failures = 0;
  let suspendedUntil = 0;

  const fail = (error: unknown) => {
    failures++;
    if (failures === 1) report(`telemetry adapter "${adapter.name}" failed`, error);
    if (failures >= SUSPEND_AFTER_FAILURES) {
      suspendedUntil = Date.now() + SUSPEND_MS;
      failures = 0;
      report(`telemetry adapter "${adapter.name}" suspended for ${SUSPEND_MS} ms`, error);
    }
  };

  const handler: CacheEventHandler = (event) => {
    if (wanted !== undefined && !wanted.has(event.type)) return;
    if (suspendedUntil !== 0) {
      if (Date.now() < suspendedUntil) return;
      suspendedUntil = 0;
    }
    try {
      const result = adapter.onEvent(event) as unknown;
      if (result !== undefined && typeof (result as Promise<void>).then === 'function') {
        (result as Promise<void>).then(() => {
          failures = 0;
        }, fail);
      } else {
        failures = 0;
      }
    } catch (error) {
      fail(error);
    }
  };

  const bounded = async (step: 'flush' | 'close') => {
    const call = adapter[step];
    if (typeof call !== 'function') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.resolve().then(() => call.call(adapter)),
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            report(
              `telemetry adapter "${adapter.name}" ${step} passed ${CLOSE_DEADLINE_MS} ms`,
              undefined,
            );
            resolve();
          }, CLOSE_DEADLINE_MS);
          timer.unref?.();
        }),
      ]);
    } catch (error) {
      report(`telemetry adapter "${adapter.name}" ${step} failed`, error);
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    handler,
    async shutdown() {
      await bounded('flush');
      await bounded('close');
    },
  };
}
