import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';

const { HybridCache, MemoryBudget, MemoryStore } = await import('../dist/index.js');

const signal = (availableBytes, psiSomeAvg10 = 0) => ({
  effectiveBytes: 100_000,
  availableBytes,
  psiSomeAvg10,
  available: { effectiveBytes: true, availableBytes: true, psiSomeAvg10: true },
});

test('synthetic critical pressure evicts L1 entries and blocks new admissions', async () => {
  const budget = new MemoryBudget({ maxMemory: 40_000, sampleIntervalMs: 0 });
  const store = new MemoryStore({
    memoryBudget: budget,
    levels: { L1: { maxEntries: 100, admission: { enabled: false } } },
  });

  for (let index = 0; index < 8; index += 1) {
    await store.setEncoded(`entry:${index}`, Buffer.alloc(4_000, index));
  }

  const before = store.stats();
  const held = budget.accountedBytes;
  assert.ok(held > 28_000);

  const pressured = budget.sample(signal(4_000));
  assert.equal(pressured.pressureState, 'critical');
  // Critical memory keeps 70% of what was held, not 70% of the cap.
  assert.equal(pressured.target, Math.floor(held * 0.7));
  assert.ok(pressured.accountedBytes <= pressured.target);
  assert.ok(store.stats().entries < before.entries);
  assert.equal(budget.permitsPromotion(1), false);

  await store.setEncoded('rejected-under-pressure', Buffer.alloc(512));
  assert.equal(await store.has('rejected-under-pressure'), false);
  assert.ok(store.stats().rejected > 0);
  store.close();
});

test('synthetic sustained pressure and recovery use hysteresis instead of flapping', async () => {
  let now = 0;
  const budget = new MemoryBudget({
    maxMemory: 100_000,
    sampleIntervalMs: 0,
    pressureWindowMs: 100,
    recoveryWindowMs: 100,
    now: () => now,
  });
  const evictions = [];
  budget.register(() => {
    evictions.push(now);
    budget.release(1_000);
    return true;
  });
  assert.equal(budget.tryReserve(100_000), true);

  budget.sample(signal(10_000, 10));
  assert.equal(budget.snapshot().pressureState, 'normal');
  assert.equal(budget.snapshot().target, 100_000);

  now = 100;
  const pressured = budget.sample(signal(10_000, 10));
  assert.equal(pressured.pressureState, 'pressure');
  assert.equal(pressured.target, 90_000);
  assert.equal(evictions.length, 10);

  now = 150;
  budget.sample(signal(90_000));
  assert.equal(budget.snapshot().target, 90_000);

  now = 250;
  const recovering = budget.sample(signal(90_000));
  assert.equal(recovering.pressureState, 'normal');
  assert.equal(recovering.target, 95_000);
});

test('synthetic pressure can evict fail-safe snapshots from the shared byte budget', async () => {
  const budget = new MemoryBudget({ maxMemory: 100_000, minMemory: 1_000, sampleIntervalMs: 0 });
  const cache = new HybridCache({
    memoryBudget: budget,
    logging: { enabled: false },
    failSafe: { enabled: true, staleTtlMs: 60_000 },
    levels: { L1: { admission: { enabled: false }, ttlMs: 5 } },
  });

  // Eight 10 KB values: as snapshots alone they exceed the critical target.
  for (let index = 0; index < 8; index += 1) {
    await cache.set(`entry:${index}`, randomBytes(10_000));
  }
  // Snapshots are taken as entries leave L1, so let them expire and read them.
  await new Promise((resolve) => setTimeout(resolve, 15));
  for (let index = 0; index < 8; index += 1) {
    assert.equal(await cache.get(`entry:${index}`), undefined);
  }

  const staleBefore = budget.snapshot().categories.stale;
  assert.ok(staleBefore > 0);
  const pressured = budget.sample(signal(4_000));
  assert.equal(pressured.pressureState, 'critical');
  assert.ok(pressured.accountedBytes <= pressured.target);
  assert.ok((pressured.categories.stale ?? 0) < staleBefore);
  await cache.close();
  assert.equal(budget.snapshot().accountedBytes, 0);
});

