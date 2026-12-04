/**
 * What a shared layer may still hold after a change to it failed.
 *
 * When a write or delete fails (or a circuit breaker skips it), the layer may
 * keep the value the change was meant to replace. Until the change is
 * repaired, reading that key from the layer would serve the old value, so
 * the key is remembered here and reads skip the layer for it. A pattern delete
 * that failed blocks every key it matches until whatever it should have
 * removed has expired. Past the bounds, the whole layer is distrusted for as
 * long as anything in it can live.
 */
import type { CacheKey } from '../types/index.js';
import { matchesPattern } from './pattern.js';

/** Keys a layer remembers as needing repair before it stops serving reads altogether. */
export const MAX_REPAIR_KEYS = 10_000;
/** Pattern deletes remembered for a layer that could not run them. */
export const MAX_BLOCKED_PATTERNS = 64;
/** How often failed changes are retried. */
export const REPAIR_INTERVAL_MS = 5_000;
/** Failed changes retried per layer at a time. */
export const REPAIR_BATCH = 128;

export interface RepairSetOptions {
  /** Keys remembered before the whole layer is distrusted. */
  maxKeys: number;
  /** Pattern deletes remembered before the whole layer is distrusted. */
  maxPatterns: number;
  /** How long the layer can keep a value: how long a block or distrust lasts. */
  longestTtlMs: () => number;
  /** Called when the whole layer becomes distrusted. */
  onDistrust?: () => void;
}

export class RepairSet<K extends CacheKey = string> implements Iterable<K> {
  private readonly keys = new Set<K>();
  private readonly patterns: { pattern: string; until: number }[] = [];
  private distrustedUntil = 0;

  constructor(private readonly options: RepairSetOptions) {}

  /** Keys waiting for repair. */
  get size(): number {
    return this.keys.size;
  }

  /** Until when no key may be read from the layer. */
  get untrustedUntil(): number {
    return this.distrustedUntil;
  }

  /** Whether nothing at all is tracked, so every read may use the layer. */
  get clean(): boolean {
    return this.keys.size === 0 && this.patterns.length === 0 && this.distrustedUntil === 0;
  }

  [Symbol.iterator](): Iterator<K> {
    return this.keys[Symbol.iterator]();
  }

  has(key: K): boolean {
    return this.keys.has(key);
  }

  /** The key's change was repaired, or a later change of it landed. */
  delete(key: K): boolean {
    return this.keys.size !== 0 && this.keys.delete(key);
  }

  /** Whether a read may use the layer for `key`. */
  readable(key: K, now = Date.now()): boolean {
    if (this.distrustedUntil !== 0) {
      if (this.distrustedUntil > now) return false;
      this.distrustedUntil = 0;
    }
    if (this.keys.size !== 0 && this.keys.has(key)) return false;
    const patterns = this.patterns;
    if (patterns.length !== 0) {
      const name = String(key);
      for (let i = patterns.length - 1; i >= 0; i--) {
        const blocked = patterns[i] as { pattern: string; until: number };
        if (blocked.until <= now) patterns.splice(i, 1);
        else if (matchesPattern(name, blocked.pattern)) return false;
      }
    }
    return true;
  }

  /** Remember a key whose write or delete failed. */
  mark(key: K): void {
    if (this.keys.size >= this.options.maxKeys && !this.keys.has(key)) {
      this.distrust();
      return;
    }
    this.keys.add(key);
  }

  /** Remember a pattern delete that failed. */
  blockPattern(pattern: string): void {
    if (this.patterns.length >= this.options.maxPatterns) {
      this.distrust();
      return;
    }
    this.patterns.push({ pattern, until: Date.now() + this.options.longestTtlMs() });
  }

  /**
   * Retry up to `batch` remembered keys by deleting them from the layer,
   * forgetting each one that succeeds. Stops at the first failure: the layer
   * is still unhealthy, and the rest wait for the next round.
   */
  async repairSome(remove: (key: K) => Promise<unknown>, batch = REPAIR_BATCH): Promise<void> {
    if (this.keys.size === 0) return;
    for (const key of [...this.keys].slice(0, batch)) {
      // A write that landed meanwhile has made this key current again.
      if (!this.keys.has(key)) continue;
      try {
        await remove(key);
      } catch {
        return;
      }
      this.keys.delete(key);
    }
  }

  /**
   * Retry the remembered pattern deletes, unblocking each one that succeeds.
   * For a layer that can delete by pattern but failed to; one that cannot
   * keeps its blocks until they expire.
   */
  async repairPatterns(remove: (pattern: string) => Promise<unknown>): Promise<void> {
    for (const blocked of [...this.patterns]) {
      try {
        await remove(blocked.pattern);
      } catch {
        return;
      }
      const index = this.patterns.indexOf(blocked);
      if (index !== -1) this.patterns.splice(index, 1);
    }
  }

  /** Stop reading the layer until everything it may hold has expired. */
  distrust(): void {
    this.distrustedUntil = Date.now() + this.options.longestTtlMs();
    this.keys.clear();
    this.patterns.length = 0;
    this.options.onDistrust?.();
  }
}
