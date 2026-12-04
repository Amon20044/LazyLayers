/**
 * Turning a backend into a layer.
 *
 * `defineStore()` builds a complete store from three methods. `adaptStore()`
 * brings any existing `CacheStore` in. Both store each value in a small
 * envelope that carries its expiry, so a backend with lazy or coarse expiry
 * (Cloudflare KV keeps entries at least 60 s) never serves an expired value,
 * and the cache always knows the remaining TTL.
 */
import type { CacheOptions, EncodedCacheStore } from '../types/core.types.js';
import type { CacheKey } from '../types/index.js';
import { DEFAULT_CACHE_TTL_MS } from '../cache/defaults.js';
import { matchesPattern } from '../cache/pattern.js';
import { decodeCacheRecord, encodeWithStats } from '../utils/serializer.js';
import { AdapterContractError, AdapterRejectedError } from './errors.js';
import type { LayerCapabilities, LayerLimits, LayerStore } from './types.js';

/** What every adapter operation receives. */
export interface OperationContext {
  /** Aborted at the layer deadline and when the cache closes. Pass it to your client. */
  signal: AbortSignal;
  /** The layer's name, for logs. */
  layer: string;
}

type MaybePromise<T> = T | Promise<T>;

/** The methods a backend provides. Only `get`, `set` and `delete` are required. */
export interface StoreDefinition {
  /** Adapter kind, for example `dynamo`. Also the default layer name. */
  name: string;
  /** What the backend can do. Anything left out is treated as unsupported. */
  capabilities?: Partial<LayerCapabilities>;
  /** Resource limits the runtime enforces. */
  limits?: LayerLimits;
  /** Bytes stored under `key`, or `undefined`. */
  get(key: string, context: OperationContext): MaybePromise<Uint8Array | undefined | null>;
  /** Store `value` under `key` for `ttlMs` milliseconds (a positive integer). */
  set(key: string, value: Uint8Array, ttlMs: number, context: OperationContext): MaybePromise<void>;
  /** Remove `key`. Must resolve when the key is absent. */
  delete(key: string, context: OperationContext): MaybePromise<void>;
  /** Remove every key matching a glob (`*`, `?`). Without it, pattern deletes skip this layer. */
  deletePattern?(pattern: string, context: OperationContext): MaybePromise<void>;
  /** Remove everything this store holds. */
  clear?(context: OperationContext): MaybePromise<void>;
  /** Approximate entry count. */
  size?(context: OperationContext): MaybePromise<number>;
  /** Release connections. Called once, when the cache closes, for stores the cache created. */
  close?(): MaybePromise<void>;
  /**
   * Call `listener` whenever the backend's client is connected again after a
   * failure, so the layer's breaker probes at once. Returns how to stop.
   */
  onReady?(listener: () => void): () => void;
  /** Map a backend error to `AdapterUnavailableError` or `AdapterRejectedError`. */
  mapError?(error: unknown): unknown;
}

/** Operations with a signal, used by the layer runtime when present. */
export interface SignalledOperations {
  getEncoded(
    key: CacheKey,
    signal: AbortSignal,
  ): Promise<{ buffer: Buffer; ttlRemainingMs: number } | undefined>;
  setEncoded(key: CacheKey, payload: Uint8Array, ttlMs: number, signal: AbortSignal): Promise<void>;
  delete(key: CacheKey, signal: AbortSignal): Promise<void>;
  deleteByPattern?(pattern: string, signal: AbortSignal): Promise<void>;
}

export const SIGNALLED: unique symbol = Symbol.for('lazy-layers.signalled-operations');
export const ADAPTER_INFO: unique symbol = Symbol.for('lazy-layers.adapter-info');

/** What a store made by {@link defineStore} or {@link adaptStore} says about itself. */
export interface AdapterInfo {
  kind: string;
  capabilities: Partial<LayerCapabilities>;
  limits?: LayerLimits;
  mapError?: (error: unknown) => unknown;
  close?: () => MaybePromise<void>;
}

/** A store made by {@link defineStore}: a full `EncodedCacheStore`. */
export type DefinedStore = EncodedCacheStore<CacheKey, unknown> & {
  readonly [SIGNALLED]: SignalledOperations;
  readonly [ADAPTER_INFO]: AdapterInfo;
  close(): Promise<void>;
};

