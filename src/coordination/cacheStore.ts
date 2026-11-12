import { DEFAULT_CACHE_TTL_MS } from '../cache/defaults.js';
import type {
  CacheKey,
  CacheLoader,
  CacheOptions,
  CacheStore,
  StoreDescription,
} from '../types/index.js';
import { deserializeCacheValue, serializeCacheValue } from '../utils/cacheSerializer.js';
import type { CoordinationCacheTier } from './types.js';

/**
 * A LazyLayers L2 store on a coordination cache tier (for example the Durable Object backend):
 * one cache shared by every instance and strongly consistent, so a delete is seen by the next
 * read everywhere. Values use the portable serializer, the same encoding as the other stores.
 */
export class RemoteCacheStore<V> implements CacheStore<CacheKey, V> {
  constructor(
    private readonly tier: CoordinationCacheTier,
    private readonly options: CacheOptions = {},
  ) {}

  /** How long a write that brings no TTL of its own lives in the tier. */
  get defaultTtlMs(): number {
    return this.options.levels?.L2?.ttlMs ?? this.options.ttlMs ?? DEFAULT_CACHE_TTL_MS;
  }

  private ttl(options: CacheOptions = {}): number {
    const ms =
      options.levels?.L2?.ttlMs ??
      options.ttlMs ??
      this.options.levels?.L2?.ttlMs ??
      this.options.ttlMs ??
      DEFAULT_CACHE_TTL_MS;
    if (!Number.isFinite(ms) || ms <= 0)
      throw new RangeError('RemoteCacheStore TTL must be a positive number');
    return ms;
  }

  async set(key: CacheKey, value: V, options: CacheOptions = {}): Promise<void> {
    if (value === undefined) {
      await this.delete(key);
      return;
    }
    await this.tier.set(String(key), await serializeCacheValue(value), this.ttl(options));
  }

  async get(key: CacheKey): Promise<V | undefined> {
    const bytes = await this.tier.get(String(key));
    if (!bytes) return undefined;
    return (await deserializeCacheValue(
      bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes),
    )) as V;
  }

  async getOrSet(
    key: CacheKey,
    loader: CacheLoader<V>,
    options?: CacheOptions,
  ): Promise<V | undefined> {
    const cached = await this.get(key);
    if (cached !== undefined) return cached;
    const value = await loader();
    if (value !== undefined) await this.set(key, value, options);
    return value;
  }

  async has(key: CacheKey): Promise<boolean> {
    return (await this.get(key)) !== undefined;
  }

  async delete(key: CacheKey): Promise<void> {
    await this.tier.delete([String(key)]);
  }

  async deleteByPattern(pattern: string): Promise<void> {
    await this.tier.deletePattern(pattern);
  }

  async clear(): Promise<void> {
    await this.tier.clear();
  }

  describe(): StoreDescription {
    return { kind: 'coordination', label: 'Coordination cache tier' };
  }

  async size(): Promise<number> {
    return this.tier.size();
  }
}
