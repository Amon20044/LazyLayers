/**
 * A read-through miss reads the key and takes its lease in one Redis
 * operation, then publishes and releases in another: two round trips.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { AuditRedis } from './helpers/audit-redis.mjs';

const { HybridCache, RedisStore } = await import('../dist/index.js');

const quiet = { enabled: false };

/** Count the Redis operations a store sends, by script or command name. */
function recording(redis) {
  const calls = [];
  for (const name of [...redis.definitions.keys()]) {
    // Scripts with binary replies run through the Buffer variant.
    for (const variant of [name, `${name}Buffer`]) {
      const run = redis[variant];
      redis[variant] = async (...args) => {
        calls.push(name);
        return run(...args);
      };
    }
  }
  const set = redis.set.bind(redis);
  redis.set = async (...args) => {
    calls.push('SET');
    return set(...args);
  };
  return calls;
}

test('a miss costs two round trips: read with lease, then publish with release', async (t) => {
  const redis = new AuditRedis();
  const store = new RedisStore(redis, { prefix: 'lease:', keyLayout: 'v2' });
  assert.equal(store.readOrAcquireSupported, true);
  const calls = recording(redis);
  const cache = new HybridCache({ l2: store, logging: quiet });
  t.after(() => cache.close());

  assert.equal(await cache.getOrSet('k', async () => 'loaded'), 'loaded');
  assert.deepEqual(calls, ['lazyLayersReadOrAcquireV1', 'lazyLayersPublishAndReleaseV1']);
  // The lease is free again.
  assert.equal(await store.acquireLock('k', 'probe', 1_000), true);
});

test('concurrent misses on two instances load once', async (t) => {
  const redis = new AuditRedis();
  const make = () =>
    new HybridCache({
      l2: new RedisStore(redis, { prefix: 'lease:', keyLayout: 'v2' }),
      logging: quiet,
      distributedLock: { pollMs: 2, waitTimeoutMs: 2_000 },
    });
  const a = make();
  const b = make();
  t.after(() => Promise.all([a.close(), b.close()]));
  let calls = 0;
  const loader = async () => {
    calls += 1;
    await sleep(30);
    return 'once';
  };

  const results = await Promise.all([a.getOrSet('k', loader), b.getOrSet('k', loader)]);
  assert.deepEqual(results, ['once', 'once']);
  assert.equal(calls, 1);
});

test('a lease taken by the read is released when the read-through serves a stale value instead', async (t) => {
  const redis = new AuditRedis();
  // RedisStore takes its TTL from the call, then from its own options.
  const store = new RedisStore(redis, { prefix: 'lease:', keyLayout: 'v2', ttlMs: 20 });
  const cache = new HybridCache({
    l2: store,
    logging: quiet,
    ttlMs: 20,
    staleWhileRevalidate: true,
    failSafe: { enabled: true, staleTtlMs: 60_000 },
    distributedLock: { pollMs: 5, waitTimeoutMs: 5_000 },
  });
  t.after(() => cache.close());
  await cache.getOrSet('k', async () => 'old');
  await sleep(40);

  let refreshedAt;
  const started = performance.now();
  // L1 and L2 have expired; the read takes the lease, finds a fail-safe
  // snapshot, serves it, and must hand the lease back for the refresh.
  assert.equal(
    await cache.getOrSet('k', async () => {
      refreshedAt = performance.now();
      return 'new';
    }),
    'old',
  );
  for (let attempt = 0; attempt < 100 && refreshedAt === undefined; attempt += 1) {
    await sleep(5);
  }
  assert.ok(refreshedAt !== undefined, 'the background refresh ran');
  // Without the release it would wait for its own lease until the timeout.
  assert.ok(refreshedAt - started < 500);
  // The refresh publishes after its loader returns; wait for it to finish.
  for (let attempt = 0; attempt < 100 && cache.runtimeGauges().inflightKeys > 0; attempt += 1) {
    await sleep(5);
  }
  assert.equal(await cache.get('k'), 'new');
});

test('the legacy key layout keeps separate reads and acquisitions', async (t) => {
  const redis = new AuditRedis();
  const store = new RedisStore(redis, { prefix: 'lease:', keyLayout: 'legacy' });
  assert.equal(store.readOrAcquireSupported, false);
  const cache = new HybridCache({ l2: store, logging: quiet });
  t.after(() => cache.close());
  assert.equal(await cache.getOrSet('k', async () => 'loaded'), 'loaded');
});

test('a read whose reply is lost fails open, publishes nothing and gives the lease back', async (t) => {
  const redis = new AuditRedis();
  const store = new RedisStore(redis, { prefix: 'lease:', keyLayout: 'v2' });
  const readOrAcquire = store.getEncodedOrAcquireLock.bind(store);
  // The script runs and takes the lease, but the reply never arrives.
  store.getEncodedOrAcquireLock = async (...args) => {
    await readOrAcquire(...args);
    throw new Error('connection reset');
  };
  const cache = new HybridCache({
    l2: store,
    logging: quiet,
    distributedLock: { pollMs: 5, waitTimeoutMs: 5_000 },
  });
  t.after(() => cache.close());

  const started = performance.now();
  assert.equal(await cache.getOrSet('k', async () => 'unleased'), 'unleased');
  // It did not wait on the lease it may have taken.
  assert.ok(performance.now() - started < 500);
  // A load that may not hold the lease must not publish.
  assert.equal(await store.get('k'), undefined);
  await sleep(10);
  assert.equal(await store.acquireLock('k', 'probe', 1_000), true);
});
