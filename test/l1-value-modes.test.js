/**
 * L1 value modes: `encoded` (default, every read is a private copy) and
 * `reference` (the stored object itself is returned, with no decoding).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { HybridCache, MemoryBudget, MemoryStore } = await import('../dist/index.js');

const quiet = { enabled: false };

function budget() {
  return new MemoryBudget({ maxMemory: 16 * 1024 * 1024, sampleIntervalMs: 0 });
}

function referenceCache(extra = {}) {
  const memoryBudget = budget();
  const cache = new HybridCache({
    memoryBudget,
    logging: quiet,
    levels: { L1: { valueMode: 'reference', maxEntries: 1000, ...extra.L1 } },
    ...extra.cache,
  });
  return { cache, memoryBudget };
}

test('encoded mode returns a private copy on every read', async () => {
  const memoryBudget = budget();
  const cache = new HybridCache({ memoryBudget, logging: quiet });
  try {
    const value = { items: [1, 2, 3] };
    await cache.set('k', value);
    const first = await cache.get('k');
    const second = await cache.get('k');
    assert.deepEqual(first, value);
    assert.notEqual(first, value, 'the stored copy is not the caller object');
    assert.notEqual(first, second, 'each read decodes its own copy');
    first.items.push(4);
    assert.deepEqual(await cache.get('k'), { items: [1, 2, 3] }, 'mutating a copy changes nothing');
  } finally {
    await cache.close();
    memoryBudget.close();
  }
});

test('reference mode returns the stored object itself', async () => {
  const { cache, memoryBudget } = referenceCache({ L1: { freezeValues: false } });
  try {
    const value = { items: [1, 2, 3] };
    await cache.set('k', value);
    assert.equal(await cache.get('k'), value);
    assert.equal(await cache.get('k'), value);
    assert.equal(await cache.getOrSet('k', async () => assert.fail('loader must not run')), value);
  } finally {
    await cache.close();
    memoryBudget.close();
  }
});

test('reference mode deep-freezes stored values by default outside production', async () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'development';
  const { cache, memoryBudget } = referenceCache();
  try {
    const value = { nested: { list: [1] }, bytes: Buffer.from('ok') };
    await cache.set('k', value);
    const read = await cache.get('k');
    assert.equal(Object.isFrozen(read), true);
    assert.equal(Object.isFrozen(read.nested), true);
    assert.equal(Object.isFrozen(read.nested.list), true);
    assert.throws(() => {
      read.nested.list.push(2);
    }, TypeError);
    assert.equal(read.bytes.toString(), 'ok', 'Buffers are left writable and intact');
  } finally {
    process.env.NODE_ENV = previous;
    await cache.close();
    memoryBudget.close();
  }
});

test('reference mode does not freeze in production unless asked', async () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  const unfrozen = referenceCache();
  const frozen = referenceCache({ L1: { freezeValues: true } });
  try {
    const a = { n: 1 };
    const b = { n: 2 };
    await unfrozen.cache.set('k', a);
    await frozen.cache.set('k', b);
    assert.equal(Object.isFrozen(a), false);
    assert.equal(Object.isFrozen(b), true);
  } finally {
    process.env.NODE_ENV = previous;
    for (const { cache, memoryBudget } of [unfrozen, frozen]) {
      await cache.close();
      memoryBudget.close();
    }
  }
});

test('reference mode charges an estimate, the encoded size, or a custom sizeOf', async () => {
  const encodedSize = new MemoryStore({
    memoryBudget: budget(),
    levels: { L1: { valueMode: 'reference', freezeValues: false, sizeOf: 'encoded' } },
  });
  await encodedSize.set('k', { text: 'x'.repeat(5_000) });
  assert.ok(encodedSize.payloadBytesOf('k') > 5_000 && encodedSize.payloadBytesOf('k') < 5_100);
  encodedSize.close();
  encodedSize.memoryBudget.close();
  assert.throws(
    () => new MemoryStore({ levels: { L1: { valueMode: 'reference', sizeOf: 'exact' } } }),
    /sizeOf must be/,
  );

  const measured = new MemoryStore({
    memoryBudget: budget(),
    levels: { L1: { valueMode: 'reference', freezeValues: false } },
  });
  const custom = new MemoryStore({
    memoryBudget: budget(),
    levels: { L1: { valueMode: 'reference', freezeValues: false, sizeOf: () => 10_000 } },
  });
  try {
    const value = { text: 'x'.repeat(5_000) };
    await measured.set('k', value);
    await custom.set('k', value);
    const measuredBytes = measured.stats().retainedBytes;
    const customBytes = custom.stats().retainedBytes;
    assert.ok(measuredBytes > 5_000 && measuredBytes < 6_000, `measured ${measuredBytes}`);
    assert.ok(customBytes > 10_000 && customBytes < 11_000, `custom ${customBytes}`);
    assert.equal(measured.payloadBytesOf('k') > 5_000, true);
  } finally {
    for (const store of [measured, custom]) {
      const memoryBudget = store.memoryBudget;
      store.close();
      memoryBudget.close();
    }
  }
});

test('reference mode keeps values encoding cannot represent, unless sizeOf is encoded', async () => {
  const circular = { name: 'loop' };
  circular.self = circular;

  const estimated = new MemoryStore({
    memoryBudget: budget(),
    levels: { L1: { valueMode: 'reference', freezeValues: false } },
  });
  const encoded = new MemoryStore({
    memoryBudget: budget(),
    levels: { L1: { valueMode: 'reference', freezeValues: false, sizeOf: 'encoded' } },
  });
  try {
    await estimated.set('k', circular);
    assert.equal(await estimated.get('k'), circular, 'the bounded estimate handles cycles');
    assert.ok(estimated.payloadBytesOf('k') > 0);

    await encoded.set('k', circular);
    assert.equal(
      await encoded.get('k'),
      undefined,
      'an unmeasurable value is rejected, not stored unaccounted',
    );
    assert.equal(encoded.stats().rejected, 1);
  } finally {
    for (const store of [estimated, encoded]) {
      const memoryBudget = store.memoryBudget;
      store.close();
      memoryBudget.close();
    }
  }
});

test('the size estimate is close to the encoded size for typical records', async () => {
  const { estimateHeapBytes } = await import('../dist/memory/sizeEstimate.js');
  const { measureEncodedBytes } = await import('../dist/utils/serializer.js');
  const record = {
    id: 42,
    email: 'user42@example.com',
    roles: ['reader', 'writer'],
    settings: { theme: 'dark', notifications: true },
    bio: 'x'.repeat(800),
    tags: new Set(['a', 'b']),
    bytes: Buffer.alloc(100),
  };
  const estimate = estimateHeapBytes(record);
  const encoded = measureEncodedBytes({ ...record, tags: [...record.tags] });
  assert.ok(
    estimate > encoded * 0.8 && estimate < encoded * 2,
    `estimate ${estimate}, encoded ${encoded}`,
  );
  const deep = {};
  let cursor = deep;
  for (let i = 0; i < 10_000; i++) cursor = cursor.next = {};
  assert.ok(Number.isFinite(estimateHeapBytes(deep)), 'deep structures stop at the depth bound');
});

test('reference mode keeps byte accounting exact through replace, delete and clear', async () => {
  const store = new MemoryStore({
    memoryBudget: budget(),
    levels: { L1: { valueMode: 'reference', freezeValues: false, maxEntries: 50 } },
  });
  try {
    for (let i = 0; i < 400; i++) {
      await store.set(`k${i % 70}`, { i, text: 'y'.repeat(i % 200) });
      if (i % 5 === 0) await store.delete(`k${(i * 3) % 70}`);
    }
    assert.ok((await store.size()) <= 50);
    assert.equal(store.stats().retainedBytes, store.memoryBudget.snapshot().categories.fresh);
    await store.clear();
    assert.equal(store.memoryBudget.snapshot().categories.fresh, 0);
  } finally {
    const memoryBudget = store.memoryBudget;
    store.close();
    memoryBudget.close();
  }
});

class EncodedL2 {
  encodedFormat = 'lazy-layers-hc1';
  values = new Map();
  async set() {
    throw new Error('not used');
  }
  async setEncoded(key, buffer) {
    this.values.set(key, Buffer.from(buffer));
  }
  async get() {
    return undefined;
  }
  async getEncoded(key) {
    const buffer = this.values.get(key);
    return buffer ? { buffer: Buffer.from(buffer), ttlRemainingMs: 60_000 } : undefined;
  }
  async getOrSet() {
    return undefined;
  }
  async has(key) {
    return this.values.has(key);
  }
  async delete(key) {
    this.values.delete(key);
  }
  async deleteByPattern() {}
  async clear() {
    this.values.clear();
  }
  async size() {
    return this.values.size;
  }
}

test('reference mode promotes an L2 hit as an object and serves it without decoding again', async () => {
  const l2 = new EncodedL2();
  const memoryBudget = budget();
  const writer = new HybridCache({ l1: false, l2, logging: quiet });
  const reader = new HybridCache({
    memoryBudget,
    l2,
    logging: quiet,
    levels: { L1: { valueMode: 'reference', freezeValues: false } },
  });
  try {
    await writer.set('row', { id: 1, tags: ['a'] });
    const first = await reader.get('row');
    assert.deepEqual(first, { id: 1, tags: ['a'] });
    l2.values.clear();
    assert.equal(await reader.get('row'), first, 'the promoted object is served from L1');
  } finally {
    await writer.close();
    await reader.close();
    memoryBudget.close();
  }
});

test('reference mode serves the stored object as a fail-safe value when the loader fails', async () => {
  const { cache, memoryBudget } = referenceCache({
    L1: { ttlMs: 20, freezeValues: false },
    cache: { failSafe: { staleTtlMs: 10_000 } },
  });
  try {
    const value = { fresh: true };
    await cache.set('k', value);
    assert.equal(await cache.get('k'), value);
    await new Promise((resolve) => setTimeout(resolve, 40));
    const served = await cache.getOrSet('k', async () => {
      throw new Error('origin down');
    });
    assert.equal(served, value);
  } finally {
    await cache.close();
    memoryBudget.close();
  }
});

test('reference mode inspection reports the value and its estimated size', async () => {
  const store = new MemoryStore({
    memoryBudget: budget(),
    levels: { L1: { valueMode: 'reference', freezeValues: false } },
  });
  try {
    const value = { hello: 'world' };
    await store.set('k', value);
    const { keys } = await store.inspect();
    assert.equal(keys.length, 1);
    assert.equal(keys[0].encoding, 'reference');
    assert.equal(keys[0].value, value);
    assert.ok(keys[0].serializedBytes > 0);
    const encoded = await store.getEncoded('k');
    assert.equal(encoded.buffer.subarray(0, 3).toString(), 'HC1', 'encoded on demand');
  } finally {
    const memoryBudget = store.memoryBudget;
    store.close();
    memoryBudget.close();
  }
});

test('an unknown value mode fails at configuration time', () => {
  assert.throws(
    () => new MemoryStore({ levels: { L1: { valueMode: 'pointer' } } }),
    /valueMode must be/,
  );
});

test('peekLocal reads L1 synchronously and never reaches L2', async () => {
  const l2 = new EncodedL2();
  const memoryBudget = budget();
  const cache = new HybridCache({ memoryBudget, l2, logging: quiet });
  const other = new HybridCache({ l1: false, l2, logging: quiet });
  try {
    await cache.set('local', { here: true });
    assert.deepEqual(cache.peekLocal('local'), { here: true });
    await other.set('remote-only', 1);
    assert.equal(cache.peekLocal('remote-only'), undefined, 'L2 is not consulted');
    assert.equal(await cache.get('remote-only'), 1, 'get still reads L2');
    assert.equal(cache.peekLocal('remote-only'), 1, 'and promotes for later local reads');
    await cache.close();
    assert.throws(() => cache.peekLocal('local'), /closed/i);
  } finally {
    await cache.close();
    await other.close();
    memoryBudget.close();
  }
});

test('fail-safe snapshots come from L1 as values leave it, never from deletes', async () => {
  for (const valueMode of ['encoded', 'reference']) {
    const memoryBudget = new MemoryBudget({ maxMemory: 16 * 1024 * 1024, sampleIntervalMs: 0 });
    const cache = new HybridCache({
      memoryBudget,
      logging: quiet,
      levels: { L1: { valueMode, freezeValues: false, ttlMs: 10, maxEntries: 2 } },
      failSafe: { staleTtlMs: 10_000 },
    });
    const failing = async () => {
      throw new Error('origin down');
    };
    try {
      for (let i = 0; i < 200; i++) await cache.get('hot');
      await cache.set('hot', { v: 1 });
      for (let i = 0; i < 200; i++) await cache.get('hot');
      assert.equal(cache.runtimeGauges().staleEntries, 0, `${valueMode}: hits create no snapshots`);

      await new Promise((resolve) => setTimeout(resolve, 25));
      assert.deepEqual(
        await cache.getOrSet('hot', failing),
        { v: 1 },
        `${valueMode}: expired value serves`,
      );

      await cache.set('evicted', 'first');
      await cache.set('filler-1', 1);
      await cache.set('filler-2', 2);
      assert.equal(
        await cache.getOrSet('evicted', failing),
        'first',
        `${valueMode}: evicted value serves`,
      );

      await cache.set('gone', 'secret');
      await cache.delete('gone');
      await assert.rejects(
        cache.getOrSet('gone', failing),
        /origin down/,
        `${valueMode}: deleted value never serves`,
      );
    } finally {
      await cache.close();
      memoryBudget.close();
    }
  }
});

test('a full byte budget still admits new writes when fail-safe is on', async () => {
  for (const valueMode of ['encoded', 'reference']) {
    const memoryBudget = new MemoryBudget({ maxMemory: 64 * 1024, sampleIntervalMs: 0 });
    const cache = new HybridCache({
      memoryBudget,
      logging: quiet,
      levels: {
        L1: { valueMode, freezeValues: false, maxEntries: 10_000, admission: { enabled: false } },
      },
      failSafe: { staleTtlMs: 60_000 },
    });
    try {
      const value = (i) => ({ i, payload: 'x'.repeat(2_000) });
      for (let i = 0; i < 200; i++) await cache.set(`k${i}`, value(i));
      // Every recent write must be readable: evictions made to free bytes must
      // actually free them, not turn them into fail-safe snapshots.
      for (let i = 190; i < 200; i++) {
        assert.deepEqual(await cache.get(`k${i}`), value(i), `${valueMode}: k${i} was rejected`);
      }
      const snapshot = memoryBudget.snapshot();
      assert.ok(snapshot.accountedBytes <= snapshot.target, `${valueMode}: budget exceeded`);
    } finally {
      await cache.close();
      memoryBudget.close();
    }
  }
});
