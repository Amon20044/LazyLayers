/**
 * Keys share 4096 revision counters, so unrelated keys collide. A load
 * gives way to any change in its bucket, which costs at most a refill. An
 * explicit set or delete must give way only to a later change of its own
 * key: dropping it because a neighbour changed leaves the old value in the
 * shared layer, where every server keeps reading it.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { createCache, MemoryStore } = await import('../dist/index.js');
const { KeyRevisions } = await import('../dist/cache/keyRevisions.js');
const { decodeCacheRecord } = await import('../dist/utils/serializer.js');

/** A key that shares `key`'s revision bucket. */
function neighbourOf(key) {
  const revisions = new KeyRevisions();
  const bucket = revisions.bucketOf(key);
  let n = 0;
  while (revisions.bucketOf(`n${n}`) !== bucket || `n${n}` === key) n += 1;
  return `n${n}`;
}

async function shared(l2, key) {
  const encoded = await l2.getEncoded(key);
  return encoded === undefined ? undefined : decodeCacheRecord(encoded.buffer).value;
}

for (const offThread of [false, {}]) {
  const label = offThread === false ? 'inline' : 'off-thread';

  test(`${label}: a delete still removes the shared copy when a neighbour changes meanwhile`, async () => {
    const l2 = new MemoryStore();
    const cache = createCache({ l2, offThread, logging: { enabled: false } });
    const reader = createCache({ l2, offThread, logging: { enabled: false } });
    try {
      await cache.set('target', 'old');
      // The neighbour's set runs while the delete waits on L1.
      await Promise.all([cache.delete('target'), cache.set(neighbourOf('target'), 'x')]);
      assert.equal(await shared(l2, 'target'), undefined, 'gone from L2');
      assert.equal(await reader.get('target'), undefined, 'and from every other server');
      assert.equal(await cache.get('target'), undefined);
    } finally {
      await Promise.all([cache.close(), reader.close()]);
    }
  });

  test(`${label}: a set still lands when a neighbour changes meanwhile`, async () => {
    const l2 = new MemoryStore();
    const cache = createCache({ l2, offThread, logging: { enabled: false } });
    try {
      await cache.set('target', 'old', { tags: ['t'] });
      // The neighbour's set runs while this set reads its tag tokens.
      await Promise.all([
        cache.set('target', 'new', { tags: ['t'] }),
        cache.set(neighbourOf('target'), 'x'),
      ]);
      assert.equal(await cache.get('target'), 'new');
    } finally {
      await cache.close();
    }
  });

  test(`${label}: a later change of the same key still wins`, async () => {
    const l2 = new MemoryStore();
    const cache = createCache({ l2, offThread, logging: { enabled: false } });
    try {
      await cache.set('target', 'old');
      await Promise.all([cache.delete('target'), cache.set('target', 'new')]);
      assert.equal(await cache.get('target'), 'new');
      assert.equal(await shared(l2, 'target'), 'new');
      await Promise.all([cache.set('target', 'newer', { tags: ['t'] }), cache.delete('target')]);
      assert.equal(await cache.get('target'), undefined);
      assert.equal(await shared(l2, 'target'), undefined);
    } finally {
      await cache.close();
    }
  });
}

/** An L2 whose deletes take a while to land, like a remote store under load. */
class SlowDeleteStore extends MemoryStore {
  async delete(key) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return super.delete(key);
  }
}

test('a delete that overlaps another delete of the key returns only once L2 is clear', async () => {
  const l2 = new SlowDeleteStore();
  const cache = createCache({ l2, logging: { enabled: false } });
  try {
    await cache.set('target', 'old');
    const first = cache.delete('target');
    const second = cache.delete('target');
    await first;
    assert.equal(await shared(l2, 'target'), undefined, 'the first caller sees it gone');
    await second;
  } finally {
    await cache.close();
  }
});

test('an older delete never removes the value a later set already sent', async () => {
  const l2 = new SlowDeleteStore();
  const cache = createCache({ l2, logging: { enabled: false } });
  try {
    await cache.set('target', 'old');
    // The delete is still clearing L1 when the set sends its value to L2.
    const deleting = cache.delete('target');
    await cache.set('target', 'new');
    await deleting;
    assert.equal(await shared(l2, 'target'), 'new');
    assert.equal(await cache.get('target'), 'new');
  } finally {
    await cache.close();
  }
});

/** An L2 whose reads take `ms`, like Redis behind a busy network. */
class SlowReadStore extends MemoryStore {
  constructor(ms) {
    super();
    this.ms = ms;
  }
  async getEncoded(key) {
    await new Promise((resolve) => setTimeout(resolve, this.ms));
    return super.getEncoded(key);
  }
}

test('a peer set hint primes from L2 without holding up the next event', async () => {
  let handler;
  const l2 = new SlowReadStore(200);
  const cache = createCache({
    l2,
    source: 'local',
    eventBus: {
      async publish() {},
      async subscribe(next) {
        handler = next;
      },
    },
    logging: { enabled: false },
  });
  try {
    await cache.ready();
    await l2.set('primed', 'from L2');
    await cache.set('other', 'old');
    const event = (id, type, key) => ({ id, type, keys: [key], source: 'peer', ts: Date.now() });
    // A stream bus applies events one at a time, awaiting each.
    const started = performance.now();
    await handler({ ...event('e1', 'set', 'primed'), value: 'from the event' });
    await handler(event('e2', 'del', 'other'));
    assert.ok(performance.now() - started < 100, 'the delete was not queued behind the L2 read');
    assert.equal(cache.peekLocal('other'), undefined, 'and was applied');
    // The hint still lands once its read completes, with the value L2 holds.
    const deadline = Date.now() + 2_000;
    while (cache.peekLocal('primed') === undefined && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(cache.peekLocal('primed'), 'from L2');
  } finally {
    await cache.close();
  }
});

test('a peer set hint is fenced by a later delete of the key', async () => {
  let handler;
  const l2 = new SlowReadStore(50);
  const cache = createCache({
    l2,
    source: 'local',
    eventBus: {
      async publish() {},
      async subscribe(next) {
        handler = next;
      },
    },
    logging: { enabled: false },
  });
  try {
    await cache.ready();
    await l2.set('k', 'v1');
    await handler({
      id: 'e1',
      type: 'set',
      keys: ['k'],
      value: 'v1',
      source: 'peer',
      ts: Date.now(),
    });
    // The delete arrives while the prime is still reading L2.
    await handler({ id: 'e2', type: 'del', keys: ['k'], source: 'peer', ts: Date.now() });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(cache.peekLocal('k'), undefined);
  } finally {
    await cache.close();
  }
});
