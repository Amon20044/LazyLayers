/**
 * Adaptive TTL sizes each key's TTL to how often its value changes, and
 * event-driven refresh reloads kept-fresh keys when a source names them.
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { LockingStore } from './helpers/lockingStore.js';

const {
  AdaptiveTtl,
  createCache,
  setupCache,
  defineRefreshSource,
  MemoryStore,
  RedisStore,
  redisExpirySource,
} = await import('../dist/index.js');
const { fingerprintBytes } = await import('../dist/cache/adaptiveTtl.js');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) assert.fail('condition not met in time');
    await sleep(2);
  }
}

/** A source the test fires by hand; records whether it was stopped. */
function manualSource() {
  const source = {
    name: 'manual',
    onKey: undefined,
    stopped: false,
    subscribe(onKey) {
      source.onKey = onKey;
      return () => {
        source.stopped = true;
      };
    },
    fire: (key) => source.onKey?.(key),
  };
  return source;
}

// ── Adaptive TTL: the estimate ──────────────────────────────────────────────

test('a key with no history gets the base TTL, clamped to the bounds', () => {
  const ttl = new AdaptiveTtl({ minMs: 1_000, maxMs: 60_000 });
  assert.equal(ttl.next('a', 1, 30_000, 0), 30_000);
  assert.equal(ttl.next('b', 1, 500, 0), 1_000, 'raised to minMs');
  assert.equal(ttl.next('c', 1, 90_000, 0), 60_000, 'lowered to maxMs');
});

test('a value that stays the same earns a longer TTL, up to maxMs', () => {
  const ttl = new AdaptiveTtl({ minMs: 1_000, maxMs: 100_000, factor: 0.5 });
  ttl.next('k', 'same', 10_000, 0);
  assert.equal(ttl.next('k', 'same', 10_000, 40_000), 20_000, 'half of 40 s unchanged');
  assert.equal(ttl.next('k', 'same', 10_000, 400_000), 100_000);
});

test('a value that changes often gets a TTL near factor x its change interval', () => {
  const ttl = new AdaptiveTtl({ minMs: 100, maxMs: 100_000, factor: 0.5 });
  let now = 0;
  let last = 0;
  for (let version = 0; version < 30; version++) {
    last = ttl.next('k', version, 60_000, now);
    now += 2_000;
  }
  assert.equal(last, 1_000, 'changes every 2 s, so a 1 s TTL');
});

test('the estimate follows a change in rhythm, smoothed', () => {
  const ttl = new AdaptiveTtl({ minMs: 1, maxMs: 1_000_000, factor: 1 });
  for (let v = 0; v < 20; v++) ttl.next('k', v, 1_000, (v + 1) * 1_000);
  const fast = ttl.lastTtl('k');
  for (let v = 20; v < 23; v++) ttl.next('k', v, 1_000, 20_000 + (v - 19) * 10_000);
  const slower = ttl.lastTtl('k');
  assert.ok(fast >= 1_000 && fast < 1_100, `fast ${fast}`);
  assert.ok(slower > 3_000 && slower <= 10_000, `slower ${slower}`);
});

test('history is bounded by maxKeys, least recently written out first', () => {
  const ttl = new AdaptiveTtl({ maxKeys: 3 });
  for (const key of ['a', 'b', 'c']) ttl.next(key, 1, 5_000, 0);
  ttl.next('a', 1, 5_000, 1); // a is now the most recent
  ttl.next('d', 1, 5_000, 2);
  assert.equal(ttl.size, 3);
  assert.equal(ttl.lastTtl('b'), undefined, 'b was the least recently written');
  assert.notEqual(ttl.lastTtl('a'), undefined);
});

test('invalid adaptive TTL options fail at construction', () => {
  for (const options of [
    { minMs: 0 },
    { minMs: 10, maxMs: 5 },
    { factor: 0 },
    { factor: 1.5 },
    { maxKeys: 0 },
    { maxKeys: 1.5 },
    { fingerprint: 'version' },
  ]) {
    assert.throws(() => new AdaptiveTtl(options), /adaptiveTtl/);
  }
  assert.throws(() => createCache({ adaptiveTtl: { factor: -1 } }), RangeError);
});

