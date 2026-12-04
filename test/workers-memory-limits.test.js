/**
 * The per-isolate Worker memory is bounded in bytes as well as entries, so it
 * stays inside a Worker's 128 MB whatever the values look like.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { CloudflareWorkerMemoryStore, DEFAULT_WORKER_L1_MAX_BYTES } = await import(
  '../dist/cloudflare/index.js'
);

const charge = (value) => value.length;

test('the 8.x constructor form still means an entry limit, with the default byte limit', () => {
  const store = new CloudflareWorkerMemoryStore(10);
  assert.equal(store.maxEntries, 10);
  assert.equal(store.maxBytes, DEFAULT_WORKER_L1_MAX_BYTES);
  assert.ok(DEFAULT_WORKER_L1_MAX_BYTES <= (128 * 1024 * 1024) / 4);
});

test('bytes are bounded: the least recently used entries leave first', () => {
  const store = new CloudflareWorkerMemoryStore({
    maxEntries: 1_000,
    maxBytes: 1_000,
    sizeOf: charge,
  });
  for (let i = 0; i < 10; i++) store.set(`k${i}`, 'x'.repeat(100), 60_000);
  assert.equal(store.byteSize, 1_000);
  store.get('k0'); // k0 is now the most recent
  store.set('k10', 'x'.repeat(100), 60_000);
  assert.equal(store.byteSize, 1_000);
  assert.equal(store.get('k1'), undefined, 'the least recent entry left');
  assert.equal(store.get('k0')?.length, 100, 'the recently read entry stayed');
});

test('a value larger than an eighth of the limit is not kept, and evicts nothing', () => {
  const store = new CloudflareWorkerMemoryStore({ maxBytes: 800, sizeOf: charge });
  store.set('small', 'x'.repeat(50), 60_000);
  store.set('huge', 'x'.repeat(101), 60_000);
  assert.equal(store.get('huge'), undefined);
  assert.equal(store.get('small')?.length, 50);
  assert.equal(store.byteSize, 50);
});

test('overwrites, deletes, pattern deletes, expiry and clear keep the byte count exact', async () => {
  const store = new CloudflareWorkerMemoryStore({ maxBytes: 10_000, sizeOf: charge });
  store.set('a', 'x'.repeat(100), 60_000);
  store.set('a', 'x'.repeat(40), 60_000);
  assert.equal(store.byteSize, 40);
  store.set('user:1', 'x'.repeat(10), 60_000);
  store.set('user:2', 'x'.repeat(10), 60_000);
  store.deleteByPattern('user:*');
  assert.equal(store.byteSize, 40);
  store.delete('a');
  assert.equal(store.byteSize, 0);
  store.set('short', 'x'.repeat(30), 1);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(store.get('short'), undefined);
  assert.equal(store.byteSize, 0, 'an expired entry released its bytes when read');
  store.set('b', 'x'.repeat(30), 60_000);
  store.clear();
  assert.equal(store.byteSize, 0);
  assert.equal(store.size, 0);
});

test('a size function that throws keeps the value out, never fails the call', () => {
  const store = new CloudflareWorkerMemoryStore({
    sizeOf: () => {
      throw new Error('cannot size');
    },
  });
  store.set('k', { a: 1 }, 60_000);
  assert.equal(store.get('k'), undefined);
});

test('the default estimate charges structured values by their footprint', () => {
  const store = new CloudflareWorkerMemoryStore({ maxBytes: 64 * 1024 });
  for (let i = 0; i < 1_000; i++) {
    store.set(`k${i}`, { id: i, name: `user ${i}`, bio: 'x'.repeat(200) }, 60_000);
  }
  assert.ok(store.byteSize <= 64 * 1024);
  assert.ok(store.size < 1_000, 'the byte limit, not the entry limit, applied');
});

test('invalid limits fail at construction', () => {
  for (const limits of [
    0,
    -1,
    { maxBytes: 0 },
    { maxBytes: 1.5 },
    { maxEntries: Number.NaN },
    { sizeOf: 'x' },
  ]) {
    assert.throws(() => new CloudflareWorkerMemoryStore(limits));
  }
});
