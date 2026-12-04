import type { CacheLoader, CacheOptions } from '../types/index.js';
import type { BatchLoader, HybridCache } from './hybridCache.js';

/** Separator between a namespace and the keys inside it. */
export const NAMESPACE_SEPARATOR = ':';

/**
 * A view of a cache in which every key is prefixed with `<name>:`.
 *
 * It shares the parent's layers, memory budget, connections and event bus;
 * only key names differ. `clear()` invalidates this namespace's keys in every
 * layer and on peers, and leaves every other key alone. Namespaces nest:
 * `cache.namespace('tenant:42').namespace('users')` prefixes keys with
 * `tenant:42:users:`.
 *
 * Created with `cache.namespace(name)`.
 */
export class CacheNamespace<V = unknown> {
  /** The full key prefix, including the trailing separator. */
  readonly prefix: string;

  constructor(
    private readonly cache: HybridCache<string, V>,
    readonly name: string,
  ) {
    validateNamespaceName(name);
    this.prefix = `${name}${NAMESPACE_SEPARATOR}`;
  }

  /** The key this namespace stores `key` under in the parent cache. */
  key(key: string | number): string {
    return `${this.prefix}${key}`;
  }

  get(key: string | number): Promise<V | undefined> {
    return this.cache.get(this.key(key));
  }

  peekLocal(key: string | number): V | undefined {
    return this.cache.peekLocal(this.key(key));
  }

  set(key: string | number, value: V, options?: CacheOptions): Promise<void> {
    return this.cache.set(this.key(key), value, options);
  }

  getOrSet(
    key: string | number,
    loader: CacheLoader<V>,
    options?: CacheOptions,
  ): Promise<V | undefined> {
    return this.cache.getOrSet(this.key(key), loader, options);
  }

  prewarm(
    key: string | number,
    loader: CacheLoader<V>,
    options?: CacheOptions,
  ): Promise<V | undefined> {
    return this.cache.prewarm(this.key(key), loader, options);
  }

  /** See {@link HybridCache.keepFresh}. */
  keepFresh(key: string | number, loader: CacheLoader<V>, options?: CacheOptions): () => void {
    return this.cache.keepFresh(this.key(key), loader, options);
  }

  /** See {@link HybridCache.refresh}. */
  refresh(key: string | number): boolean {
    return this.cache.refresh(this.key(key));
  }

  has(key: string | number): Promise<boolean> {
    return this.cache.has(this.key(key));
  }

  delete(key: string | number): Promise<void> {
    return this.cache.delete(this.key(key));
  }

  invalidate(key: string | number): Promise<void> {
    return this.cache.invalidate(this.key(key));
  }

  getMany(keys: readonly (string | number)[]): Promise<(V | undefined)[]> {
    return this.cache.getMany(keys.map((key) => this.key(key)));
  }

  setMany(entries: Iterable<readonly [string | number, V]>, options?: CacheOptions): Promise<void> {
    const prefixed: [string, V][] = [];
    for (const [key, value] of entries) prefixed.push([this.key(key), value]);
    return this.cache.setMany(prefixed, options);
  }

  deleteMany(keys: readonly (string | number)[]): Promise<void> {
    return this.cache.deleteMany(keys.map((key) => this.key(key)));
  }

  /** Like the cache's `getOrSetMany`; the loader receives keys without the prefix. */
  getOrSetMany(
    keys: readonly (string | number)[],
    loader: BatchLoader<string, V>,
    options?: CacheOptions,
  ): Promise<(V | undefined)[]> {
    const prefixLength = this.prefix.length;
    return this.cache.getOrSetMany(
      keys.map((key) => this.key(key)),
      async (missing, context) => {
        const result = await loader(
          missing.map((key) => key.slice(prefixLength)),
          context,
        );
        if (!(result instanceof Map)) return result;
        const prefixed = new Map<string, V | undefined>();
        for (const [key, value] of result) prefixed.set(this.key(key), value);
        return prefixed;
      },
      options,
    );
  }

  /**
   * Invalidate every entry carrying any of `tags`. Tags belong to the whole
   * cache, not to a namespace, so this reaches tagged entries in every one.
   */
  invalidateTags(tags: readonly string[]): Promise<void> {
    return this.cache.invalidateTags(tags);
  }

  /** Invalidate keys in this namespace matching `pattern` (`*` is the only wildcard). */
  deleteByPattern(pattern: string): Promise<void> {
    return this.cache.deleteByPattern(`${this.prefix}${pattern}`);
  }

  invalidateByPattern(pattern: string): Promise<void> {
    return this.deleteByPattern(pattern);
  }

  /** Invalidate every key in this namespace, in every layer and on peers. */
  clear(): Promise<void> {
    return this.cache.deleteByPattern(`${this.prefix}*`);
  }

  /** A namespace inside this one. */
  namespace(name: string): CacheNamespace<V> {
    validateNamespaceName(name);
    return new CacheNamespace<V>(this.cache, `${this.prefix}${name}`);
  }
}

/**
 * Pattern invalidation treats `*` as a wildcard with no escape, so a namespace
 * name containing one could clear keys outside the namespace.
 */
function validateNamespaceName(name: string): void {
  if (typeof name !== 'string' || name.length === 0) {
    throw new TypeError('A namespace name must be a non-empty string');
  }
  if (name.includes('*')) {
    throw new TypeError('A namespace name cannot contain "*", the pattern wildcard');
  }
  if (hasLineTerminator(name)) {
    throw new TypeError('A namespace name cannot contain line terminators');
  }
}

/** Line terminators end a pattern match, so a name containing one could never be cleared. */
function hasLineTerminator(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code === 0x0a || code === 0x0d || code === 0x2028 || code === 0x2029) return true;
  }
  return false;
}