test('the byte fingerprint is stable, sensitive and a safe integer', () => {
  const a = fingerprintBytes(Buffer.from('hello world'));
  assert.equal(a, fingerprintBytes(Buffer.from('hello world')));
  assert.notEqual(a, fingerprintBytes(Buffer.from('hello worle')));
  assert.notEqual(fingerprintBytes(Buffer.alloc(0)), fingerprintBytes(Buffer.alloc(1)));
  assert.ok(Number.isSafeInteger(a) && a >= 0);
});

// ── Adaptive TTL: through the cache ─────────────────────────────────────────

/** TTL the shared layer holds for `key`, in seconds, rounded. */
async function l2TtlSeconds(l2, key) {
  const entry = await l2.getEncoded(key);
  return Math.round(entry.ttlRemainingMs / 1_000);
}

test('through the cache: changing values shorten the TTL, explicit TTLs are kept', async () => {
  const l2 = new MemoryStore();
  const cache = createCache({
    l2,
    ttlMs: 30_000,
    adaptiveTtl: { minMs: 2_000, maxMs: 60_000 },
    logging: { enabled: false },
  });
  try {
    await cache.set('k', 'v1');
    assert.equal(await l2TtlSeconds(l2, 'k'), 30, 'first write: the base TTL');
    await cache.set('k', 'v2');
    assert.equal(await l2TtlSeconds(l2, 'k'), 2, 'changed at once: the floor');
    await cache.set('k', 'v3', { ttlMs: 45_000 });
    assert.equal(await l2TtlSeconds(l2, 'k'), 45, 'a TTL the caller chose wins');
  } finally {
    await cache.close();
  }
});

test('through the cache: loads learn too, and a custom fingerprint decides what changed', async () => {
  const l2 = new MemoryStore();
  let version = 0;
  const cache = createCache({
    l2,
    ttlMs: 20_000,
    adaptiveTtl: { minMs: 1_000, fingerprint: (value) => value.version },
    logging: { enabled: false },
  });
  try {
    const load = () => cache.getOrSet('doc', async () => ({ version, at: Date.now() }));
    await load();
    await cache.delete('doc');
    await load(); // same version, different `at`: unchanged by the fingerprint
    assert.equal(await l2TtlSeconds(l2, 'doc'), 20);
    version = 1;
    await cache.delete('doc');
    await load();
    assert.equal(await l2TtlSeconds(l2, 'doc'), 1, 'the version changed at once');
  } finally {
    await cache.close();
  }
});

test('through the cache: a fingerprint that throws keeps the configured TTL', async () => {
  // A MemoryStore used as the shared layer applies its own TTL to writes without one.
  const l2 = new MemoryStore({ ttlMs: 15_000 });
  const cache = createCache({
    l2,
    ttlMs: 15_000,
    adaptiveTtl: {
      minMs: 1_000,
      fingerprint: () => {
        throw new Error('no version');
      },
    },
    logging: { enabled: false },
  });
  try {
    await cache.set('k', 1);
    await cache.set('k', 2);
    assert.equal(await l2TtlSeconds(l2, 'k'), 15);
    assert.equal(await cache.get('k'), 2);
  } finally {
    await cache.close();
  }
});

test('through the cache: jitter applies around the adaptive TTL', async () => {
  const l2 = new MemoryStore();
  const cache = createCache({
    l2,
    ttlMs: 10_000,
    ttlJitter: 0.1,
    adaptiveTtl: { minMs: 20_000, maxMs: 20_000 },
    logging: { enabled: false },
  });
  try {
    for (let i = 0; i < 20; i++) {
      await cache.set(`k${i}`, i);
      const ttl = (await l2.getEncoded(`k${i}`)).ttlRemainingMs;
      assert.ok(ttl >= 17_900 && ttl <= 22_000, `ttl ${ttl} within 10% of 20 s`);
    }
  } finally {
    await cache.close();
  }
});

