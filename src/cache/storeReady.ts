/**
 * Listen for a store's client reconnecting, where the store can tell
 * (`ReadyNotifyingStore`). A store that cannot, or whose listener throws,
 * leaves the cache on its breaker's backoff as before.
 */
import type { ReadyNotifyingStore } from '../types/core.types.js';

/** Returns a function that stops listening; it never throws. */
export function onStoreReady(
  store: unknown,
  listener: () => void,
  report: (error: unknown) => void,
): () => void {
  const subscribe = (store as Partial<ReadyNotifyingStore> | undefined)?.onReady;
  if (typeof subscribe !== 'function') return () => {};
  const guarded = () => {
    try {
      listener();
    } catch (error) {
      report(error);
    }
  };
  try {
    const remove = subscribe.call(store, guarded);
    if (typeof remove !== 'function') return () => {};
    return () => {
      try {
        remove();
      } catch (error) {
        report(error);
      }
    };
  } catch (error) {
    report(error);
    return () => {};
  }
}
