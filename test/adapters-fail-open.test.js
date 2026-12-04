/**
 * Custom adapters (telemetry, loggers, event buses) can fail in every way a
 * real one does. None of it may change what a cache operation returns.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

const { createCache, defineEventBus, defineLogger, defineTelemetry, MemoryStore } = await import(
  '../dist/index.js'
);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Any unhandled rejection during these tests is a failure. */
const unhandled = [];
const onUnhandled = (reason) => unhandled.push(reason);
before(() => process.on('unhandledRejection', onUnhandled));
after(() => {
  process.off('unhandledRejection', onUnhandled);
  assert.deepEqual(unhandled, [], 'no unhandled rejections');
});

async function exercise(cache) {
  await cache.set('a', 1);
  assert.equal(await cache.get('a'), 1);
  assert.equal(await cache.getOrSet('b', async () => 2), 2);
  assert.equal(await cache.has('a'), true);
  await cache.delete('a');
  assert.equal(await cache.get('a'), undefined);
}

// ── Telemetry ───────────────────────────────────────────────────────────────

test('a telemetry adapter that throws, rejects or hangs never changes a result', async () => {
  const adapters = [
    defineTelemetry({
      name: 'throws',
      onEvent: () => {
        throw new Error('sync');
      },
    }),
    defineTelemetry({
      name: 'rejects',
      onEvent: async () => {
        throw new Error('async');
      },
    }),
    defineTelemetry({ name: 'hangs', onEvent: () => new Promise(() => {}) }),
  ];
  const cache = createCache({ telemetry: adapters, logging: { enabled: false } });
  try {
    await exercise(cache);
  } finally {
    await cache.close();
  }
  await sleep(5);
});

test('telemetry receives only the event types it asked for', async () => {
  const seen = [];
  const cache = createCache({
    telemetry: [
      defineTelemetry({ name: 'sets', events: ['set'], onEvent: (event) => seen.push(event.type) }),
    ],
  });
  try {
    await exercise(cache);
    assert.ok(seen.length >= 1);
    assert.deepEqual([...new Set(seen)], ['set']);
  } finally {
    await cache.close();
  }
});

test('a telemetry adapter that keeps failing is suspended', async () => {
  let calls = 0;
  const cache = createCache({
    telemetry: [
      defineTelemetry({
        name: 'broken',
        onEvent: () => {
          calls += 1;
          throw new Error('down');
        },
      }),
    ],
    logging: { enabled: false },
  });
  try {
    for (let i = 0; i < 200; i++) await cache.set(`k${i}`, i);
    assert.ok(calls >= 50, 'it was tried');
    assert.ok(calls < 200, `it was suspended after repeated failures (${calls} calls)`);
  } finally {
    await cache.close();
  }
});

test('telemetry is flushed then closed on cache close, and a hung flush is bounded', async () => {
  const order = [];
  const cache = createCache({
    telemetry: [
      defineTelemetry({
        name: 'ordered',
        onEvent: () => {},
        flush: () => order.push('flush'),
        close: () => order.push('close'),
      }),
      defineTelemetry({ name: 'hung', onEvent: () => {}, flush: () => new Promise(() => {}) }),
    ],
    logging: { enabled: false },
  });
  const started = Date.now();
  await cache.close();
  assert.deepEqual(order, ['flush', 'close']);
  assert.ok(Date.now() - started < 2_500, 'close did not wait for the hung flush');
});

test('defineTelemetry rejects a malformed adapter at the call site', () => {
  assert.throws(() => defineTelemetry({ onEvent() {} }), /name/);
  assert.throws(() => defineTelemetry({ name: 'x' }), /onEvent/);
  assert.throws(() => defineTelemetry({ name: 'x', onEvent() {}, events: 'set' }), /events/);
});

// ── Loggers ─────────────────────────────────────────────────────────────────