// ---------------------------------------------------------------- envelope

/** `LLX1` + float64 expiry (ms since epoch) + the HC1 record. */
const ENVELOPE_TAG = Buffer.from('LLX1', 'ascii');
const ENVELOPE_HEADER = ENVELOPE_TAG.byteLength + 8;

/** Wrap an HC1 record with its absolute expiry. */
export function sealEnvelope(record: Uint8Array, ttlMs: number, now = Date.now()): Buffer {
  const out = Buffer.allocUnsafe(ENVELOPE_HEADER + record.byteLength);
  ENVELOPE_TAG.copy(out, 0);
  out.writeDoubleBE(now + ttlMs, ENVELOPE_TAG.byteLength);
  out.set(record, ENVELOPE_HEADER);
  return out;
}

/**
 * Unwrap an envelope. `undefined` when it is expired, `null` when the bytes
 * are not an envelope at all (written by something else, or corrupt).
 */
export function openEnvelope(
  raw: Uint8Array,
  now = Date.now(),
): { buffer: Buffer; ttlRemainingMs: number } | undefined | null {
  if (raw.byteLength < ENVELOPE_HEADER) return null;
  const view = Buffer.isBuffer(raw) ? raw : Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  if (!view.subarray(0, ENVELOPE_TAG.byteLength).equals(ENVELOPE_TAG)) return null;
  const expiresAt = view.readDoubleBE(ENVELOPE_TAG.byteLength);
  if (!Number.isFinite(expiresAt)) return null;
  const ttlRemainingMs = Math.floor(expiresAt - now);
  if (ttlRemainingMs <= 0) return undefined;
  // An exact-size copy, so the caller never holds a view into the backend's buffer.
  return { buffer: Buffer.from(view.subarray(ENVELOPE_HEADER)), ttlRemainingMs };
}

// ------------------------------------------------------------- shared bits

const NEVER = new AbortController().signal;

function ttlFrom(options: CacheOptions | undefined, fallback: number | undefined): number {
  const ttl = options?.levels?.L2?.ttlMs ?? options?.ttlMs ?? fallback ?? DEFAULT_CACHE_TTL_MS;
  if (!Number.isSafeInteger(ttl) || ttl <= 0) {
    throw new RangeError('A layer TTL must be a positive whole number of milliseconds');
  }
  return ttl;
}

function asBytes(layer: string, operation: string, value: unknown): Uint8Array | undefined {
  if (value === undefined || value === null) return undefined;
  if (value instanceof Uint8Array) return value;
  throw new AdapterContractError(layer, operation, `returned ${typeof value}, not a Uint8Array`);
}

/** The value-level methods every store also offers, built on the byte methods. */
export abstract class ByteStoreBase implements EncodedCacheStore<CacheKey, unknown> {
  readonly encodedFormat = 'lazy-layers-hc1' as const;
  abstract readonly [SIGNALLED]: SignalledOperations;
  abstract readonly [ADAPTER_INFO]: AdapterInfo;
  readonly defaultTtlMs?: number;

  async getEncoded(key: CacheKey) {
    return this[SIGNALLED].getEncoded(key, NEVER);
  }

  async setEncoded(key: CacheKey, payload: Uint8Array, options?: CacheOptions): Promise<void> {
    await this[SIGNALLED].setEncoded(key, payload, ttlFrom(options, this.defaultTtlMs), NEVER);
  }

  async get(key: CacheKey): Promise<unknown> {
    const hit = await this.getEncoded(key);
    if (!hit) return undefined;
    const record = decodeCacheRecord(hit.buffer);
    return record.hit ? record.value : undefined;
  }

  async set(key: CacheKey, value: unknown, options?: CacheOptions): Promise<void> {
    await this.setEncoded(key, encodeWithStats(value).buffer, options);
  }

  async getOrSet(
    key: CacheKey,
    loader: () => Promise<unknown>,
    options?: CacheOptions,
  ): Promise<unknown> {
    const cached = await this.get(key);
    if (cached !== undefined) return cached;
    const value = await loader();
    if (value !== undefined) await this.set(key, value, options);
    return value;
  }

  async has(key: CacheKey): Promise<boolean> {
    return (await this.getEncoded(key)) !== undefined;
  }

