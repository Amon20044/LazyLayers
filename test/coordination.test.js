import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const {
  createCoordinationCore,
  memoryCoordinationStorage,
  sqliteCoordinationStorage,
  localCoordination,
  durableObjectCoordination,
  mongoCoordination,
  createCoordinationObject,
  consumeRateLimit,
  RemoteCacheStore,
  BroadcastEventBus,
  MongoChangeStreamEventBus,
  coordinationPatternMatcher,
  coordinationHash,
  COORDINATION_OPERATIONS,
} = await import('../dist/coordination/index.js');
const { LazyLayersCache, MemoryStore } = await import('../dist/cache/index.js');

const require = createRequire(import.meta.url);
let sqlite = null;
try {
  sqlite = require('node:sqlite');
} catch {
  // Node 20 has no node:sqlite: the SQLite storage tests are skipped there.
}

/** A Durable Object's `ctx.storage.sql`, on node:sqlite. */
function sqlOn(db) {
  return {
    exec(query, ...bindings) {
      const statement = db.prepare(query);
      if (/^\s*(SELECT|WITH)/i.test(query)) {
        const rows = statement.all(...bindings);
        return { toArray: () => rows, rowsWritten: 0 };
      }
      const { changes } = statement.run(...bindings);
      return { toArray: () => [], rowsWritten: Number(changes) };
    },
  };
}

function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms) => (t += ms) };
}

const storages = [['memory', () => memoryCoordinationStorage()]];
if (sqlite)
  storages.push([
    'sqlite',
    () => sqliteCoordinationStorage(sqlOn(new sqlite.DatabaseSync(':memory:'))),
  ]);

for (const [name, makeStorage] of storages) {
  test(`core on ${name} storage: values, expiry, locks, conditional delete`, () => {
    const c = clock();
    const core = createCoordinationCore(makeStorage(), { now: c.now });
    assert.equal(core.get('a'), null);
    assert.equal(core.set('a', 'one'), true);
    assert.equal(core.get('a'), 'one');
    assert.equal(core.pttl('a'), -1);
    assert.equal(core.set('t', 'x', { ttlMs: 1000 }), true);
    assert.equal(core.pttl('t'), 1000);
    c.advance(1000);
    assert.equal(core.get('t'), null, 'expired at its deadline');
    assert.equal(core.pttl('t'), -2);

    assert.equal(core.set('lock', 'u1', { ifAbsent: true, ttlMs: 5000 }), true);
    assert.equal(core.set('lock', 'u2', { ifAbsent: true, ttlMs: 5000 }), false, 'held');
    assert.equal(core.delIfEquals('lock', 'u2'), false, 'another owner cannot release it');
    assert.equal(core.get('lock'), 'u1');
    c.advance(5000);
    assert.equal(
      core.set('lock', 'u2', { ifAbsent: true, ttlMs: 5000 }),
      true,
      'an expired lock can be taken',
    );
    assert.equal(core.delIfEquals('lock', 'u2'), true);
    assert.equal(core.get('lock'), null);

    core.set('d1', '1');
    core.set('d2', '2', { ttlMs: 10 });
    c.advance(10);
    assert.equal(core.del(['d1', 'd2', 'missing']), 1, 'only live keys count');
    assert.deepEqual(core.mget(['a', 'd1', 'nope']), ['one', null, null]);
    assert.throws(() => core.get(''), /non-empty string/);
  });

  test(`core on ${name} storage: counters keep their window; expired windows restart`, () => {
    const c = clock();
    const core = createCoordinationCore(makeStorage(), { now: c.now });
    assert.deepEqual(core.incr('rl', { ttlMs: 60_000 }), { value: 1, expiresAt: c.now() + 60_000 });
    c.advance(30_000);
    assert.deepEqual(
      core.incr('rl', { ttlMs: 60_000 }),
      { value: 2, expiresAt: c.now() + 30_000 },
      'existing window kept',
    );
    assert.equal(core.incr('rl', { by: -1 }).value, 1);
    c.advance(30_000);
    assert.equal(core.incr('rl', { ttlMs: 60_000 }).value, 1, 'a new window after expiry');
    assert.equal(core.incr('version').value, 1);
    assert.equal(core.incr('version').expiresAt, null);
    assert.equal(core.get('version'), '2', 'counters read back as strings');
    core.set('text', 'abc');
    assert.throws(() => core.incr('text'), /not an integer/);
    assert.throws(() => core.incr('x', { by: 1.5 }), /safe integer/);
  });

  test(`core on ${name} storage: expired keys are purged in batches`, () => {
    const c = clock();
    const core = createCoordinationCore(makeStorage(), { now: c.now });
    for (let i = 0; i < 25; i++) core.set(`k${i}`, 'v', { ttlMs: 100 });
    core.set('forever', 'v');
    assert.equal(core.hasExpiring(), true);
    c.advance(100);
    assert.equal(core.purgeExpired(10), true, 'more remain');
    assert.equal(core.purgeExpired(10), true);
    assert.equal(core.purgeExpired(10), false);
    assert.equal(core.info().keys, 1);
    assert.equal(core.hasExpiring(), false);
  });
}

