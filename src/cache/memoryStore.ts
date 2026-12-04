import { coarseNow } from '../memory/coarseClock.js';
import { warnLog } from '../utils/debugLog.js';
import { deepFreeze } from '../memory/deepFreeze.js';
import { keyHash32 } from '../memory/keyHash.js';
import { estimateHeapBytes } from '../memory/sizeEstimate.js';
import {
  describeEncodedEntry,
  describeReferenceEntry,
  inspectionPage,
} from '../memory/inspection.js';
import {
  FREQUENCY_SKETCH_BYTES,
  FrequencySketch,
  sketchIndexOfHash,
} from '../memory/frequencySketch.js';
import { guardEvictionPolicy } from '../memory/policies/guard.js';
import { resolveEvictionPolicy } from '../memory/policies/registry.js';
import type { EvictionPolicy } from '../memory/policies/types.js';
import { SlotTable } from '../memory/slotTable.js';
import type {
  CacheKey,
  CacheOptions,
  EncodedCacheStore,
  InspectableStore,
  KeyInspection,
  StoreDescription,
  StoreInspectOptions,
  StoreInspection,
} from '../types/index.js';
import {
  decodeCacheRecord,
  decodeTrustedRecord,
  encodeWithStats,
  measureEncodedBytes,
  type SerializedCacheValue,
  type SerializeOptions,
  serializeWithStats,
  sizeSavings,
  UNDECODABLE,
} from '../utils/serializer.js';
import { type ResolvedDecodeLimits, resolveDecodeLimits } from '../utils/serializerPolicy.js';
import { DEFAULT_CACHE_TTL_MS, DEFAULT_L1_MAX_ENTRIES } from './defaults.js';
import type { TagStamp } from './tags.js';
import { getDefaultMemoryBudget, type MemoryBudget } from './memoryBudget.js';
import { matchesPattern } from './pattern.js';

/** Options for calls that pass none, shared so a call allocates nothing. */
const NO_OPTIONS: CacheOptions = Object.freeze({});

/**
 * Bytes charged per entry on top of the encoded value and the key. Covers the
 * owned Buffer object, the index map entry and the slot arrays.
 */
const ENTRY_OVERHEAD_BYTES = 160;

/**
 * Encoded records up to this size are kept as one-byte strings, one
 * character per byte. V8 holds such a string inline on the heap behind a
 * 16-byte header; a Buffer costs about 200 bytes of objects and a separate
 * native allocation. Strings are immutable, so a stored record can still be
 * shared without copying. Larger records keep a Buffer, whose overhead is
 * then a small share of the entry.
 */
const COMPACT_RECORD_BYTES = 2048;

/**
 * Bytes charged per compact entry on top of its record and key: the string
 * header, the index map entry and the slot arrays.
 */
const COMPACT_ENTRY_OVERHEAD_BYTES = 96;

/**
 * Where a compact record is decoded from. Decoding is synchronous and copies
 * binary fields, so one buffer serves every read of every store, and msgpackr
 * keeps a single DataView over it instead of one per stored record.
 */
const SCRATCH = Buffer.allocUnsafeSlow(COMPACT_RECORD_BYTES);

/** The bytes of a stored record: a compact string is copied into a new Buffer. */
function recordBytes(stored: Buffer | string): Buffer {
  return typeof stored === 'string' ? Buffer.from(stored, 'latin1') : stored;
}

/** Evictions one write may perform to make room, so a write never does unbounded work. */
const MAX_EVICTIONS_PER_WRITE = 16;

/** Slots one write inspects for expired entries, so dead entries release bytes without pressure. */
const EXPIRY_SWEEP_SLOTS_PER_WRITE = 16;

/** Victims admission control compares a new entry against. */
const ADMISSION_SAMPLE_SIZE = 8;

/** Default largest single entry, before the budget-derived limit. */
const DEFAULT_MAX_ENTRY_BYTES = 16 * 1024 * 1024;

/** Outcome of {@link MemoryStore.makeRoom}. */
const REJECTED = -1;
const INSERTED = 0;
const REPLACED = 1;
type RoomOutcome = typeof REJECTED | typeof INSERTED | typeof REPLACED;

/**
 * How the built-in L1 keeps values.
 *
 * - `encoded`: in HC1 wire form. Every read decodes a private copy, so callers
 *   can never affect each other or the cache, and byte accounting is exact.
 * - `reference`: the object itself. A read returns the same object to every
 *   caller with no decoding, which is several times faster. Callers must
 *   treat returned values as read-only; see `freezeValues`.
 */
export type L1ValueMode = 'encoded' | 'reference';

export interface MemoryStoreStats {
  retainedBytes: number;
  entries: number;
  admitted: number;
  rejected: number;
  /** Name of the eviction policy, for example `lru` or `sieve`. */
  policy: string;
  /** Counters reported by the eviction policy. */
  policyStats: Readonly<Record<string, number>>;
  budget: ReturnType<MemoryBudget['snapshot']>;
}

/** What `getEncoded` returns: a private copy of the stored bytes and the remaining TTL. */
export interface EncodedEntry {
  buffer: Buffer;
  ttlRemainingMs: number;
  originalBytes?: number;
}

/** Expiry times use a cached monotonic clock; reading the real one costs ~40 ns per lookup. */
const now = coarseNow;