test('a logger that throws or rejects never changes a result', async () => {
  const throwing = {
    warn: () => {
      throw new Error('sync');
    },
    error: () => {
      throw new Error('sync');
    },
    debug: () => {
      throw new Error('sync');
    },
  };
  const rejecting = {
    warn: async () => {
      throw new Error('async');
    },
    debug: async () => {
      throw new Error('async');
    },
  };
  const cache = createCache({
    logger: [throwing, rejecting],
    l2: failingStore(),
    logging: { enabled: false },
  });
  try {
    // A failing L2 makes the cache log warnings and errors.
    await cache.set('a', 1).catch(() => {});
    assert.equal(await cache.getOrSet('b', async () => 2), 2);
  } finally {
    await cache.close().catch(() => {});
  }
  await sleep(5);
});

test('several loggers each get every line, filtered by their own minLevel, with context', () => {
  const all = [];
  const warnings = [];
  // Drive lines through a layered cache, which logs its diagnostics.
  const layered = createCache({
    layers: [{ use: 'memory', promote: 'never' }],
    logger: [
      {
        info: (fields, message) => all.push({ message, fields }),
        warn: (fields, message) => all.push({ message, fields }),
      },
      defineLogger({
        name: 'audit',
        minLevel: 'warn',
        context: { service: 'api', layer: 'overridden' },
        info: () => warnings.push('info leaked'),
        warn: (fields, message) => warnings.push({ message, fields }),
      }),
    ],
  });
  void layered.close();
  assert.ok(all.some((line) => line.fields.code === 'LAYER_OPTION_IGNORED'));
  assert.ok(!warnings.includes('info leaked'), 'minLevel filtered info');
  const warning = warnings.find((line) => line.fields?.code === 'LAYER_OPTION_IGNORED');
  assert.equal(warning.fields.service, 'api', 'context is added');
  assert.equal(warning.fields.layer, 'memory', "the line's own fields win over context");
});

test('a logger keeps its this, and is flushed on close within a deadline', async () => {
  const flushed = [];
  class PinoLike {
    lines = [];
    warn(_fields, message) {
      this.lines.push(message);
    }
    flush() {
      flushed.push('ok');
    }
  }
  const logger = new PinoLike();
  const hung = { warn() {}, flush: () => new Promise(() => {}) };
  const cache = createCache({
    layers: [{ use: 'memory', promote: 'never' }],
    logger: [logger, hung],
  });
  assert.ok(logger.lines.length >= 1, 'methods were called on the instance');
  const started = Date.now();
  await cache.close();
  assert.deepEqual(flushed, ['ok']);
  assert.ok(Date.now() - started < 2_500);
});

test('defineLogger rejects a malformed logger and returns a good one unchanged', () => {
  assert.throws(() => defineLogger({}), /at least one/);
  assert.throws(() => defineLogger({ warn: 'console' }), /warn must be a function/);
  assert.throws(() => defineLogger({ warn() {}, minLevel: 'loud' }), /minLevel/);
  assert.throws(() => defineLogger({ warn() {}, context: 'x' }), /context/);
  const logger = { warn() {} };
  assert.equal(defineLogger(logger), logger);
});

// ── Event buses ─────────────────────────────────────────────────────────────

function failingStore() {
  const store = new MemoryStore();
  store.get = async () => {
    throw new Error('l2 down');
  };
  store.set = async () => {
    throw new Error('l2 down');
  };
  store.getEncoded = store.get;
  store.setEncoded = store.set;
  return store;
}

test('a bus whose subscribe and onStatus throw synchronously does not break the cache', async () => {
  const bus = {
    publish: async () => {},
    subscribe: () => {
      throw new Error('subscribe broke');
    },
    onStatus: () => {
      throw new Error('onStatus broke');
    },
    disconnect: async () => {},
  };
  const cache = createCache({ eventBus: bus, logging: { enabled: false } });
  try {
    await assert.rejects(cache.ready(), /subscribe broke/);
    // Invalidations cannot arrive, so memory is not trusted: reads load fresh.
    await cache.set('a', 1);
    assert.equal(await cache.getOrSet('b', async () => 2), 2);
    await cache.delete('a');
  } finally {
    await cache.close();
  }
});

test('a bus whose publish throws synchronously or rejects still lets writes succeed', async () => {
  for (const publish of [
    () => {
      throw new Error('sync');
    },
    async () => {
      throw new Error('async');
    },
  ]) {
    const events = [];
    const cache = createCache({
      eventBus: { publish, subscribe: async () => {} },
      logging: { enabled: false },
      events: [(event) => events.push(event.type)],
    });
    try {
      await cache.set('k', 'v');
      await cache.delete('k');
      assert.ok(events.includes('event-bus:publish-error'));
    } finally {
      await cache.close();
    }
  }
});