test('critical pressure serves Redis-like L2 hits without promoting them into L1', async () => {
  const budget = new MemoryBudget({ maxMemory: 100_000, sampleIntervalMs: 0 });
  const l1 = new MemoryStore({ memoryBudget: budget });
  const events = [];
  const l2 = {
    async get(key) {
      return key === 'key' ? { source: 'L2' } : undefined;
    },
    async set() {},
    async has(key) {
      return key === 'key';
    },
    async delete() {},
    async deleteByPattern() {},
    async clear() {},
    async size() {
      return 1;
    },
    async getOrSet(key, loader) {
      return (await this.get(key)) ?? loader();
    },
  };
  const cache = new HybridCache({
    l1,
    l2,
    logging: { enabled: false },
    events: [(event) => events.push(event)],
  });
  budget.sample(signal(4_000));

  assert.deepEqual(await cache.get('key'), { source: 'L2' });
  assert.equal(await l1.has('key'), false);
  assert.equal(
    events.some((event) => event.type === 'promotion:bypassed' && event.reason === 'pressure'),
    true,
  );

  await cache.close();
  l1.close();
});

test('peer priming under pressure removes obsolete L1 state without installing the replacement', async () => {
  const budget = new MemoryBudget({ maxMemory: 100_000, sampleIntervalMs: 0 });
  const l1 = new MemoryStore({ memoryBudget: budget });
  const events = [];
  let receive;
  const eventBus = {
    async publish() {},
    async subscribe(handler) {
      receive = handler;
    },
  };
  const cache = new HybridCache({
    l1,
    eventBus,
    source: 'local',
    logging: { enabled: false },
    events: [(event) => events.push(event)],
  });
  await cache.ready();
  await l1.set('key', 'obsolete');
  budget.sample(signal(4_000));

  await receive({
    id: 'peer-set',
    type: 'set',
    source: 'peer',
    ts: Date.now(),
    keys: ['key'],
    value: 'new',
    generation: 1,
  });
  assert.equal(await l1.has('key'), false);
  assert.equal(
    events.some((event) => event.type === 'promotion:bypassed' && event.reason === 'pressure'),
    true,
  );
  assert.equal(
    events.some((event) => event.type === 'set:received'),
    false,
  );

  await cache.close();
  l1.close();
});

const processSignal = (extra) => ({
  effectiveBytes: 1_000_000_000,
  availableBytes: 900_000_000,
  psiSomeAvg10: 0,
  available: { effectiveBytes: true, availableBytes: true, psiSomeAvg10: true },
  ...extra,
});

test('a V8 heap near its limit puts the budget under pressure, and close to it critical', () => {
  const budget = new MemoryBudget({
    maxMemory: 100_000,
    sampleIntervalMs: 0,
    pressureWindowMs: 0,
  });
  try {
    const calm = budget.sample(processSignal({ heapUsedBytes: 400, heapLimitBytes: 1000 }));
    assert.equal(calm.pressureState, 'normal');
    assert.deepEqual(calm.pressureCauses, []);

    const pressed = budget.sample(processSignal({ heapUsedBytes: 880, heapLimitBytes: 1000 }));
    assert.equal(pressed.pressureState, 'pressure');
    assert.deepEqual(pressed.pressureCauses, ['heap']);
    assert.ok(pressed.target < 100_000);

    const critical = budget.sample(processSignal({ heapUsedBytes: 960, heapLimitBytes: 1000 }));
    assert.equal(critical.pressureState, 'critical');
    assert.deepEqual(critical.pressureCauses, ['heap']);
  } finally {
    budget.close();
  }
});

test('maxProcessMemory shrinks the cache as the whole process approaches it', () => {
  const budget = new MemoryBudget({
    maxMemory: 100_000,
    maxProcessMemory: 1_000_000,
    sampleIntervalMs: 0,
    pressureWindowMs: 0,
  });
  try {
    assert.equal(budget.maxProcessMemory, 1_000_000);
    assert.equal(budget.sample(processSignal({ rssBytes: 500_000 })).pressureState, 'normal');
    const pressed = budget.sample(processSignal({ rssBytes: 920_000 }));
    assert.equal(pressed.pressureState, 'pressure');
    assert.deepEqual(pressed.pressureCauses, ['process']);
    const over = budget.sample(processSignal({ rssBytes: 1_100_000 }));
    assert.equal(over.pressureState, 'critical');
    assert.deepEqual(over.pressureCauses, ['process']);
  } finally {
    budget.close();
  }
  assert.throws(
    () => new MemoryBudget({ maxMemory: 1_000, maxProcessMemory: 'lots' }),
    /Invalid memory limit/,
  );
});

test('an entry limit above 4 GiB is rejected at configuration time', () => {
  assert.throws(
    () => new MemoryStore({ levels: { L1: { admission: { maxEntryBytes: 2 ** 33 } } } }),
    /at most 4 GiB/,
  );
});
