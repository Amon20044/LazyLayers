/**
 * Reference-mode L1 entries are charged by a model of V8's object layout.
 * This measures the heap V8 actually uses for common shapes and checks the
 * model against it: close for values that own their contents, and high,
 * never low, where V8 shares short strings between values.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

const { estimateHeapBytes } = await import('../dist/memory/sizeEstimate.js');

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc');

const COPIES = 5_000;

/** Heap bytes per value, from allocating many copies and collecting garbage around them. */
function measure(make) {
  const keep = new Array(COPIES);
  gc();
  gc();
  const before = process.memoryUsage().heapUsed;
  for (let index = 0; index < COPIES; index++) keep[index] = make(index);
  gc();
  gc();
  const bytes = (process.memoryUsage().heapUsed - before) / COPIES;
  return { bytes, sample: keep[0] };
}

const json = (value) => () => JSON.parse(JSON.stringify(value));
const flat = (text) => (index) => Buffer.from(`${text}${index}`).toString('latin1');

/** Shapes whose contents belong to the value alone: the model should be close. */
const owned = {
  'database row': (index) => ({
    id: index,
    email: flat('user@example.com')(index),
    name: flat('Name ')(index),
    balance: index + 0.25,
    active: true,
    created: new Date(index),
  }),
  'array of 100 integers': json(Array.from({ length: 100 }, (_, index) => index)),
  'array of 100 doubles': json(Array.from({ length: 100 }, (_, index) => index + 0.5)),
  'long string': flat('x'.repeat(1_000)),
  'non-Latin-1 string': (index) => `${'€'.repeat(500)}${index}`.normalize(),
  'map of 100 entries': () => new Map(Array.from({ length: 100 }, (_, i) => [`key${i}`, i])),
  'set of 100 integers': () => new Set(Array.from({ length: 100 }, (_, index) => index)),
  'nested objects': json({ a: { b: { c: { d: { e: 'a deep string value', n: 3 } } } } }),
  'array of strings': json(Array.from({ length: 20 }, (_, i) => `tag-number-${i}-padding`)),
  date: (index) => new Date(index),
};

/** Shapes holding short strings JSON.parse shares between values: the model runs high. */
const shared = {
  'user record': json({
    id: 42,
    email: 'someone@example.com',
    name: 'Some One',
    score: 98.6,
    roles: ['admin', 'editor'],
    address: { street: '1 Main St', city: 'Springfield', zip: '12345' },
  }),
  'array of 50 small objects': json(
    Array.from({ length: 50 }, (_, i) => ({ id: i, label: `item-${i}`, price: i * 1.25 })),
  ),
  'object with 300 properties': json(
    Object.fromEntries(Array.from({ length: 300 }, (_, index) => [`k${index}`, index])),
  ),
};

test('the size model is within 10% of measured heap for values that own their contents', () => {
  for (const [name, make] of Object.entries(owned)) {
    const { bytes, sample } = measure(make);
    const ratio = estimateHeapBytes(sample) / bytes;
    assert.ok(ratio > 0.9 && ratio < 1.1, `${name}: estimate/measured = ${ratio.toFixed(2)}`);
  }
});

test('where V8 shares strings between values, the model is high, never low', () => {
  for (const [name, make] of Object.entries(shared)) {
    const { bytes, sample } = measure(make);
    const ratio = estimateHeapBytes(sample) / bytes;
    assert.ok(ratio > 0.95 && ratio < 2, `${name}: estimate/measured = ${ratio.toFixed(2)}`);
  }
});

test('the walk is bounded and charges at least one byte', () => {
  assert.equal(estimateHeapBytes(true), 1);
  assert.equal(estimateHeapBytes(7), 1);
  assert.ok(estimateHeapBytes(1.5) >= 16);
  const cyclic = { name: 'loop' };
  cyclic.self = cyclic;
  assert.ok(estimateHeapBytes(cyclic) > 0);
  const huge = Array.from({ length: 200_000 }, (_, index) => ({ index }));
  assert.ok(estimateHeapBytes(huge) > 0);
});
