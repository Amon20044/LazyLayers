/**
 * Batch scripts (reads, writes and deletes issued in one tick run as one Lua
 * script) and scripts of your own (`scripts` option, `cache.runScript`).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Network } from './helpers/faults.js';

const { createCache, RedisStore, MemoryStore } = await import('../dist/index.js');
const { ScriptBatch } = await import('../dist/cache/scriptBatch.js');

const real = { skip: !process.env.REDIS_URL };

// ── ScriptBatch ─────────────────────────────────────────────────────────────

function recorder(limits) {
  const sent = [];
  const batch = new ScriptBatch(
    limits,
    async (item) => {
      sent.push([item]);
      return `one:${item}`;
    },
    async (items) => {
      sent.push([...items]);
      return items.map((item) => `many:${item}`);
    },
  );
  return { sent, batch };
}

test('calls made in one tick go out together, chunked by keys and bytes, in order', async () => {
  const { sent, batch } = recorder({ maxKeys: 3, maxBytes: 100 });
  const results = await Promise.all([
    batch.run('a', 10),
    batch.run('b', 10),
    batch.run('c', 10),
    batch.run('d', 10),
    batch.run('big', 500),
    batch.run('e', 10),
  ]);
  assert.deepEqual(sent, [['a', 'b', 'c'], ['d'], ['big'], ['e']]);
  assert.deepEqual(results, ['many:a', 'many:b', 'many:c', 'one:d', 'one:big', 'one:e']);
});

test('a lone call runs the single-key script, and a failed chunk rejects only its calls', async () => {
  const failing = new ScriptBatch(
    { maxKeys: 2, maxBytes: 1_000 },
    async (item) => item,
    async (items) => {
      if (items.includes('bad')) throw new Error('chunk failed');
      return items;
    },
  );
  assert.equal(await failing.run('solo'), 'solo');
  const settled = await Promise.allSettled([
    failing.run('ok1'),
    failing.run('ok2'),
    failing.run('bad'),
    failing.run('x'),
  ]);
  assert.deepEqual(
    settled.map((result) => result.status),
    ['fulfilled', 'fulfilled', 'rejected', 'rejected'],
  );
});

test('calls arriving through several promise steps still share a tick', async () => {
  const { sent, batch } = recorder({ maxKeys: 100, maxBytes: 1_000 });
  const deep = async (item, depth) => {
    for (let i = 0; i < depth; i++) await null;
    return batch.run(item);
  };
  await Promise.all([deep('a', 0), deep('b', 3), deep('c', 7)]);
  assert.deepEqual(sent, [['a', 'b', 'c']]);
});

test('writes queued in the same tick are flushed before reads', async () => {
  const order = [];
  const writes = new ScriptBatch(
    { maxKeys: 10, maxBytes: 1_000 },
    async (item) => order.push(`w:${item}`),
    async (items) => items.map((item) => order.push(`w:${item}`)),
  );
  const reads = new ScriptBatch(
    { maxKeys: 10, maxBytes: 1_000 },
    async (item) => order.push(`r:${item}`),
    async (items) => items.map((item) => order.push(`r:${item}`)),
    writes,
  );
  await Promise.all([reads.run('1'), writes.run('2')]);
  assert.deepEqual(order, ['w:2', 'r:1']);
});

test('batchScripts and scripts options are validated', () => {
  const fake = { defineCommand() {}, eval() {} };
  assert.throws(() => new RedisStore(fake, { batchScripts: { maxKeys: 0 } }), RangeError);
  assert.throws(
    () => new RedisStore(fake, { scripts: { '1bad': { lua: 'return 1' } } }),
    TypeError,
  );
  assert.throws(() => new RedisStore(fake, { scripts: { empty: { lua: ' ' } } }), TypeError);
});

test('a script is registered read-only only when it says so and does not write', () => {
  const defined = new Map();
  const fake = {
    defineCommand(name, definition) {
      defined.set(name, definition);
    },
    eval() {},
  };
  new RedisStore(fake, {
    scripts: {
      plain: { lua: 'return redis.call("pexpire", KEYS[1], ARGV[1])' },
      reader: { lua: 'return redis.call("pttl", KEYS[1])', readOnly: true },
      writer: { lua: 'return 1', writes: true, readOnly: true },
    },
  });
  assert.equal(defined.get('lazyLayersUser_plain').readOnly, false);
  assert.equal(defined.get('lazyLayersUser_reader').readOnly, true);
  assert.equal(defined.get('lazyLayersUser_writer').readOnly, false);
});

test('runScript needs an L2 that runs scripts', async () => {
  const cache = createCache({ l2: new MemoryStore(), logging: { enabled: false } });
  try {
    await assert.rejects(cache.runScript('x', ['k']), /needs an L2 store that runs scripts/);
  } finally {
    await cache.close();
  }
});

// ── Real Redis ──────────────────────────────────────────────────────────────

async function redisPair(t, storeOptions = {}) {
  const { default: Redis } = await import('ioredis');
  const prefix = `scripts:${process.pid}:${Date.now()}:${Math.random()}:`;
  const client = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 1 });
  const watcher = new Redis(process.env.REDIS_URL);
  const monitor = await watcher.monitor();
  const commands = [];
  monitor.on('monitor', (_time, args) => {
    if (String(args[1] ?? '').includes(prefix) || String(args[3] ?? '').includes(prefix))
      commands.push(String(args[0]).toLowerCase());
  });
  const store = new RedisStore(client, { prefix, ...storeOptions });
  t.after(async () => {
    await store.clear();
    monitor.disconnect();
    watcher.disconnect();
    client.disconnect();
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 100));
  return { client, store, commands, settle, prefix };
}

test('a burst of reads, writes and deletes runs as one script each', real, async (t) => {
  const { store, commands, settle } = await redisPair(t);
  const keys = Array.from({ length: 50 }, (_, i) => `k${i}`);
  await Promise.all(keys.map((key) => store.set(key, { key })));
  await settle();
  assert.equal(commands.filter((c) => c === 'evalsha' || c === 'eval').length, 1, 'one write');
  commands.length = 0;
  const values = await Promise.all(keys.map((key) => store.get(key)));
  assert.deepEqual(
    values.map((value) => value.key),
    keys,
  );
  await settle();
  assert.equal(commands.filter((c) => c === 'evalsha' || c === 'eval').length, 1, 'one read');
  commands.length = 0;
  await Promise.all(keys.map((key) => store.delete(key)));
  await settle();
  assert.equal(commands.filter((c) => c === 'evalsha' || c === 'eval').length, 1, 'one delete');
  assert.deepEqual(
    await Promise.all(keys.map((key) => store.get(key))),
    keys.map(() => undefined),
  );
});

test(
  'writes and deletes of one key in one tick land in the order they were made',
  real,
  async (t) => {
    const { store } = await redisPair(t);
    await Promise.all([store.set('k', 1), store.delete('k'), store.set('k', 2)]);
    assert.equal(await store.get('k'), 2);
    await Promise.all([store.set('j', 1), store.set('j', 2), store.delete('j')]);
    assert.equal(await store.get('j'), undefined);
  },
);

test('batched writes fence a load in flight, as single writes do', real, async (t) => {
  const { store } = await redisPair(t);
  assert.equal(await store.acquireLock('k', 'loader', 5_000), true);
  await Promise.all([store.set('k', 'direct'), store.set('other', 'x')]);
  assert.equal(await store.publishIfOwner('k', 'loader', Buffer.from('late'), 5_000), 'not-owner');
  assert.equal(await store.get('k'), 'direct');
});

test('a batched read past the reply budget reads the rest one by one', real, async (t) => {
  const { store } = await redisPair(t);
  const big = 'x'.repeat(3 * 1024 * 1024);
  const keys = ['a', 'b', 'c', 'd'];
  for (const key of keys) await store.set(key, `${key}${big}`);
  const values = await Promise.all(keys.map((key) => store.get(key)));
  assert.deepEqual(
    values.map((value) => value?.[0]),
    keys,
  );
});

test('batchScripts: false runs one script per call', real, async (t) => {
  const { store, commands, settle } = await redisPair(t, { batchScripts: false });
  await Promise.all(['a', 'b', 'c'].map((key) => store.set(key, key)));
  await settle();
  assert.equal(commands.filter((c) => c === 'evalsha' || c === 'eval').length, 3);
});

test('your own scripts run on the cache keys and their leases', real, async (t) => {
  const { store } = await redisPair(t, {
    scripts: {
      ttls: {
        lua: 'local out = {} for i = 1, #KEYS / 2 do out[i] = redis.call("pttl", KEYS[i]) end return out',
      },
      keyNames: { lua: 'return KEYS' },
    },
  });
  await store.set('a', 1, { ttlMs: 60_000 });
  const [ttlA, ttlB] = await store.runScript('ttls', ['a', 'b']);
  assert.ok(ttlA > 50_000 && ttlA <= 60_000);
  assert.equal(ttlB, -2);
  const names = await store.runScript('keyNames', ['a']);
  assert.equal(names.length, 2, 'the data key, then its lease key');
  assert.notEqual(names[0], names[1]);
  assert.equal(store.scriptWrites('ttls'), false);
  assert.equal(store.scriptWrites('nope'), undefined);
  await assert.rejects(store.runScript('nope', ['a']), /no script named "nope"/);
});

test('a writing script is fenced, and memory here and on peers follows it', real, async (t) => {
  const { client, prefix } = await redisPair(t);
  const network = new Network();
  const options = {
    prefix,
    scripts: {
      // Copy one key's stored record onto another: a change the cache did not make.
      copy: {
        lua: 'redis.call("set", KEYS[2], redis.call("get", KEYS[1])) return 1',
        writes: true,
      },
    },
  };
  const make = () =>
    createCache({
      l2: new RedisStore(client, options),
      eventBus: network.bus(),
      logging: { enabled: false },
    });
  const writer = make();
  const reader = make();
  t.after(() => Promise.all([writer.close(), reader.close()]));
  await Promise.all([writer.ready(), reader.ready()]);
  await writer.set('from', 'new');
  await writer.set('to', 'old');
  assert.equal(await reader.get('to'), 'old', 'the reader holds the old value in memory');
  assert.equal(await writer.get('to'), 'old');

  const store = new RedisStore(client, options);
  assert.equal(await store.acquireLock('to', 'loader', 5_000), true);
  assert.equal(await writer.runScript('copy', ['from', 'to']), 1);
  assert.equal(
    await store.publishIfOwner('to', 'loader', Buffer.from('late'), 5_000),
    'not-owner',
    'the load in flight cannot write over the script',
  );
  assert.equal(await writer.get('to'), 'new', 'memory here followed the script');
  const deadline = Date.now() + 2_000;
  while ((await reader.get('to')) !== 'new' && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(await reader.get('to'), 'new', 'and so did the peer');
});
