/**
 * The cache's TTLs reach the L2 store, and a store's own TTL applies only to
 * writes that bring none. Early refresh is timed against the TTL the value
 * was actually written with.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { AuditRedis } from './helpers/audit-redis.mjs';

const { HybridCache, RedisStore, serialize, deserialize } = await import('../dist/index.js');

const quiet = { enabled: false };

/** PTTL of the only data key in `redis`. */
async function dataTtl(redis, key) {
  const name = [...redis.values.keys()].find((entry) => entry.endsWith(`:${key}`));
  assert.ok(name, `no Redis key for ${key}`);
  return redis.pttl(name);
}

test("the cache's ttlMs applies to L2 writes, not the store's default", async (t) => {
  const redis = new AuditRedis();
  const cache = new HybridCache({
    l2: new RedisStore(redis, { prefix: 'ttl:', keyLayout: 'v2' }),
    ttlMs: 5_000,
    logging: quiet,
  });
  t.after(() => cache.close());

  await cache.set('set', 1);
  await cache.getOrSet('loaded', async () => 2);
  for (const key of ['set', 'loaded']) {
    const ttl = await dataTtl(redis, key);
    assert.ok(ttl > 4_000 && ttl <= 5_000, `${key}: ${ttl}`);
  }
});

test('levels.L2.ttlMs beats ttlMs, and a per-call TTL beats both', async (t) => {
  const redis = new AuditRedis();
  const cache = new HybridCache({
    l2: new RedisStore(redis, { prefix: 'ttl:', keyLayout: 'v2' }),
    ttlMs: 5_000,
    levels: { L2: { ttlMs: 9_000 } },
    logging: quiet,
  });
  t.after(() => cache.close());

  await cache.set('level', 1);
  await cache.set('call', 1, { ttlMs: 2_000 });
  const level = await dataTtl(redis, 'level');
  const call = await dataTtl(redis, 'call');
  assert.ok(level > 8_000 && level <= 9_000, `level: ${level}`);
  assert.ok(call > 1_000 && call <= 2_000, `call: ${call}`);
});

test("without a TTL on the cache, the store's own TTL applies", async (t) => {
  const redis = new AuditRedis();
  const store = new RedisStore(redis, { prefix: 'ttl:', keyLayout: 'v2', ttlMs: 7_000 });
  assert.equal(store.defaultTtlMs, 7_000);
  const cache = new HybridCache({ l2: store, logging: quiet });
  t.after(() => cache.close());

  await cache.set('k', 1);
  const ttl = await dataTtl(redis, 'k');
  assert.ok(ttl > 6_000 && ttl <= 7_000, `${ttl}`);
});

test("earlyRefresh is timed against the store's TTL when the cache sets none", async (t) => {
  const entries = new Map();
  const ttlMs = 300;
  const store = {
    encodedFormat: 'lazy-layers-hc1',
    defaultTtlMs: ttlMs,
    async getEncoded(key) {
      const entry = entries.get(key);
      if (!entry || entry.expiresAt <= Date.now()) return undefined;
      return { buffer: entry.buffer, ttlRemainingMs: entry.expiresAt - Date.now() };
    },
    async setEncoded(key, buffer, options) {
      const ms = options?.levels?.L2?.ttlMs ?? options?.ttlMs ?? ttlMs;
      entries.set(key, { buffer: Buffer.from(buffer), expiresAt: Date.now() + ms });
    },
    async get(key) {
      const entry = await this.getEncoded(key);
      return entry && deserialize(entry.buffer);
    },
    async set(key, value, options) {
      await this.setEncoded(key, serialize(value), options);
    },
    async has(key) {
      return (await this.getEncoded(key)) !== undefined;
    },
    async delete(key) {
      entries.delete(key);
    },
    async deleteByPattern() {},
    async clear() {
      entries.clear();
    },
    async size() {
      return entries.size;
    },
    async getOrSet() {
      throw new Error('not used');
    },
  };
  // L1 keeps the default one-hour TTL; only the store knows the value lives 300 ms.
  const cache = new HybridCache({ l2: store, earlyRefresh: 0.5, logging: quiet });
  t.after(() => cache.close());
  let calls = 0;
  const loader = async () => {
    calls += 1;
    return calls;
  };

  assert.equal(await cache.getOrSet('k', loader), 1);
  await sleep(170);
  assert.equal(await cache.getOrSet('k', loader), 1);
  for (let attempt = 0; attempt < 100 && cache.runtimeGauges().inflightKeys > 0; attempt += 1) {
    await sleep(2);
  }
  assert.equal(calls, 2);
});
