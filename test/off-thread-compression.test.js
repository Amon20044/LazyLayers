/**
 * Off-thread compression: large values are compressed and decompressed on
 * the libuv thread pool, with the same bytes, the same limits, bounded
 * concurrency and the same write ordering as inline compression.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { createCache, MemoryStore, nativeCodecsReady } = await import('../dist/index.js');
const { encodeWithStats, encodeWithStatsOffThread, decodeCacheRecord, decodeCacheRecordOffThread } =
  await import('../dist/utils/serializer.js');
const { OffThreadCompression } = await import('../dist/utils/offThread.js');
const { codecAvailable } = await import('../dist/utils/codecs.js');
const { KeyRevisions } = await import('../dist/cache/keyRevisions.js');

await nativeCodecsReady;

/** A compressible value of roughly `bytes` bytes once packed. */
function document(bytes, seed = 0) {
  return Array.from({ length: Math.ceil(bytes / 64) }, (_, i) => ({
    id: i + seed,
    name: `customer-${i % 500}`,
    plan: i % 3 === 0 ? 'pro' : 'free',
    note: 'lorem ipsum dolor sit amet',
  }));
}

const gate = (options) => new OffThreadCompression({ minBytes: 1_024, ...options });

for (const codec of ['gzip', 'zstd', 'lz4', 'snappy']) {
  test(`${codec}: off-thread bytes are identical to inline bytes, and decode the same`, async (t) => {
    if (!codecAvailable(codec)) return t.skip(`${codec} is not installed`);
    const options = { compression: [{ codec }] };
    const value = document(200_000);
    const pool = gate();
    const inline = encodeWithStats(value, options);
    const offloaded = await encodeWithStatsOffThread(value, options, pool);
    assert.equal(offloaded.compressed, true);
    assert.equal(offloaded.encoding, `msgpack-${codec}`);
    assert.ok(Buffer.compare(offloaded.buffer, inline.buffer) === 0, 'same bytes on the wire');
    const decoded = await decodeCacheRecordOffThread(offloaded.buffer, undefined, pool);
    assert.deepEqual(decoded, decodeCacheRecord(inline.buffer));
    assert.deepEqual(pool.stats(), { offloaded: 2, saturated: 0, inFlight: 0 });
  });
}

test('small payloads, uncompressed records and sentinels stay inline and synchronous', () => {
  const pool = gate({ minBytes: 64 * 1024 });
  for (const value of [document(10_000), null, 'short', 42]) {
    const result = encodeWithStatsOffThread(value, {}, pool);
    assert.equal(typeof result.then, 'undefined', 'returned synchronously');
    assert.deepEqual(
      decodeCacheRecordOffThread(result.buffer, undefined, pool),
      decodeCacheRecord(result.buffer),
    );
  }
  assert.equal(pool.stats().offloaded, 0);
});

test('an incompressible payload is stored raw, owned rather than a shared view', async () => {
  const { randomBytes } = await import('node:crypto');
  const value = randomBytes(200_000);
  const result = await encodeWithStatsOffThread(
    value,
    { compression: [{ codec: 'gzip' }] },
    gate(),
  );
  assert.equal(result.compressed, false);
  assert.equal(result.viewOfSharedBuffer, undefined);
  assert.deepEqual(decodeCacheRecord(result.buffer).value, value);
});

test('decode limits hold off the main thread: a decompression bomb is a miss', async () => {
  const bomb = encodeWithStats('a'.repeat(5_000_000), { compression: [{ codec: 'gzip' }] });
  assert.equal(bomb.compressed, true);
  const limited = await decodeCacheRecordOffThread(
    bomb.buffer,
    { maxDecodedBytes: 1_000_000 },
    gate({ minBytes: 4 }),
  );
  assert.equal(limited.hit, false);
});

test('a corrupt compressed record is a miss and never rejects', async () => {
  const good = encodeWithStats(document(100_000), { compression: [{ codec: 'gzip' }] });
  const corrupt = Buffer.from(good.buffer);
  corrupt.fill(0x42, 20, 400);
  const pool = gate();
  const result = await decodeCacheRecordOffThread(corrupt, undefined, pool);
  assert.equal(result.hit, false);
  assert.equal(pool.stats().inFlight, 0, 'the slot was released');
});

test('past maxInFlight, work runs inline instead of queueing without bound', async () => {
  const pool = gate({ maxInFlight: 2 });
  const options = { compression: [{ codec: 'gzip' }] };
  const results = Array.from({ length: 6 }, (_, i) =>
    encodeWithStatsOffThread(document(100_000, i), options, pool),
  );
  const asynchronous = results.filter((result) => typeof result.then === 'function');
  assert.equal(asynchronous.length, 2);
  assert.equal(pool.stats().inFlight, 2);
  await Promise.all(results);
  assert.deepEqual(pool.stats(), { offloaded: 2, saturated: 4, inFlight: 0 });
});

test('invalid off-thread options fail at construction', () => {
  for (const offThread of [{ minBytes: 0 }, { minBytes: 1.5 }, { maxInFlight: 0 }]) {
    assert.throws(() => createCache({ offThread }), RangeError);
  }
});

// ── Through the cache ───────────────────────────────────────────────────────

function cacheWith(offThread, extra = {}) {
  const l2 = new MemoryStore();
  return {
    l2,
    cache: createCache({ l2, offThread, logging: { enabled: false }, ...extra }),
  };
}

