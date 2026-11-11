import type {
  CoordinationCounter,
  CoordinationCounterOptions,
  CoordinationOperation,
  CoordinationRow,
  CoordinationSetOptions,
  CoordinationStorage,
} from './types.js';

export const DEFAULT_COORDINATION_CACHE_BYTES = 32 * 1024 * 1024;

export interface CoordinationCoreOptions {
  now?: () => number;
  /** Byte budget of the in-memory cache tier (LRU). Default 32 MiB. */
  cacheBytes?: number;
}

/**
 * The synchronous coordination core: durable keys in `storage`, a byte cache tier in memory.
 * One owner runs it (a Durable Object, or one process), so every operation is atomic. Expired keys
 * read as absent; `purgeExpired()` removes them from storage.
 */
export interface CoordinationCore {
  get(key: string): string | null;
  mget(keys: string[]): (string | null)[];
  set(key: string, value: string, options?: CoordinationSetOptions): boolean;
  del(keys: string[]): number;
  delIfEquals(key: string, value: string): boolean;
  incr(key: string, options?: CoordinationCounterOptions): CoordinationCounter;
  pttl(key: string): number;
  cacheGet(key: string): Uint8Array | null;
  cacheSet(key: string, value: Uint8Array, ttlMs: number): boolean;
  cacheDelete(keys: string[]): number;
  cacheDeletePattern(pattern: string): number;
  cacheClear(): number;
  cacheSize(): number;
  /** Removes up to `limit` expired keys; returns whether more may remain. */
  purgeExpired(limit?: number): boolean;
  hasExpiring(): boolean;
  info(): { keys: number; cacheEntries: number; cacheBytes: number; cacheBudget: number };
  ping(): 'PONG';
}

/** Operations a remote caller may run (the Durable Object RPC surface). */
export const COORDINATION_OPERATIONS: ReadonlySet<CoordinationOperation> =
  new Set<CoordinationOperation>([
    'get',
    'mget',
    'set',
    'del',
    'delIfEquals',
    'incr',
    'pttl',
    'cacheGet',
    'cacheSet',
    'cacheDelete',
    'cacheDeletePattern',
    'cacheClear',
    'cacheSize',
    'info',
    'ping',
  ]);

/** Operations that may add an expiring key (a Durable Object schedules cleanup after them). */
export const COORDINATION_EXPIRING_WRITES: ReadonlySet<CoordinationOperation> =
  new Set<CoordinationOperation>(['set', 'incr']);

/** Read-only operations: safe to repeat after a transport error. */
export const COORDINATION_READS: ReadonlySet<CoordinationOperation> =
  new Set<CoordinationOperation>(['get', 'mget', 'pttl', 'cacheGet', 'cacheSize', 'info', 'ping']);

/** `*` matches any run of characters except line terminators; everything else is literal. */
export function coordinationPatternMatcher(pattern: string): (key: string) => boolean {
  if (pattern === '*') return () => true;
  if (!pattern.includes('*')) return (key) => key === pattern;
  const source = pattern
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('[^\\n\\r\\u2028\\u2029]*');
  const regex = new RegExp(`^${source}$`);
  return (key) => regex.test(key);
}

interface CacheEntry {
  value: Uint8Array;
  expiresAt: number;
  bytes: number;
}

function assertKey(key: unknown): asserts key is string {
  if (typeof key !== 'string' || key.length === 0)
    throw new TypeError('coordination key must be a non-empty string');
}