  async delete(key: CacheKey): Promise<void> {
    await this[SIGNALLED].delete(key, NEVER);
  }

  async deleteByPattern(pattern: string): Promise<void> {
    await this[SIGNALLED].deleteByPattern?.(pattern, NEVER);
  }

  abstract clear(): Promise<void>;
  abstract size(): Promise<number>;
}

// --------------------------------------------------------------- defineStore

class DefinedByteStore extends ByteStoreBase {
  readonly [SIGNALLED]: SignalledOperations;
  readonly [ADAPTER_INFO]: AdapterInfo;
  /** Present when the definition reports reconnects. See `ReadyNotifyingStore`. */
  readonly onReady?: (listener: () => void) => () => void;

  constructor(private readonly definition: StoreDefinition) {
    super();
    const onReady = definition.onReady;
    if (typeof onReady === 'function') {
      this.onReady = (listener) => onReady.call(definition, listener);
    }
    const layer = definition.name;
    const context = (signal: AbortSignal): OperationContext => ({ signal, layer });
    this[ADAPTER_INFO] = {
      kind: definition.name,
      capabilities: { consistency: 'strong', nativeTtl: false, ...definition.capabilities },
      limits: definition.limits,
      mapError: definition.mapError,
      close: definition.close,
    };
    const maxValueBytes = definition.capabilities?.maxValueBytes;
    this[SIGNALLED] = {
      async getEncoded(key, signal) {
        const raw = asBytes(layer, 'get', await definition.get(String(key), context(signal)));
        if (raw === undefined) return undefined;
        const opened = openEnvelope(raw);
        if (opened === null)
          throw new AdapterContractError(layer, 'get', 'value is not a layer envelope');
        return opened;
      },
      async setEncoded(key, payload, ttlMs, signal) {
        const sealed = sealEnvelope(payload, ttlMs);
        if (maxValueBytes !== undefined && sealed.byteLength > maxValueBytes) {
          throw new AdapterRejectedError(
            layer,
            'set',
            `${sealed.byteLength} bytes exceeds maxValueBytes`,
          );
        }
        await definition.set(String(key), sealed, ttlMs, context(signal));
      },
      async delete(key, signal) {
        await definition.delete(String(key), context(signal));
      },
      deleteByPattern: definition.deletePattern
        ? async (pattern, signal) => {
            await definition.deletePattern?.(pattern, context(signal));
          }
        : undefined,
    };
  }

  async clear(): Promise<void> {
    await this.definition.clear?.({ signal: NEVER, layer: this.definition.name });
  }

  async size(): Promise<number> {
    return (await this.definition.size?.({ signal: NEVER, layer: this.definition.name })) ?? 0;
  }

  async close(): Promise<void> {
    await this.definition.close?.();
  }

  describe() {
    return { kind: this.definition.name, label: `Custom store (${this.definition.name})` };
  }
}

/**
 * Build a complete store from a backend's `get`, `set` and `delete`.
 *
 * Values arrive and leave as bytes. The store adds the expiry envelope,
 * checks types, enforces `maxValueBytes` and supplies every other method a
 * layer needs.
 *
 * @example
 * export const dynamo = (table: string, client: Dynamo) =>
 *   defineStore({
 *     name: 'dynamo',
 *     capabilities: { consistency: 'strong', nativeTtl: true },
 *     get: (key, { signal }) => client.get(table, key, { signal }),
 *     set: (key, value, ttlMs, { signal }) => client.put(table, key, value, ttlMs, { signal }),
 *     delete: (key, { signal }) => client.delete(table, key, { signal }),
 *   })
 */
export function defineStore(definition: StoreDefinition): DefinedStore {
  const problems: string[] = [];
  if (typeof definition?.name !== 'string' || definition.name.trim() === '') {
    problems.push('name must be a non-empty string');
  }
  for (const method of ['get', 'set', 'delete'] as const) {
    if (typeof definition?.[method] !== 'function') problems.push(`${method} must be a function`);
  }
  if (problems.length > 0) throw new TypeError(`defineStore: ${problems.join(', ')}`);
  return new DefinedByteStore(definition);
}

// ----------------------------------------------------------------- adaptStore

class AdaptedStore extends ByteStoreBase {
  readonly [SIGNALLED]: SignalledOperations;
  readonly [ADAPTER_INFO]: AdapterInfo;
  readonly defaultTtlMs?: number;