/**
 * Package-internal write for bytes that are known to be well formed: encoded by
 * this package's serializer, or already decoded successfully once. Such entries
 * skip structural validation on every later read. Not exported from the
 * package entry points.
 */
export const storeTrustedEncoded: unique symbol = Symbol('lazy-layers.storeTrustedEncoded');

/**
 * Package-internal write of an already-decoded value. In `reference` mode the
 * object is stored as is; in `encoded` mode it is encoded first.
 * `payloadBytes`, when known, is the value's encoded size and saves measuring it.
 */
export const storeReference: unique symbol = Symbol('lazy-layers.storeReference');

/**
 * Package-internal: refresh the entry under a key early, `delayMs` from now.
 * Read back through {@link MemoryStore.lastReadRefreshAt}. See `earlyRefresh`.
 */
export const setRefreshIn: unique symbol = Symbol('lazy-layers.setRefreshIn');

/**
 * Package-internal: move a refresh that is due, because the last one did not
 * replace the entry, to halfway between now and the entry's expiry.
 */
export const deferRefresh: unique symbol = Symbol('lazy-layers.deferRefresh');

/**
 * Package-internal: attach the tag stamp of the value just written under a
 * key. Read back through {@link MemoryStore.lastReadTags}. See `tags`.
 */
export const setTags: unique symbol = Symbol('lazy-layers.setTags');

/**
 * Why an entry left the store.
 *
 * - `expired`: its TTL passed.
 * - `evicted`: the policy chose it because the store held `maxEntries`.
 * - `reclaimed`: it was removed to free bytes, for a write or under memory
 *   pressure. Keeping a copy of it elsewhere would defeat the purpose.
 * - `deleted`: removed on request (delete, invalidation, corrupt record).
 * - `replaced`: overwritten by a new value for the same key.
 */
export type RemovalReason = 'expired' | 'evicted' | 'reclaimed' | 'deleted' | 'replaced';

/**
 * Package-internal hook, called after an entry leaves for any reason except
 * clear() and close(). `stored` is the stored bytes (`encoded` mode) or the
 * value itself (`reference` mode); it is immutable and may be retained.
 * `expiresAt` is on the store's monotonic clock ({@link coarseNow}).
 */
export type RemovalListener<K> = (
  key: K,
  stored: unknown,
  payloadBytes: number,
  expiresAt: number,
  reason: RemovalReason,
  /** True when the entry carried tags. */
  tagged: boolean,
) => void;

/** Symbol under which a package-internal {@link RemovalListener} is installed. */
export const removalListener: unique symbol = Symbol('lazy-layers.removalListener');

/**
 * Package-internal: receives the one report a failing custom eviction policy
 * makes before the store falls back to insertion order. Without a listener
 * the report goes to the package logger.
 */
export const policyFailureListener: unique symbol = Symbol('lazy-layers.policyFailureListener');

/**
 * The built-in L1: encoded values in process memory, bounded by entry count
 * and by a byte budget shared with every other store in the process.
 *
 * Values are kept in their HC1 wire encoding, so each caller gets its own
 * decoded copy and byte accounting is exact. The eviction order comes from a
 * pluggable {@link EvictionPolicy} (`levels.L1.policy`, S3-FIFO by default).
 *
 * The byte ledger is an accounting of what the cache stores. It is not a
 * process memory limit.
 */
