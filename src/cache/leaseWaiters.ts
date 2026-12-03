/**
 * Callers on this instance waiting for another instance's load, by key.
 *
 * A waiter sleeps until it is woken or its interval passes. It is woken when
 * this instance learns the key's lease is free or its value was stored: a
 * load on this instance finished, or a peer announced it over the event bus.
 * The interval is then only a fallback that catches a lost notification.
 */
export class LeaseWaiters {
  private readonly waiting = new Map<string, Set<() => void>>();

  /** Keys with at least one waiter. */
  get size(): number {
    return this.waiting.size;
  }

  /**
   * Resolve when `key` is woken or `ms` pass, whichever is first. Rejects
   * with the signal's reason when `signal` aborts.
   */
  wait(key: string, ms: number, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    return new Promise<void>((resolve, reject) => {
      let waiters = this.waiting.get(key);
      if (waiters === undefined) {
        waiters = new Set();
        this.waiting.set(key, waiters);
      }
      const settle = (): void => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        const current = this.waiting.get(key);
        if (current === undefined) return;
        current.delete(wake);
        if (current.size === 0) this.waiting.delete(key);
      };
      const wake = (): void => {
        settle();
        resolve();
      };
      const abort = (): void => {
        settle();
        reject(signal.reason);
      };
      const timer = setTimeout(wake, ms);
      waiters.add(wake);
      signal.addEventListener('abort', abort, { once: true });
    });
  }

  /** Wake every waiter for `key`. */
  wake(key: string): void {
    const waiters = this.waiting.get(key);
    if (waiters === undefined) return;
    this.waiting.delete(key);
    for (const wake of waiters) wake();
  }
}