function positive(ms: unknown): number | undefined {
  const n = Number(ms);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

export function createCoordinationCore(
  storage: CoordinationStorage,
  options: CoordinationCoreOptions = {},
): CoordinationCore {
  const now = options.now ?? Date.now;
  const cacheBudget = options.cacheBytes ?? DEFAULT_COORDINATION_CACHE_BYTES;
  if (!Number.isSafeInteger(cacheBudget) || cacheBudget < 0)
    throw new RangeError('cacheBytes must be a non-negative safe integer');

  const cache = new Map<string, CacheEntry>();
  let cacheUsed = 0;

  const live = (row: CoordinationRow | null, t: number): row is CoordinationRow =>
    row !== null && (row.exp === null || row.exp > t);
  const expiry = (ttlMs: unknown, t: number): number | null => {
    const ms = positive(ttlMs);
    return ms === undefined ? null : t + ms;
  };

  function cacheRemove(key: string): boolean {
    const entry = cache.get(key);
    if (!entry) return false;
    cache.delete(key);
    cacheUsed -= entry.bytes;
    return true;
  }

  const core: CoordinationCore = {
    get(key) {
      assertKey(key);
      const row = storage.read(key);
      return live(row, now()) ? row.v : null;
    },

    mget(keys) {
      return keys.map((key) => core.get(key));
    },

    set(key, value, { ttlMs, ifAbsent = false } = {}) {
      assertKey(key);
      const t = now();
      if (ifAbsent && live(storage.read(key), t)) return false;
      storage.write(key, String(value), expiry(ttlMs, t));
      return true;
    },

    del(keys) {
      const t = now();
      let removed = 0;
      for (const key of keys) {
        assertKey(key);
        const row = storage.read(key);
        if (!row) continue;
        storage.remove(key);
        if (live(row, t)) removed++;
      }
      return removed;
    },

    delIfEquals(key, value) {
      assertKey(key);
      const row = storage.read(key);
      if (!live(row, now()) || row.v !== String(value)) return false;
      storage.remove(key);
      return true;
    },

    incr(key, { by = 1, ttlMs } = {}) {
      assertKey(key);
      if (!Number.isSafeInteger(by)) throw new TypeError('incr "by" must be a safe integer');
      const t = now();
      const row = storage.read(key);
      const isLive = live(row, t);
      const current = isLive ? Number(row.v) : 0;
      if (!Number.isSafeInteger(current))
        throw new TypeError(`coordination value of "${key}" is not an integer`);
      const value = current + by;
      const exp = isLive ? row.exp : expiry(ttlMs, t);
      storage.write(key, String(value), exp);
      return { value, expiresAt: exp };
    },

    pttl(key) {
      assertKey(key);
      const t = now();
      const row = storage.read(key);
      if (!live(row, t)) return -2;
      return row.exp === null ? -1 : row.exp - t;
    },

    cacheGet(key) {
      const entry = cache.get(key);
      if (!entry) return null;
      if (entry.expiresAt <= now()) {
        cacheRemove(key);
        return null;
      }
      cache.delete(key); // most recently used goes last
      cache.set(key, entry);
      return entry.value;
    },

    cacheSet(key, value, ttlMs) {
      assertKey(key);
      if (!(value instanceof Uint8Array))
        throw new TypeError('cache tier values must be Uint8Array');
      cacheRemove(key);
      const bytes = value.byteLength + key.length * 2 + 64;
      if (bytes > cacheBudget) return false;
      cache.set(key, { value, expiresAt: now() + (positive(ttlMs) ?? 1), bytes });
      cacheUsed += bytes;
      for (const oldest of cache.keys()) {
        if (cacheUsed <= cacheBudget) break;
        cacheRemove(oldest);
      }
      return true;
    },

    cacheDelete(keys) {
      let removed = 0;
      for (const key of keys) if (cacheRemove(key)) removed++;
      return removed;
    },

    cacheDeletePattern(pattern) {
      const matches = coordinationPatternMatcher(pattern);
      let removed = 0;
      for (const key of [...cache.keys()]) if (matches(key) && cacheRemove(key)) removed++;
      return removed;
    },

    cacheClear() {
      const removed = cache.size;
      cache.clear();
      cacheUsed = 0;
      return removed;
    },

    cacheSize() {
      const t = now();
      for (const [key, entry] of [...cache.entries()]) if (entry.expiresAt <= t) cacheRemove(key);
      return cache.size;
    },

    purgeExpired(limit = 1000) {
      return storage.purge(now(), limit) >= limit;
    },

    hasExpiring() {
      return storage.hasExpiring();
    },

    info() {
      return {
        keys: storage.count(),
        cacheEntries: cache.size,
        cacheBytes: cacheUsed,
        cacheBudget,
      };
    },

    ping() {
      return 'PONG';
    },
  };

  return core;
}