test('an onStatus that returns something other than a function does not break close', async () => {
  const cache = createCache({
    eventBus: { publish: async () => {}, subscribe: async () => {}, onStatus: () => 42 },
    logging: { enabled: false },
  });
  await cache.ready();
  await exercise(cache);
  await cache.close();
});

test('defineEventBus checks the shape at the call site', () => {
  assert.throws(() => defineEventBus({ subscribe: async () => {} }), /publish/);
  assert.throws(
    () => defineEventBus({ publish: async () => {}, subscribe: async () => {}, onStatus: 1 }),
    /onStatus/,
  );
  const bus = { publish: async () => {}, subscribe: async () => {} };
  assert.equal(defineEventBus(bus), bus);
});

// ── Core behaviour changed in 9.0 ──────────────────────────────────────────

test('has() answers from memory without a round trip when it can', async () => {
  let l2Reads = 0;
  const l2 = new MemoryStore();
  const get = l2.getEncoded.bind(l2);
  l2.getEncoded = async (...args) => {
    l2Reads += 1;
    return get(...args);
  };
  const cache = createCache({ l2, logging: { enabled: false } });
  try {
    await cache.set('k', 'v');
    l2Reads = 0;
    assert.equal(await cache.has('k'), true);
    assert.equal(l2Reads, 0);
    await cache.delete('k');
    assert.equal(await cache.has('k'), false);
  } finally {
    await cache.close();
  }
});

test('Symbol.asyncDispose closes the cache', async () => {
  const cache = createCache({ logging: { enabled: false } });
  await cache[Symbol.asyncDispose]();
  await assert.rejects(cache.set('k', 'v'));
});

class LockingStore extends MemoryStore {
  locks = new Map();
  async acquireLock(key, token, ttlMs) {
    const lock = this.locks.get(key);
    if (lock && lock.expiresAt > Date.now()) return false;
    this.locks.set(key, { token, expiresAt: Date.now() + ttlMs });
    return true;
  }
  async releaseLock(key, token) {
    if (this.locks.get(key)?.token === token) this.locks.delete(key);
  }
  async renewLock(key, token, ttlMs) {
    if (this.locks.get(key)?.token !== token) return false;
    this.locks.set(key, { token, expiresAt: Date.now() + ttlMs });
    return true;
  }
}

test('a load whose key is deleted mid-flight returns its value instead of throwing', async () => {
  const l2 = new LockingStore();
  const writer = createCache({ l2, logging: { enabled: false } });
  const reader = createCache({ l2, logging: { enabled: false } });
  try {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const loading = reader.getOrSet('seat:1', async () => {
      await gate;
      return 'loaded';
    });
    await sleep(10);
    await writer.delete('seat:1');
    release();
    assert.equal(await loading, 'loaded');
  } finally {
    await writer.close();
    await reader.close();
  }
});

test('many concurrent loads racing deletes and writes all resolve with a value', async () => {
  const l2 = new LockingStore();
  const caches = Array.from({ length: 4 }, () => createCache({ l2, logging: { enabled: false } }));
  try {
    const work = [];
    for (let i = 0; i < 400; i++) {
      const cache = caches[i % caches.length];
      const key = `k${i % 7}`;
      if (i % 10 === 0) work.push(cache.delete(key).then(() => 'deleted'));
      else if (i % 13 === 0) work.push(cache.set(key, `set${i}`).then(() => 'set'));
      else
        work.push(
          cache.getOrSet(key, async () => {
            await sleep(i % 5);
            return `loaded${i}`;
          }),
        );
    }
    const results = await Promise.allSettled(work);
    const rejected = results.filter((result) => result.status === 'rejected');
    assert.deepEqual(
      rejected.map((r) => String(r.reason)),
      [],
    );
    for (const result of results) assert.notEqual(result.value, undefined);
  } finally {
    await Promise.all(caches.map((cache) => cache.close()));
  }
});
