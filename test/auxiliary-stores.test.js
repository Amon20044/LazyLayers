/** The fail-safe snapshot store and the negative cache, tested directly. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { MemoryBudget } = await import('../dist/index.js');
const { FailSafeStore } = await import('../dist/cache/failSafeStore.js');
const { NegativeCache } = await import('../dist/cache/negativeCache.js');

const limits = { maxEntries: 3, maxBytes: 10_000 };
const budget = () => new MemoryBudget({ maxMemory: 1_000_000, sampleIntervalMs: 0 });

test('a snapshot is served until it expires, then removed', () => {
  const ledger = budget();
  const store = new FailSafeStore(ledger);
  assert.equal(store.store('k', { encoded: Buffer.from('v') }, 1, 100, limits), true);
  assert.ok(store.get('k', 99));
  assert.equal(store.get('k', 100), undefined);
  assert.equal(store.size, 0);
  assert.equal(ledger.snapshot().categories.stale, 0);
  ledger.close();
});

test('refresh extends only a snapshot holding the same bytes or object', () => {
  const store = new FailSafeStore(undefined);
  const bytes = Buffer.from('abc');
  const object = { id: 1 };
  store.store('bytes', { encoded: bytes }, 3, 10, limits);
  store.store('object', { value: object }, 10, 10, limits);
  assert.equal(
    store.refresh('bytes', Buffer.from('abc'), 50),
    false,
    'equal content is not the same bytes',
  );
  assert.equal(store.refresh('bytes', bytes, 50), true);
  assert.equal(store.refresh('object', { id: 1 }, 50), false);
  assert.equal(store.refresh('object', object, 50), true);
  assert.ok(store.get('bytes', 40));
  assert.ok(store.get('object', 40));
  assert.equal(store.refresh('absent', bytes, 50), false);
});

test('the oldest snapshot leaves when the entry or byte limit is reached', () => {
  const store = new FailSafeStore(undefined);
  for (const key of ['a', 'b', 'c', 'd']) store.store(key, { value: key }, 10, 1_000, limits);
  assert.deepEqual([...store.keys()], ['b', 'c', 'd']);
  // 9,900 payload bytes plus overhead leaves no room for the other snapshots.
  store.store('big', { value: 'big' }, 9_900, 1_000, limits);
  assert.deepEqual([...store.keys()], ['big']);
  assert.ok(store.bytes <= limits.maxBytes);
});

test('a refused snapshot never leaves an older one in its place', () => {
  const ledger = new MemoryBudget({ maxMemory: 2_000, sampleIntervalMs: 0 });
  const store = new FailSafeStore(ledger);
  assert.equal(store.store('k', { value: 'old' }, 100, 1_000, limits), true);
  assert.equal(
    store.store('k', { value: 'new' }, 5_000, 1_000, { maxEntries: 3, maxBytes: 100_000 }),
    false,
  );
  assert.equal(store.get('k', 0), undefined, 'the older value is gone');
  assert.equal(store.store('k', { value: 'new' }, 50_000, 1_000, limits), false);
  assert.equal(ledger.snapshot().categories.stale, 0);
  ledger.close();
});

test('every byte returns to the budget through remove, evictOldest and clear', () => {
  const ledger = budget();
  const store = new FailSafeStore(ledger);
  for (const key of ['a', 'b', 'c']) store.store(key, { value: key }, 100, 1_000, limits);
  assert.ok(ledger.snapshot().categories.stale > 300);
  store.remove('a');
  assert.equal(store.evictOldest(), true);
  store.clear();
  assert.equal(store.evictOldest(), false);
  assert.equal(store.bytes, 0);
  assert.equal(ledger.snapshot().categories.stale, 0);
  ledger.close();
});

test('the negative cache remembers misses until they expire', () => {
  const ledger = budget();
  const misses = new NegativeCache(ledger, 10_000);
  assert.equal(misses.has('k', 0), false);
  assert.equal(misses.remember('k', 100, 50, 10), true);
  assert.equal(misses.has('k', 99), true);
  assert.equal(misses.has('k', 100), false);
  assert.equal(misses.size, 0);
  assert.equal(ledger.snapshot().categories['coordination-metadata'], 0);
  ledger.close();
});

test('the negative cache stays within its entry and byte limits', () => {
  const misses = new NegativeCache(undefined, 200);
  for (const key of ['a', 'b', 'c']) misses.remember(key, 1_000, 50, 2);
  assert.deepEqual([...misses.keys()], ['b', 'c']);
  misses.remember('wide', 1_000, 150, 10);
  assert.ok(misses.bytes <= 200);
  assert.equal(misses.remember('too-wide', 1_000, 300, 10), false);
  assert.equal(misses.remember('none', 1_000, 10, 0), false);
  misses.clear();
  assert.equal(misses.bytes, 0);
});
