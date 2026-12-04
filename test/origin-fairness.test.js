/**
 * Fair loading: one tenant's burst of misses cannot hold every origin slot or
 * make every other tenant wait behind it.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { createCache, OriginLoadGate, OriginLoadOverloadError } = await import('../dist/index.js');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const tenantOf = (key) => String(key).split(':', 1)[0];

test('waiting loads are served round-robin across tenants', async () => {
  const gate = new OriginLoadGate({ maxConcurrent: 1, tenant: tenantOf });
  const order = [];
  const first = await gate.acquire('a:0');
  // Each waiter records itself when served and releases at once, so `order`
  // is the order in which the gate handed out slots.
  const waiter = (key) =>
    gate.acquire(key).then((release) => {
      order.push(key);
      release();
    });
  const waiting = [...['a:1', 'a:2', 'a:3', 'a:4'].map(waiter), waiter('b:1')];
  first();
  await Promise.all(waiting);
  assert.ok(
    order.indexOf('b:1') <= 1,
    `b waited behind at most one load of a: ${order.join(', ')}`,
  );
  assert.deepEqual(
    order.filter((key) => key.startsWith('a')),
    ['a:1', 'a:2', 'a:3', 'a:4'],
    'FIFO within a tenant',
  );
  assert.equal(gate.stats().tenants, 0, 'idle tenants are forgotten');
});

test('perTenant.maxConcurrent caps one tenant while others still get slots at once', async () => {
  const gate = new OriginLoadGate({
    maxConcurrent: 4,
    tenant: tenantOf,
    perTenant: { maxConcurrent: 1 },
  });
  const a0 = await gate.acquire('a:0');
  const a1 = gate.acquire('a:1');
  let a1Served = false;
  a1.then(() => {
    a1Served = true;
  });
  await sleep(5);
  assert.equal(a1Served, false, 'a is at its cap');
  const b0 = gate.tryAcquire(undefined, 'b:0');
  assert.equal(typeof b0, 'function', 'b gets a free slot without waiting');
  assert.equal(gate.stats().active, 2);
  a0();
  const release = await a1;
  assert.equal(a1Served, true);
  release();
  b0();
  assert.deepEqual(
    { active: gate.stats().active, tenants: gate.stats().tenants },
    { active: 0, tenants: 0 },
  );
});

test('perTenant.maxQueued rejects one tenant without touching the others', async () => {
  const gate = new OriginLoadGate({
    maxConcurrent: 1,
    maxQueued: 100,
    queueTimeoutMs: 5_000,
    tenant: tenantOf,
    perTenant: { maxQueued: 2 },
  });
  const held = await gate.acquire('a:0');
  const queued = [gate.acquire('a:1'), gate.acquire('a:2')];
  await assert.rejects(gate.acquire('a:3'), OriginLoadOverloadError);
  const b = gate.acquire('b:1');
  held();
  await Promise.all([...queued, b].map((pending) => pending.then((release) => release())));
  assert.equal(gate.stats().rejected, 1);
});

test('a tenant function that throws or returns nothing puts the key in the default tenant', async () => {
  const gate = new OriginLoadGate({
    maxConcurrent: 2,
    tenant: (key) => {
      if (key === 'boom') throw new Error('bad tenant');
      return undefined;
    },
  });
  const releases = [await gate.acquire('boom'), await gate.acquire('other')];
  for (const release of releases) release();
  assert.equal(gate.stats().active, 0);
});

test('timeouts, aborts and close clean up tenant state', async () => {
  const gate = new OriginLoadGate({ maxConcurrent: 1, queueTimeoutMs: 20, tenant: tenantOf });
  const held = await gate.acquire('a:0');
  await assert.rejects(gate.acquire('b:1'), OriginLoadOverloadError);
  const controller = new AbortController();
  const aborted = gate.acquire('c:1', controller.signal);
  controller.abort(new Error('caller gave up'));
  await assert.rejects(aborted, /caller gave up/);
  assert.deepEqual(
    { queued: gate.stats().queued, tenants: gate.stats().tenants },
    { queued: 0, tenants: 1 },
  );
  const waiting = gate.acquire('d:1');
  gate.close();
  await assert.rejects(waiting, /closed/);
  held();
  assert.equal(gate.stats().tenants, 0);
});

test('releasing twice is harmless', async () => {
  const gate = new OriginLoadGate({ maxConcurrent: 1, tenant: tenantOf });
  const release = await gate.acquire('a:0');
  release();
  release();
  assert.equal(gate.stats().active, 0);
});

test('invalid tenant options fail at construction', () => {
  assert.throws(() => new OriginLoadGate({ tenant: 'a' }), TypeError);
  assert.throws(
    () => new OriginLoadGate({ perTenant: { maxConcurrent: 1 } }),
    /needs originLoad.tenant/,
  );
  assert.throws(
    () => new OriginLoadGate({ tenant: tenantOf, perTenant: { maxConcurrent: 0 } }),
    RangeError,
  );
  assert.throws(
    () => createCache({ originLoad: { tenant: tenantOf, perTenant: { maxQueued: -1 } } }),
    RangeError,
  );
});

test('through the cache: a noisy tenant cannot starve a quiet one', async () => {
  const cache = createCache({
    logging: { enabled: false },
    originLoad: {
      maxConcurrent: 2,
      maxQueued: 1_000,
      queueTimeoutMs: 10_000,
      tenant: tenantOf,
      perTenant: { maxConcurrent: 1 },
    },
  });
  try {
    let noisyRunning = 0;
    let noisyPeak = 0;
    const noisy = Array.from({ length: 50 }, (_, i) =>
      cache.getOrSet(`noisy:${i}`, async () => {
        noisyRunning += 1;
        noisyPeak = Math.max(noisyPeak, noisyRunning);
        await sleep(10);
        noisyRunning -= 1;
        return i;
      }),
    );
    await sleep(5);
    const started = Date.now();
    assert.equal(await cache.getOrSet('quiet:1', async () => 'ok'), 'ok');
    assert.ok(Date.now() - started < 100, 'the quiet tenant did not wait for 50 noisy loads');
    assert.deepEqual(
      await Promise.all(noisy),
      Array.from({ length: 50 }, (_, i) => i),
    );
    assert.equal(noisyPeak, 1, 'the noisy tenant never held more than its cap');
  } finally {
    await cache.close();
  }
});
