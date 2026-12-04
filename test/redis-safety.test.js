import assert from 'node:assert/strict';
import events from 'node:events';
import { test } from 'node:test';
import { FlakyStore } from './helpers/faults.js';

const {
  L2OperationGate,
  L2OperationOverloadError,
  L2OperationTimeoutError,
  CircuitBreaker,
  RedisPipelineCommandError,
  validateRedisPipeline,
  OriginLoadGate,
  OriginLoadClosedError,
  createCache,
  MemoryStore,
  RedisStore,
} = await import('../dist/index.js');
const { waitForReady } = await import('../dist/utils/redisReady.js');

test('pipeline validator preserves cause and redacts key context', () => {
  const cause = new Error('ERR simulated');
  assert.throws(
    () => validateRedisPipeline([[cause, undefined]], [{ command: 'SET', key: 'secret-value' }]),
    (error) => {
      assert.ok(error instanceof RedisPipelineCommandError);
      assert.equal(error.command, 'SET');
      assert.equal(error.index, 0);
      assert.equal(error.partialSuccess, true);
      assert.equal(error.cause, cause);
      assert.ok(error.keyDigest && !error.message.includes('secret-value'));
      return true;
    },
  );
});

test('L2 gate bounds queued count and retained bytes', async () => {
  const gate = new L2OperationGate({
    maxConcurrent: 1,
    maxQueued: 2,
    maxQueuedBytes: 3,
    queueTimeoutMs: 10_000,
    operationTimeoutMs: 1_000,
  });
  let release;
  const first = gate.run(
    'first',
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const queued = gate.run('second', () => Promise.resolve('ok'), 3);
  await assert.rejects(
    gate.run('third', () => Promise.resolve('no'), 1),
    L2OperationOverloadError,
  );
  assert.equal(gate.stats().active, 1);
  release('done');
  await first;
  assert.equal(await queued, 'ok');
  assert.equal(gate.stats().active, 0);
  gate.close();
});

test('L2 timeout does not release active slot before underlying settles', async () => {
  const gate = new L2OperationGate({
    maxConcurrent: 1,
    maxQueued: 0,
    queueTimeoutMs: 1,
    operationTimeoutMs: 5,
  });
  let release;
  const work = gate.run(
    'slow',
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  await assert.rejects(work, L2OperationTimeoutError);
  assert.equal(gate.stats().active, 1);
  release('done');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(gate.stats().active, 0);
  gate.close();
});

test('half-open breaker admits one probe', () => {
  const breaker = new CircuitBreaker({ failureThreshold: 1, cooldownMs: 0 });
  breaker.recordFailure();
  assert.equal(breaker.canCall(), true);
  assert.equal(breaker.canCall(), false);
  const epoch = breaker.currentEpoch;
  breaker.recordFailure(epoch);
  assert.equal(breaker.currentState, 'open');
  breaker.recordSuccess(epoch);
  assert.equal(breaker.currentState, 'open');
});

test('an open breaker probes after minCooldownMs, doubling after each failed probe up to cooldownMs', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 });
  const breaker = new CircuitBreaker({ failureThreshold: 1, minCooldownMs: 100, cooldownMs: 350 });
  const probeAfter = (ms) => {
    t.mock.timers.tick(ms - 1);
    assert.equal(breaker.canCall(), false, `still open at ${ms - 1} ms`);
    t.mock.timers.tick(1);
    assert.equal(breaker.canCall(), true, `probe at ${ms} ms`);
  };
  breaker.recordFailure();
  for (const wait of [100, 200, 350, 350]) {
    probeAfter(wait);
    breaker.recordFailure(breaker.currentEpoch);
  }
  probeAfter(350);
  breaker.recordSuccess(breaker.currentEpoch);
  assert.equal(breaker.currentState, 'closed');
  // A new outage starts from the short wait again.
  breaker.recordFailure();
  probeAfter(100);
});

