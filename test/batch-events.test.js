/**
 * setMany and deleteMany tell peers in batched events, up to 256 keys each,
 * rather than one event per key.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Network } from './helpers/faults.js';

const { createCache, MemoryStore } = await import('../dist/index.js');

function pair() {
  const network = new Network();
  const l2 = new MemoryStore();
  const make = () => createCache({ l2, eventBus: network.bus(), logging: { enabled: false } });
  return { network, writer: make(), reader: make() };
}

const keyEvents = (published, since) =>
  published.slice(since).filter((event) => event.type === 'del' && event.keys.length > 0);

test('deleteMany sends one event per 256 keys, and peers drop every key', async () => {
  const { network, writer, reader } = pair();
  try {
    await Promise.all([writer.ready(), reader.ready()]);
    const keys = Array.from({ length: 300 }, (_, i) => `k${i}`);
    await writer.setMany(keys.map((key) => [key, 'old']));
    assert.deepEqual(await reader.getMany(['k0', 'k299']), ['old', 'old']);
    const before = network.published.length;
    await writer.deleteMany(keys);
    const events = keyEvents(network.published, before);
    assert.deepEqual(
      events.map((event) => event.keys.length),
      [256, 44],
    );
    assert.deepEqual(new Set(events.flatMap((event) => event.keys)), new Set(keys));
    assert.deepEqual(await reader.getMany(['k0', 'k299']), [undefined, undefined]);
  } finally {
    await Promise.all([writer.close(), reader.close()]);
  }
});

test('setMany sends one event, and peers read the new values', async () => {
  const { network, writer, reader } = pair();
  try {
    await Promise.all([writer.ready(), reader.ready()]);
    await writer.setMany([
      ['a', 1],
      ['b', 1],
      [7, 1],
    ]);
    assert.deepEqual(await reader.getMany(['a', 'b', 7]), [1, 1, 1]);
    const before = network.published.length;
    await writer.setMany([
      ['a', 2],
      ['b', 2],
      [7, 2],
    ]);
    const events = keyEvents(network.published, before);
    assert.equal(events.length, 1);
    assert.deepEqual(events[0].keys, ['a', 'b', '7']);
    assert.deepEqual(events[0].keyTypes, ['string', 'string', 'number'], 'key types are kept');
    assert.deepEqual(await reader.getMany(['a', 'b', 7]), [2, 2, 2]);
  } finally {
    await Promise.all([writer.close(), reader.close()]);
  }
});

test('a batch whose publish fails is resent like any other', async () => {
  const { network, writer, reader } = pair();
  try {
    await Promise.all([writer.ready(), reader.ready()]);
    await writer.setMany([
      ['a', 'old'],
      ['b', 'old'],
    ]);
    assert.deepEqual(await reader.getMany(['a', 'b']), ['old', 'old']);
    network.down = true;
    await writer.deleteMany(['a', 'b']);
    network.down = false;
    const deadline = Date.now() + 3_000;
    let seen;
    while (Date.now() < deadline) {
      seen = await reader.getMany(['a', 'b']);
      if (seen.every((value) => value === undefined)) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.deepEqual(seen, [undefined, undefined]);
  } finally {
    await Promise.all([writer.close(), reader.close()]);
  }
});
