/**
 * S3-FIFO's ghost queue: a ring buffer and an open-addressing table, checked
 * operation by operation against a plain array model.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { GhostQueue } = await import('../dist/memory/ghostQueue.js');

/**
 * The behaviour the queue must keep: live hashes ordered by when each was last
 * added. While `limit` are remembered the oldest is forgotten, before the new
 * one is added; adding a remembered hash again moves it to the end.
 */
class ArrayModel {
  entries = [];
  add(hash, limit) {
    while (this.entries.length >= Math.max(1, limit)) this.entries.shift();
    const at = this.entries.indexOf(hash);
    if (at >= 0) this.entries.splice(at, 1);
    this.entries.push(hash);
  }
  take(hash) {
    const at = this.entries.indexOf(hash);
    if (at < 0) return false;
    this.entries.splice(at, 1);
    return true;
  }
}

function random(seed) {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state >>> 0;
  };
}

test('matches the array model under random adds and takes', () => {
  for (const seed of [1, 2, 3, 0xdeadbeef]) {
    const next = random(seed);
    const queue = new GhostQueue();
    const model = new ArrayModel();
    // A small key space forces repeats, replacements and collisions.
    const hashes = Array.from({ length: 64 }, () => next());
    for (let step = 0; step < 20_000; step++) {
      const hash = hashes[next() % hashes.length];
      if (next() % 3 === 0) {
        assert.equal(queue.take(hash), model.take(hash), `seed ${seed}, step ${step}: take`);
      } else {
        const limit = 1 + (next() % 40);
        queue.add(hash, limit);
        model.add(hash, limit);
      }
      assert.equal(queue.size, model.entries.length, `seed ${seed}, step ${step}: size`);
    }
    for (const hash of hashes) assert.equal(queue.take(hash), model.take(hash));
  }
});

test('hashes that collide in the table, including 0 and 2^32 - 1, stay distinct', () => {
  const queue = new GhostQueue();
  const hashes = [0, 1, 0xffffffff, 0x80000000, 0x7fffffff, 32, 64, 96];
  for (const hash of hashes) queue.add(hash, 100);
  assert.equal(queue.size, hashes.length);
  assert.equal(queue.take(0xffffffff), true);
  assert.equal(queue.take(0xffffffff), false);
  for (const hash of hashes.filter((value) => value !== 0xffffffff)) {
    assert.equal(queue.take(hash), true, String(hash));
  }
  assert.equal(queue.size, 0);
});

test('taking hashes as fast as they are added does not grow the ring', () => {
  const queue = new GhostQueue();
  for (let index = 0; index < 1_000_000; index++) {
    queue.add(index, 10_000);
    queue.take(index);
  }
  assert.equal(queue.size, 0);
  assert.ok(queue.retained <= 64, `${queue.retained} entries retained`);
});

test('at most `limit` hashes are remembered, the oldest forgotten first', () => {
  const queue = new GhostQueue();
  for (let index = 0; index < 1_000; index++) queue.add(index, 100);
  assert.equal(queue.size, 100);
  assert.equal(queue.take(899), false);
  assert.equal(queue.take(900), true);
  assert.equal(queue.take(999), true);
  assert.ok(queue.retained <= 256);
});
