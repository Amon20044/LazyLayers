/**
 * A delete or write that fails against L2 (Redis down, or the breaker open)
 * can leave the old value there. The cache must not read it back once L2
 * returns: the key is deleted from L2 first, on its next read or by the
 * background repair, and only then read again.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FlakyStore, Network } from './helpers/faults.js';

const { createCache, MemoryStore } = await import('../dist/index.js');
const { decodeCacheRecord } = await import('../dist/utils/serializer.js');

async function shared(l2, key) {
  const encoded = await MemoryStore.prototype.getEncoded.call(l2, key);
  return encoded === undefined ? undefined : decodeCacheRecord(encoded.buffer).value;
}

function caches(extra = {}) {
  const l2 = new FlakyStore();
  const options = {
    l2,
    logging: { enabled: false },
    resilience: { l2CircuitBreaker: { minCooldownMs: 1 } },
    ...extra,
  };
  return { l2, writer: createCache(options), reader: createCache(options) };
}

const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, timeoutMs = 3_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await tick(20);
  }
  return false;
}

test('a delete that failed is repaired before the key is read from L2 again', async () => {
  const { l2, writer, reader } = caches();
  try {
    await writer.set('k', 'old');
    l2.down = true;
    await writer.invalidate('k'); // fails open
    l2.down = false;
    await tick(5);
    assert.equal(await shared(l2, 'k'), 'old', 'the old value is still in L2');
    assert.equal(await writer.get('k'), undefined, 'but this server does not read it');
    assert.equal(await shared(l2, 'k'), undefined, 'the read deleted it first');
    assert.equal(await reader.get('k'), undefined, 'so other servers miss it too');
  } finally {
    await Promise.all([writer.close(), reader.close()]);
  }
});

test('while L2 is still down, a key with a failed delete is a miss, never the old value', async () => {
  const { l2, writer } = caches();
  try {
    await writer.set('k', 'old');
    l2.down = true;
    await writer.invalidate('k');
    let loads = 0;
    assert.equal(await writer.getOrSet('k', async () => `fresh-${++loads}`), 'fresh-1');
    l2.down = false;
    await tick(5);
    assert.notEqual(await writer.get('k'), 'old');
  } finally {
    await writer.close();
  }
});

test('an explicit set that failed does not leave the value it replaced readable', async () => {
  const { l2, writer, reader } = caches();
  try {
    await writer.set('k', 'old');
    l2.down = true;
    await writer.set('k', 'new');
    l2.down = false;
    await tick(5);
    assert.notEqual(await writer.get('k'), 'old');
    // The first call that reaches L2 again starts the repair.
    await writer.get('unrelated');
    for (let i = 0; i < 20 && (await shared(l2, 'k')) !== undefined; i++) await tick(5);
    assert.equal(await shared(l2, 'k'), undefined, 'repaired by deleting it');
    assert.notEqual(await reader.get('k'), 'old', 'so other servers never read the old value');
  } finally {
    await Promise.all([writer.close(), reader.close()]);
  }
});

test('a later write that lands clears the repair', async () => {
  const { l2, writer } = caches();
  try {
    await writer.set('k', 'old');
    l2.down = true;
    await writer.invalidate('k');
    l2.down = false;
    await tick(5);
    await writer.set('k', 'newer');
    assert.equal(await writer.get('k'), 'newer');
    assert.equal(await shared(l2, 'k'), 'newer');
  } finally {
    await writer.close();
  }
});

test('the background repair deletes keys nobody reads', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { l2, writer } = caches();
  try {
    await writer.set('k', 'old');
    l2.down = true;
    await writer.invalidate('k');
    l2.down = false;
    t.mock.timers.tick(5_000);
    for (let i = 0; i < 20 && (await shared(l2, 'k')) !== undefined; i++) await tick(5);
    assert.equal(await shared(l2, 'k'), undefined);
  } finally {
    await writer.close();
  }
});

test('a pattern delete that failed blocks matching keys until it is retried', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { l2, writer } = caches();
  try {
    await writer.set('user:1', 'old');
    await writer.set('post:1', 'kept');
    l2.down = true;
    await writer.invalidateByPattern('user:*');
    l2.down = false;
    await tick(5);
    assert.equal(await writer.get('user:1'), undefined, 'blocked, not served');
    assert.equal(await writer.get('post:1'), 'kept', 'other keys are unaffected');
    t.mock.timers.tick(5_000);
    for (let i = 0; i < 20 && (await shared(l2, 'user:1')) !== undefined; i++) await tick(5);
    assert.equal(await shared(l2, 'user:1'), undefined, 'the retry removed it');
    await writer.set('user:1', 'fresh');
    assert.equal(await writer.get('user:1'), 'fresh', 'and the block is gone');
  } finally {
    await writer.close();
  }
});

test('peers that read the old value back before the repair are told to drop it', async () => {
  const network = new Network();
  const l2 = new FlakyStore();
  const options = {
    l2,
    eventBus: network.bus(),
    logging: { enabled: false },
    resilience: {
      l2CircuitBreaker: { minCooldownMs: 1 },
      eventBusCircuitBreaker: { minCooldownMs: 1 },
    },
  };
  const writer = createCache(options);
  const reader = createCache(options);
  try {
    await Promise.all([writer.ready(), reader.ready()]);
    await writer.set('k', 'old');
    assert.equal(await reader.get('k'), 'old');
    let dropped = 0;
    reader.on((event) => {
      if (event.type === 'delete' && event.key === 'k') dropped += 1;
    });
    l2.down = true;
    network.down = true;
    await writer.invalidate('k'); // neither L2 nor the bus takes it
    l2.down = false;
    network.down = false;
    // The resent delete reaches the reader, which reads the old value back from L2.
    assert.ok(await until(() => dropped === 1), 'the delete was resent');
    assert.equal(await reader.get('k'), 'old', 'L2 still holds it');
    assert.equal(await reader.get('k'), 'old', 'and now memory does too');
    await writer.get('unrelated'); // an L2 call succeeds: the writer repairs
    assert.ok(await until(async () => (await reader.get('k')) === undefined), 'told again');
    assert.equal(await shared(l2, 'k'), undefined);
  } finally {
    await Promise.all([writer.close(), reader.close()]);
  }
});

// A pending setInterval keeps a Durable Object awake and billed: it cannot hibernate while one is
// set. The repair timer must exist only while a failed L2 change waits for its retry.
function repairTimers(t) {
  const active = new Set();
  const realSet = globalThis.setInterval;
  const realClear = globalThis.clearInterval;
  globalThis.setInterval = (fn, ms, ...args) => {
    const handle = realSet(fn, ms, ...args);
    if (/repair/i.test(String(fn))) active.add(handle);
    return handle;
  };
  globalThis.clearInterval = (handle) => {
    active.delete(handle);
    return realClear(handle);
  };
  t.after(() => {
    globalThis.setInterval = realSet;
    globalThis.clearInterval = realClear;
  });
  return active;
}

test('an idle cache with an L2 holds no repair timer, so its host can hibernate', async (t) => {
  const active = repairTimers(t);
  const { writer, reader } = caches();
  try {
    await writer.set('k', 'v');
    assert.equal(await reader.get('k'), 'v');
    await writer.invalidate('k');
    await writer.invalidateByPattern('k*');
    assert.equal(active.size, 0, 'no timer while every L2 change landed');
  } finally {
    await Promise.all([writer.close(), reader.close()]);
  }
});

test('a failed L2 change arms the repair timer, and it is cleared once repaired', async (t) => {
  const active = repairTimers(t);
  const { l2, writer } = caches();
  try {
    await writer.set('k', 'old');
    l2.down = true;
    await writer.invalidate('k'); // fails open: L2 still holds 'old'
    assert.equal(active.size, 1, 'armed while the delete waits for its retry');
    l2.down = false;
    await writer.set('other', 'x'); // L2 answers again: the repair runs now
    assert.ok(await until(async () => active.size === 0), 'cleared once nothing is left to repair');
    assert.equal(await shared(l2, 'k'), undefined, 'and the old value is gone');
  } finally {
    await writer.close();
  }
});

test('a failed pattern delete arms the repair timer too', async (t) => {
  const active = repairTimers(t);
  const { l2, writer } = caches();
  try {
    await writer.set('user:1', 'old');
    l2.down = true;
    await writer.invalidateByPattern('user:*');
    assert.equal(active.size, 1);
    l2.down = false;
    await writer.set('other', 'x');
    assert.ok(await until(async () => active.size === 0));
  } finally {
    await writer.close();
  }
});
