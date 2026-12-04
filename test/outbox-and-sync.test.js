/**
 * Durable invalidation: the Redis Stream outbox replays what a cache missed,
 * and sync checks memory against the shared layer when replay is impossible.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeRedisStream } from './helpers/fakeRedisStream.js';

const { createCache, MemoryStore, RedisStreamEventBus } = await import('../dist/index.js');
const { compareStreamIds } = await import('../dist/event-bus/redisStreamEventBus.js');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const busOptions = { blockMs: 30, retryMs: 5, maxLen: 1_000 };

async function waitFor(events, type, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (events.some((event) => event.type === type)) return;
    await sleep(5);
  }
  assert.fail(`timed out waiting for ${type}`);
}

/** Two caches sharing an L2 and a stream; `events` records the second cache's events. */
async function pair(
  redis,
  busFor = (client) => new RedisStreamEventBus(client, busOptions),
  extra = {},
) {
  const l2 = new MemoryStore();
  const events = [];
  const writer = createCache({
    l2,
    eventBus: busFor(redis),
    logging: { enabled: false },
    ...extra,
  });
  const reader = createCache({
    l2,
    eventBus: busFor(redis),
    logging: { enabled: false },
    events: [(event) => events.push(event)],
    ...extra,
  });
  await Promise.all([writer.ready(), reader.ready()]);
  return { l2, writer, reader, events };
}

const memoryHit = (events, key) =>
  events.some((e) => e.type === 'hit' && e.key === key && e.level === 'L1');

test('stream IDs compare by time, then sequence', () => {
  assert.ok(compareStreamIds('2-0', '10-0') < 0);
  assert.ok(compareStreamIds('5-3', '5-12') < 0);
  assert.equal(compareStreamIds('7-1', '7-1'), 0);
});

test('an invalidation published to the stream reaches the other cache', async () => {
  const { writer, reader } = await pair(fakeRedisStream());
  try {
    await writer.set('user:1', 'v1');
    assert.equal(await reader.get('user:1'), 'v1');
    await writer.set('user:1', 'v2');
    await sleep(80);
    assert.equal(await reader.get('user:1'), 'v2');
  } finally {
    await Promise.all([writer.close(), reader.close()]);
  }
});

test('after an outage, missed invalidations are replayed and untouched memory is kept', async () => {
  const redis = fakeRedisStream();
  const { writer, reader, events } = await pair(redis);
  try {
    await writer.set('user:1', 'old');
    await writer.set('user:2', 'kept');
    assert.equal(await reader.get('user:1'), 'old');
    assert.equal(await reader.get('user:2'), 'kept');

    redis.shared.faults.read = true;
    await waitFor(events, 'invalidation:untrusted');
    // While the reader is away, the writer changes one key.
    await writer.set('user:1', 'new');
    events.length = 0;
    redis.shared.faults.read = false;
    await waitFor(events, 'invalidation:trusted');

    assert.equal(await reader.get('user:1'), 'new', 'the missed change was replayed');
    events.length = 0;
    assert.equal(await reader.get('user:2'), 'kept');
    assert.ok(
      memoryHit(events, 'user:2'),
      'the untouched key was served from memory, not reloaded',
    );
  } finally {
    await Promise.all([writer.close(), reader.close()]);
  }
});

test('while disconnected, memory is not read even though it is kept', async () => {
  const redis = fakeRedisStream();
  const { writer, reader, events } = await pair(redis);
  try {
    await writer.set('k', 'v1');
    assert.equal(await reader.get('k'), 'v1');
    redis.shared.faults.read = true;
    await waitFor(events, 'invalidation:untrusted');
    await writer.set('k', 'v2');
    assert.equal(await reader.get('k'), 'v2', 'served from the shared layer during the outage');
  } finally {
    redis.shared.faults.read = false;
    await Promise.all([writer.close(), reader.close()]);
  }
});

test('a gap beyond the stream retention empties memory instead of trusting it', async () => {
  const redis = fakeRedisStream();
  const small = (client) => new RedisStreamEventBus(client, { ...busOptions, maxLen: 2 });
  const { writer, reader, events } = await pair(redis, small);
  try {
    await writer.set('a', 1);
    await writer.set('keep', 'x');
    await reader.get('a');
    await reader.get('keep');
    redis.shared.faults.read = true;
    await waitFor(events, 'invalidation:untrusted');
    for (let i = 0; i < 10; i++) await writer.set(`other:${i}`, i);
    events.length = 0;
    redis.shared.faults.read = false;
    await waitFor(events, 'invalidation:trusted');
    events.length = 0;
    assert.equal(await reader.get('keep'), 'x');
    assert.equal(memoryHit(events, 'keep'), false, 'memory was emptied, the value reloaded');
  } finally {
    await Promise.all([writer.close(), reader.close()]);
  }
});