test('through the cache: large writes and shared-layer reads go off the main thread', async () => {
  const { l2, cache } = cacheWith({ minBytes: 16 * 1024 });
  const reader = createCache({
    l2,
    offThread: { minBytes: 16 * 1024 },
    logging: { enabled: false },
  });
  try {
    const value = document(300_000);
    await cache.set('report', value);
    assert.ok(cache.offThreadStats().offloaded >= 1, 'the write was compressed off-thread');
    assert.deepEqual(await reader.get('report'), value, 'another cache reads it from L2');
    assert.ok(reader.offThreadStats().offloaded >= 1, 'and decompressed it off-thread');
    assert.deepEqual(
      await cache.getOrSet('loaded', async () => value),
      value,
      'loads compress off-thread too',
    );
    assert.equal(cache.offThreadStats().inFlight, 0);
  } finally {
    await Promise.all([cache.close(), reader.close()]);
  }
});

test('through the cache: offThread false keeps compression inline', async () => {
  const { cache } = cacheWith(false);
  try {
    await cache.set('report', document(300_000));
    assert.equal(cache.offThreadStats(), undefined);
  } finally {
    await cache.close();
  }
});

const mainThreadMs = () => {
  if (typeof process.threadCpuUsage !== 'function') return performance.now();
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1_000;
};

test('the event loop stays free while a large value is compressed', async () => {
  const value = document(4_000_000);
  const codec = {
    levels: { L1: { codec: { compression: 'gzip' } }, L2: { codec: { compression: 'gzip' } } },
  };
  const blockedMs = async (offThread) => {
    const { cache } = cacheWith(offThread, codec);
    try {
      await cache.set('warm', document(1_000)); // load codecs and code paths first
      // Main-thread CPU time where the runtime has it: unlike wall time, it does
      // not grow while a busy machine keeps this process waiting for a core.
      const started = mainThreadMs();
      const pending = cache.set('big', value);
      const synchronousMs = mainThreadMs() - started;
      await pending;
      return synchronousMs;
    } finally {
      await cache.close();
    }
  };
  // The best of three, so a busy machine pausing one sample does not decide it.
  const best = async (offThread) =>
    Math.min(await blockedMs(offThread), await blockedMs(offThread), await blockedMs(offThread));
  const inline = await best(false);
  const offloaded = await best({});
  assert.ok(
    offloaded < inline / 2,
    `set() held the event loop ${offloaded.toFixed(1)} ms off-thread vs ${inline.toFixed(1)} ms inline`,
  );
});

test('ordering: a later set of the same key wins over an earlier one still compressing', async () => {
  const { l2, cache } = cacheWith({ minBytes: 1_024 });
  try {
    const big = document(500_000);
    const first = cache.set('k', big);
    const second = cache.set('k', 'small');
    await Promise.all([first, second]);
    assert.equal(await cache.get('k'), 'small');
    assert.equal(decodeCacheRecord((await l2.getEncoded('k')).buffer).value, 'small');
  } finally {
    await cache.close();
  }
});

test('ordering: a delete after a set still compressing leaves the key deleted', async () => {
  const { l2, cache } = cacheWith({ minBytes: 1_024 });
  try {
    const writing = cache.set('k', document(500_000));
    const deleting = cache.delete('k');
    await Promise.all([writing, deleting]);
    assert.equal(await cache.get('k'), undefined);
    assert.equal(await l2.getEncoded('k'), undefined);
  } finally {
    await cache.close();
  }
});

test('a write to another key in the same revision bucket does not drop a compressing set', async () => {
  const revisions = new KeyRevisions();
  const bucket = revisions.bucketOf('target');
  let neighbour = 0;
  while (revisions.bucketOf(`n${neighbour}`) !== bucket) neighbour += 1;
  const { l2, cache } = cacheWith({ minBytes: 1_024 });
  try {
    const big = document(500_000);
    const writing = cache.set('target', big);
    await cache.set(`n${neighbour}`, 'x');
    await writing;
    assert.deepEqual(await cache.get('target'), big);
    assert.ok(await l2.getEncoded('target'), 'stored in the shared layer');
  } finally {
    await cache.close();
  }
});

test('a load whose key changes while its value compresses stores nothing', async () => {
  const { l2, cache } = cacheWith({ minBytes: 1_024 });
  try {
    let release;
    const loading = cache.getOrSet('k', async () => {
      await new Promise((resolve) => {
        release = resolve;
      });
      return document(500_000);
    });
    while (release === undefined) await new Promise((resolve) => setImmediate(resolve));
    release();
    await new Promise((resolve) => setImmediate(resolve)); // the load is now compressing
    await cache.set('k', 'newer');
    assert.ok(Array.isArray(await loading), 'the caller still gets what it loaded');
    assert.equal(await cache.get('k'), 'newer');
    assert.equal(decodeCacheRecord((await l2.getEncoded('k')).buffer).value, 'newer');
  } finally {
    await cache.close();
  }
});

test('many concurrent large writes all land, and the pool drains', async () => {
  const { l2, cache } = cacheWith({ minBytes: 1_024, maxInFlight: 3 });
  try {
    const values = Array.from({ length: 24 }, (_, i) => document(100_000, i));
    await Promise.all(values.map((value, i) => cache.set(`doc:${i}`, value)));
    for (const [i, value] of values.entries()) {
      assert.deepEqual(decodeCacheRecord((await l2.getEncoded(`doc:${i}`)).buffer).value, value);
    }
    const stats = cache.offThreadStats();
    assert.equal(stats.inFlight, 0);
    assert.ok(stats.saturated > 0, 'some ran inline once three were in flight');
  } finally {
    await cache.close();
  }
});
