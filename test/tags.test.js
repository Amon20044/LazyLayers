/**
 * Tag invalidation: entries carry the token of each of their tags, and
 * invalidateTags() replaces the tokens, so every entry recorded under the old
 * ones reads as a miss, in every layer and on every instance.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

const { HybridCache, serialize, deserialize } = await import('../dist/index.js');
const { BroadcastEventBus } = await import('../dist/coordination/index.js');

const quiet = { enabled: false };

/** An encoded shared tier that keeps raw bytes and expires them itself, as Redis does. */
function sharedTier({ ttlMs = 60_000 } = {}) {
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
    entries,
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

/** Event buses joined to each other, delivering every publish to the rest. */
function joinedBuses(count) {
  const buses = [];
  for (let index = 0; index < count; index += 1) {
    const bus = new BroadcastEventBus({
      send: async (payload) => {
        await Promise.all(
          buses.filter((other) => other !== bus).map((other) => other.deliver(payload)),
        );
      },
    });
    buses.push(bus);
  }
  return buses;
}

function counting(value) {
  const loader = async () => {
    loader.calls += 1;
    return typeof value === 'function' ? value(loader.calls) : value;
  };
  loader.calls = 0;
  return loader;
}

test('invalidateTags removes every entry with one of the tags, and nothing else', async (t) => {
  const cache = new HybridCache({ logging: quiet });
  t.after(() => cache.close());

  await cache.set('product:1', { id: 1 }, { tags: ['products', 'store:7'] });
  await cache.set('product:2', { id: 2 }, { tags: ['products'] });
  await cache.set('store:7', { id: 7 }, { tags: ['store:7'] });
  await cache.set('plain', { id: 0 });

  await cache.invalidateTags(['products']);
  assert.equal(await cache.get('product:1'), undefined);
  assert.equal(await cache.get('product:2'), undefined);
  assert.equal(cache.peekLocal('product:1'), undefined);
  assert.equal(await cache.has('product:2'), false);
  assert.deepEqual(await cache.get('store:7'), { id: 7 });
  assert.deepEqual(await cache.get('plain'), { id: 0 });

  // A value written after the invalidation is valid again.
  await cache.set('product:1', { id: 1, v: 2 }, { tags: ['products'] });
  assert.deepEqual(await cache.get('product:1'), { id: 1, v: 2 });
  assert.equal(await cache.has('product:1'), true);
});

test('getOrSet reloads a tagged key after its tag is invalidated', async (t) => {
  const events = [];
  const cache = new HybridCache({ logging: quiet, events: [(event) => events.push(event)] });
  t.after(() => cache.close());
  const loader = counting((call) => ({ version: call }));

  assert.deepEqual(await cache.getOrSet('k', loader, { tags: ['t'] }), { version: 1 });
  assert.deepEqual(await cache.getOrSet('k', loader, { tags: ['t'] }), { version: 1 });
  await cache.invalidateTags(['t']);
  assert.deepEqual(await cache.getOrSet('k', loader, { tags: ['t'] }), { version: 2 });
  assert.equal(loader.calls, 2);
  assert.deepEqual(
    events.filter((event) => event.type === 'delete-tags').map((event) => event.tags),
    [['t']],
  );
});

test('a load that started before an invalidation does not bring the old value back', async (t) => {
  const cache = new HybridCache({ logging: quiet });
  t.after(() => cache.close());
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const slow = async () => {
    await gate;
    return 'loaded before the invalidation';
  };

  const pending = cache.getOrSet('k', slow, { tags: ['t'] });
  await sleep(5);
  await cache.invalidateTags(['t']);
  release();
  // The caller still gets what it waited for...
  assert.equal(await pending, 'loaded before the invalidation');
  // ...but it is not served to anyone after the invalidation.
  assert.equal(await cache.get('k'), undefined);
  assert.equal(await cache.getOrSet('k', async () => 'fresh', { tags: ['t'] }), 'fresh');
});

test('with a shared L2 and a bus, an invalidation on one instance reaches the others', async (t) => {
  const l2 = sharedTier();
  const [busA, busB] = joinedBuses(2);
  const a = new HybridCache({ logging: quiet, l2, eventBus: busA, source: 'a' });
  const b = new HybridCache({ logging: quiet, l2, eventBus: busB, source: 'b' });
  t.after(() => Promise.all([a.close(), b.close()]));
  await Promise.all([a.ready(), b.ready()]);

  await a.set('product:1', { id: 1 }, { tags: ['products'] });
  // B reads it from L2, checks its tag, and keeps it in L1.
  assert.deepEqual(await b.get('product:1'), { id: 1 });
  assert.deepEqual(b.peekLocal('product:1'), { id: 1 });

  await a.invalidateTags(['products']);
  assert.equal(b.peekLocal('product:1'), undefined);
  assert.equal(await b.get('product:1'), undefined);
  assert.equal(await a.get('product:1'), undefined);
});

test('the invalidation travels as an ordinary delete, which releases without tags ignore', async (t) => {
  const published = [];
  const eventBus = {
    async publish(event) {
      published.push(event);
    },
    async subscribe() {},
  };
  const cache = new HybridCache({ logging: quiet, eventBus });
  t.after(() => cache.close());
  await cache.ready();
  await cache.invalidateTags(['products', 'store:7']);
  assert.equal(published.length, 1);
  assert.equal(published[0].type, 'del');
  assert.deepEqual(published[0].keys, ['__lazy-layers:tag:products', '__lazy-layers:tag:store:7']);
});

test('without a bus, other instances see an invalidation within one L1 TTL', async (t) => {
  const l2 = sharedTier();
  const a = new HybridCache({ logging: quiet, l2 });
  const b = new HybridCache({ logging: quiet, l2, levels: { L1: { ttlMs: 60 } } });
  t.after(() => Promise.all([a.close(), b.close()]));

  await a.set('k', 'v', { tags: ['t'] });
  assert.equal(await b.get('k'), 'v');
  await a.invalidateTags(['t']);
  await sleep(90);
  assert.equal(await b.get('k'), undefined);
});

test('tagged L2 records read as misses to code that does not check tags', async (t) => {
  const l2 = sharedTier();
  const cache = new HybridCache({ logging: quiet, l2 });
  t.after(() => cache.close());
  await cache.set('k', { secret: true }, { tags: ['t'] });

  const raw = l2.entries.get('k').buffer;
  assert.equal(raw.toString('ascii', 0, 4), 'HC1T');
  // The record format of every earlier release: an unknown HC1 tag is a miss.
  assert.equal(deserialize(raw), null);
});

test('a lost token record makes its entries misses instead of reviving them', async (t) => {
  const l2 = sharedTier();
  const writer = new HybridCache({ logging: quiet, l2 });
  t.after(() => writer.close());
  await writer.set('k', 'v', { tags: ['t'] });
  await writer.invalidateTags(['t']);
  await writer.set('k2', 'v2', { tags: ['t'] });

  // The token record is evicted from L2; a new instance must not accept
  // either entry by treating the missing token as the original one.
  l2.entries.delete('__lazy-layers:tag:t');
  const reader = new HybridCache({ logging: quiet, l2 });
  t.after(() => reader.close());
  assert.equal(await reader.get('k'), undefined);
  assert.equal(await reader.get('k2'), undefined);
});

test('a tagged value is never served as a fail-safe snapshot after its tag is invalidated', async (t) => {
  const cache = new HybridCache({
    logging: quiet,
    ttlMs: 30,
    staleWhileRevalidate: true,
    failSafe: { enabled: true, staleTtlMs: 60_000 },
  });
  t.after(() => cache.close());
  await cache.getOrSet('k', async () => 'old', { tags: ['t'] });
  await cache.invalidateTags(['t']);
  await sleep(50);
  await assert.rejects(
    cache.getOrSet(
      'k',
      async () => {
        throw new Error('origin down');
      },
      { tags: ['t'] },
    ),
    /origin down/,
  );
});

test('getOrSetMany and namespaces carry tags too', async (t) => {
  const cache = new HybridCache({ logging: quiet });
  t.after(() => cache.close());
  const users = cache.namespace('users');
  await users.set('1', 'ada', { tags: ['team:1'] });
  const loaded = await cache.getOrSetMany(
    ['a', 'b'],
    async (missing) => new Map(missing.map((key) => [key, `value ${key}`])),
    { tags: ['team:1'] },
  );
  assert.deepEqual(loaded, ['value a', 'value b']);

  await users.invalidateTags(['team:1']);
  assert.equal(await users.get('1'), undefined);
  assert.deepEqual(await cache.getMany(['a', 'b']), [undefined, undefined]);
});

test('tags are checked when configured', () => {
  const cache = new HybridCache({ logging: quiet });
  assert.rejects(() => cache.set('k', 1, { tags: 'products' }), /array of strings/);
  assert.rejects(() => cache.set('k', 1, { tags: [''] }), /non-empty string/);
  assert.rejects(
    () => cache.set('k', 1, { tags: Array.from({ length: 33 }, (_, i) => `t${i}`) }),
    /at most 32 tags/,
  );
  assert.rejects(() => cache.invalidateTags([42]), /non-empty string/);
  return cache.close();
});