export class MemoryStore<K extends CacheKey, V>
  implements EncodedCacheStore<K, V>, InspectableStore
{
  readonly encodedFormat = 'lazy-layers-hc1' as const;
  readonly memoryBudget: MemoryBudget;

  /** How values are kept; see {@link L1ValueMode}. */
  readonly valueMode: L1ValueMode;

  /** Stored bytes (`encoded` mode) or the values themselves (`reference` mode). */
  private readonly table: SlotTable<K, unknown>;
  /** Uncompressed size of each entry, or 0 when unknown. */
  private originalBytes: Uint32Array;
  /** 1 when the slot's bytes are known to be well formed; see {@link storeTrustedEncoded}. */
  private trusted: Uint8Array;
  /** The admission sketch counter of each resident key, so hits do not hash the key again. */
  private sketchSlots: Uint16Array;
  /** When each slot's entry should be refreshed early, or 0. Allocated on first use. */
  private refreshAt: Float64Array | undefined;
  /** The tag stamp of each slot's entry, if it has tags. Allocated on first use. */
  private tagStamps: (TagStamp | undefined)[] | undefined;
  private readonly policy: EvictionPolicy;
  private readonly maxEntries: number;
  private readonly maxEntryBytes: number | undefined;
  private readonly admissionEnabled: boolean;
  private readonly decodeLimits: ResolvedDecodeLimits;
  private readonly sizeOf: 'estimate' | 'encoded' | ((value: unknown) => number);
  private readonly freezeValues: boolean;
  private readonly unregister: () => void;
  private sketch: FrequencySketch | undefined;
  private sweepCursor = 1;
  /**
   * No entry expires before this time, so the write-time sweep can skip work
   * until the clock reaches it. Lowered on every insert; raised to the exact
   * minimum each time a sweep completes a full pass over the slots.
   */
  private earliestExpiry = Number.POSITIVE_INFINITY;
  /** Lowest expiry seen in the current sweep pass, and among entries inserted during it. */
  private passEarliestExpiry = Number.POSITIVE_INFINITY;
  private evictionClock = 0;
  /**
   * The key of the last miss and its {@link keyHash32}. A miss is usually
   * followed by a write of the same key, which then does not hash it again.
   */
  private lastMissKey: K | undefined;
  private lastMissHash = 0;
  private bytes = 0;
  private rejected = 0;
  private admitted = 0;
  private closed = false;

  /** Allocated once so eviction does not create a closure per call. */
  private readonly isExpiredSlot = (slot: number): boolean =>
    (this.table.expiresAt[slot] as number) <= this.evictionClock;

  constructor(private readonly options: CacheOptions = {}) {
    const l1 = options.levels?.L1;
    this.decodeLimits = resolveDecodeLimits(options.decodeLimits);
    this.memoryBudget = options.memoryBudget ?? sharedBudgetFor(options);
    this.maxEntries = validateMaxEntries(l1?.maxEntries ?? DEFAULT_L1_MAX_ENTRIES);
    this.maxEntryBytes = validateMaxEntryBytes(l1?.admission?.maxEntryBytes);
    this.admissionEnabled = l1?.admission?.enabled !== false;
    this.valueMode = validateValueMode(l1?.valueMode);
    this.sizeOf = validateSizeOf(l1?.sizeOf);
    this.freezeValues =
      this.valueMode === 'reference' && (l1?.freezeValues ?? process.env.NODE_ENV !== 'production');
    this.ttl({});

    const createPolicy = resolveEvictionPolicy(l1?.policy);
    this.table = new SlotTable<K, unknown>(this.maxEntries, (capacity) => this.growSlots(capacity));
    this.originalBytes = new Uint32Array(this.table.capacity);
    this.trusted = new Uint8Array(this.table.capacity);
    this.policy = guardEvictionPolicy(
      createPolicy(this.table.capacity),
      this.table.capacity,
      (message, error) => {
        const listener = this[policyFailureListener];
        if (listener !== undefined) listener(message, error);
        else warnLog(message, { error: error instanceof Error ? error.message : String(error) });
      },
    );

    // The sketch only informs admission; without admission it would be pure cost.
    if (this.admissionEnabled && this.memoryBudget.tryReserve(FREQUENCY_SKETCH_BYTES, 'metadata')) {
      this.sketch = new FrequencySketch();
    }
    // Each entry's sketch index, kept only when there is a sketch to index.
    this.sketchSlots = new Uint16Array(this.sketch === undefined ? 0 : this.table.capacity);
    this.unregister = this.memoryBudget.register(() => this.evictOne('reclaimed'));
  }

  /**
   * The stored record of the entry returned by the last successful
   * {@link getSync}, or undefined: a Buffer, or for a small record a one-byte
   * string holding its bytes. Package-internal. The store never modifies it,
   * so it may be shared, but a Buffer must not be written. Valid until the
   * next call into the store.
   */
  lastReadStored: Buffer | string | undefined;

  /**
   * Encoded (uncompressed) size of the entry returned by the last successful
   * {@link getSync}, or 0 when unknown. Package-internal, like {@link lastReadStored}.
   */
  lastReadBytes = 0;

  /**
   * Early-refresh time of the entry returned by the last successful
   * {@link getSync}, on the `coarseNow()` clock, or 0 when none was set.
   * Package-internal, like {@link lastReadStored}.
   */
  lastReadRefreshAt = 0;

  /**
   * Tag stamp of the entry returned by the last successful {@link getSync},
   * or undefined when it has no tags. Package-internal, like
   * {@link lastReadStored}.
   */
  /** The slot of the last insertion, so asking about it right after needs no lookup. */
  private lastInsertedSlot = 0;
  lastReadTags: TagStamp | undefined;

  /** See {@link RemovalListener}. At most one; package-internal. */
  [removalListener]: RemovalListener<K> | undefined;
  [policyFailureListener]: ((message: string, error: unknown) => void) | undefined;

  /** Name of the configured eviction policy. */
  get policyName(): string {
    return this.policy.name;
  }

  describe(): StoreDescription {
    return {
      kind: 'memory',
      label: `In-process memory (${this.policy.name}, ${this.valueMode})`,
      details: {
        policy: this.policy.name,
        valueMode: this.valueMode,
        maxEntries: this.maxEntries,
        admission: this.admissionEnabled,
      },
    };
  }

  async set(key: K, value: V, options: CacheOptions = NO_OPTIONS): Promise<void> {
    this.setSync(key, value, options);
  }

  /**
   * Synchronous {@link set}: stores the value before it returns, with no
   * promise, for callers that use the store directly as an in-process cache.
   * Throws where `set` would reject.
   */
  setSync(key: K, value: V, options: CacheOptions = NO_OPTIONS): void {
    if (this.closed) return;
    this.ttl(options);
    if (value === undefined) {
      this.removeKey(key);
      return;
    }
    if (this.valueMode === 'reference') {
      this.storeValue(key, value, options, undefined);
      return;
    }

    let encoded: SerializedCacheValue;
    try {
      encoded = encodeWithStats(value, this.codecOptions(options));
    } catch {
      this.removeKey(key);
      this.rejected += 1;
      return;
    }
    this.storeEncoded(key, encoded.buffer, options, encoded.originalBytes, true);
  }

  async setEncoded(
    key: K,
    buffer: Uint8Array,
    options: CacheOptions = {},
    originalBytes?: number,
  ): Promise<void> {
    if (this.valueMode === 'reference') {
      const decoded = decodeCacheRecord(buffer, this.decodeLimits);
      if (!decoded.hit) {
        this.removeKey(key);
        this.rejected += 1;
        return;
      }
      this.storeValue(key, decoded.value, options, originalBytes ?? buffer.byteLength);
      return;
    }
    this.storeEncoded(key, buffer, options, originalBytes, false);
  }

  /** See {@link storeTrustedEncoded}. Synchronous: the entry is committed when this returns. */
  [storeTrustedEncoded](
    key: K,
    buffer: Uint8Array,
    options: CacheOptions = {},
    originalBytes?: number,
  ): void {
    if (this.valueMode === 'reference') {
      const value = decodeTrustedRecord(
        Buffer.isBuffer(buffer)
          ? buffer
          : Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength),
        this.decodeLimits.maxDecodedBytes,
      );
      if (value === UNDECODABLE) {
        this.removeKey(key);
        this.rejected += 1;
        return;
      }
      this.storeValue(key, value, options, originalBytes ?? buffer.byteLength);
      return;
    }
    this.storeEncoded(key, buffer, options, originalBytes, true);
  }

  /** See {@link storeReference}. Synchronous: the entry is committed when this returns. */
  [setRefreshIn](key: K, delayMs: number): void {
    const slot = this.liveSlot(key, false);
    if (slot === 0) return;
    this.refreshAt ??= new Float64Array(this.table.capacity);
    this.refreshAt[slot] = Math.max(1, now() + Math.max(0, delayMs));
  }

  [setTags](key: K, stamp: TagStamp): void {
    const slot = this.liveSlot(key, false);
    if (slot === 0) return;
    this.tagStamps ??= [];
    this.tagStamps[slot] = stamp;
  }

  [deferRefresh](key: K): void {
    const refreshAt = this.refreshAt;
    if (refreshAt === undefined) return;
    const slot = this.liveSlot(key, false);
    const due = refreshAt[slot] as number;
    const clock = now();
    if (slot === 0 || due === 0 || due > clock) return;
    const untilExpiry = (this.table.expiresAt[slot] as number) - clock;
    refreshAt[slot] = clock + Math.max(1, untilExpiry / 2);
  }

  [storeReference](key: K, value: V, options: CacheOptions = {}, payloadBytes?: number): void {
    if (this.closed) return;
    this.ttl(options);
    if (value === undefined) {
      this.removeKey(key);
      return;
    }
    if (this.valueMode === 'reference') {
      this.storeValue(key, value, options, payloadBytes);
      return;
    }
    let encoded: SerializedCacheValue;
    try {
      encoded = encodeWithStats(value, this.codecOptions(options));
    } catch {
      this.removeKey(key);
      this.rejected += 1;
      return;
    }
    this.storeEncoded(key, encoded.buffer, options, encoded.originalBytes, true);
  }

  async get(key: K): Promise<V | undefined> {
    return this.getSync(key);
  }

  /**
   * Synchronous {@link get}. Never touches anything but process memory.
   *
   * Trusted entries decode directly from the stored bytes. Other entries are
   * fully validated on their first read and trusted afterwards; a record that
   * fails validation is removed and reads as a miss.
   */
  getSync(key: K): V | undefined {
    const slot = this.liveSlot(key, true);
    if (slot === 0) {
      this.lastReadStored = undefined;
      return undefined;
    }
    this.lastReadBytes = this.originalBytes[slot] as number;
    this.lastReadRefreshAt = this.refreshAt === undefined ? 0 : (this.refreshAt[slot] as number);
    this.lastReadTags = this.tagStamps === undefined ? undefined : this.tagStamps[slot];
    if (this.valueMode === 'reference') {
      this.lastReadStored = undefined;
      return this.table.values[slot] as V;
    }
    this.lastReadStored = undefined;
    const stored = this.table.values[slot] as Buffer | string;

    if (this.trusted[slot] === 1) {
      const known = this.originalBytes[slot] as number;
      const limit = known > 0 ? known : this.decodeLimits.maxDecodedBytes;
      const value =
        typeof stored === 'string'
          ? decodeTrustedRecord(SCRATCH, limit, SCRATCH.write(stored, 0, 'latin1'))
          : decodeTrustedRecord(stored, limit);
      if (value !== UNDECODABLE) {
        this.lastReadStored = stored;
        return value as V;
      }
    } else {
      const decoded = decodeCacheRecord(recordBytes(stored), this.decodeLimits);
      if (decoded.hit) {
        this.trusted[slot] = 1;
        this.lastReadStored = stored;
        return decoded.value as V;
      }
    }

    this.removeSlot(slot, 'deleted');
    return undefined;
  }

  async getEncoded(key: K): Promise<EncodedEntry | undefined> {
    const slot = this.liveSlot(key, true);
    if (slot === 0) return undefined;
    const table = this.table;
    const original = this.originalBytes[slot] as number;
    if (this.valueMode === 'reference') {
      // Encoded on demand; a value that cannot be encoded has no wire form to share.
      let encoded: SerializedCacheValue;
      try {
        encoded = serializeWithStats(table.values[slot], this.codecOptions({}));
      } catch {
        return undefined;
      }
      return {
        buffer: encoded.buffer,
        ttlRemainingMs: remainingMs(table.expiresAt[slot] as number),
        originalBytes: encoded.originalBytes,
      };
    }
    const stored = table.values[slot] as Buffer | string;
    return {
      buffer: typeof stored === 'string' ? Buffer.from(stored, 'latin1') : Buffer.from(stored),
      ttlRemainingMs: remainingMs(table.expiresAt[slot] as number),
      originalBytes: original > 0 ? original : undefined,
    };
  }

  /**
   * The stored record of a live entry, without counting a read: eviction
   * order and admission statistics are untouched. In reference mode the
   * value is encoded on demand. Undefined when absent, expired or unencodable.
   */
  peekEncoded(key: K): Buffer | undefined {
    const table = this.table;
    const slot = table.slotOf(key);
    if (slot === 0 || (table.expiresAt[slot] as number) <= now()) return undefined;
    if (this.valueMode === 'reference') {
      try {
        return serializeWithStats(table.values[slot], this.codecOptions({})).buffer;
      } catch {
        return undefined;
      }
    }
    const stored = table.values[slot] as Buffer | string;
    return typeof stored === 'string' ? Buffer.from(stored, 'latin1') : stored;
  }

  /**
   * Keys currently held, as a live iterator: it stays valid while entries
   * are added and removed, and may yield expired keys. Package-internal.
   */
  keysIterator(): IterableIterator<K> {
    return this.table.index.keys();
  }

  /** Encoded (uncompressed) size of a live entry, or 0 when absent or unknown. Not a hit. */
  payloadBytesOf(key: K): number {
    const slot = this.table.slotOf(key);
    return slot === 0 ? 0 : (this.originalBytes[slot] as number);
  }

  async getOrSet(
    key: K,
    loader: () => Promise<V | undefined>,
    options?: CacheOptions,
  ): Promise<V | undefined> {
    if (this.closed) return undefined;
    const cached = this.getSync(key);
    if (cached !== undefined) return cached;
    if (this.closed) return undefined;
    const value = await loader();
    if (value !== undefined) await this.set(key, value, options);
    return value;
  }

  async has(key: K): Promise<boolean> {
    return this.hasSync(key);
  }

  /** Synchronous {@link has}. Reclaims the queried key if it expired; does not count as a hit. */
  hasSync(key: K): boolean {
    // The key written last, asked about right after its write, needs no lookup.
    const recent = this.lastInsertedSlot;
    if (
      recent !== 0 &&
      this.table.keys[recent] === key &&
      (this.table.expiresAt[recent] as number) > now()
    ) {
      return true;
    }
    return this.liveSlot(key, false) !== 0;
  }

  async delete(key: K): Promise<void> {
    this.removeKey(key);
  }

  async deleteByPattern(pattern: string): Promise<void> {
    const table = this.table;
    for (const [key, slot] of table.index) {
      if (matchesPattern(String(key), pattern)) this.removeSlot(slot, 'deleted');
    }
  }

  async clear(): Promise<void> {
    this.clearEntries();
  }

  async size(): Promise<number> {
    this.sweepExpired(this.table.slotLimit);
    return this.table.size;
  }

  stats(): MemoryStoreStats {
    this.sweepExpired(this.table.slotLimit);
    return {
      retainedBytes: this.bytes,
      entries: this.table.size,
      admitted: this.admitted,
      rejected: this.rejected,
      policy: this.policy.name,
      policyStats: this.policy.stats(),
      budget: this.memoryBudget.snapshot(),
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearEntries();
    if (this.sketch) this.memoryBudget.release(FREQUENCY_SKETCH_BYTES, 'metadata');
    this.sketch = undefined;
    this.unregister();
  }

  async inspect(options: StoreInspectOptions = {}): Promise<StoreInspection> {
    if (this.closed) return { size: 0, keys: [] };
    const table = this.table;
    const page = inspectionPage(options);
    const clock = now();
    const keys: KeyInspection[] = [];
    let matched = 0;

    for (const [rawKey, slot] of table.index) {
      const remainingMs = (table.expiresAt[slot] as number) - clock;
      if (remainingMs <= 0) continue;
      const key = String(rawKey);
      if (page.match && !matchesPattern(key, page.match)) continue;
      if (matched++ < page.offset) continue;
      if (keys.length === page.limit) break;
      keys.push(
        this.valueMode === 'reference'
          ? describeReferenceEntry(
              key,
              table.values[slot],
              this.originalBytes[slot] as number,
              remainingMs,
              page,
            )
          : describeEncodedEntry(
              key,
              recordBytes(table.values[slot] as Buffer | string),
              this.originalBytes[slot] as number,
              remainingMs,
              page,
              this.decodeLimits,
            ),
      );
    }

    return {
      size: table.size,
      cursor: keys.length === page.limit ? String(page.offset + keys.length) : undefined,
      keys,
    };
  }

  // ── Writes ────────────────────────────────────────────────────────────────

  private storeEncoded(
    key: K,
    buffer: Uint8Array,
    options: CacheOptions,
    originalBytes: number | undefined,
    trusted: boolean,
  ): void {
    if (this.closed) return;
    const ttlMs = this.ttl(options);
    const compact = buffer.byteLength <= COMPACT_RECORD_BYTES;
    const bytes = chargedBytes(
      key,
      buffer.byteLength,
      compact ? COMPACT_ENTRY_OVERHEAD_BYTES : ENTRY_OVERHEAD_BYTES,
    );
    const outcome = this.makeRoom(key, bytes);
    if (outcome === REJECTED) return;

    let stored: Buffer | string;
    try {
      if (compact) {
        stored = (
          Buffer.isBuffer(buffer)
            ? buffer
            : Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength)
        ).toString('latin1');
      } else {
        // An unpooled, exact-size copy: a small view must not keep a larger
        // backing allocation alive, and callers keep ownership of their buffer.
        const owned = Buffer.allocUnsafeSlow(buffer.byteLength);
        owned.set(buffer);
        stored = owned;
      }
    } catch (error) {
      this.memoryBudget.release(bytes, 'fresh');
      throw error;
    }
    this.insertEntry(
      key,
      stored,
      ttlMs,
      bytes,
      validOriginalBytes(originalBytes),
      trusted,
      outcome,
    );
  }

  private storeValue(
    key: K,
    value: unknown,
    options: CacheOptions,
    payloadBytes: number | undefined,
  ): void {
    if (this.closed) return;
    const ttlMs = this.ttl(options);
    const size = payloadBytes ?? this.measure(value);
    if (size === undefined) {
      this.removeKey(key);
      this.rejected += 1;
      return;
    }
    const bytes = chargedBytes(key, size);
    const outcome = this.makeRoom(key, bytes);
    if (outcome === REJECTED) return;
    if (this.freezeValues) deepFreeze(value);
    this.insertEntry(key, value, ttlMs, bytes, size, true, outcome);
  }

  /** Bytes to charge for a reference-mode value; undefined when it cannot be measured. */
  private measure(value: unknown): number | undefined {
    const sizeOf = this.sizeOf;
    if (sizeOf === 'estimate') return estimateHeapBytes(value);
    if (sizeOf === 'encoded') {
      try {
        return measureEncodedBytes(value);
      } catch {
        return undefined;
      }
    }
    const size = sizeOf(value);
    return Number.isFinite(size) && size >= 0 ? Math.ceil(size) : undefined;
  }

  /**
   * Decide whether an entry of `bytes` can be stored under `key`, and make room
   * for it: remove the previous entry, evict, and reserve the bytes.
   *
   * Rejection happens before anything is allocated or evicted, and a rejected
   * replacement removes the previous value, so it can never be read again.
   */
  private makeRoom(key: K, bytes: number): RoomOutcome {
    const budget = this.memoryBudget;
    const table = this.table;
    const target = budget.targetBytes;

    // Under pressure a write is still stored, by evicting less valuable entries
    // to stay within the lowered target. Only critical memory refuses writes.
    if (bytes > this.entryByteLimit() || bytes > target || budget.pressureState === 'critical') {
      this.removeKey(key);
      this.rejected += 1;
      return REJECTED;
    }

    const priorSlot = this.liveSlot(key, false);
    const priorBytes = priorSlot === 0 ? 0 : (table.bytes[priorSlot] as number);
    const needsSpace =
      budget.accountedBytes + bytes - priorBytes > target ||
      (priorSlot === 0 && table.size >= this.maxEntries);
    if (
      priorSlot === 0 &&
      needsSpace &&
      this.admissionEnabled &&
      !this.worthAdmitting(key, bytes)
    ) {
      this.rejected += 1;
      return REJECTED;
    }

    if (priorSlot !== 0) this.removeSlot(priorSlot, 'replaced');
    this.sweepExpired(EXPIRY_SWEEP_SLOTS_PER_WRITE);
    if (table.size >= this.maxEntries && !this.evictOne('evicted')) {
      this.rejected += 1;
      return REJECTED;
    }
    if (!this.reserveWithEviction(bytes)) {
      this.rejected += 1;
      return REJECTED;
    }
    return priorSlot === 0 ? INSERTED : REPLACED;
  }

  private insertEntry(
    key: K,
    stored: unknown,
    ttlMs: number,
    bytes: number,
    originalBytes: number,
    trusted: boolean,
    outcome: RoomOutcome,
  ): void {
    const expiresAt = now() + ttlMs;
    const slot = this.table.insert(key, stored, expiresAt, bytes);
    this.lastInsertedSlot = slot;
    if (expiresAt < this.earliestExpiry) this.earliestExpiry = expiresAt;
    if (expiresAt < this.passEarliestExpiry) this.passEarliestExpiry = expiresAt;
    this.originalBytes[slot] = originalBytes;
    this.trusted[slot] = trusted ? 1 : 0;
    if (this.refreshAt !== undefined) this.refreshAt[slot] = 0;
    if (this.tagStamps !== undefined) this.tagStamps[slot] = undefined;
    const needsHash = this.sketch !== undefined || this.policy.usesKeyHash === true;
    const hash = !needsHash ? 0 : key === this.lastMissKey ? this.lastMissHash : keyHash32(key);
    if (this.sketch) this.sketchSlots[slot] = sketchIndexOfHash(hash);
    this.policy.onInsert(slot, this.policy.usesKeyHash === true ? hash : 0);
    // An overwrite is a use of the key: it keeps the popularity it had.
    if (outcome === REPLACED) this.policy.onHit(slot);
    this.bytes += bytes;
    this.admitted += 1;
  }

  private reserveWithEviction(bytes: number): boolean {
    const budget = this.memoryBudget;
    if (budget.tryReserve(bytes, 'fresh')) return true;
    for (let evicted = 0; evicted < MAX_EVICTIONS_PER_WRITE; evicted++) {
      if (!this.evictOne('reclaimed')) return false;
      if (budget.tryReserve(bytes, 'fresh')) return true;
    }
    return false;
  }

  /** Remove one entry chosen by the policy. Registered as this store's budget client. */
  private evictOne(reason: 'evicted' | 'reclaimed'): boolean {
    if (this.table.size === 0) return false;
    this.evictionClock = now();
    const victim = this.policy.selectVictim(this.isExpiredSlot);
    if (victim === 0 || !this.table.isOccupied(victim)) return false;
    // Freeing bytes takes precedence: an entry reclaimed for space is not kept elsewhere.
    this.removeSlot(
      victim,
      reason === 'evicted' && this.isExpiredSlot(victim) ? 'expired' : reason,
    );
    return true;
  }

  /**
   * When a new entry needs room, admit it only if it is worth at least as much
   * per byte as one of the entries it would displace, by recent access counts.
   * An expired victim always makes room.
   */
  private worthAdmitting(key: K, bytes: number): boolean {
    const sketch = this.sketch;
    if (!sketch) return false;
    const table = this.table;
    const candidateScore = sketch.estimate(key) / bytes;
    const clock = now();
    let sampled = 0;
    let admit = false;

    const sketchSlots = this.sketchSlots;
    this.policy.peekVictims(ADMISSION_SAMPLE_SIZE, (slot) => {
      sampled += 1;
      const victimScore =
        sketch.estimateIndex(sketchSlots[slot] as number) / (table.bytes[slot] as number);
      if ((table.expiresAt[slot] as number) <= clock || candidateScore >= victimScore) admit = true;
      return !admit;
    });

    return admit || sampled === 0;
  }

  // ── Reads and removal ─────────────────────────────────────────────────────

  /**
   * The slot of a live entry, or 0. An expired entry found here is removed, so
   * its bytes are released as soon as anyone asks for it.
   */
  private liveSlot(key: K, countAsHit: boolean): number {
    const table = this.table;
    const slot = table.index.get(key) ?? 0;
    if (slot === 0 || (table.expiresAt[slot] as number) <= now()) {
      if (slot !== 0) this.removeSlot(slot, 'expired');
      // A miss still counts toward the key's popularity for admission.
      if (countAsHit && this.sketch !== undefined) {
        // Callers joining one load miss the same key over and over: hash it once.
        const hash = key === this.lastMissKey ? this.lastMissHash : keyHash32(key);
        this.lastMissKey = key;
        this.lastMissHash = hash;
        this.sketch.recordIndex(sketchIndexOfHash(hash));
      }
      return 0;
    }
    if (countAsHit) {
      this.sketch?.recordIndex(this.sketchSlots[slot] as number);
      this.policy.onHit(slot);
    }
    return slot;
  }

  /** Remove a key on request (delete, invalidation, or a rejected replacement). */
  private removeKey(key: K): void {
    const slot = this.table.slotOf(key);
    if (slot !== 0) this.removeSlot(slot, 'deleted');
  }

  private removeSlot(slot: number, reason: RemovalReason): void {
    const table = this.table;
    const listener = this[removalListener];
    const key = listener === undefined ? undefined : (table.keys[slot] as K);
    const stored = listener === undefined ? undefined : table.values[slot];
    const payloadBytes = this.originalBytes[slot] as number;
    const expiresAt = table.expiresAt[slot] as number;
    const tagged = this.tagStamps !== undefined && this.tagStamps[slot] !== undefined;
    if (tagged) (this.tagStamps as (TagStamp | undefined)[])[slot] = undefined;

    this.policy.onRemove(slot);
    const bytes = table.remove(slot);
    this.originalBytes[slot] = 0;
    this.trusted[slot] = 0;
    this.bytes -= bytes;
    this.memoryBudget.release(bytes, 'fresh');

    if (listener !== undefined) {
      try {
        listener(
          key as K,
          stored,
          payloadBytes ||
            (typeof stored === 'string' ? stored.length : (stored as Buffer).byteLength) ||
            0,
          expiresAt,
          reason,
          tagged,
        );
      } catch {
        // A failing listener must not break the store's own bookkeeping.
      }
    }
  }

  /** Remove expired entries among the next `slots` slots, continuing where the last sweep stopped. */
  private sweepExpired(slots: number): void {
    const table = this.table;
    const limit = table.slotLimit;
    if (table.size === 0 || limit <= 1) return;
    const clock = now();
    // Nothing can have expired yet: skip the scan.
    if (clock < this.earliestExpiry) return;
    let cursor = this.sweepCursor;
    let passEarliest = this.passEarliestExpiry;
    for (let visited = 0; visited < slots; visited++) {
      if (cursor >= limit) {
        // A full pass is complete: its minimum is now an exact lower bound.
        this.earliestExpiry = passEarliest;
        passEarliest = Number.POSITIVE_INFINITY;
        cursor = 1;
      }
      if (table.isOccupied(cursor)) {
        const expiresAt = table.expiresAt[cursor] as number;
        if (expiresAt <= clock) this.removeSlot(cursor, 'expired');
        else if (expiresAt < passEarliest) passEarliest = expiresAt;
      }
      cursor += 1;
    }
    this.sweepCursor = cursor;
    this.passEarliestExpiry = passEarliest;
  }

  private clearEntries(): void {
    const released = this.bytes;
    this.table.clear();
    this.originalBytes.fill(0);
    this.trusted.fill(0);
    this.lastReadStored = undefined;
    this.policy.clear();
    this.bytes = 0;
    this.sweepCursor = 1;
    this.earliestExpiry = Number.POSITIVE_INFINITY;
    this.passEarliestExpiry = Number.POSITIVE_INFINITY;
    if (released > 0) this.memoryBudget.release(released, 'fresh');
  }

  private growSlots(capacity: number): void {
    this.policy.resize(capacity);
    const originalBytes = new Uint32Array(capacity);
    originalBytes.set(this.originalBytes);
    this.originalBytes = originalBytes;
    const trusted = new Uint8Array(capacity);
    trusted.set(this.trusted);
    this.trusted = trusted;
    if (this.sketch !== undefined) {
      const sketchSlots = new Uint16Array(capacity);
      sketchSlots.set(this.sketchSlots);
      this.sketchSlots = sketchSlots;
    }
    if (this.refreshAt !== undefined) {
      const refreshAt = new Float64Array(capacity);
      refreshAt.set(this.refreshAt);
      this.refreshAt = refreshAt;
    }
  }

  // ── Configuration ─────────────────────────────────────────────────────────

  private entryByteLimit(): number {
    return (
      this.maxEntryBytes ??
      Math.min(DEFAULT_MAX_ENTRY_BYTES, Math.max(1, Math.floor(this.memoryBudget.hardCap / 4)))
    );
  }

  private ttl(options: CacheOptions): number {
    const ttl =
      options.levels?.L1?.ttlMs ??
      options.ttlMs ??
      this.options.levels?.L1?.ttlMs ??
      this.options.ttlMs ??
      DEFAULT_CACHE_TTL_MS;
    if (!Number.isFinite(ttl) || ttl <= 0) {
      throw new RangeError('L1 ttlMs must be positive and finite');
    }
    return ttl;
  }

  private codecOptions(options: CacheOptions): SerializeOptions {
    return options.levels?.L1?.codec ?? this.options.levels?.L1?.codec ?? {};
  }
}

