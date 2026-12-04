/**
 * A refresh source over Redis keyspace notifications: when a value of a
 * `RedisStore` expires in Redis, the cache reloads it if it was registered
 * with `keepFresh`.
 *
 * Redis sends these notifications only when `notify-keyspace-events`
 * includes `K` and `x` (and `e` for evictions). Pass `configure: true` to
 * add them with `CONFIG SET`; managed services often reject CONFIG, so set
 * them in the service's parameters instead. The source checks the setting
 * when it starts and warns when it is missing.
 *
 * Notifications are fire-and-forget: one sent while the subscriber is
 * reconnecting is lost, and the key is simply loaded on its next read. Redis
 * reports an expiry when it removes the key, which for a key nobody reads can
 * be some time after its TTL. On a Redis Cluster each node notifies only for
 * its own keys, so create one source per primary.
 */
import type { Redis as RedisClient } from 'ioredis';
import { warnLog } from '../utils/debugLog.js';
import { ensureRedisConnected } from '../utils/redisReady.js';
import type { RedisStore } from './redisStore.js';
import { defineRefreshSource, type RefreshSource } from './refreshSources.js';

export type RedisExpiryEvent = 'expired' | 'evicted';

export interface RedisExpirySourceOptions {
  /** The store whose keys are watched; its prefix and key layout are used. */
  store: Pick<RedisStore<unknown>, 'redisKeyPattern' | 'cacheKeyOf'>;
  /** Redis database number. Default 0. */
  db?: number;
  /** Which removals trigger a reload. Default `['expired']`. */
  events?: readonly RedisExpiryEvent[];
  /** Add the needed `notify-keyspace-events` flags with `CONFIG SET`. Default false. */
  configure?: boolean;
}

/** `notify-keyspace-events` flags each event needs, besides `K` for keyspace channels. */
const FLAG: Record<RedisExpiryEvent, string> = { expired: 'x', evicted: 'e' };

function missingFlags(current: string, events: readonly RedisExpiryEvent[]): string {
  // `A` stands for every event class, including `x` and `e`.
  const has = (flag: string) => current.includes(flag) || (flag !== 'K' && current.includes('A'));
  return ['K', ...events.map((event) => FLAG[event])].filter((flag) => !has(flag)).join('');
}

export function redisExpirySource(
  redis: RedisClient,
  options: RedisExpirySourceOptions,
): RefreshSource {
  const { store, configure = false } = options;
  const db = options.db ?? 0;
  if (!Number.isSafeInteger(db) || db < 0) {
    throw new RangeError('redisExpirySource db must be a whole number of at least 0');
  }
  const events = options.events ?? ['expired'];
  if (events.length === 0 || events.some((event) => !(event in FLAG))) {
    throw new TypeError("redisExpirySource events must list 'expired' and/or 'evicted'");
  }
  const wanted = new Set<string>(events);
  const channelPrefix = `__keyspace@${db}__:`;

  async function ensureNotifications(): Promise<void> {
    try {
      const reply = (await redis.config('GET', 'notify-keyspace-events')) as string[];
      const current = reply[1] ?? '';
      const missing = missingFlags(current, events);
      if (missing === '') return;
      if (configure) {
        await redis.config('SET', 'notify-keyspace-events', current + missing);
        return;
      }
      warnLog('redis keyspace notifications are off; expired keys will not be refreshed', {
        current,
        missing,
        fix: `CONFIG SET notify-keyspace-events ${current}${missing}`,
      });
    } catch (error) {
      // CONFIG is often disabled on managed Redis. Subscribe anyway: the
      // flags may well be set through the provider.
      warnLog('could not check redis keyspace notification settings', { error });
    }
  }

  return defineRefreshSource({
    name: 'redis-expiry',
    reportsRemovals: true,
    async subscribe(onKey) {
      await ensureNotifications();
      const subscriber = redis.duplicate();
      // ioredis emits 'error' events; without a listener Node would throw them.
      subscriber.on('error', () => {});
      subscriber.on('pmessage', (_pattern: string, channel: string, event: string) => {
        if (!wanted.has(event)) return;
        const key = store.cacheKeyOf(channel.slice(channelPrefix.length));
        if (key !== undefined) onKey(key);
      });
      try {
        await ensureRedisConnected(subscriber);
        await subscriber.psubscribe(channelPrefix + store.redisKeyPattern());
      } catch (error) {
        subscriber.disconnect();
        throw error;
      }
      return () => subscriber.disconnect();
    },
  });
}