test('a publish that fails is retried with the next one', async () => {
  const redis = fakeRedisStream();
  const bus = new RedisStreamEventBus(redis, busOptions);
  const event = (id) => ({ id, type: 'del', keys: ['k'], source: 's', ts: Date.now() });
  try {
    redis.shared.faults.write = true;
    await assert.rejects(bus.publish(event('one')));
    redis.shared.faults.write = false;
    await bus.publish(event('two'));
    assert.equal(redis.shared.entries.length, 2, 'the failed event went out first');
  } finally {
    await bus.disconnect();
  }
});

test('a handler that keeps failing is skipped and reported as a gap, so the loop never stalls', async () => {
  const redis = fakeRedisStream();
  const bus = new RedisStreamEventBus(redis, { ...busOptions, maxHandlerAttempts: 2 });
  const statuses = [];
  bus.onStatus((status) => statuses.push(status));
  const applied = [];
  try {
    await bus.subscribe(async (event) => {
      if (event.id === 'poison') throw new Error('cannot apply');
      applied.push(event.id);
    });
    const event = (id) => ({ id, type: 'del', keys: ['k'], source: 's', ts: Date.now() });
    await bus.publish(event('poison'));
    await bus.publish(event('after'));
    const deadline = Date.now() + 2_000;
    while (!applied.includes('after') && Date.now() < deadline) await sleep(5);
    assert.deepEqual(applied, ['after']);
    assert.ok(statuses.includes('gap'));
  } finally {
    await bus.disconnect();
  }
});

test('an undecodable stream entry is reported as a gap and skipped', async () => {
  const redis = fakeRedisStream();
  const bus = new RedisStreamEventBus(redis, busOptions);
  const statuses = [];
  bus.onStatus((status) => statuses.push(status));
  await bus.subscribe(() => {});
  await redis.xadd('s', 'MAXLEN', '~', '10', '*', 'e', Buffer.from('not msgpack at all'));
  const deadline = Date.now() + 2_000;
  while (!statuses.includes('gap') && Date.now() < deadline) await sleep(5);
  assert.ok(statuses.includes('gap'));
  await bus.disconnect();
});

test('disconnect ends a blocked read promptly', async () => {
  const bus = new RedisStreamEventBus(fakeRedisStream(), { blockMs: 10_000 });
  await bus.subscribe(() => {});
  const started = Date.now();
  await bus.disconnect();
  assert.ok(Date.now() - started < 500);
});

test('disconnect during a read backoff returns at once instead of waiting it out', async () => {
  const redis = fakeRedisStream();
  const bus = new RedisStreamEventBus(redis, { retryMs: 4_000 });
  const statuses = [];
  bus.onStatus((status) => statuses.push(status));
  await bus.subscribe(() => {});
  redis.shared.faults.read = true;
  await redis.xadd('s', 'MAXLEN', '~', '10', '*', 'e', Buffer.from('wake the reader'));
  const deadline = Date.now() + 2_000;
  while (!statuses.includes('disconnected') && Date.now() < deadline) await sleep(5);
  assert.ok(statuses.includes('disconnected'), 'the read failed and the loop is backing off');
  const started = Date.now();
  await bus.disconnect();
  assert.ok(Date.now() - started < 500, 'disconnect did not wait for the 4 s backoff');
});

test('invalid bus options fail at construction', () => {
  for (const options of [
    { maxLen: 0 },
    { blockMs: -1 },
    { batchSize: 1.5 },
    { maxHandlerAttempts: 0 },
  ]) {
    assert.throws(() => new RedisStreamEventBus(fakeRedisStream(), options), RangeError);
  }
});

// ── Sync ────────────────────────────────────────────────────────────────────

