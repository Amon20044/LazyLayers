import type { Redis as IORedis, RedisOptions } from 'ioredis';
import { importPeer } from './utils/optionalPeer.js';
import { nativeCodecsReady } from './utils/codecs.js';

import type { EventBus, EventBusHealth, RedisEventBusOptions } from './event-bus/index.js';
import { RedisEventBus } from './event-bus/index.js';
import type {
  CacheLayer,
  LazyLayersCacheOptions,
  RedisStoreOptions,
  CloudflareKVNamespace,
  CloudflareKVStoreOptions,
} from './cache/index.js';
import { CloudflareKVStore, LazyLayersCache, RedisStore } from './cache/index.js';
import {
  classifyRedisError,
  getRedisCoreHealth,
  type RedisCoreHealth,
  type RedisInfoClient,
} from './cache/redisHealth.js';
import {
  DEFAULT_CACHE_TTL_MS,
  DEFAULT_INFLIGHT_TTL_MS,
  DEFAULT_L1_MAX_ENTRIES,
} from './cache/defaults.js';
import type { CacheKey } from './types/index.js';
import type { CloudflareInvalidationPublisher } from './cloudflare/invalidationQueue.js';

export const PRODUCTION_L1_TTL_MS = 10_000;
export const PRODUCTION_INFLIGHT_MAX_ENTRIES = 10_000;
export const PRODUCTION_BROADCAST_SET_MAX_BYTES = 32 * 1024;
export const PRODUCTION_STARTUP_TIMEOUT_MS = 10_000;
export const PRODUCTION_REDIS_COMMAND_TIMEOUT_MS = 2_000;

export interface SetupRedisOptions {
  /** Existing client. When omitted, setup creates and owns one from `url`. */
  client?: IORedis;
  /** Falls back to `REDIS_URL`. */
  url?: string;
  /** Fail setup when neither `client`, `url`, nor `REDIS_URL` is available. */
  required?: boolean;
  /** Options used only when setup creates the client. */
  clientOptions?: RedisOptions;
  /** Redis L2 tuning. Prefix defaults to `<namespace>:cache:`. */
  store?: RedisStoreOptions;
  /** Redis event-bus tuning, or `false` for no bus. */
  eventBus?: RedisEventBusOptions | false;
  /** Channel defaults to `<namespace>:cache:events`. */
  channel?: string;
}

export interface SetupCloudflareKVOptions {
  /** A Workers KV binding or a compatible namespace client. */
  namespace: CloudflareKVNamespace;
  /** KV L2 tuning. Prefix defaults to `<namespace>:cache:`. */
  store?: CloudflareKVStoreOptions;
}

export interface CacheStartupOptions {
  /** Refuse to return a cache whose configured shared infrastructure is unhealthy. */
  requireHealthy?: boolean;
  /** Bound health, connection, and subscription readiness. */
  timeoutMs?: number;
}

export interface SetupCacheOptions<K extends CacheKey = string, V = unknown>
  extends Omit<LazyLayersCacheOptions<K, V>, 'l2' | 'eventBus'> {
  /** Isolates Redis keys and events. Falls back to `LAZY_LAYERS_NAMESPACE`, then the package name. */
  namespace?: string;
  /** Auto-configure Redis L2 and Redis Pub/Sub, or `false` for L1 only. */
  redis?: SetupRedisOptions | false;
  /** Use Cloudflare KV for L2. An explicit Redis config may still supply a Redis event bus. */
  kv?: SetupCloudflareKVOptions | false;
  /** Explicit store override. `false` keeps the managed Redis bus but disables L2. */
  l2?: CacheLayer<K, V>;
  /** Explicit bus override. `false` disables event fan-out. */
  eventBus?: EventBus | false;
  /** Publish application invalidations to a durable Queue for a separate KV consumer. */
  invalidationPublisher?: CloudflareInvalidationPublisher;
  startup?: CacheStartupOptions;
}

/**
 * A cache returned by {@link setupCache}. `close()` also releases a Redis
 * client created by setup. Caller-provided clients remain caller-owned.
 */
export class ManagedLazyLayersCache<
  K extends CacheKey = string,
  V = unknown,
