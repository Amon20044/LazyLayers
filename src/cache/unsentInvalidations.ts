/**
 * Invalidations the event bus did not take.
 *
 * A publish that fails, or that an open circuit breaker skips, would leave
 * peers serving the value it was meant to invalidate until their copy
 * expires. Each one is remembered here and sent again once the bus takes
 * events, as a delete of the keys it named: peers drop their copy and read the
 * current value from L2 or the origin. A `set` is resent as a delete, because
 * the value it carried may be out of date by then. Past the bound, everything
 * collapses into one pattern delete of every key, which costs peers their
 * memory tier but never leaves them stale.
 */

/** Keys remembered before every peer is told to drop everything instead. */
export const MAX_UNSENT_KEYS = 10_000;
/** Pattern deletes remembered before every peer is told to drop everything instead. */
export const MAX_UNSENT_PATTERNS = 64;
/** How often unsent invalidations are retried while any are waiting. */
export const UNSENT_RETRY_MS = 250;
/** Keys per resent delete event. */
const KEYS_PER_EVENT = 256;

type KeyType = 'string' | 'number';
/** An invalidation to send again; the caller adds the id, source and time. */
export type Resend =
  | { type: 'del'; keys: string[]; keyTypes: KeyType[]; generation?: number }
  | { type: 'pattern'; pattern: string };

/** What an invalidation names: an event as published, or one handed back by `take`. */
type Invalidated =
  | { type: 'pattern'; pattern: string }
  | {
      type: 'del' | 'set';
      keys: readonly string[];
      keyTypes?: readonly KeyType[];
      generation?: number;
    };

export class UnsentInvalidations {
  /** Each key's type and generation, least recently invalidated first. */
  private readonly keys = new Map<string, { keyType: KeyType; generation?: number }>();
  private readonly patterns = new Set<string>();
  private everything = false;

  get empty(): boolean {
    return !this.everything && this.keys.size === 0 && this.patterns.size === 0;
  }

  /** Remember what `event` invalidated. Lease announcements carry nothing to resend. */
  add(event: Invalidated): void {
    if (this.everything) return;
    if (event.type === 'pattern') {
      if (event.pattern === '*' || this.patterns.size >= MAX_UNSENT_PATTERNS) this.dropEverything();
      else this.patterns.add(event.pattern);
      return;
    }
    for (const [index, name] of event.keys.entries()) {
      if (!this.keys.has(name) && this.keys.size >= MAX_UNSENT_KEYS) {
        this.dropEverything();
        return;
      }
      const keyType = event.keyTypes?.[index] ?? 'string';
      this.keys.delete(name);
      this.keys.set(
        name,
        event.generation === undefined ? { keyType } : { keyType, generation: event.generation },
      );
    }
  }

  /**
   * Hand over everything waiting as events to send, and forget it. Whatever
   * fails to send is given back with `add`.
   */
  take(): Resend[] {
    if (this.everything) {
      this.everything = false;
      return [{ type: 'pattern', pattern: '*' }];
    }
    const events: Resend[] = [...this.patterns].map((pattern) => ({ type: 'pattern', pattern }));
    let batch: { keys: string[]; keyTypes: KeyType[] } = { keys: [], keyTypes: [] };
    for (const [name, { keyType, generation }] of this.keys) {
      // A generation applies to the whole event, so those keys go one by one.
      if (generation !== undefined) {
        events.push({ type: 'del', keys: [name], keyTypes: [keyType], generation });
        continue;
      }
      batch.keys.push(name);
      batch.keyTypes.push(keyType);
      if (batch.keys.length === KEYS_PER_EVENT) {
        events.push({ type: 'del', ...batch });
        batch = { keys: [], keyTypes: [] };
      }
    }
    if (batch.keys.length > 0) events.push({ type: 'del', ...batch });
    this.keys.clear();
    this.patterns.clear();
    return events;
  }

  clear(): void {
    this.keys.clear();
    this.patterns.clear();
    this.everything = false;
  }

  private dropEverything(): void {
    this.keys.clear();
    this.patterns.clear();
    this.everything = true;
  }
}