test('a short Redis failover does not keep L2 skipped for the whole cooldown', async () => {
  const l2 = new FlakyStore();
  l2.down = true;
  const cache = createCache({ l2, logging: { enabled: false } });
  try {
    for (let i = 0; i < 3; i++) await cache.get(`k${i}`); // three failures open the breaker
    await MemoryStore.prototype.set.call(l2, 'back', 'yes');
    l2.down = false;
    assert.equal(await cache.get('back'), undefined, 'skipped while the breaker is open');
    await new Promise((resolve) => setTimeout(resolve, 1_050));
    assert.equal(await cache.get('back'), 'yes', 'and used again after about a second');
  } finally {
    await cache.close();
  }
});

test('probeNow lets the next call through at once; a failed probe keeps the backoff', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 });
  const breaker = new CircuitBreaker({
    failureThreshold: 1,
    minCooldownMs: 100,
    cooldownMs: 1_000,
  });
  breaker.probeNow(); // closed: nothing to do
  assert.equal(breaker.currentState, 'closed');
  breaker.recordFailure();
  assert.equal(breaker.canCall(), false);
  breaker.probeNow();
  assert.equal(breaker.canCall(), true, 'probe now');
  assert.equal(breaker.canCall(), false, 'one probe at a time');
  breaker.recordFailure(breaker.currentEpoch);
  t.mock.timers.tick(199);
  assert.equal(breaker.canCall(), false, 'the failed probe doubled the wait');
  t.mock.timers.tick(1);
  assert.equal(breaker.canCall(), true);
});

test('a store that reports its client reconnected is used again at once', async () => {
  const l2 = new FlakyStore();
  l2.down = true;
  const cache = createCache({
    l2,
    logging: { enabled: false },
    resilience: { l2CircuitBreaker: { minCooldownMs: 60_000, cooldownMs: 60_000 } },
  });
  try {
    for (let i = 0; i < 3; i++) await cache.get(`k${i}`);
    await MemoryStore.prototype.set.call(l2, 'back', 'yes');
    l2.down = false;
    assert.equal(await cache.get('back'), undefined, 'the breaker is open for a minute');
    l2.reconnect();
    assert.equal(await cache.get('back'), 'yes', 'but the client said it is back');
  } finally {
    await cache.close();
  }
  assert.equal(l2.readyListeners.size, 0, 'close stops listening');
});

test('a ready listener that throws, or a store whose onReady throws, leaves the cache working', async () => {
  const l2 = new FlakyStore();
  l2.onReady = () => {
    throw new Error('no events here');
  };
  const cache = createCache({ l2, logging: { enabled: false } });
  try {
    await cache.set('k', 1);
    assert.equal(await cache.get('k'), 1);
  } finally {
    await cache.close();
  }
});

test('RedisStore.onReady follows the client ready event', () => {
  const { EventEmitter } = events;
  const client = new EventEmitter();
  const store = new RedisStore(client, { prefix: 'r:' });
  let calls = 0;
  const stop = store.onReady(() => {
    calls += 1;
  });
  client.emit('ready');
  stop();
  client.emit('ready');
  assert.equal(calls, 1);
});

test('waitForReady returns when the client is ready, or after the wait', async () => {
  const client = new events.EventEmitter();
  const started = performance.now();
  const early = waitForReady(client, 5_000);
  client.emit('ready');
  await early;
  assert.ok(performance.now() - started < 1_000);
  assert.equal(client.listenerCount('ready'), 0);
  await waitForReady(client, 5);
  assert.equal(client.listenerCount('ready'), 0);
});

test('origin gate retains duplicate queued callers and releases permits idempotently', async () => {
  const gate = new OriginLoadGate({ maxConcurrent: 1, maxQueued: 2, queueTimeoutMs: 100 });
  const first = await gate.acquire('first');
  const second = gate.acquire('same');
  const third = gate.acquire('same');
  assert.equal(gate.stats().queued, 2);
  first();
  first();
  (await second)();
  (await third)();
  assert.equal(gate.stats().active, 0);
  gate.close();
  await assert.rejects(gate.acquire('closed'), OriginLoadClosedError);
});