/** Bytes charged for an entry: its payload, the key (UTF-16 in memory) and fixed overhead. */
/**
 * Bytes charged for an entry: its payload, its key, and fixed overhead. V8
 * stores a key with at most two bytes per character, so twice its length
 * bounds the key's characters without the cost of measuring its encoding.
 */
function chargedBytes(
  key: CacheKey,
  payloadBytes: number,
  overhead: number = ENTRY_OVERHEAD_BYTES,
): number {
  const length = typeof key === 'string' ? key.length : String(key).length;
  return payloadBytes + length * 2 + overhead;
}

function validateSizeOf(
  sizeOf: 'estimate' | 'encoded' | ((value: unknown) => number) | undefined,
): 'estimate' | 'encoded' | ((value: unknown) => number) {
  if (sizeOf === undefined) return 'estimate';
  if (sizeOf === 'estimate' || sizeOf === 'encoded' || typeof sizeOf === 'function') return sizeOf;
  throw new RangeError("L1 sizeOf must be 'estimate', 'encoded' or a function");
}

function validateValueMode(mode: L1ValueMode | undefined): L1ValueMode {
  if (mode === undefined || mode === 'encoded' || mode === 'reference') return mode ?? 'encoded';
  throw new RangeError("L1 valueMode must be 'encoded' or 'reference'");
}