if (sqlite) {
  test('SQLite storage persists: a new core over the same database sees the keys', () => {
    const db = new sqlite.DatabaseSync(':memory:');
    const first = createCoordinationCore(sqliteCoordinationStorage(sqlOn(db)));
    first.set('bl:jti', '1', { ttlMs: 60_000 });
    first.incr('stats:v:1');
    const second = createCoordinationCore(sqliteCoordinationStorage(sqlOn(db)));
    assert.equal(second.get('bl:jti'), '1');
    assert.equal(second.incr('stats:v:1').value, 2);
    assert.throws(() => sqliteCoordinationStorage(sqlOn(db), 'bad name;'), /identifier/);
  });
}

test('cache tier: LRU by bytes, TTL, pattern deletes (no line terminators), sizes', () => {
  const c = clock();
  const core = createCoordinationCore(memoryCoordinationStorage(), {
    now: c.now,
    cacheBytes: 1000,
  });
  const bytes = (n) => new Uint8Array(n);
  assert.equal(core.cacheSet('a', bytes(300), 1000), true);
  assert.equal(core.cacheSet('b', bytes(300), 1000), true);
  core.cacheGet('a'); // a is now the most recently used
  assert.equal(core.cacheSet('c', bytes(300), 1000), true);
  assert.equal(core.cacheGet('b'), null, 'least recently used evicted');
  assert.ok(core.cacheGet('a'));
  assert.equal(core.cacheSet('huge', bytes(5000), 1000), false, 'larger than the budget');
  c.advance(1000);
  assert.equal(core.cacheGet('a'), null, 'expired');
  assert.equal(core.cacheSize(), 0);
  for (const key of ['user:1:profile', 'user:2:profile', 'team:1', 'user:\n:profile'])
    core.cacheSet(key, bytes(10), 1000);
  assert.equal(core.cacheDeletePattern('user:*:profile'), 2);
  assert.equal(core.cacheSize(), 2);
  assert.equal(coordinationPatternMatcher('a*')('a\nb'), false);
  assert.equal(core.cacheClear(), 2);
  assert.throws(() => core.cacheSet('x', 'not bytes', 1000), /Uint8Array/);
});