test('memory-only cache: adaptive TTL applies to memory', async () => {
  const cache = createCache({
    ttlMs: 30_000,
    adaptiveTtl: { minMs: 50, maxMs: 60_000 },
    logging: { enabled: false },
  });
  try {
    await cache.set('k', 'a');
    await cache.set('k', 'b'); // changed at once: a 50 ms TTL
    await sleep(80);
    assert.equal(await cache.get('k'), undefined);
  } finally {
    await cache.close();
  }
});

// ── keepFresh and refresh(key) ──────────────────────────────────────────────

test('refresh(key) reloads a kept-fresh key in the background', async () => {
  const events = [];
  const cache = createCache({ logging: { enabled: false }, events: [(e) => events.push(e)] });
  try {
    let version = 1;
    const loader = async () => `v${version}`;
    cache.keepFresh('k', loader);
    assert.equal(await cache.getOrSet('k', loader), 'v1');
    version = 2;
    assert.equal(cache.refresh('k'), true);
    await until(async () => (await cache.get('k')) === 'v2');
    assert.ok(events.some((e) => e.type === 'refresh:signal' && e.key === 'k'));
    assert.equal(cache.refresh('unknown'), false);
  } finally {
    await cache.close();
  }
  assert.equal(cache.refresh('k'), false, 'nothing after close');
});

test('signals for one key at once reload it once', async () => {
  const cache = createCache({ logging: { enabled: false } });
  try {
    let calls = 0;
    cache.keepFresh('k', async () => {
      calls += 1;
      await sleep(20);
      return calls;
    });
    for (let i = 0; i < 50; i++) cache.refresh('k');
    await until(async () => (await cache.get('k')) !== undefined);
    assert.equal(calls, 1);
  } finally {
    await cache.close();
  }
});

test('a failing reload keeps the current value', async () => {
  const cache = createCache({ logging: { enabled: false } });
  try {
    await cache.set('k', 'good');
    cache.keepFresh('k', async () => {
      throw new Error('origin down');
    });
    cache.refresh('k');
    await sleep(20);
    assert.equal(await cache.get('k'), 'good');
  } finally {
    await cache.close();
  }
});

test('keepFresh: re-registering replaces the loader, the stop function only removes its own', async () => {
  const cache = createCache({ logging: { enabled: false } });
  try {
    const stopFirst = cache.keepFresh('k', async () => 'first');
    cache.keepFresh('k', async () => 'second');
    stopFirst(); // stale handle: must not remove the second registration
    assert.equal(cache.refresh('k'), true);
    await until(async () => (await cache.get('k')) === 'second');
  } finally {
    await cache.close();
  }
});

test('keepFresh is bounded by refresh.maxKeys and checks its arguments', async () => {
  const cache = createCache({ refresh: { maxKeys: 2 }, logging: { enabled: false } });
  try {
    const stop = cache.keepFresh('a', async () => 1);
    cache.keepFresh('b', async () => 2);
    assert.throws(() => cache.keepFresh('c', async () => 3), RangeError);
    cache.keepFresh('a', async () => 4); // replacing does not count
    stop(); // the handle for the first registration of a no longer matches
    assert.throws(() => cache.keepFresh('c', async () => 3), RangeError);
    assert.throws(() => cache.keepFresh('d', 'not a function'), TypeError);
  } finally {
    await cache.close();
  }
  assert.throws(() => createCache({ refresh: { maxKeys: 0 } }), RangeError);
});

// ── Refresh sources ─────────────────────────────────────────────────────────

test('a source signal reloads only keys that are kept fresh', async () => {
  const source = manualSource();
  let loads = 0;
  const cache = createCache({ refresh: { sources: source }, logging: { enabled: false } });
  try {
    await until(() => source.onKey !== undefined);
    cache.keepFresh('user:1', async () => {
      loads += 1;
      return { name: 'Ada' };
    });
    source.fire('user:2');
    source.fire('user:1');
    source.fire(42); // not a string: ignored
    await until(async () => (await cache.get('user:1')) !== undefined);
    assert.equal(loads, 1);
    assert.equal(await cache.get('user:2'), undefined);
  } finally {
    await cache.close();
  }
  assert.equal(source.stopped, true, 'close stops the source');
  source.fire('user:1');
  assert.equal(loads, 1, 'signals after close are ignored');
});