> extends LazyLayersCache<K, V> {
  private managedClosePromise?: Promise<void>;

  constructor(
    options: LazyLayersCacheOptions<K, V>,
    private readonly ownedRedis?: IORedis,
    private readonly invalidationPublisher?: CloudflareInvalidationPublisher,
  ) {
    super(options);
  }

  override async delete(key: K): Promise<void> {
    await super.delete(key);
    await this.invalidationPublisher?.publishKey(String(key));
  }

  override async deleteByPattern(pattern: string): Promise<void> {
    await super.deleteByPattern(pattern);
    await this.invalidationPublisher?.publishPattern(pattern);
  }

  override async close(): Promise<void> {
    this.managedClosePromise ??= this.closeManagedResources();
    await this.managedClosePromise;
  }

  private async closeManagedResources(): Promise<void> {
    let cacheError: unknown;

    try {
      await super.close();
    } catch (error) {
      cacheError = error;
    }

    if (this.ownedRedis) {
      try {
        await this.ownedRedis.quit();
      } catch {
        this.ownedRedis.disconnect();
      }
    }

    if (cacheError !== undefined) {
      throw cacheError;
    }
  }
}

/**
 * Build a production-tuned cache and wait for shared infrastructure before
 * returning. With a Redis URL it wires L1, Redis L2, Redis Pub/Sub, distributed
 * per-key locks, bounded in-flight tracking, circuit breakers, and cleanup.
 * Without a Redis URL it resolves to the same protected L1-only cache.
 */
