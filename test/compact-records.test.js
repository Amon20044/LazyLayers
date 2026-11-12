/**
 * Encoded L1 entries of up to 2 KiB are kept as one-byte strings instead of
 * Buffers, and decoded through one shared scratch buffer. Values must come
 * back exactly, never share memory with each other or with the store, and
 * cost far less memory than a Buffer each.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

const { HybridCache, MemoryBudget, MemoryStore, serialize } = await import('../dist/index.js');

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc');

const quiet = { enabled: false };

function store(options = {}) {
  return new MemoryStore({
    memoryBudget: new MemoryBudget({ maxMemory: '256MiB', sampleIntervalMs: 0 }),
    levels: { L1: { maxEntries: 200_000, ...options } },
  });
}

const samples = {
  'small object': { id: 7, name: 'Ada', active: true },
  'non-Latin-1 text': { title: 'café ☕ 東京', emoji: '🎉' },
  'binary field': { blob: Buffer.from([0, 1, 2, 250, 255]), n: 3 },
  null: null,
  'nested arrays': [
    [1, 2],
    [3.5, -4],
    ['a', { deep: ['b'] }],
  ],
  'just under the limit': { text: 'x'.repeat(2_000) },
  'over the limit': { text: 'y'.repeat(4_000) },
};

test('values of every shape come back exactly, below and above the size limit', () => {
  const cache = store();
  for (const [name, value] of Object.entries(samples)) {
    cache.setSync(name, value);
    assert.deepEqual(cache.getSync(name), value, name);
    // Read twice: the second read takes the trusted fast path.
    assert.deepEqual(cache.getSync(name), value, `${name}, second read`);
  }
  cache.close();
});

test('decoded values never share memory with each other or with the store', () => {
  const cache = store();
  cache.setSync('a', { blob: Buffer.from([1, 2, 3]) });
  cache.setSync('b', { blob: Buffer.from([9, 9, 9]) });
  const first = cache.getSync('a');
  first.blob[0] = 42;
  // Decoding another record reuses the scratch buffer; the first value is untouched.
  const second = cache.getSync('b');
  assert.deepEqual([...first.blob], [42, 2, 3]);
  assert.deepEqual([...second.blob], [9, 9, 9]);
  // And the change did not reach the stored record.
  assert.deepEqual([...cache.getSync('a').blob], [1, 2, 3]);
  cache.close();
});

test('the wire form handed out is the record as encoded, and a copy', async () => {
  const cache = store();
  const value = { id: 1, tags: ['x', 'y'] };
  await cache.set('k', value);
  const first = await cache.getEncoded('k');
  assert.deepEqual(first.buffer, serialize(value));
  first.buffer.fill(0);
  assert.deepEqual((await cache.getEncoded('k')).buffer, serialize(value));
  cache.close();
});

test('a small record from outside is validated on its first read, and a corrupt one is a miss', async () => {
  const cache = store();
  await cache.setEncoded('good', serialize({ ok: true }));
  assert.deepEqual(cache.getSync('good'), { ok: true });

  const corrupt = Buffer.from(serialize({ ok: true }));
  corrupt[corrupt.length - 1] = 0xc1; // a byte MessagePack never uses
  await cache.setEncoded('bad', corrupt);
  assert.equal(cache.getSync('bad'), undefined);
  assert.equal(cache.hasSync('bad'), false);
  cache.close();
});

test('the dashboard inspection decodes compact entries', async () => {
  const cache = store();
  cache.setSync('k', { id: 3 });
  const page = await cache.inspect({ limit: 10, preview: true });
  const entry = page.keys.find((row) => row.key === 'k');
  assert.ok(entry);
  assert.ok(entry.serializedBytes > 0);
  cache.close();
});

test('an evicted compact entry still answers as a fail-safe snapshot', async (t) => {
  const cache = new HybridCache({
    logging: quiet,
    ttlMs: 60_000,
    failSafe: { enabled: true, staleTtlMs: 60_000 },
    levels: { L1: { maxEntries: 1 } },
  });
  t.after(() => cache.close());
  await cache.getOrSet('first', async () => ({ id: 'first', blob: Buffer.from([5, 6]) }));
  // Evicts `first` from L1; its record becomes a snapshot.
  await cache.getOrSet('second', async () => ({ id: 'second' }));
  const value = await cache.getOrSet('first', async () => {
    throw new Error('origin down');
  });
  assert.deepEqual(value, { id: 'first', blob: Buffer.from([5, 6]) });
});

test('a small encoded entry costs a fraction of a Buffer per entry', () => {
  const entries = 50_000;
  const keys = Array.from({ length: entries }, (_, i) => `key:${i}`);
  const values = Array.from({ length: entries }, (_, i) => ({ id: i }));
  gc();
  gc();
  const before = process.memoryUsage();
  const cache = store({ codec: { compression: 'none' } });
  for (let i = 0; i < entries; i++) cache.setSync(keys[i], values[i]);
  gc();
  gc();
  const after = process.memoryUsage();
  const perEntry =
    (after.heapUsed - before.heapUsed + (after.external - before.external)) / entries;
  // A Buffer per entry measured about 280 bytes; a compact record about 80.
  assert.ok(perEntry < 140, `${perEntry.toFixed(1)} bytes per entry`);
  assert.deepEqual(cache.getSync(keys[entries - 1]), values[entries - 1]);
  cache.close();
});