test('Durable Object handler: RPC allow-list, cleanup alarm planned once, alarm purges and stops', async () => {
  if (!sqlite) return;
  let alarm = null;
  const sets = [];
  const ctx = {
    storage: {
      sql: sqlOn(new sqlite.DatabaseSync(':memory:')),
      getAlarm: async () => alarm,
      setAlarm: async (time) => {
        alarm = time;
        sets.push(time);
      },
    },
  };
  const handler = createCoordinationObject(ctx, { cleanupIntervalMs: 1000 });
  assert.equal(await handler.exec('set', ['k', 'v', { ttlMs: 1 }]), true);
  await handler.exec('incr', ['n', {}]);
  assert.equal(sets.length, 1, 'one alarm while one is pending');
  await assert.rejects(handler.exec('purgeExpired', []), /unknown coordination operation/);
  await assert.rejects(handler.exec('constructor', []), /unknown coordination operation/);
  assert.equal(COORDINATION_OPERATIONS.has('purgeExpired'), false);
  await new Promise((r) => setTimeout(r, 5));
  alarm = null;
  await handler.alarm();
  assert.equal(await handler.exec('get', ['k']), null);
  assert.equal(sets.length, 1, 'nothing left to expire: no new alarm');
  await handler.exec('set', ['k2', 'v', { ttlMs: 60_000 }]);
  assert.equal(sets.length, 2, 'planned again after the next expiring write');
});

/** A Durable Object namespace whose objects run createCoordinationCore; RPC clones arguments. */
function fakeNamespace({ failOnce } = {}) {
  const objects = new Map();
  const calls = [];
  let failures = failOnce ? 1 : 0;
  return {
    objects,
    calls,
    idFromName: (name) => ({ name }),
    get(id, options) {
      if (!objects.has(id.name))
        objects.set(id.name, createCoordinationCore(memoryCoordinationStorage()));
      const core = objects.get(id.name);
      return {
        async exec(op, args) {
          calls.push({ object: id.name, op, locationHint: options?.locationHint });
          if (failures > 0) {
            failures--;
            throw Object.assign(new Error('Network connection lost'), { retryable: true });
          }
          return structuredClone(core[op](...structuredClone(args)));
        },
      };
    },
  };
}

test('Durable Object coordination: keys spread over shards, grouped calls, fan-out, read retry only', async () => {
  const ns = fakeNamespace();
  const coordination = durableObjectCoordination({
    namespace: ns,
    shards: 4,
    locationHint: 'apac',
  });
  assert.equal(coordination.backend, 'durable-objects');
  const keys = Array.from({ length: 40 }, (_, i) => `key:${i}`);
  for (const key of keys) await coordination.set(key, key, { ttlMs: 60_000 });
  assert.equal(ns.objects.size, 4, 'every shard holds keys');
  for (const key of keys)
    assert.equal(ns.objects.get(`coordinator-${coordinationHash(key) % 4}`).get(key), key);
  ns.calls.length = 0;
  assert.deepEqual(await coordination.mget([...keys, 'missing']), [...keys, null]);
  assert.ok(ns.calls.length <= 4, 'one call per shard');
  assert.equal(await coordination.del(keys.slice(0, 10)), 10);
  assert.equal(ns.calls.at(-1).locationHint, 'apac');
  assert.equal(await coordination.set('lock', 'a', { ifAbsent: true }), true);
  assert.equal(await coordination.set('lock', 'b', { ifAbsent: true }), false);
  assert.equal(await coordination.delIfEquals('lock', 'a'), true);
  assert.deepEqual(await coordination.incr('n', { ttlMs: 1000 }), {
    value: 1,
    expiresAt: (await coordination.incr('n')).expiresAt,
  });
  assert.equal(await coordination.ping(), true);

  const tier = coordination.cacheTier();
  for (const id of ['1', '2', '3'])
    await tier.set(`user:${id}`, new Uint8Array([Number(id)]), 60_000);
  assert.deepEqual([...(await tier.get('user:2'))], [2]);
  assert.equal(await tier.size(), 3);
  assert.equal(await tier.deletePattern('user:*'), 3);
  assert.equal(await tier.size(), 0);

  const flaky = fakeNamespace({ failOnce: true });
  assert.equal(
    await durableObjectCoordination({ namespace: flaky, shards: 2 }).get('x'),
    null,
    'a read is retried',
  );
  const flakyWrite = fakeNamespace({ failOnce: true });
  await assert.rejects(
    durableObjectCoordination({ namespace: flakyWrite, shards: 2 }).set('x', '1'),
    /Network connection lost/,
  );
  assert.throws(() => durableObjectCoordination({ namespace: {} }), /namespace binding/);
});