test('a source that fails to start, or returns no stop function, leaves the cache working', async () => {
  const reports = [];
  const logger = { warn: (_fields, message) => reports.push(message) };
  const cache = createCache({
    logger,
    refresh: {
      sources: [
        {
          name: 'broken',
          subscribe() {
            throw new Error('cannot connect');
          },
        },
        { name: 'rejects', subscribe: async () => Promise.reject(new Error('later')) },
        { name: 'no-stop', subscribe: () => undefined },
      ],
    },
  });
  try {
    await cache.set('k', 1);
    assert.equal(await cache.get('k'), 1);
    await until(() => reports.length >= 3);
    assert.equal(reports.filter((m) => /failed to start/.test(m)).length, 2);
    assert.ok(reports.some((m) => /no stop function/.test(m)));
  } finally {
    await cache.close();
  }
});

test('a stop function that hangs or throws cannot hold up close', async () => {
  const cache = createCache({
    logging: { enabled: false },
    refresh: {
      sources: [
        { subscribe: () => () => new Promise(() => {}) },
        {
          subscribe: () => () => {
            throw new Error('stop failed');
          },
        },
      ],
    },
  });
  await sleep(5);
  const started = Date.now();
  await cache.close();
  assert.ok(Date.now() - started < 1_500);
});

test('a source that is not a source fails at construction', () => {
  assert.throws(() => createCache({ refresh: { sources: [{}] } }), TypeError);
  assert.throws(() => defineRefreshSource({ subscribe: 1 }), TypeError);
});

test('across a fleet sharing a leasing layer, a signal every server receives loads once', async () => {
  const l2 = new LockingStore();
  const sources = [manualSource(), manualSource(), manualSource()];
  let loads = 0;
  const loader = async () => {
    loads += 1;
    await sleep(30);
    return 'fresh';
  };
  const caches = sources.map((source) =>
    createCache({
      l2,
      refresh: { sources: source },
      distributedLock: { pollMs: 5 },
      logging: { enabled: false },
    }),
  );
  try {
    await until(() => sources.every((source) => source.onKey !== undefined));
    for (const cache of caches) cache.keepFresh('hot', loader);
    for (const source of sources) source.fire('hot');
    await until(async () => {
      const values = await Promise.all(caches.map((cache) => cache.get('hot')));
      return values.every((value) => value === 'fresh');
    });
    assert.equal(loads, 1, 'one server loaded; the others read its result');
  } finally {
    await Promise.all(caches.map((cache) => cache.close()));
  }
});

/**
 * Each server hears the signal at a slightly different time: a late one finds
 * the lease already free. Returns the loads three servers make.
 */
async function staggeredSignals(reportsRemovals) {
  const l2 = new LockingStore();
  const sources = [manualSource(), manualSource(), manualSource()];
  for (const source of sources) source.reportsRemovals = reportsRemovals;
  let loads = 0;
  const loader = async () => `fresh-${++loads}`;
  const caches = sources.map((source) =>
    createCache({
      l2,
      refresh: { sources: source },
      distributedLock: { pollMs: 5 },
      logging: { enabled: false },
    }),
  );
  try {
    await until(() => sources.every((source) => source.onKey !== undefined));
    for (const cache of caches) cache.keepFresh('hot', loader);
    for (const source of sources) {
      source.fire('hot');
      await sleep(25); // the reload, if any, finishes and frees the lease
    }
    return { loads, values: await Promise.all(caches.map((cache) => cache.get('hot'))) };
  } finally {
    await Promise.all(caches.map((cache) => cache.close()));
  }
}

test('a removal signal that arrives after another server reloaded the key uses that reload', async () => {
  const { loads, values } = await staggeredSignals(true);
  assert.equal(loads, 1);
  assert.deepEqual(values, ['fresh-1', 'fresh-1', 'fresh-1']);
});

test('a change signal reloads on every server it reaches late: L2 may hold the old value', async () => {
  const { loads } = await staggeredSignals(false);
  assert.equal(loads, 3);
});