export async function setupCache<K extends CacheKey = string, V = unknown>(
  options: SetupCacheOptions<K, V> = {},
): Promise<ManagedLazyLayersCache<K, V>> {
  // Optional native codecs load in the background; a managed cache starts with them settled.
  await nativeCodecsReady;
  const {
    namespace: rawNamespace,
    redis: redisInput,
    kv: kvInput,
    startup,
    l2: l2Override,
    eventBus: eventBusOverride,
    invalidationPublisher,
    ...cacheOverrides
  } = options;

  const namespace = normalizeNamespace(
    rawNamespace ?? process.env.LAZY_LAYERS_NAMESPACE ?? process.env.npm_package_name ?? 'app',
  );
  const kvOptions = kvInput === false ? undefined : kvInput;
  // An explicit KV selection must not silently reconnect to REDIS_URL.
  const redisOptions =
    redisInput === false || (kvOptions && redisInput === undefined)
      ? undefined
      : (redisInput ?? {});
  const redisUrl = redisOptions ? (redisOptions.url ?? process.env.REDIS_URL) : undefined;
  const requireHealthy = startup?.requireHealthy !== false;
  const startupTimeoutMs = startup?.timeoutMs ?? PRODUCTION_STARTUP_TIMEOUT_MS;

  if (!Number.isFinite(startupTimeoutMs) || startupTimeoutMs <= 0) {
    throw new CacheSetupError('startup.timeoutMs must be a positive finite number');
  }

  if (redisOptions?.required && !redisOptions.client && !redisUrl) {
    throw new CacheSetupError('Redis is required, but no client or REDIS_URL was provided');
  }

  let redis = redisOptions?.client;
  let ownedRedis: IORedis | undefined;

  if (!redis && redisUrl) {
    const { Redis } = await importPeer('ioredis', 'setupCache with Redis', () => import('ioredis'));
    ownedRedis = new Redis(redisUrl, {
      maxRetriesPerRequest: 2,
      enableAutoPipelining: true,
      enableReadyCheck: true,
      enableOfflineQueue: false,
      autoResendUnfulfilledCommands: false,
      commandTimeout: PRODUCTION_REDIS_COMMAND_TIMEOUT_MS,
      retryStrategy: (attempt: number) =>
        Math.min(attempt * 200, 2_000) + Math.floor(Math.random() * 100),
      ...redisOptions?.clientOptions,
    });
    redis = ownedRedis;
  }

  const generatedL2 = kvOptions
    ? new CloudflareKVStore<V>(kvOptions.namespace, {
        prefix: `${namespace}:cache:`,
        levels: cacheOverrides.levels,
        ttlMs: cacheOverrides.ttlMs,
        decodeLimits: cacheOverrides.decodeLimits,
        ...kvOptions.store,
      })
    : redis
      ? new RedisStore<V>(redis, {
          prefix: `${namespace}:cache:`,
          deleteStrategy: 'unlink',
          scanCount: 500,
          batchSize: 500,
          levels: cacheOverrides.levels,
          ttlMs: cacheOverrides.ttlMs,
          decodeLimits: cacheOverrides.decodeLimits,
          ...redisOptions?.store,
        })
      : undefined;
  const generatedBus =
    redis && eventBusOverride === undefined && redisOptions?.eventBus !== false
      ? new RedisEventBus(redis, redisOptions?.channel ?? `${namespace}:cache:events`, {
          retryQueue: { maxSize: 10_000 },
          handlerConcurrency: 16,
          ...redisOptions?.eventBus,
        })
      : undefined;

  const l2 = l2Override === false ? false : (l2Override ?? generatedL2);
  const eventBus = eventBusOverride === false ? undefined : (eventBusOverride ?? generatedBus);
  const cacheOptions: LazyLayersCacheOptions<K, V> = {
    ...cacheOverrides,
    eventNamespace: cacheOverrides.eventNamespace ?? namespace,
    levels: {
      L1: {
        maxEntries: DEFAULT_L1_MAX_ENTRIES,
        // Memory never outlives the shared copy it was read from.
        ttlMs: Math.min(PRODUCTION_L1_TTL_MS, cacheOverrides.ttlMs ?? PRODUCTION_L1_TTL_MS),
        ...cacheOverrides.levels?.L1,
      },
      L2: {
        // The cache-wide TTL, as documented; one hour without one.
        ttlMs: cacheOverrides.ttlMs ?? DEFAULT_CACHE_TTL_MS,
        ...(kvOptions
          ? {
              codec:
                kvOptions.store?.levels?.L2?.codec ??
                ({
                  format: 'msgpack',
                  compression: kvOptions.store?.compression === 'none' ? 'none' : 'gzip',
                } as const),
            }
          : {}),
        ...cacheOverrides.levels?.L2,
      },
    },
    inflight: {
      ttlMs: DEFAULT_INFLIGHT_TTL_MS,
      maxEntries: PRODUCTION_INFLIGHT_MAX_ENTRIES,
      ...cacheOverrides.inflight,
    },
    broadcastSetMaxBytes: cacheOverrides.broadcastSetMaxBytes ?? PRODUCTION_BROADCAST_SET_MAX_BYTES,
    l2,
    eventBus,
  };

  let cache: ManagedLazyLayersCache<K, V> | undefined;

  try {
    if (kvOptions && l2Override !== false && l2Override === undefined) {
      try {
        await withSetupTimeout(
          kvOptions.namespace.list({
            prefix: kvOptions.store?.prefix ?? `${namespace}:cache:`,
            limit: 1,
          }),
          startupTimeoutMs,
          'Cloudflare KV startup health check',
        );
      } catch (error) {
        if (requireHealthy) throw error;
      }
    }

    if (redis) {
      const redisHealth = await readRedisCoreHealth(redis, startupTimeoutMs);
      if (!redisHealth.ok && (requireHealthy || redisHealth.issue?.kind !== 'transport')) {
        throw new CacheSetupError(describeRedisCoreHealthFailure(redisHealth));
      }
    }

    if (redis && !eventBus) {
      try {
        await withSetupTimeout(redis.ping(), startupTimeoutMs, 'Redis startup health check');
      } catch (error) {
        if (requireHealthy) {
          throw error;
        }
      }
    }

    if (eventBus) {
      let health: EventBusHealth | undefined;

      try {
        health = await withSetupTimeout(
          connectAndCheck(eventBus),
          startupTimeoutMs,
          'Event-bus startup health check',
        );
      } catch (error) {
        if (requireHealthy) {
          throw error;
        }
      }

      if (health && !health.ok && requireHealthy) {
        throw new CacheSetupError(
          `The ${health.transport} event bus failed its startup health check`,
          health.error,
        );
      }
    }

    cache = new ManagedLazyLayersCache<K, V>(cacheOptions, ownedRedis, invalidationPublisher);

    if (requireHealthy) {
      await withSetupTimeout(cache.ready(), startupTimeoutMs, 'Event-bus subscription');
    } else {
      void cache.ready().catch(() => undefined);
    }

    return cache;
  } catch (error) {
    if (cache) {
      await cache.close().catch(() => undefined);
    } else {
      await eventBus?.disconnect?.().catch(() => undefined);
      ownedRedis?.disconnect();
    }

    if (error instanceof CacheSetupError) {
      throw error;
    }

    throw new CacheSetupError('Cache setup failed', error);
  }
}