function sharedBudgetFor(options: CacheOptions): MemoryBudget {
  const l1 = options.levels?.L1;
  const configured =
    l1?.maxMemory !== undefined ||
    l1?.minMemory !== undefined ||
    l1?.autoEvict !== undefined ||
    l1?.maxProcessMemory !== undefined;
  if (!configured) return getDefaultMemoryBudget();
  return getDefaultMemoryBudget({
    maxMemory: l1?.maxMemory ?? '20%',
    minMemory: l1?.minMemory,
    maxProcessMemory: l1?.maxProcessMemory,
    sampleIntervalMs: l1?.autoEvict?.enabled === false ? 0 : undefined,
  });
}

function validateMaxEntries(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError('L1 maxEntries must be a positive safe integer');
  }
  return value;
}

function validateMaxEntryBytes(value: number | undefined): number | undefined {
  if (
    value !== undefined &&
    (!Number.isSafeInteger(value) || value < 1 || value > MAX_TRACKED_BYTES)
  ) {
    throw new RangeError('L1 admission.maxEntryBytes must be a positive integer of at most 4 GiB');
  }
  return value;
}

/** Largest size the per-slot byte counters hold. */
const MAX_TRACKED_BYTES = 0xffff_ffff;

/** A known uncompressed size, or 0 (unknown) when absent, invalid or too large to track. */
function validOriginalBytes(value: number | undefined): number {
  return value !== undefined &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= MAX_TRACKED_BYTES
    ? value
    : 0;
}

function remainingMs(expiresAt: number): number {
  return Math.max(0, expiresAt - now());
}