test('with versioning, an expiry of an earlier generation is ignored', async () => {
  const source = manualSource();
  let loads = 0;
  const cache = createCache({
    versioning: { enabled: true },
    refresh: { sources: source },
    logging: { enabled: false },
  });
  try {
    await until(() => source.onKey !== undefined);
    cache.keepFresh('k', async () => {
      loads += 1;
      return loads;
    });
    await cache.set('k', 0);
    await cache.delete('k'); // advances the generation to 1
    source.fire('k::v0');
    source.fire('k'); // no generation suffix: not a storage key
    await sleep(20);
    assert.equal(loads, 0);
    source.fire('k::v1');
    await until(() => loads === 1);
  } finally {
    await cache.close();
  }
});

// ── Redis keyspace notifications ────────────────────────────────────────────

/** Enough of an ioredis client for the expiry source. */
function fakeRedis(flags = '') {
  const redis = {
    flags,
    configCalls: [],
    subscribers: [],
    async config(op, name, value) {
      redis.configCalls.push([op, name, value]);
      if (redis.configFails) throw new Error('unknown command CONFIG');
      if (op === 'GET') return [name, redis.flags];
      redis.flags = value;
      return 'OK';
    },
    duplicate() {
      const subscriber = new EventEmitter();
      subscriber.patterns = [];
      subscriber.disconnected = false;
      subscriber.psubscribe = async (pattern) => {
        if (redis.subscribeFails) throw new Error('NOPERM');
        subscriber.patterns.push(pattern);
      };
      subscriber.disconnect = () => {
        subscriber.disconnected = true;
      };
      redis.subscribers.push(subscriber);
      return subscriber;
    },
  };
  return redis;
}

const fakeStore = {
  redisKeyPattern: () => 'cache:*',
  cacheKeyOf: (redisKey) =>
    redisKey.startsWith('cache:') && !redisKey.startsWith('cache:__lock:')
      ? redisKey.slice('cache:'.length)
      : undefined,
};

test('redis expiry source: maps expired keys to cache keys and ignores the rest', async () => {
  const redis = fakeRedis('Kx');
  const keys = [];
  const stop = await redisExpirySource(redis, { store: fakeStore, db: 2 }).subscribe((key) =>
    keys.push(key),
  );
  const [subscriber] = redis.subscribers;
  assert.deepEqual(subscriber.patterns, ['__keyspace@2__:cache:*']);
  const send = (key, event) =>
    subscriber.emit('pmessage', '__keyspace@2__:cache:*', `__keyspace@2__:${key}`, event);
  send('cache:user:1', 'expired');
  send('cache:user:2', 'del'); // deleted on purpose: no reload
  send('cache:user:3', 'evicted'); // not asked for
  send('cache:__lock:user:1', 'expired'); // a lease, not a value
  send('other:user:4', 'expired');
  assert.deepEqual(keys, ['user:1']);
  await stop();
  assert.equal(subscriber.disconnected, true);
});

test('redis expiry source: evictions on request; configure adds missing flags', async () => {
  const redis = fakeRedis('Ex');
  const keys = [];
  await redisExpirySource(redis, {
    store: fakeStore,
    events: ['expired', 'evicted'],
    configure: true,
  }).subscribe((key) => keys.push(key));
  assert.equal(redis.flags, 'ExKe');
  redis.subscribers[0].emit('pmessage', 'p', '__keyspace@0__:cache:a', 'evicted');
  assert.deepEqual(keys, ['a']);
});

test('redis expiry source: "A" covers every event class; CONFIG failures do not stop it', async () => {
  const redis = fakeRedis('KA');
  await redisExpirySource(redis, { store: fakeStore, configure: true }).subscribe(() => {});
  assert.equal(redis.configCalls.filter(([op]) => op === 'SET').length, 0, 'nothing was missing');
  const managed = fakeRedis();
  managed.configFails = true;
  await redisExpirySource(managed, { store: fakeStore }).subscribe(() => {});
  assert.equal(managed.subscribers.length, 1, 'subscribed anyway');
});