  constructor(
    private readonly inner: Exclude<LayerStore, EncodedCacheStore<CacheKey, unknown>>,
    kind: string,
  ) {
    super();
    this.defaultTtlMs = inner.defaultTtlMs;
    const store = inner;
    this[ADAPTER_INFO] = {
      kind,
      capabilities: detectCapabilities(inner),
      close:
        typeof (inner as { close?: unknown }).close === 'function'
          ? () => (inner as unknown as { close(): MaybePromise<void> }).close()
          : undefined,
    };
    this[SIGNALLED] = {
      async getEncoded(key) {
        const raw = asBytes(kind, 'get', await store.get(key));
        if (raw === undefined) return undefined;
        const opened = openEnvelope(raw);
        if (opened === null)
          throw new AdapterContractError(kind, 'get', 'value is not a layer envelope');
        return opened;
      },
      async setEncoded(key, payload, ttlMs) {
        await store.set(key, sealEnvelope(payload, ttlMs), { ttlMs, levels: { L2: { ttlMs } } });
      },
      async delete(key) {
        await store.delete(key);
      },
      async deleteByPattern(pattern) {
        await store.deleteByPattern(pattern);
      },
    };
  }

  async clear(): Promise<void> {
    await this.inner.clear();
  }

  async size(): Promise<number> {
    return this.inner.size();
  }

  async close(): Promise<void> {
    await this[ADAPTER_INFO].close?.();
  }
}

/** True for stores that already keep HC1 bytes: `RedisStore`, `MemoryStore`, defined stores. */
export function isEncodedStore(store: unknown): store is EncodedCacheStore<CacheKey, unknown> {
  return (
    (store as Partial<EncodedCacheStore<CacheKey, unknown>> | undefined)?.encodedFormat ===
      'lazy-layers-hc1' &&
    typeof (store as EncodedCacheStore<CacheKey, unknown>).getEncoded === 'function' &&
    typeof (store as EncodedCacheStore<CacheKey, unknown>).setEncoded === 'function'
  );
}

/**
 * A store a layer can use. Encoded stores are used as they are. Any other
 * `CacheStore` gets the envelope and stores it as a byte value, which every
 * built-in serializer round-trips.
 */
export function adaptStore(store: LayerStore, kind: string): EncodedCacheStore<CacheKey, unknown> {
  if (isEncodedStore(store)) return store;
  for (const method of ['get', 'set', 'delete'] as const) {
    if (typeof (store as unknown as Record<string, unknown>)?.[method] !== 'function') {
      throw new TypeError(`The store for layer "${kind}" has no ${method}() method`);
    }
  }
  return new AdaptedStore(store as Exclude<LayerStore, EncodedCacheStore<CacheKey, unknown>>, kind);
}

/** Capabilities of a store, from what it declares and what its methods show. */
export function detectCapabilities(store: unknown): LayerCapabilities {
  const declared = (store as { [ADAPTER_INFO]?: AdapterInfo })?.[ADAPTER_INFO]?.capabilities ?? {};
  const s = store as Record<string, unknown>;
  const leases = typeof s.acquireLock === 'function' && typeof s.releaseLock === 'function';
  return {
    consistency: declared.consistency ?? 'strong',
    nativeTtl: declared.nativeTtl ?? true,
    leases: declared.leases ?? leases,
    readOrAcquire:
      declared.readOrAcquire ??
      (s.readOrAcquireSupported === true && typeof s.getEncodedOrAcquireLock === 'function'),
    atomicPublish:
      declared.atomicPublish ??
      (s.atomicPublicationSupported === true && typeof s.publishIfOwner === 'function'),
    patternDelete:
      declared.patternDelete ??
      (typeof (store as { [SIGNALLED]?: SignalledOperations })?.[SIGNALLED] === 'object'
        ? typeof (store as { [SIGNALLED]: SignalledOperations })[SIGNALLED].deleteByPattern ===
          'function'
        : typeof s.deleteByPattern === 'function'),
    ...(declared.maxValueBytes !== undefined ? { maxValueBytes: declared.maxValueBytes } : {}),
  };
}

/** For tests and adapters: a pattern matcher with the cache's glob rules. */
export { matchesPattern };
