/**
 * Batch reads and loads, namespaces, stale-while-revalidate, TTL jitter, the
 * per-cache logger and the ms() helper.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { HybridCache, MemoryBudget, ms } = await import('../dist/index.js');

const quiet = { enabled: false };
const sleep = (delay) => new Promise((resolve) => setTimeout(resolve, delay));

function newCache(options = {}) {
  const memoryBudget = new MemoryBudget({ maxMemory: 16 * 1024 * 1024, sampleIntervalMs: 0 });
  const cache = new HybridCache({ memoryBudget, logging: quiet, ...options });
  return {
    cache,
    async close() {
      await cache.close();
      memoryBudget.close();
    },
  };
}

// ── Batches ─────────────────────────────────────────────────────────────────

test('getMany returns values in key order with undefined for misses', async () => {
  const { cache, close } = newCache();
  try {
    await cache.setMany([
      ['a', 1],
      ['c', 3],
    ]);
    assert.deepEqual(await cache.getMany(['a', 'b', 'c', 'a']), [1, undefined, 3, 1]);
    await cache.deleteMany(['a', 'c']);
    assert.deepEqual(await cache.getMany(['a', 'c']), [undefined, undefined]);
  } finally {
    await close();
  }
});

test('getOrSetMany loads only the distinct misses, once, and stores them', async () => {
  const { cache, close } = newCache();
  const calls = [];
  try {
    await cache.set('hit', 'cached');
    const loader = async (keys) => {
      calls.push(keys);
      return new Map(keys.map((key) => [key, `loaded:${key}`]));
    };
    const values = await cache.getOrSetMany(['hit', 'x', 'y', 'x'], loader);
    assert.deepEqual(values, ['cached', 'loaded:x', 'loaded:y', 'loaded:x']);
    assert.deepEqual(calls, [['x', 'y']]);
    assert.deepEqual(await cache.getOrSetMany(['x', 'y'], loader), ['loaded:x', 'loaded:y']);
    assert.equal(calls.length, 1, 'stored values are served without loading again');
  } finally {
    await close();
  }
});

test('getOrSetMany accepts an array result and remembers keys the loader omits', async () => {
  const { cache, close } = newCache();
  let calls = 0;
  try {
    const loader = async (keys) => {
      calls += 1;
      return keys.map((key) => (key === 'missing' ? undefined : key.toUpperCase()));
    };
    assert.deepEqual(await cache.getOrSetMany(['a', 'missing'], loader), ['A', undefined]);
    assert.deepEqual(await cache.getOrSetMany(['missing'], loader), [undefined]);
    assert.equal(calls, 1, 'the miss is held by the negative cache');
    await assert.rejects(
      cache.getOrSetMany(['p', 'q'], async () => ['only one']),
      /one entry per requested key/,
    );
  } finally {
    await close();
  }
});

test('a concurrent getOrSet joins a key that a batch is already loading', async () => {
  const { cache, close } = newCache();
  let batchCalls = 0;
  let singleCalls = 0;
  try {
    let releaseBatch;
    const gate = new Promise((resolve) => {
      releaseBatch = resolve;
    });
    const batch = cache.getOrSetMany(['shared', 'other'], async (keys) => {
      batchCalls += 1;
      await gate;
      return keys.map((key) => `batch:${key}`);
    });
    await sleep(5);
    const single = cache.getOrSet('shared', async () => {
      singleCalls += 1;
      return 'single';
    });
    releaseBatch();
    assert.deepEqual(await batch, ['batch:shared', 'batch:other']);
    assert.equal(await single, 'batch:shared');
    assert.equal(batchCalls, 1);
    assert.equal(singleCalls, 0);
  } finally {
    await close();
  }
});

test('a batch fill never overwrites a delete that happened while it loaded', async () => {
  const { cache, close } = newCache();
  try {
    let releaseBatch;
    const gate = new Promise((resolve) => {
      releaseBatch = resolve;
    });
    const batch = cache.getOrSetMany(['row'], async () => {
      await gate;
      return ['obsolete'];
    });
    await sleep(5);
    await cache.set('row', 'replacement');
    releaseBatch();
    await batch;
    assert.equal(await cache.get('row'), 'replacement');
  } finally {
    await close();
  }
});

test('a failing batch loader rejects every caller waiting on it', async () => {
  const { cache, close } = newCache();
  try {
    await assert.rejects(
      cache.getOrSetMany(['a', 'b'], async () => {
        throw new Error('origin down');
      }),
      /origin down/,
    );
    assert.deepEqual(await cache.getMany(['a', 'b']), [undefined, undefined]);
  } finally {
    await close();
  }
});

// ── Namespaces ──────────────────────────────────────────────────────────────

test('a namespace prefixes its keys and clear() removes only its own keys', async () => {
  const { cache, close } = newCache();
  try {
    const users = cache.namespace('users');
    const orders = cache.namespace('orders');
    await users.set('1', { name: 'Ada' });
    await orders.set('1', { total: 9 });
    await cache.set('plain', true);
    assert.deepEqual(await cache.get('users:1'), { name: 'Ada' });
    assert.deepEqual(await users.get('1'), { name: 'Ada' });

    await users.clear();
    assert.equal(await users.get('1'), undefined);
    assert.deepEqual(await orders.get('1'), { total: 9 });
    assert.equal(await cache.get('plain'), true);
  } finally {
    await close();
  }
});

test('namespaces nest and pass unprefixed keys to batch loaders', async () => {
  const { cache, close } = newCache();
  try {
    const tenantUsers = cache.namespace('tenant:42').namespace('users');
    assert.equal(tenantUsers.key('7'), 'tenant:42:users:7');
    const seen = [];
    const values = await tenantUsers.getOrSetMany(['7', '8'], async (keys) => {
      seen.push(...keys);
      return new Map(keys.map((key) => [key, Number(key)]));
    });
    assert.deepEqual(values, [7, 8]);
    assert.deepEqual(seen, ['7', '8']);
    assert.equal(await cache.get('tenant:42:users:8'), 8);
  } finally {
    await close();
  }
});

test('a namespace name cannot contain the pattern wildcard', async () => {
  const { cache, close } = newCache();
  try {
    assert.throws(() => cache.namespace('bad*'), /wildcard/);
    assert.throws(() => cache.namespace(''), /non-empty/);
  } finally {
    await close();
  }
});

// ── Stale-while-revalidate ──────────────────────────────────────────────────

test('stale-while-revalidate serves the old value at once and refreshes once', async () => {
  const { cache, close } = newCache({
    ttlMs: 60,
    staleWhileRevalidate: true,
    failSafe: { staleTtlMs: 10_000 },
  });
  let loads = 0;
  try {
    let version = 1;
    const loader = async () => {
      loads += 1;
      await sleep(15);
      return `v${version}`;
    };
    assert.equal(await cache.getOrSet('k', loader), 'v1');
    await sleep(80);
    version = 2;
    const started = performance.now();
    const results = await Promise.all([
      cache.getOrSet('k', loader),
      cache.getOrSet('k', loader),
      cache.getOrSet('k', loader),
    ]);
    assert.ok(performance.now() - started < 12, 'callers did not wait for the origin');
    assert.deepEqual(results, ['v1', 'v1', 'v1']);
    await sleep(30);
    assert.equal(loads, 2, 'one background refresh for three callers');
    assert.equal(await cache.get('k'), 'v2');
  } finally {
    await close();
  }
});

test('stale-while-revalidate never serves a value after it was invalidated', async () => {
  const { cache, close } = newCache({
    ttlMs: 20,
    staleWhileRevalidate: true,
    failSafe: { staleTtlMs: 10_000 },
  });
  try {
    await cache.getOrSet('k', async () => 'old');
    await cache.invalidate('k');
    assert.equal(await cache.getOrSet('k', async () => 'fresh'), 'fresh');
  } finally {
    await close();
  }
});

// ── TTL jitter ──────────────────────────────────────────────────────────────

test('ttlJitter spreads expiry within the configured fraction', async () => {
  const { MemoryStore } = await import('../dist/index.js');
  const memoryBudget = new MemoryBudget({ maxMemory: 16 * 1024 * 1024, sampleIntervalMs: 0 });
  const l1 = new MemoryStore({ memoryBudget, levels: { L1: { maxEntries: 1000 } } });
  const cache = new HybridCache({
    l1,
    memoryBudget,
    logging: quiet,
    ttlMs: 10_000,
    ttlJitter: 0.2,
  });
  try {
    for (let i = 0; i < 200; i++) await cache.set(`k${i}`, i);
    const { keys } = await l1.inspect({ limit: 1000, includeValues: false });
    const remaining = keys.map((entry) => entry.ttlRemainingMs);
    const min = Math.min(...remaining);
    const max = Math.max(...remaining);
    assert.equal(remaining.length, 200);
    assert.ok(min >= 7_900 && max <= 12_100, `range ${min}-${max}`);
    assert.ok(max - min > 1_000, 'expiry times are spread out');
    assert.throws(() => new HybridCache({ ttlJitter: 1, logging: quiet }), /ttlJitter/);
  } finally {
    await cache.close();
    l1.close();
    memoryBudget.close();
  }
});

// ── Logger and durations ────────────────────────────────────────────────────

test('an injected logger receives debug lines with fields first', async () => {
  const lines = [];
  const logger = { debug: (fields, message) => lines.push({ fields, message }) };
  const { cache, close } = newCache({ logger });
  try {
    await cache.set('k', 1);
    await cache.get('k');
    const hit = lines.find((line) => line.message === 'cache hit');
    assert.deepEqual(hit?.fields, { key: 'k', level: 'L1' });
  } finally {
    await close();
  }
});

test('ms() converts readable durations', () => {
  assert.equal(ms(250), 250);
  assert.equal(ms('500ms'), 500);
  assert.equal(ms('30s'), 30_000);
  assert.equal(ms('2.5h'), 9_000_000);
  assert.equal(ms('7d'), 604_800_000);
  assert.throws(() => ms('soon'), RangeError);
  assert.throws(() => ms(-1), RangeError);
});
