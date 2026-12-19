/**
 * 9.0 layers: ordering, promotion, failure handling, repair, extensions,
 * configuration errors and the description an operator or agent reads.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { LockingStore } from './helpers/lockingStore.js';

const lib = await import('../dist/index.js');
const {
  CacheConfigError,
  DIAGNOSTIC_CODES,
  MemoryStore,
  createCache,
  defineExtension,
  defineStore,
  memory,
  registerExtension,
  registerLayerType,
  registeredLayerTypes,
  storeLayer,
} = lib;
const { storeConformance } = await import('../dist/testing/index.js');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function eventually(probe, description, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await probe()) return;
    await sleep(5);
  }
  assert.fail(`timed out waiting for: ${description}`);
}

function globToRegExp(pattern) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${escaped.replace(/\*/g, '.*').replace(/\?/g, '.')}$`);
}

/**
 * A byte store whose behaviour a test controls: fail, hang or return garbage,
 * per operation. Every call goes to a shared log, to check ordering.
 */
function fakeStore(name, { log = [], patternDelete = true, capabilities = {} } = {}) {
  const data = new Map();
  const mode = { get: 'ok', set: 'ok', delete: 'ok' };
  const behave = async (operation) => {
    if (mode[operation] === 'fail') throw new Error(`${name} ${operation} failed`);
    if (mode[operation] === 'hang') await new Promise(() => {});
  };
  const definition = {
    name,
    capabilities: { consistency: 'strong', ...capabilities },
    async get(key) {
      log.push(`${name}.get`);
      await behave('get');
      if (mode.get === 'garbage')
        return new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
      return data.get(key);
    },
    async set(key, value) {
      log.push(`${name}.set`);
      await behave('set');
      data.set(key, Buffer.from(value));
    },
    async delete(key) {
      log.push(`${name}.delete`);
      await behave('delete');
      data.delete(key);
    },
    async clear() {
      data.clear();
    },
    async size() {
      return data.size;
    },
  };
  if (patternDelete) {
    definition.deletePattern = async (pattern) => {
      log.push(`${name}.deletePattern`);
      const matcher = globToRegExp(pattern);
      for (const key of [...data.keys()]) if (matcher.test(key)) data.delete(key);
    };
  }
  const readyListeners = new Set();
  definition.onReady = (listener) => {
    readyListeners.add(listener);
    return () => readyListeners.delete(listener);
  };
  /** Recover every operation and say so, as a reconnected client does. */
  const reconnect = () => {
    for (const operation of Object.keys(mode)) mode[operation] = 'ok';
    for (const listener of readyListeners) listener();
  };
  return { store: defineStore(definition), data, mode, log, readyListeners, reconnect };
}

/** A cache with no layer 0, so every read goes through the listed layers. */
function layered(layers, options = {}) {
  const events = [];
  const cache = createCache({
    layers: [memory({ enabled: false }), ...layers],
    logging: { enabled: false },
    failSafe: { enabled: false },
    events: [(event) => events.push(event)],
    ...options,
  });
  return { cache, events };
}

// ── Reads and promotion ─────────────────────────────────────────────────────

test('a read goes nearest first and copies a farther hit into the nearer layer', async () => {
  const near = fakeStore('near');
  const far = fakeStore('far');
  const { cache, events } = layered([storeLayer(near.store), storeLayer(far.store)]);
  try {
    await cache.set('user:1', { name: 'Ada' });
    assert.equal(near.data.has('user:1'), true);
    assert.equal(far.data.has('user:1'), true);

    near.data.delete('user:1');
    near.log.length = 0;
    far.log.length = 0;
    assert.deepEqual(await cache.get('user:1'), { name: 'Ada' });
    assert.equal(near.log[0], 'near.get', 'near was read first');
    assert.equal(far.log[0], 'far.get');

    await eventually(() => near.data.has('user:1'), 'promotion into near');
    const promoted = events.find((event) => event.type === 'layer:promoted');
    assert.deepEqual(
      { layer: promoted.layer, key: promoted.key, from: promoted.from },
      { layer: 'near', key: 'user:1', from: 'far' },
    );
    assert.equal(cache.layers.get('near').stats.promotions, 1);
  } finally {
    await cache.close();
  }
});

test('writes and deletes go farthest first', async () => {
  const log = [];
  const near = fakeStore('near', { log });
  const far = fakeStore('far', { log });
  const { cache } = layered([storeLayer(near.store), storeLayer(far.store)], { resweep: false });
  try {
    await cache.set('k', 1);
    assert.deepEqual(log, ['far.set', 'near.set']);
    log.length = 0;
    await cache.delete('k');
    assert.deepEqual(log, ['far.delete', 'near.delete']);
    assert.equal(near.data.size + far.data.size, 0);
  } finally {
    await cache.close();
  }
});

test("promote: 'never' leaves a layer to writes only, and 'adaptive' waits for a second read", async () => {
  const never = fakeStore('never');
  const adaptive = fakeStore('adaptive');
  const far = fakeStore('far');
  const { cache } = layered([
    storeLayer(never.store, { promote: 'never' }),
    storeLayer(adaptive.store, { promote: 'adaptive' }),
    storeLayer(far.store),
  ]);
  try {
    await cache.set('k', 'v');
    never.data.clear();
    adaptive.data.clear();

    assert.equal(await cache.get('k'), 'v');
    await sleep(30);
    assert.equal(adaptive.data.has('k'), false, 'one read is not enough');
    assert.equal(await cache.get('k'), 'v');
    await eventually(() => adaptive.data.has('k'), 'adaptive promotion on the second read');
    assert.equal(never.data.has('k'), false);
  } finally {
    await cache.close();
  }
});

test('a readOnly layer is read but never written, deleted or promoted into', async () => {
  const replica = fakeStore('replica');
  const primary = fakeStore('primary');
  const { cache } = layered([
    storeLayer(replica.store, { readOnly: true }),
    storeLayer(primary.store),
  ]);
  try {
    await cache.set('k', 'v');
    assert.equal(replica.data.has('k'), false);
    assert.equal(await cache.get('k'), 'v');
    await sleep(30);
    assert.equal(replica.data.has('k'), false);
    await cache.delete('k');
    assert.ok(!replica.log.includes('replica.delete'));
  } finally {
    await cache.close();
  }
});

test('admit keeps large values out of a layer, and removes its older copy', async () => {
  const small = fakeStore('small');
  const far = fakeStore('far');
  const { cache, events } = layered([
    storeLayer(small.store, { admit: { maxValueBytes: 256 } }),
    storeLayer(far.store),
  ]);
  try {
    await cache.set('k', 'tiny');
    assert.equal(small.data.has('k'), true);
    // Random bytes, so compression cannot shrink the value under the limit.
    const large = randomBytes(4_096).toString('base64');
    await cache.set('k', large);
    await eventually(() => !small.data.has('k'), 'older copy removed');
    assert.equal(far.data.has('k'), true);
    assert.equal(await cache.get('k'), large);
    assert.ok(events.some((e) => e.type === 'layer:dropped' && e.reason === 'not-admitted'));
  } finally {
    await cache.close();
  }
});

test('a background layer is written after the call returns, and drained on close', async () => {
  const slow = fakeStore('slow');
  const { cache } = layered([
    storeLayer(slow.store, { write: 'background' }),
    storeLayer(fakeStore('far').store),
  ]);
  await cache.set('k', 'v');
  await cache.close();
  assert.equal(slow.data.has('k'), true, 'the queued write finished before close resolved');
});

// ── Failures ────────────────────────────────────────────────────────────────

test('a failing layer is skipped, reported, and the read is served by the next layer', async () => {
  const near = fakeStore('near');
  const far = fakeStore('far');
  const { cache, events } = layered([storeLayer(near.store), storeLayer(far.store)]);
  try {
    await cache.set('k', 'v');
    near.mode.get = 'fail';
    assert.equal(await cache.get('k'), 'v');
    const error = events.find((event) => event.type === 'layer:error');
    assert.equal(error.layer, 'near');
    assert.equal(error.operation, 'get');
    assert.equal(error.reason, 'failed');
  } finally {
    await cache.close();
  }
});

test('a hanging layer is cut off at its deadline', async () => {
  const near = fakeStore('near');
  const far = fakeStore('far');
  const { cache, events } = layered([
    storeLayer(near.store, { limits: { deadline: 25 } }),
    storeLayer(far.store),
  ]);
  try {
    await cache.set('k', 'v');
    near.mode.get = 'hang';
    const started = Date.now();
    assert.equal(await cache.get('k'), 'v');
    assert.ok(Date.now() - started < 500, 'served well before any default timeout');
    assert.ok(events.some((e) => e.type === 'layer:error' && e.reason === 'timeout'));
  } finally {
    await cache.close();
  }
});

test('the breaker skips a layer after repeated failures and reports its state', async () => {
  const near = fakeStore('near');
  const far = fakeStore('far');
  const { cache, events } = layered([
    storeLayer(near.store, { breaker: { failureThreshold: 3, cooldown: 60_000 } }),
    storeLayer(far.store),
  ]);
  try {
    await cache.set('k', 'v');
    // A full outage: a succeeding promotion write would close the breaker again.
    near.mode.get = 'fail';
    near.mode.set = 'fail';
    for (let i = 0; i < 5; i++) assert.equal(await cache.get('k'), 'v');
    const getsBefore = near.log.filter((entry) => entry === 'near.get').length;
    for (let i = 0; i < 5; i++) assert.equal(await cache.get('k'), 'v');
    const getsAfter = near.log.filter((entry) => entry === 'near.get').length;
    assert.equal(getsAfter, getsBefore, 'an open breaker sends no traffic');
    assert.ok(
      events.some((e) => e.type === 'layer:state' && e.layer === 'near' && e.state === 'degraded'),
    );
    assert.equal(cache.layers.health().ok, false);
    assert.deepEqual(cache.layers.health().layers.find((l) => l.name === 'near').state, 'degraded');
  } finally {
    await cache.close();
  }
});

test('a layer whose client reports it reconnected is probed at once, not after the cooldown', async () => {
  const near = fakeStore('near');
  const far = fakeStore('far');
  const { cache } = layered([
    storeLayer(near.store, { breaker: { failureThreshold: 3, cooldown: 60_000 } }),
    storeLayer(far.store),
  ]);
  try {
    await cache.set('k', 'v');
    near.mode.get = 'fail';
    near.mode.set = 'fail';
    for (let i = 0; i < 5; i++) await cache.get('k');
    const gets = () => near.log.filter((entry) => entry === 'near.get').length;
    // Another key: 'k' itself waits for its failed writes to be repaired.
    const before = gets();
    await cache.get('other');
    assert.equal(gets(), before, 'the breaker is open');
    near.reconnect();
    await cache.get('other');
    assert.equal(gets(), before + 1, 'probed as soon as the client was back');
  } finally {
    await cache.close();
  }
  assert.equal(near.readyListeners.size, 0, 'close stops listening');
});

test('when every layer fails, getOrSet still answers from the loader', async () => {
  const a = fakeStore('a');
  const b = fakeStore('b');
  const { cache } = layered([storeLayer(a.store), storeLayer(b.store)]);
  try {
    for (const fake of [a, b]) {
      fake.mode.get = 'fail';
      fake.mode.set = 'fail';
    }
    let loads = 0;
    const value = await cache.getOrSet('k', async () => {
      loads += 1;
      return 'from origin';
    });
    assert.equal(value, 'from origin');
    assert.equal(loads, 1);
  } finally {
    await cache.close();
  }
});

test('an adapter returning bytes it never stored counts as a miss and is diagnosed', async () => {
  const broken = fakeStore('broken');
  const far = fakeStore('far');
  const { cache } = layered([storeLayer(broken.store), storeLayer(far.store)]);
  try {
    await cache.set('k', 'v');
    broken.mode.get = 'garbage';
    assert.equal(await cache.get('k'), 'v');
    const contract = cache.layers.diagnostics().find((d) => d.code === 'LAYER_CONTRACT');
    assert.equal(contract?.layer, 'broken');
  } finally {
    await cache.close();
  }
});

test('a layer whose write failed is not read for that key until repaired', async () => {
  const near = fakeStore('near');
  const far = fakeStore('far');
  const { cache } = layered([storeLayer(near.store), storeLayer(far.store)], { resweep: false });
  try {
    await cache.set('k', 'v1');
    near.mode.set = 'fail';
    await cache.set('k', 'v2');
    near.mode.set = 'ok';
    // near still holds v1; reading it would go back in time.
    assert.equal(await cache.get('k'), 'v2');
  } finally {
    await cache.close();
  }
});

test('a layer that cannot delete by pattern stops serving the keys a pattern delete covered', async () => {
  const near = fakeStore('near', { patternDelete: false });
  const far = fakeStore('far');
  const { cache } = layered([storeLayer(near.store), storeLayer(far.store)]);
  try {
    await cache.set('user:1', 'stale');
    await cache.set('order:1', 'kept');
    await cache.deleteByPattern('user:*');
    assert.equal(near.data.has('user:1'), true, 'the layer could not forget it');
    assert.equal(await cache.get('user:1'), undefined, 'but it is not served');
    assert.equal(await cache.get('order:1'), 'kept');
  } finally {
    await cache.close();
  }
});

// ── In-process tiers and eviction policies ─────────────────────────────────

test('extra memory() tiers each get their own size and eviction policy', async () => {
  const far = fakeStore('far');
  const cache = createCache({
    layers: [
      memory({ maxEntries: 2, policy: 'sieve', admission: { enabled: false } }),
      memory({ name: 'warm', maxEntries: 1_000, policy: 'lfu' }),
      storeLayer(far.store),
    ],
    logging: { enabled: false },
  });
  try {
    const description = cache.layers.describe();
    assert.deepEqual(
      description.layers.map(({ name, kind, scope, policy }) => ({ name, kind, scope, policy })),
      [
        { name: 'memory', kind: 'memory', scope: 'process', policy: 'sieve' },
        { name: 'warm', kind: 'memory', scope: 'process', policy: 'lfu' },
        { name: 'far', kind: 'far', scope: 'region', policy: undefined },
      ],
    );
    for (let i = 0; i < 20; i++) await cache.set(`k${i}`, i);
    far.log.length = 0;
    // Layer 0 holds two keys; the warm tier answers the rest without the network.
    for (let i = 0; i < 20; i++) assert.equal(await cache.get(`k${i}`), i);
    assert.equal(far.log.filter((entry) => entry === 'far.get').length, 0);
    assert.ok(cache.layers.get('warm').stats.hits >= 18);
  } finally {
    await cache.close();
  }
});

test('memory tiers get default names and ignore settings that do not apply', () => {
  const cache = createCache({
    layers: [memory({ promote: 'never' }), memory(), memory({ valueMode: 'reference' })],
    logging: { enabled: false },
  });
  try {
    assert.deepEqual(
      cache.layers.describe().layers.map((layer) => layer.name),
      ['memory', 'memory-1', 'memory-2'],
    );
    const ignored = cache.layers.diagnostics().filter((d) => d.code === 'LAYER_OPTION_IGNORED');
    assert.deepEqual(ignored.map((d) => d.path).sort(), [
      'layers[0].promote',
      'layers[2].valueMode',
    ]);
  } finally {
    void cache.close();
  }
});

test('a memory() after a shared layer is a configuration error', () => {
  assert.throws(
    () => createCache({ layers: [memory(), storeLayer(fakeStore('far').store), memory()] }),
    (error) =>
      error instanceof CacheConfigError &&
      error.issues.some(
        (issue) => issue.code === 'LAYER_MEMORY_POSITION' && issue.path === 'layers[2]',
      ),
  );
});

// ── Coordinator ─────────────────────────────────────────────────────────────

test('the nearest layer with leases coordinates, so two caches load a key once', async () => {
  const shared = new LockingStore();
  const far = fakeStore('far');
  const make = () =>
    createCache({
      layers: [memory(), storeLayer(shared, { name: 'shared' }), storeLayer(far.store)],
      logging: { enabled: false },
    });
  const [a, b] = [make(), make()];
  try {
    assert.equal(a.layers.describe().coordinator, 'shared');
    assert.equal(a.layers.get('shared').coordinator, true);
    let loads = 0;
    const loader = async () => {
      loads += 1;
      await sleep(40);
      return 'loaded';
    };
    const values = await Promise.all([a.getOrSet('k', loader), b.getOrSet('k', loader)]);
    assert.deepEqual(values, ['loaded', 'loaded']);
    assert.equal(loads, 1);
    assert.equal(far.data.has('k'), true, 'the value reached the farther layer too');
  } finally {
    await a.close();
    await b.close();
  }
});

test('a lease miss reads farther layers before calling the origin', async () => {
  const shared = new LockingStore();
  const far = fakeStore('far');
  const cache = createCache({
    layers: [memory(), storeLayer(shared, { name: 'shared' }), storeLayer(far.store)],
    logging: { enabled: false },
  });
  try {
    await cache.set('k', 'from far');
    await shared.delete('k');
    await cache.delete('k').catch(() => {});
    // Re-seed only the far layer.
    const seeded = createCache({
      layers: [memory({ enabled: false }), storeLayer(far.store)],
      logging: { enabled: false },
    });
    await seeded.set('k', 'from far');
    await seeded.close();
    let loads = 0;
    const value = await cache.getOrSet('k', async () => {
      loads += 1;
      return 'from origin';
    });
    assert.equal(value, 'from far');
    assert.equal(loads, 0);
    await eventually(async () => (await shared.get('k')) !== undefined, 'coordinator filled');
  } finally {
    await cache.close();
  }
});

test('marking a layer without leases as coordinator is a configuration error', () => {
  assert.throws(
    () =>
      createCache({ layers: [memory(), storeLayer(fakeStore('kv').store, { coordinator: true })] }),
    (error) => error.issues?.some((issue) => issue.code === 'LAYER_COORDINATOR_UNSUPPORTED'),
  );
});

// ── Extensions ──────────────────────────────────────────────────────────────

test('unknown, badly named and non-JSON extensions become diagnostics, never errors', () => {
  const cache = createCache({
    layers: [
      memory(),
      storeLayer(fakeStore('far').store, {
        extensions: {
          'lazy.label': 'Primary cache',
          'acme.region': 'eu-west-1',
          'x-ticket': 'OPS-12',
          notNamespaced: true,
          'acme.callback': () => {},
        },
      }),
    ],
    logging: { enabled: false },
  });
  try {
    const codes = cache.layers.diagnostics().map((d) => d.code);
    assert.ok(codes.includes('EXTENSION_UNKNOWN'));
    assert.ok(codes.includes('EXTENSION_KEY_INVALID'));
    assert.ok(codes.includes('EXTENSION_NOT_JSON'));
    const extensions = cache.layers.get('far').extensions;
    assert.equal(extensions['lazy.label'], 'Primary cache');
    assert.equal(extensions['acme.region'], 'eu-west-1');
    assert.equal(extensions['x-ticket'], 'OPS-12');
    assert.equal('notNamespaced' in extensions, false);
    assert.equal('acme.callback' in extensions, false);
  } finally {
    void cache.close();
  }
});

test('an extension validates, checks capabilities and kinds, and mounts option defaults and a store wrapper', async () => {
  let wrappedGets = 0;
  const tracing = defineExtension({
    key: 'test.tracing',
    validate: (value) => (typeof value === 'boolean' ? undefined : 'must be true or false'),
    mount: (enabled) =>
      enabled
        ? {
            options: { promote: 'never', ttl: 5_000 },
            wrapStore: (store) => ({
              ...store,
              getEncoded: async (key) => {
                wrappedGets += 1;
                return store.getEncoded(key);
              },
              setEncoded: (...args) => store.setEncoded(...args),
              delete: (...args) => store.delete(...args),
              encodedFormat: store.encodedFormat,
            }),
            describe: { tracing: 'on' },
          }
        : undefined,
  });
  const leases = defineExtension({ key: 'test.needs-leases', requires: { leases: true } });
  const redisOnly = defineExtension({ key: 'test.redis-only', kinds: ['redis'] });
  const far = fakeStore('far');
  const cache = createCache({
    layers: [
      memory({ enabled: false }),
      storeLayer(far.store, {
        ttl: 9_000,
        extensions: { 'test.tracing': true, 'test.needs-leases': 1, 'test.redis-only': 1 },
      }),
      storeLayer(fakeStore('bad').store, { extensions: { 'test.tracing': 'yes' } }),
    ],
    extensions: [tracing, leases, redisOnly],
    logging: { enabled: false },
  });
  try {
    const layer = cache.layers.get('far');
    assert.equal(layer.promote, 'never', 'default from the extension');
    assert.equal(layer.ttlMs, 9_000, 'explicit option wins over the extension');
    assert.deepEqual(layer.extensions['test.tracing'], { tracing: 'on' });
    await cache.set('k', 'v');
    assert.equal(await cache.get('k'), 'v');
    assert.ok(wrappedGets >= 1, 'reads went through the wrapper');
    const diagnostics = cache.layers.diagnostics();
    const byCode = (code) => diagnostics.filter((d) => d.code === code).map((d) => d.layer);
    assert.deepEqual(byCode('EXTENSION_INVALID'), ['bad']);
    assert.ok(byCode('EXTENSION_UNSUPPORTED').includes('far'));
  } finally {
    await cache.close();
  }
});

test('a throwing extension mount is reported and the layer runs without it', async () => {
  const exploding = defineExtension({
    key: 'test.exploding',
    mount: () => {
      throw new Error('boom');
    },
  });
  const cache = createCache({
    layers: [memory(), storeLayer(fakeStore('far').store, { extensions: { 'test.exploding': 1 } })],
    extensions: [exploding],
    logging: { enabled: false },
  });
  try {
    await cache.set('k', 'v');
    assert.equal(await cache.get('k'), 'v');
    assert.ok(cache.layers.diagnostics().some((d) => d.code === 'EXTENSION_MOUNT_FAILED'));
  } finally {
    await cache.close();
  }
});

test('strict: true turns error diagnostics into a CacheConfigError', () => {
  const picky = defineExtension({ key: 'test.picky', validate: () => 'never valid' });
  assert.throws(
    () =>
      createCache({
        layers: [memory(), storeLayer(fakeStore('far').store, { extensions: { 'test.picky': 1 } })],
        extensions: [picky],
        strict: true,
        logging: { enabled: false },
      }),
    (error) =>
      error instanceof CacheConfigError && error.issues.some((i) => i.code === 'EXTENSION_INVALID'),
  );
});

test('extension keys are checked when defined, and a key registers once', () => {
  assert.throws(() => defineExtension({ key: 'plain' }), TypeError);
  const definition = defineExtension({ key: `test.once-${process.pid}` });
  registerExtension(definition);
  registerExtension(definition);
  assert.throws(() =>
    registerExtension(defineExtension({ key: definition.key, description: 'other' })),
  );
});

// ── Configuration errors ───────────────────────────────────────────────────

test('every configuration problem is reported at once, with a path and a code', () => {
  try {
    createCache({
      layers: [
        memory(),
        storeLayer(fakeStore('a').store, { name: 'same', promote: 'sometimes' }),
        storeLayer(fakeStore('b').store, { name: 'same' }),
        storeLayer(fakeStore('c').store, { name: 'has space' }),
        { use: 'no-such-type' },
        42,
      ],
    });
    assert.fail('expected a CacheConfigError');
  } catch (error) {
    assert.ok(error instanceof CacheConfigError);
    assert.equal(error.code, 'CACHE_CONFIG');
    const codes = error.issues.map((issue) => `${issue.code}@${issue.path}`);
    for (const expected of [
      'OPTION_INVALID@layers[1].promote',
      'LAYER_NAME_DUPLICATE@layers[2].name',
      'LAYER_NAME_INVALID@layers[3].name',
      'LAYER_TYPE_UNKNOWN@layers[4].use',
      'LAYER_INVALID@layers[5]',
    ]) {
      assert.ok(codes.includes(expected), `${expected} in ${codes.join(', ')}`);
    }
    assert.match(error.message, /LAYER_NAME_DUPLICATE/);
  }
});

test('layers cannot be empty or combined with l1/l2', () => {
  assert.throws(
    () => createCache({ layers: [] }),
    (e) => e.issues[0].code === 'LAYERS_EMPTY',
  );
  assert.throws(
    () => createCache({ layers: [memory()], l2: new MemoryStore() }),
    (e) => e.issues.some((issue) => issue.code === 'LAYERS_WITH_L1_L2'),
  );
});

test('a store that throws while being created is a configuration error', () => {
  assert.throws(
    () =>
      createCache({
        layers: [
          memory(),
          {
            ...storeLayer(fakeStore('x').store),
            create: () => {
              throw new Error('no connection string');
            },
          },
        ],
      }),
    (e) =>
      e.issues?.some(
        (issue) => issue.code === 'LAYER_CREATE_FAILED' && /connection/.test(issue.message),
      ),
  );
});

// ── Registry and description ───────────────────────────────────────────────

test('a registered layer type is usable by name from plain configuration', async () => {
  const name = `fake-${process.pid}`;
  const backing = fakeStore('registered');
  registerLayerType(name, (options) => storeLayer(backing.store, options));
  assert.ok(registeredLayerTypes().includes(name));
  assert.throws(() => registerLayerType(name, () => memory()), /already registered/);

  const config = JSON.parse(
    `{"layers":[{"use":"memory","maxEntries":100},{"use":"${name}","name":"remote","promote":"adaptive"}]}`,
  );
  const cache = createCache({ ...config, logging: { enabled: false } });
  try {
    await cache.set('k', 'v');
    assert.equal(backing.data.has('k'), true);
    assert.equal(cache.layers.get('remote').promote, 'adaptive');
  } finally {
    await cache.close();
  }
});

test('describe() is plain JSON with every field an operator or agent needs', async () => {
  const cache = createCache({
    layers: [
      memory({ extensions: { 'lazy.owner': 'platform' } }),
      storeLayer(fakeStore('far').store),
    ],
    logging: { enabled: false },
  });
  try {
    const description = cache.layers.describe();
    assert.deepEqual(JSON.parse(JSON.stringify(description)), description);
    const [zero, far] = description.layers;
    assert.equal(zero.extensions['lazy.owner'], 'platform');
    for (const key of [
      'index',
      'name',
      'kind',
      'scope',
      'state',
      'coordinator',
      'readOnly',
      'promote',
      'write',
      'capabilities',
      'extensions',
      'stats',
    ]) {
      assert.ok(key in far, `${key} is described`);
    }
    assert.equal(description.coordinator, null);
    assert.ok(description.diagnostics.some((d) => d.code === 'LAYER_NO_COORDINATOR'));
    for (const diagnostic of description.diagnostics) {
      assert.ok(diagnostic.code in DIAGNOSTIC_CODES, `${diagnostic.code} is catalogued`);
    }
  } finally {
    await cache.close();
  }
});

test('diagnostics also go to the cache logger at their severity', () => {
  const lines = [];
  const capture = (level) => (fields, message) => lines.push({ level, message, fields });
  const cache = createCache({
    layers: [memory({ promote: 'never' }), storeLayer(fakeStore('far').store)],
    logger: { info: capture('info'), warn: capture('warn'), error: capture('error') },
  });
  try {
    const ignored = lines.find((line) => line.fields.code === 'LAYER_OPTION_IGNORED');
    assert.equal(ignored?.level, 'warn');
    assert.equal(ignored.fields.path, 'layers[0].promote');
    assert.ok(
      lines.some((line) => line.level === 'info' && line.fields.code === 'LAYER_NO_COORDINATOR'),
    );
  } finally {
    void cache.close();
  }
});

// ── defineStore conformance ────────────────────────────────────────────────

for (const check of storeConformance(() => fakeStore('conformance').store, {
  label: 'defineStore',
})) {
  test(check.name, check.run);
}

test('default layer names never collide; only a duplicate name you wrote is an error', async () => {
  const cache = createCache({
    layers: [
      memory(),
      memory(),
      storeLayer(new MemoryStore()),
      storeLayer(fakeStore('far').store),
      storeLayer(fakeStore('far').store),
    ],
    logging: { enabled: false },
  });
  try {
    assert.deepEqual(
      cache.layers.describe().layers.map((layer) => layer.name),
      ['memory', 'memory-1', 'memory-2', 'far', 'far-2'],
    );
  } finally {
    await cache.close();
  }
  assert.throws(
    () => createCache({ layers: [memory(), storeLayer(fakeStore('a').store, { name: 'memory' })] }),
    (error) => error.issues.some((issue) => issue.code === 'LAYER_NAME_DUPLICATE'),
  );
});

// A pending setInterval keeps a Durable Object awake and billed. The layered store's repair timer
// must exist only while a layer has a failed change to retry.
test('an idle layered cache holds no repair timer; a failed delete arms one', async (t) => {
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
  const near = fakeStore('near');
  const far = fakeStore('far');
  const { cache } = layered([storeLayer(near.store), storeLayer(far.store)]);
  try {
    await cache.set('user:1', 'a');
    await cache.get('user:1');
    await cache.delete('user:1');
    assert.equal(active.size, 0, 'no timer while every change landed');
    await cache.set('user:2', 'b');
    far.mode.delete = 'fail';
    await cache.delete('user:2');
    assert.equal(active.size, 1, 'armed while the failed delete waits');
  } finally {
    await cache.close();
  }
  assert.equal(active.size, 0, 'close clears it');
});