test('fixed-window rate limit: shared by instances, resets with the window', async () => {
  const c = clock();
  const shared = localCoordination(
    createCoordinationCore(memoryCoordinationStorage(), { now: c.now }),
  );
  const results = [];
  for (let i = 0; i < 6; i++)
    results.push(
      await consumeRateLimit(shared, 'rl:auth:203.0.113.7', { limit: 5, windowMs: 60_000 }),
    );
  assert.deepEqual(
    results.map((r) => r.allowed),
    [true, true, true, true, true, false],
  );
  assert.deepEqual(
    results.map((r) => r.remaining),
    [4, 3, 2, 1, 0, 0],
  );
  assert.equal(results[0].resetAt, c.now() + 60_000);
  c.advance(60_000);
  assert.equal(
    (await consumeRateLimit(shared, 'rl:auth:203.0.113.7', { limit: 5, windowMs: 60_000 })).allowed,
    true,
  );
  await assert.rejects(consumeRateLimit(shared, 'k', { limit: 5, windowMs: 0 }), /windowMs/);
});

test('two caches sharing a RemoteCacheStore L2 and a BroadcastEventBus: fills and deletes reach both', async () => {
  const shared = localCoordination(createCoordinationCore(memoryCoordinationStorage()));
  const buses = [];
  const bus = () => {
    const b = new BroadcastEventBus({
      transport: 'test',
      send: async (payload) => {
        await Promise.all(
          buses.filter((other) => other !== b).map((other) => other.deliver(payload)),
        );
      },
    });
    buses.push(b);
    return b;
  };
  const make = (source) =>
    new LazyLayersCache({
      l1: new MemoryStore({ ttlMs: 60_000 }),
      l2: new RemoteCacheStore(shared.cacheTier(), { ttlMs: 60_000 }),
      eventBus: bus(),
      source,
      broadcastSet: true,
      ttlMs: 60_000,
    });
  const a = make('a');
  const b = make('b');
  await a.ready?.();
  await b.ready?.();
  await new Promise((r) => setTimeout(r, 10));

  const at = new Date('2026-01-01T00:00:00Z');
  let loads = 0;
  const loader = async () => {
    loads++;
    return { name: 'one', at };
  };
  assert.deepEqual(await a.getOrSet('profile:1', loader), { name: 'one', at });
  assert.deepEqual(
    await b.getOrSet('profile:1', loader),
    { name: 'one', at },
    'b gets the fill (broadcast or shared L2)',
  );
  assert.equal(loads, 1, 'the origin is loaded once for both instances');
  await a.delete('profile:1');
  assert.equal(
    await b.get('profile:1'),
    undefined,
    'a delete reaches b (its L1 and the shared L2)',
  );
  assert.equal(await shared.cacheTier().size(), 0);

  await a.getOrSet('team:1', async () => 'x');
  await b.getOrSet('team:2', async () => 'y');
  await a.deleteByPattern('team:*');
  assert.equal(await b.get('team:1'), undefined, 'a pattern delete reaches b');
  assert.equal(await b.get('team:2'), undefined);

  const health = await buses[0].healthCheck();
  assert.deepEqual(health, { ok: true, transport: 'test' });
  const statuses = [];
  buses[1].onStatus((s) => statuses.push(s));
  await buses[1].deliver(new Uint8Array([1, 2, 3]));
  assert.deepEqual(
    statuses,
    ['error', 'subscribed'],
    'an unreadable event is a gap: L1 is reconciled',
  );
  await a.close();
  await b.close();
  assert.throws(() => new BroadcastEventBus({}), /send/);
});