export class CacheSetupError extends Error {
  constructor(
    message: string,
    readonly cause?: unknown,
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'CacheSetupError';
  }
}

async function connectAndCheck(eventBus: EventBus): Promise<EventBusHealth> {
  if (eventBus.healthCheck) {
    return eventBus.healthCheck();
  }

  await eventBus.connect?.();

  return { ok: true, transport: eventBus.constructor.name || 'custom' };
}

function normalizeNamespace(namespace: string): string {
  if (
    typeof namespace !== 'string' ||
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(namespace)
  ) {
    throw new CacheSetupError('Cache namespace must be a well-formed Unicode string');
  }
  const normalized = namespace.trim().replace(/^:+|:+$/g, '');

  if (!normalized) {
    throw new CacheSetupError('Cache namespace cannot be empty');
  }
  if (Buffer.byteLength(normalized) > 64 * 1024) {
    throw new CacheSetupError('Cache namespace cannot exceed 64 KiB');
  }

  return normalized;
}

async function withSetupTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  operation: string,
): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new CacheSetupError('startup.timeoutMs must be a positive finite number');
  }

  let timeout: NodeJS.Timeout | undefined;

  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => {
          reject(new CacheSetupError(`${operation} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}

async function readRedisCoreHealth(redis: IORedis, timeoutMs: number): Promise<RedisCoreHealth> {
  try {
    await withSetupTimeout(ensureRedisConnected(redis), timeoutMs, 'Redis connection');
    return await withSetupTimeout(
      getRedisCoreHealth(redis as unknown as RedisInfoClient),
      timeoutMs,
      'Redis core compatibility check',
    );
  } catch (error) {
    return { ok: false, issue: classifyRedisError(error) };
  }
}

async function ensureRedisConnected(redis: IORedis): Promise<void> {
  if (redis.status === 'ready') return;
  if (redis.status === 'wait') {
    await redis.connect();
    return;
  }
  if (redis.status === 'end')
    throw Object.assign(new Error('Redis connection has ended'), { code: 'ECONNRESET' });
  await new Promise<void>((resolve, reject) => {
    const ready = () => {
      cleanup();
      resolve();
    };
    const failed = (error: Error) => {
      cleanup();
      reject(error);
    };
    const cleanup = () => {
      redis.off('ready', ready);
      redis.off('error', failed);
      redis.off('end', failed);
    };
    redis.once('ready', ready);
    redis.once('error', failed);
    redis.once('end', failed);
  });
}

function describeRedisCoreHealthFailure(health: RedisCoreHealth): string {
  switch (health.issue?.kind) {
    case 'unsupported-version':
      return `Redis ${health.version?.major ?? 'unknown'}.${health.version?.minor ?? 'unknown'} is unsupported; LazyLayers core cache requires Redis 6 or newer`;
    case 'acl':
      return 'Redis ACL denied the INFO command required for Redis 6–8 compatibility checks; grant +info to the cache user';
    case 'unknown-command':
      return 'Redis endpoint does not support the INFO command required for Redis 6–8 compatibility checks; use a Redis 6+ core endpoint';
    case 'malformed-info':
      return 'Redis returned an unrecognizable INFO server reply; use a Redis 6+ endpoint that returns redis_version';
    case 'transport':
      return `Redis transport failed during the core compatibility check${health.issue.code ? ` (${health.issue.code})` : ''}`;
    default:
      return 'Redis core compatibility check failed while running INFO; check the Redis endpoint and ACL policy';
  }
}