test('sync keeps entries identical to the shared layer and drops the rest', async () => {
  const l2 = new MemoryStore();
  const cache = createCache({ l2, logging: { enabled: false } });
  try {
    await cache.set('same', 'v');
    await cache.set('changed', 'old');
    await cache.set('gone', 'x');
    // Another server changed the shared layer and the invalidation was lost.
    const other = createCache({ l2, logging: { enabled: false } });
    await other.set('changed', 'new');
    await l2.delete('gone');
    await other.close();

    const report = await cache.sync();
    assert.deepEqual(
      {
        reason: report.reason,
        checked: report.checked,
        kept: report.kept,
        dropped: report.dropped,
        complete: report.complete,
      },
      { reason: 'manual', checked: 3, kept: 1, dropped: 2, complete: true },
    );
    assert.equal(await cache.get('changed'), 'new');
    assert.equal(await cache.get('gone'), undefined);
  } finally {
    await cache.close();
  }
});

test('sync with an unreachable shared layer stops early and reports it', async () => {
  const l2 = new MemoryStore();
  const cache = createCache({
    l2,
    logging: { enabled: false },
    resilience: { l2CircuitBreaker: { failureThreshold: 1_000 } },
  });
  try {
    for (let i = 0; i < 100; i++) await cache.set(`k${i}`, i);
    l2.getEncoded = async () => {
      throw new Error('down');
    };
    const report = await cache.sync();
    assert.equal(report.complete, false);
    assert.ok(report.failed >= 32);
    assert.equal(report.kept, 0, 'nothing unverified is kept');
  } finally {
    await cache.close();
  }
});

test('periodic sync catches an invalidation the bus never delivered', async () => {
  const l2 = new MemoryStore();
  const events = [];
  const cache = createCache({
    l2,
    logging: { enabled: false },
    sync: { intervalMs: 1_000, maxKeysPerRun: 100 },
    events: [(event) => events.push(event)],
  });
  try {
    await cache.set('k', 'old');
    const other = createCache({ l2, logging: { enabled: false } });
    await other.set('k', 'new');
    await other.close();
    await waitFor(events, 'sync:completed', 3_000);
    assert.equal(await cache.get('k'), 'new');
  } finally {
    await cache.close();
  }
});

test('sync never runs twice at once, and a memory-only cache reports nothing to check', async () => {
  const cache = createCache({ l2: new MemoryStore(), logging: { enabled: false } });
  for (let i = 0; i < 50; i++) await cache.set(`k${i}`, i);
  const [a, b] = await Promise.all([cache.sync(), cache.sync()]);
  assert.equal(a.checked + b.checked, 100, 'each run checked everything, one after the other');
  await cache.close();
  const memoryOnly = createCache({ logging: { enabled: false } });
  assert.equal((await memoryOnly.sync()).checked, 0);
  await memoryOnly.close();
});

test('invalid sync options fail at construction', () => {
  for (const sync of [{ intervalMs: 10 }, { maxKeysPerRun: 0 }, { concurrency: 1.5 }]) {
    assert.throws(() => createCache({ sync, l2: new MemoryStore() }), RangeError);
  }
});

test('the stream bus waits for its reader connection instead of failing without an offline queue', async () => {
  const { EventEmitter } = await import('node:events');
  /**
   * A client configured with enableOfflineQueue: false, as setupCache does:
   * commands sent before the connection is ready fail at once.
   */
  const connecting = (inner) => {
    const emitter = new EventEmitter();
    const client = new Proxy(inner, {
      get(target, name) {
        if (name === 'status') return emitter.status;
        if (name === 'once' || name === 'off' || name === 'on') {
          return (...args) => {
            emitter[name](...args);
            return client;
          };
        }
        if (name === 'duplicate') return () => connecting(target.duplicate());
        const member = target[name];
        if (typeof member !== 'function') return member;
        return (...args) =>
          emitter.status === 'ready'
            ? member.apply(target, args)
            : Promise.reject(
                new Error("Stream isn't writeable and enableOfflineQueue options is false"),
              );
      },
    });
    emitter.status = 'connecting';
    setTimeout(() => {
      emitter.status = 'ready';
      emitter.emit('ready');
    }, 30);
    return client;
  };
  const bus = new RedisStreamEventBus(connecting(fakeRedisStream()), busOptions);
  const received = [];
  try {
    await bus.connect();
    await bus.subscribe((event) => received.push(event));
    await bus.publish({ id: 'e1', type: 'del', keys: ['k'], source: 'test', ts: Date.now() });
    const deadline = Date.now() + 2_000;
    while (received.length === 0 && Date.now() < deadline) await sleep(5);
    assert.equal(received.length, 1);
  } finally {
    await bus.disconnect?.();
  }
});
