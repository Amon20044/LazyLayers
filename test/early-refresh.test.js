/**
 * earlyRefresh: a getOrSet hit after a share of the value's lifetime reloads
 * the key once in the background, while callers keep the cached value.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

const { HybridCache, serialize, deserialize } = await import('../dist/index.js');

const quiet = { enabled: false };

/** A loader that counts its calls and returns the call number. */
function countingLoader({ delayMs = 0, failAfter = Number.POSITIVE_INFINITY } = {}) {
  const loader = async () => {
    loader.calls += 1;
    if (delayMs > 0) await sleep(delayMs);
    if (loader.calls > failAfter) throw new Error('origin down');
    return { version: loader.calls };
  };
  loader.calls = 0;
  return loader;
}

/**
 * An encoded shared tier that expires entries itself, as Redis does. Like
 * RedisStore, it takes the TTL from the call, then from its own configuration.
 */
function sharedTier({ ttlMs }) {
  const entries = new Map();
  const ttlOf = (options) => options?.levels?.L2?.ttlMs ?? options?.ttlMs ?? ttlMs;
  const live = (key) => {
    const entry = entries.get(key);
    if (entry === undefined) return undefined;
    if (entry.expiresAt <= Date.now()) {
      entries.delete(key);
      return undefined;
    }
    return entry;
  };
  return {
    encodedFormat: 'lazy-layers-hc1',
    async getEncoded(key) {
      const entry = live(key);
      return entry && { buffer: entry.buffer, ttlRemainingMs: entry.expiresAt - Date.now() };
    },
    async setEncoded(key, buffer, options) {
      entries.set(key, { buffer: Buffer.from(buffer), expiresAt: Date.now() + ttlOf(options) });
    },
    async get(key) {
      const entry = live(key);
      return entry && deserialize(entry.buffer);
    },
    async set(key, value, options) {
      await this.setEncoded(key, serialize(value), options);
    },
    async has(key) {
      return live(key) !== undefined;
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
    async getOrSet(key, loader, options) {
      const cached = await this.get(key);
      if (cached !== undefined) return cached;
      const value = await loader();
      await this.set(key, value, options);
      return value;
    },
  };
}

/** Wait until the background refresh of `key` has finished. */
async function refreshSettled(cache) {
  for (let attempt = 0; attempt < 100 && cache.runtimeGauges().inflightKeys > 0; attempt += 1) {
    await sleep(2);
  }
}

test('a hit after the early-refresh point serves the cached value and reloads it once', async (t) => {
  const events = [];
  const cache = new HybridCache({
    logging: quiet,
    ttlMs: 300,
    earlyRefresh: 0.5,
    events: [(event) => events.push(event)],
  });
  t.after(() => cache.close());
  const loader = countingLoader();

  assert.deepEqual(await cache.getOrSet('k', loader), { version: 1 });
  assert.deepEqual(await cache.getOrSet('k', loader), { version: 1 });
  assert.equal(loader.calls, 1);
  assert.equal(events.filter((event) => event.type === 'refresh:early').length, 0);

  await sleep(170);
  // Past 50% of the 300 ms lifetime: the caller still gets the cached value.
  assert.deepEqual(await cache.getOrSet('k', loader), { version: 1 });
  await refreshSettled(cache);
  assert.equal(loader.calls, 2);
  assert.equal(events.filter((event) => event.type === 'refresh:early').length, 1);

  // The new value replaced the old one, with a new lifetime of its own.
  assert.deepEqual(await cache.getOrSet('k', loader), { version: 2 });
  assert.equal(loader.calls, 2);
});

test('concurrent hits start one refresh, and none of them waits for it', async (t) => {
  const cache = new HybridCache({ logging: quiet, ttlMs: 300, earlyRefresh: 0.5 });
  t.after(() => cache.close());
  const loader = countingLoader({ delayMs: 40 });
  await cache.getOrSet('k', loader);
  await sleep(170);

  const started = performance.now();
  const values = await Promise.all(Array.from({ length: 50 }, () => cache.getOrSet('k', loader)));
  // The 40 ms reload ran in the background.
  assert.ok(performance.now() - started < 30);
  assert.ok(values.every((value) => value.version === 1));
  await refreshSettled(cache);
  assert.equal(loader.calls, 2);
});

test('a failed refresh keeps the value and waits until halfway to expiry before retrying', async (t) => {
  const cache = new HybridCache({ logging: quiet, ttlMs: 400, earlyRefresh: 0.5 });
  t.after(() => cache.close());
  const loader = countingLoader({ failAfter: 1 });
  await cache.getOrSet('k', loader);

  await sleep(210);
  assert.deepEqual(await cache.getOrSet('k', loader), { version: 1 });
  await refreshSettled(cache);
  assert.equal(loader.calls, 2);

  // About 190 ms are left, so the next attempt waits about 95 ms.
  for (let hit = 0; hit < 10; hit += 1) {
    assert.deepEqual(await cache.getOrSet('k', loader), { version: 1 });
  }
  await sleep(40);
  assert.deepEqual(await cache.getOrSet('k', loader), { version: 1 });
  assert.equal(loader.calls, 2);

  await sleep(80);
  assert.deepEqual(await cache.getOrSet('k', loader), { version: 1 });
  await refreshSettled(cache);
  assert.equal(loader.calls, 3);
});

test('with an L2, the lifetime is the L2 TTL, and a value read back from L2 keeps its age', async (t) => {
  const cache = new HybridCache({
    logging: quiet,
    l2: sharedTier({ ttlMs: 1_000 }),
    earlyRefresh: 0.5,
    levels: { L1: { ttlMs: 300 }, L2: { ttlMs: 1_000 } },
  });
  t.after(() => cache.close());
  const loader = countingLoader();
  await cache.getOrSet('k', loader);

  // Half of the L1 TTL has passed, but not half of the 1 s lifetime.
  await sleep(200);
  await cache.getOrSet('k', loader);
  await refreshSettled(cache);
  assert.equal(loader.calls, 1);

  // L1 expired at 300 ms; the value comes back from L2 with 650 ms left.
  await sleep(150);
  assert.deepEqual(await cache.getOrSet('k', loader), { version: 1 });
  await refreshSettled(cache);
  assert.equal(loader.calls, 1);

  // Past 500 ms of its life: the next L1 hit refreshes it.
  await sleep(200);
  assert.deepEqual(await cache.getOrSet('k', loader), { version: 1 });
  await refreshSettled(cache);
  assert.equal(loader.calls, 2);
  assert.deepEqual(await cache.getOrSet('k', loader), { version: 2 });
});

test('a delete during a refresh is not undone by it', async (t) => {
  const cache = new HybridCache({ logging: quiet, ttlMs: 300, earlyRefresh: 0.5 });
  t.after(() => cache.close());
  const loader = countingLoader({ delayMs: 30 });
  await cache.getOrSet('k', loader);
  await sleep(170);

  await cache.getOrSet('k', loader);
  await cache.delete('k');
  await refreshSettled(cache);
  assert.equal(await cache.get('k'), undefined);
});

test('get() never refreshes, and a cache without earlyRefresh never reloads early', async (t) => {
  const cache = new HybridCache({ logging: quiet, ttlMs: 200 });
  t.after(() => cache.close());
  const loader = countingLoader();
  await cache.getOrSet('k', loader);
  await sleep(150);
  await cache.getOrSet('k', loader);
  await cache.get('k');
  await refreshSettled(cache);
  assert.equal(loader.calls, 1);
});

test('earlyRefresh must be a fraction between 0 and 1', () => {
  for (const earlyRefresh of [0, 1, 1.5, -0.1, Number.NaN]) {
    assert.throws(() => new HybridCache({ logging: quiet, earlyRefresh }), /earlyRefresh/);
  }
  const cache = new HybridCache({ logging: quiet });
  assert.rejects(() => cache.getOrSet('k', async () => 1, { earlyRefresh: 2 }), /earlyRefresh/);
  return cache.close();
});
