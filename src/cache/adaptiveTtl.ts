/**
 * Adaptive TTL: size each key's TTL to how often its value really changes.
 *
 * Every write of a key is compared with the previous one by fingerprint. When
 * the value changed, the time since the last change feeds a moving average
 * of the key's change interval. The next TTL is `factor` times that interval,
 * or times how long the value has now been unchanged when that is longer, so
 * a key that stopped changing earns a longer TTL and one that changes often
 * a shorter one. The result is clamped to `[minMs, maxMs]`.
 *
 * Until a key has changed once there is nothing to learn from: it gets the
 * cache's own TTL, raised as the value stays the same. Each process learns
 * from its own writes and loads. History is kept for at most `maxKeys` keys,
 * least recently written first out, so memory is bounded.
 */

export interface AdaptiveTtlOptions {
  /** Shortest TTL, in milliseconds. Default 1,000. */
  minMs?: number;
  /** Longest TTL, in milliseconds. Default 3,600,000 (one hour). */
  maxMs?: number;
  /**
   * Share of the observed change interval used as TTL, above 0 and at most
   * 1. Lower serves fewer stale reads and loads more often. Default 0.5.
   */
  factor?: number;
  /** Keys whose history is kept. Default 10,000. */
  maxKeys?: number;
  /**
   * Identifies a value's content, such as a version or `updatedAt`. Two
   * writes with the same fingerprint count as unchanged. Default: a 53-bit
   * hash of the encoded value.
   */
  fingerprint?: (value: unknown) => string | number | bigint;
}

export type Fingerprint = string | number | bigint;

interface KeyHistory {
  fingerprint: Fingerprint;
  /** When the value last changed (or was first seen), from `Date.now()`. */
  changedAt: number;
  /** Moving average of the time between changes; undefined until one is seen. */
  intervalMs: number | undefined;
  /** TTL chosen for the latest write. */
  ttlMs: number;
}

/** Weight of the newest interval in the moving average. */
const SMOOTHING = 0.3;

function bounded(name: string, value: number, min: number, max: number): number {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`adaptiveTtl.${name} must be a number from ${min} to ${max}`);
  }
  return value;
}

export class AdaptiveTtl {
  readonly minMs: number;
  readonly maxMs: number;
  readonly factor: number;
  readonly maxKeys: number;
  readonly fingerprint: ((value: unknown) => Fingerprint) | undefined;
  private readonly history = new Map<string, KeyHistory>();

  constructor(options: AdaptiveTtlOptions = {}) {
    this.minMs = bounded('minMs', options.minMs ?? 1_000, 1, Number.MAX_SAFE_INTEGER);
    this.maxMs = bounded('maxMs', options.maxMs ?? 3_600_000, this.minMs, Number.MAX_SAFE_INTEGER);
    const factor = options.factor ?? 0.5;
    if (!Number.isFinite(factor) || factor <= 0 || factor > 1) {
      throw new RangeError('adaptiveTtl.factor must be above 0 and at most 1');
    }
    this.factor = factor;
    const maxKeys = options.maxKeys ?? 10_000;
    if (!Number.isSafeInteger(maxKeys) || maxKeys < 1) {
      throw new RangeError('adaptiveTtl.maxKeys must be a whole number of at least 1');
    }
    this.maxKeys = maxKeys;
    if (options.fingerprint !== undefined && typeof options.fingerprint !== 'function') {
      throw new TypeError('adaptiveTtl.fingerprint must be a function');
    }
    this.fingerprint = options.fingerprint;
  }

  /** Keys with a history. */
  get size(): number {
    return this.history.size;
  }

  /**
   * Record a write of `key` with `fingerprint` and return the TTL it should
   * use. `baseMs` is the TTL the cache would use without adaptation.
   */
  next(key: string, fingerprint: Fingerprint, baseMs: number, now = Date.now()): number {
    const previous = this.history.get(key);
    let entry: KeyHistory;
    if (previous === undefined) {
      entry = { fingerprint, changedAt: now, intervalMs: undefined, ttlMs: 0 };
    } else {
      // Re-inserting moves the key to the end: the least recently written leave first.
      this.history.delete(key);
      entry = previous;
      if (previous.fingerprint !== fingerprint) {
        const intervalMs = Math.max(0, now - previous.changedAt);
        entry.intervalMs =
          previous.intervalMs === undefined
            ? intervalMs
            : SMOOTHING * intervalMs + (1 - SMOOTHING) * previous.intervalMs;
        entry.fingerprint = fingerprint;
        entry.changedAt = now;
      }
    }
    const unchangedMs = now - entry.changedAt;
    const raw =
      entry.intervalMs === undefined
        ? Math.max(baseMs, this.factor * unchangedMs)
        : this.factor * Math.max(entry.intervalMs, unchangedMs);
    entry.ttlMs = Math.round(Math.min(this.maxMs, Math.max(this.minMs, raw)));
    this.history.set(key, entry);
    if (this.history.size > this.maxKeys) {
      const oldest = this.history.keys().next().value;
      if (oldest !== undefined) this.history.delete(oldest);
    }
    return entry.ttlMs;
  }

  /** TTL chosen for the latest write of `key`, if it has a history. */
  lastTtl(key: string): number | undefined {
    return this.history.get(key)?.ttlMs;
  }

  clear(): void {
    this.history.clear();
  }
}

/**
 * A 53-bit fingerprint of `bytes`: two 32-bit FNV-1a variants with different
 * seeds, combined into one safe integer. Allocates nothing. Not
 * cryptographic; a collision only makes one change look like no change.
 */
export function fingerprintBytes(bytes: Uint8Array): number {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ bytes.length;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i] as number;
    a = Math.imul(a ^ byte, 0x01000193);
    b = Math.imul(b ^ byte, 0x5bd1e995);
  }
  return (a >>> 0) * 0x200000 + ((b >>> 0) & 0x1fffff);
}
