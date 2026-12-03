/**
 * Loader timeouts without a timer per load.
 *
 * Most loads read memory, a local cache or a fast store and settle before the
 * event loop turns. Arming a timer and an abort listener for each of them
 * would cost more than the load. So a load is only noted when it starts; one
 * shared `setImmediate` then arms the timer and the listener for the loads
 * still running when the event loop next turns, for whatever time each has
 * left. A load that settled first costs one array slot.
 *
 * A deadline is never moved: a timer armed late is armed for the remaining
 * time, and a load already past its deadline times out at once. An abort that
 * happens before arming is noticed when arming, on that same turn.
 */

export type LoadTimeoutReason = 'soft-timeout' | 'hard-timeout';

interface PendingLoad {
  settled: boolean;
  arm(): void;
}

/** Pending loads at which settled ones are compacted out before the next turn. */
const COMPACT_AT = 1024;

let pending: PendingLoad[] = [];
let scheduled = false;

function armPending(): void {
  scheduled = false;
  const loads = pending;
  pending = [];
  for (const load of loads) if (!load.settled) load.arm();
}

function track(load: PendingLoad): void {
  // A long stretch of microtasks never lets the event loop turn; keep only
  // what is still running so the list stays as small as the work in flight.
  if (pending.length >= COMPACT_AT) pending = pending.filter((entry) => !entry.settled);
  pending.push(load);
  if (!scheduled) {
    scheduled = true;
    setImmediate(armPending);
  }
}

/**
 * Settle with the loader's value, or, once `timeoutMs` have passed since this
 * call, reject with what `onTimeout` returns; it runs first, for its side
 * effects (aborting the loader, reporting the timeout). Rejects with the
 * loader's error, or with the signal's reason when it aborts, unless
 * `ignoreAbort` accepts that reason: a load the cache stopped waiting for on
 * close keeps its own deadline.
 */
export function withTimeout<V>(
  promise: Promise<V>,
  timeoutMs: number,
  signal: AbortSignal,
  ignoreAbort: (reason: unknown) => boolean,
  onTimeout: () => unknown,
): Promise<V> {
  const startedAt = performance.now();
  return new Promise<V>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = (): void => {
      if (!ignoreAbort(signal.reason) && claim()) reject(signal.reason);
    };
    const load: PendingLoad = {
      settled: false,
      arm() {
        if (signal.aborted) {
          onAbort();
          if (load.settled) return;
        } else {
          signal.addEventListener('abort', onAbort, { once: true });
        }
        const remainingMs = Math.max(0, timeoutMs - (performance.now() - startedAt));
        timer = setTimeout(() => {
          if (claim()) reject(onTimeout());
        }, remainingMs);
      },
    };
    /** Settle once: true for the first outcome, which also disarms the rest. */
    function claim(): boolean {
      if (load.settled) return false;
      load.settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
      }
      return true;
    }
    promise.then(
      (value) => {
        if (claim()) resolve(value);
      },
      (error: unknown) => {
        if (claim()) reject(error);
      },
    );
    track(load);
  });
}