test('redis expiry source: a failed subscription closes its connection and rejects', async () => {
  const redis = fakeRedis('Kx');
  redis.subscribeFails = true;
  await assert.rejects(
    redisExpirySource(redis, { store: fakeStore }).subscribe(() => {}),
    /NOPERM/,
  );
  assert.equal(redis.subscribers[0].disconnected, true);
});

test('redis expiry source: invalid options fail at once', () => {
  const redis = fakeRedis();
  assert.throws(() => redisExpirySource(redis, { store: fakeStore, db: -1 }), RangeError);
  assert.throws(() => redisExpirySource(redis, { store: fakeStore, events: [] }), TypeError);
  assert.throws(() => redisExpirySource(redis, { store: fakeStore, events: ['set'] }), TypeError);
});

test('RedisStore maps its own keys back to cache keys', () => {
  const client = { status: 'ready', defineCommand() {}, on() {} };
  const versioned = new RedisStore(client, { prefix: 'app:' });
  assert.equal(versioned.redisKeyPattern(), 'lazy-layers:v2:*:app:*');
  assert.equal(versioned.cacheKeyOf('app:user:1'), undefined, 'not this layout');
  assert.equal(versioned.cacheKeyOf('lazy-layers:v2:{x}:app:user:1'), undefined, 'wrong slot tag');
  const plain = new RedisStore(client, { prefix: 'app:', keyLayout: 'legacy' });
  assert.equal(plain.redisKeyPattern(), 'app:*');
  assert.equal(plain.cacheKeyOf('app:user:1'), 'user:1');
  assert.equal(plain.cacheKeyOf('app:__lock:user:1'), undefined);
  assert.equal(plain.cacheKeyOf('app:__waiters:user:1'), undefined);
  assert.equal(plain.cacheKeyOf('other:user:1'), undefined);
});

test('end to end: a key expiring in Redis is reloaded through the cache', async () => {
  const redis = fakeRedis('Kx');
  const loads = [];
  const cache = createCache({
    refresh: { sources: redisExpirySource(redis, { store: fakeStore }) },
    logging: { enabled: false },
  });
  try {
    await until(() => redis.subscribers.length === 1 && redis.subscribers[0].patterns.length);
    cache.keepFresh('price:btc', async () => {
      loads.push(Date.now());
      return 101_000;
    });
    redis.subscribers[0].emit('pmessage', 'p', '__keyspace@0__:cache:price:btc', 'expired');
    await until(async () => (await cache.get('price:btc')) === 101_000);
    assert.equal(loads.length, 1);
  } finally {
    await cache.close();
  }
  assert.equal(redis.subscribers[0].disconnected, true);
});

// ── setupCache TTL defaults ─────────────────────────────────────────────────

test('setupCache: the cache-wide ttlMs reaches the shared layer, as documented', async () => {
  const written = [];
  class SpyStore extends MemoryStore {
    async setEncoded(key, buffer, options, originalBytes) {
      written.push(options?.levels?.L2?.ttlMs ?? options?.ttlMs);
      return super.setEncoded(key, buffer, options, originalBytes);
    }
  }
  const withTtl = await setupCache({ redis: false, l2: new SpyStore(), ttlMs: 30_000 });
  const withoutTtl = await setupCache({ redis: false, l2: new SpyStore() });
  try {
    await withTtl.set('k', 1);
    await withoutTtl.set('k', 1);
    assert.deepEqual(written, [30_000, 3_600_000]);
  } finally {
    await Promise.all([withTtl.close(), withoutTtl.close()]);
  }
});

test('a namespace keeps its own keys fresh under its prefix', async () => {
  const source = manualSource();
  const cache = createCache({ refresh: { sources: source }, logging: { enabled: false } });
  try {
    await until(() => source.onKey !== undefined);
    const users = cache.namespace('users');
    users.keepFresh(1, async () => 'Ada');
    source.fire('users:1');
    await until(async () => (await users.get(1)) === 'Ada');
    assert.equal(users.refresh(2), false);
  } finally {
    await cache.close();
  }
});

test('redis expiry source reports removals, so late servers reuse a reload', () => {
  assert.equal(redisExpirySource(fakeRedis('Kx'), { store: fakeStore }).reportsRemovals, true);
});
