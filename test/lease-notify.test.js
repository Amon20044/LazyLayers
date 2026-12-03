/**
 * Callers waiting for another instance's load are woken when its lease is
 * free, over the event bus, instead of at their next poll. Polling remains as
 * the reconciler for a lost notification.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { AuditRedis } from './helpers/audit-redis.mjs';

const { HybridCache, RedisStore } = await import('../dist/index.js');
const { BroadcastEventBus } = await import('../dist/coordination/index.js');
const { decodeInvalidationEvent } = await import('../dist/event-bus/index.js');

const quiet = { enabled: false };
/** Long enough that a waiter finishing quickly can only have been woken. */
const SLOW_POLL = { pollMs: 1_000, waitTimeoutMs: 10_000 };

/** Event buses joined to each other, recording what each one publishes. */
function joinedBuses(count) {
  const buses = [];
  for (let index = 0; index < count; index += 1) {
    const bus = new BroadcastEventBus({
      send: async (payload) => {
        bus.sent.push(payload);
        await Promise.all(
          buses.filter((other) => other !== bus).map((other) => other.deliver(payload)),
        );
      },
    });
    bus.sent = [];
    buses.push(bus);
  }
  return buses;
}

/** Two caches on one Redis, each with its own bus, and the loader the first one runs. */
async function pair(t, options = {}) {
  const redis = new AuditRedis();
  const [busA, busB] = joinedBuses(2);
  const make = (eventBus, source) =>
    new HybridCache({
      l2: new RedisStore(redis, { prefix: 'notify:', keyLayout: 'v2' }),
      eventBus,
      source,
      logging: quiet,
      distributedLock: SLOW_POLL,
      ...options,
    });
  const a = make(busA, 'a');
  const b = make(busB, 'b');
  t.after(() => Promise.all([a.close(), b.close()]));
  await Promise.all([a.ready(), b.ready()]);
  return { a, b, busA, redis };
}

async function waitOn(b, key, options) {
  const started = performance.now();
  const value = await b.getOrSet(key, async () => 'loaded by b', options);
  return { value, ms: performance.now() - started };
}

test('a waiter wakes on the set broadcast of the load it waits for', async (t) => {
  const { a, b } = await pair(t);
  const loading = a.getOrSet('k', async () => {
    await sleep(60);
    return 'loaded by a';
  });
  await sleep(10);
  const waited = await waitOn(b, 'k');
  assert.equal(await loading, 'loaded by a');
  assert.equal(waited.value, 'loaded by a');
  assert.ok(waited.ms < 400, `woken after ${waited.ms} ms`);
});

for (const [name, options] of [
  ['a tagged load', { tags: ['t'] }],
  ['a load whose value is not broadcast', { broadcastSet: false }],
]) {
  test(`a waiter wakes when ${name} releases the lease`, async (t) => {
    const { a, b, busA } = await pair(t, name.includes('broadcast') ? options : {});
    const callOptions = name.includes('tagged') ? options : undefined;
    const loading = a.getOrSet(
      'k',
      async () => {
        await sleep(60);
        return 'loaded by a';
      },
      callOptions,
    );
    await sleep(10);
    const waited = await waitOn(b, 'k', callOptions);
    assert.equal(await loading, 'loaded by a');
    assert.equal(waited.value, 'loaded by a');
    assert.ok(waited.ms < 400, `woken after ${waited.ms} ms`);
    const leases = busA.sent
      .map((payload) => decodeInvalidationEvent(payload))
      .filter((event) => event?.leases !== undefined);
    assert.equal(leases.length, 1);
    assert.deepEqual(leases[0].keys, []);
    assert.deepEqual(leases[0].leases, ['k']);
  });
}

test('a waiter wakes when the load it waits for fails, and loads the key itself', async (t) => {
  const { a, b } = await pair(t);
  const failing = a.getOrSet('k', async () => {
    await sleep(60);
    throw new Error('origin down');
  });
  await sleep(10);
  const waited = await waitOn(b, 'k');
  await assert.rejects(failing, /origin down/);
  assert.equal(waited.value, 'loaded by b');
  assert.ok(waited.ms < 400, `woken after ${waited.ms} ms`);
});

test('a load nobody waited for announces nothing', async (t) => {
  const { a, busA } = await pair(t, { broadcastSet: false });
  assert.equal(await a.getOrSet('k', async () => 'v', { tags: ['t'] }), 'v');
  await sleep(10);
  assert.deepEqual(
    busA.sent.map((payload) => decodeInvalidationEvent(payload)?.leases),
    [],
  );
});

test('without a bus, each poll is a single read-and-acquire', async (t) => {
  const redis = new AuditRedis();
  const store = new RedisStore(redis, { prefix: 'notify:', keyLayout: 'v2' });
  const calls = [];
  for (const name of [...redis.definitions.keys()]) {
    for (const variant of [name, `${name}Buffer`]) {
      const run = redis[variant];
      redis[variant] = async (...args) => {
        calls.push(name);
        return run(...args);
      };
    }
  }
  const set = redis.set.bind(redis);
  redis.set = async (...args) => {
    calls.push('SET');
    return set(...args);
  };
  const cache = new HybridCache({
    l2: store,
    logging: quiet,
    distributedLock: { pollMs: 5, waitTimeoutMs: 2_000 },
  });
  t.after(() => cache.close());

  // Another owner holds the lease, then gives it up without storing anything.
  assert.equal(await store.acquireLock('k', 'other', 5_000), true);
  calls.length = 0;
  setTimeout(() => void store.releaseLock('k', 'other'), 40);
  assert.equal(await cache.getOrSet('k', async () => 'mine'), 'mine');
  // The other owner's release is this test's own call.
  const cacheCalls = calls.filter((name) => name !== 'lazyLayersReleaseLockV1');
  assert.ok(cacheCalls.length > 3, `${cacheCalls.length} calls`);
  assert.ok(
    cacheCalls.slice(0, -1).every((name) => name === 'lazyLayersReadOrAcquireV1'),
    cacheCalls.join(','),
  );
  assert.equal(cacheCalls.at(-1), 'lazyLayersPublishAndReleaseV1');
});

test('lease announcements are deletes of no keys, which earlier releases accept and ignore', () => {
  const event = {
    id: 'e',
    type: 'del',
    keys: [],
    keyTypes: [],
    leases: ['k'],
    source: 's',
    ts: Date.now(),
  };
  assert.deepEqual(decodeInvalidationEvent(event)?.leases, ['k']);
  assert.equal(decodeInvalidationEvent({ ...event, leases: [1] }), null);
  assert.equal(decodeInvalidationEvent({ ...event, leases: 'k' }), null);
});