test('the coordination entry point loads no Redis, NATS, RabbitMQ or native codec code (ESM and CommonJS)', () => {
  const script = `
    const before = new Set(Object.keys(require.cache));
    require('${new URL('../dist-cjs/coordination/index.js', import.meta.url).pathname}');
    const loaded = Object.keys(require.cache).filter((k) => !before.has(k)).join('\\n');
    console.log(/ioredis|@nats-io|amqplib|lz4-napi|snappy/.test(loaded) ? 'LOADED: ' + loaded : 'CLEAN');
  `;
  const cjs = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
  assert.equal(cjs.stdout.trim(), 'CLEAN', cjs.stderr);
  const esm = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { registerHooks } from 'node:module';
       const seen = [];
       registerHooks?.({ resolve(spec, ctx, next) { seen.push(spec); return next(spec, ctx); } });
       await import('${new URL('../dist/coordination/index.js', import.meta.url).href}');
       console.log(seen.some((s) => /^(ioredis|@nats-io|amqplib|lz4-napi|snappy)/.test(s)) ? 'LOADED' : 'CLEAN');`,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(esm.stdout.trim(), 'CLEAN', esm.stderr);
});

process.env.MONGOMS_VERSION ??= '8.2.6';
let mongoMemory = null;
try {
  mongoMemory = await import('mongodb-memory-server');
} catch {
  // Without the dev dependency the MongoDB tests are skipped.
}
const { MongoClient } = mongoMemory ? await import('mongodb') : {};

test('MongoDB coordination: atomic locks and counters under concurrency, expiry, conditional delete', {
  skip: !mongoMemory,
  timeout: 120_000,
}, async () => {
  const server = await mongoMemory.MongoMemoryServer.create();
  const client = await new MongoClient(server.getUri()).connect();
  try {
    const collection = client.db('coord').collection('coordination');
    await collection.createIndex({ exp: 1 }, { expireAfterSeconds: 0 });
    const c = clock(Date.now());
    const coordination = mongoCoordination({ collection: () => collection, now: c.now });
    assert.equal(coordination.backend, 'mongo');
    assert.equal(coordination.cacheTier(), null);

    const wins = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        coordination.set('username:lock:ace', `u${i}`, { ifAbsent: true, ttlMs: 300_000 }),
      ),
    );
    assert.equal(wins.filter(Boolean).length, 1, 'exactly one process gets the lock');
    const owner = await coordination.get('username:lock:ace');
    assert.equal(await coordination.delIfEquals('username:lock:ace', 'someone-else'), false);
    assert.equal(await coordination.delIfEquals('username:lock:ace', owner), true);

    const counts = await Promise.all(
      Array.from({ length: 50 }, () => coordination.incr('rl:auth:ip', { ttlMs: 60_000 })),
    );
    assert.deepEqual(
      counts.map((r) => r.value).sort((x, y) => x - y),
      Array.from({ length: 50 }, (_, i) => i + 1),
    );
    assert.ok(
      counts.every((r) => r.expiresAt === counts[0].expiresAt),
      'one window for all of them',
    );
    assert.equal((await coordination.incr('rl:auth:ip', { by: -1 })).value, 49);

    await coordination.set('reset:1', 'admin', { ttlMs: 1000 });
    assert.equal(await coordination.pttl('reset:1'), 1000);
    c.advance(1000);
    assert.equal(await coordination.get('reset:1'), null, 'expired before the TTL monitor runs');
    assert.equal(
      await coordination.set('reset:1', 'again', { ifAbsent: true, ttlMs: 1000 }),
      true,
      'an expired key can be taken',
    );
    assert.equal((await coordination.incr('reset:counter', { ttlMs: 10 })).value, 1);
    c.advance(10);
    assert.equal(
      (await coordination.incr('reset:counter', { ttlMs: 10 })).value,
      1,
      'expired counter restarts',
    );

    await coordination.set('a', '1');
    await coordination.set('b', '2', { ttlMs: 5 });
    c.advance(5);
    assert.deepEqual(await coordination.mget(['a', 'b', 'c']), ['1', null, null]);
    assert.equal(await coordination.del(['a', 'b', 'c']), 1);
    assert.equal(
      await collection.countDocuments({ _id: { $in: ['a', 'b'] } }),
      0,
      'expired leftovers removed too',
    );
    assert.equal(await coordination.pttl('missing'), -2);
    assert.equal(await coordination.ping(), true);
    await coordination.set('text', 'abc');
    await assert.rejects(coordination.incr('text'));

    const down = mongoCoordination({
      collection: () => {
        throw new Error('not connected');
      },
    });
    await assert.rejects(down.get('x'), /not connected/);
  } finally {
    await client.close();
    await server.stop();
  }
});

test('MongoDB change-stream bus: other instances receive events, not the sender; standalone servers stay off', {
  skip: !mongoMemory,
  timeout: 180_000,
}, async () => {
  const replSet = await mongoMemory.MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
  });
  const client = await new MongoClient(replSet.getUri()).connect();
  try {
    const events = client.db('coord').collection('cache_events');
    const received = { a: [], b: [] };
    const statuses = [];
    const a = new MongoChangeStreamEventBus({ collection: () => events, source: 'a' });
    const b = new MongoChangeStreamEventBus({
      collection: () => events,
      source: 'b',
      ready: () => client.db('admin').command({ ping: 1 }),
    });
    b.onStatus((s) => statuses.push(s));
    await a.subscribe((event) => received.a.push(event));
    await b.subscribe((event) => received.b.push(event));
    const deadline = Date.now() + 30_000;
    while (
      (await b.healthCheck()).status !== 'subscribed' ||
      (await a.healthCheck()).status !== 'subscribed'
    ) {
      if (Date.now() > deadline) throw new Error('change streams did not open');
      await events
        .insertOne({ payload: Buffer.alloc(0), source: 'probe', at: new Date() })
        .catch(() => {});
      await new Promise((r) => setTimeout(r, 100));
    }
    received.a.length = 0;
    received.b.length = 0;
    await a.publish({ id: 'e1', type: 'del', keys: ['profile:1'], source: 'a', ts: Date.now() });
    const until = Date.now() + 10_000;
    while (received.b.length === 0 && Date.now() < until)
      await new Promise((r) => setTimeout(r, 50));
    assert.equal(received.b.length, 1);
    assert.deepEqual(received.b[0].keys, ['profile:1']);
    assert.equal(received.a.length, 0, 'the sender does not receive its own event');
    assert.ok(statuses.includes('subscribed'));
    assert.deepEqual((await b.healthCheck()).ok, true);
    await a.disconnect();
    await b.disconnect();
  } finally {
    await client.close();
    await replSet.stop();
  }

  const standalone = await mongoMemory.MongoMemoryServer.create();
  const single = await new MongoClient(standalone.getUri()).connect();
  try {
    const errors = [];
    const bus = new MongoChangeStreamEventBus({
      collection: () => single.db('coord').collection('cache_events'),
      onError: (e) => errors.push(e),
      retry: { minDelayMs: 10 },
    });
    await bus.subscribe(() => {});
    const until = Date.now() + 10_000;
    while (errors.length === 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(errors.length, 1, 'no retry loop on a standalone server');
    assert.equal((await bus.healthCheck()).status, 'disconnected');
    await bus.disconnect();
  } finally {
    await single.close();
    await standalone.stop();
  }
});

test('broadcast events keep every field a set event carries (dates, binary, 64-bit integers, nesting)', async () => {
  const received = [];
  let sent = null;
  const sender = new BroadcastEventBus({ send: async (payload) => (sent = payload) });
  const receiver = new BroadcastEventBus({ send: async () => {} });
  await receiver.subscribe((event) => received.push(event));
  const value = {
    at: new Date('2026-01-01T00:00:00Z'),
    bytes: new Uint8Array([1, 2, 3]),
    big: 2n ** 40n,
    list: [{ a: null }, 'x'],
    nested: { deep: { n: -1.5 } },
  };
  const event = {
    id: 'e1',
    type: 'set',
    keys: ['k'],
    value,
    ttlMs: 1000,
    source: 'a',
    ts: 1,
    generation: 3,
    keyTypes: ['string'],
  };
  await sender.publish(event);
  await receiver.deliver(sent);
  assert.deepEqual(received, [event]);
});
