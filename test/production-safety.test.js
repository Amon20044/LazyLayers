/**
 * Guards that keep a misconfigured or overloaded cache from taking the
 * process down: an oversized maxMemory is lowered, pressure reclaims
 * everything above the target, writes check the heap between samples, and
 * fail-safe snapshots give up memory before live entries.
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

const { MemoryBudget, MemoryStore, getDefaultMemoryBudget, resetDefaultMemoryBudget } =
  await import('../dist/index.js');

const calm = {
  effectiveBytes: 1_000_000_000,
  availableBytes: 900_000_000,
  psiSomeAvg10: 0,
  available: { effectiveBytes: true, availableBytes: true, psiSomeAvg10: true },
};
const critical = { ...calm, availableBytes: 1_000_000 };

/** A client holding `count` entries of `size` bytes in `budget`. */
function holder(budget, count, size, tier) {
  let held = 0;
  for (let index = 0; index < count; index += 1) {
    assert.equal(budget.tryReserve(size), true);
    held += 1;
  }
  const client = {
    tier,
    evictions: 0,
    evictOne() {
      if (held === 0) return false;
      held -= 1;
      client.evictions += 1;
      budget.release(size);
      return true;
    },
  };
  budget.register(client);
  return client;
}

test('a maxMemory above 75% of effective memory is lowered, with one warning', async () => {
  const warning = once(process, 'warning');
  const budget = new MemoryBudget({
    maxMemory: '100%',
    minMemory: '90%',
    sampleIntervalMs: 0,
    memory: { hostMemoryBytes: 1_000_000 },
  });
  assert.equal(budget.requestedMaxMemory, 1_000_000);
  assert.equal(budget.hardCap, 750_000);
  assert.equal(budget.minMemory, 750_000);
  assert.equal(budget.targetBytes, 750_000);
  const [emitted] = await warning;
  assert.equal(emitted.code, 'LAZY_LAYERS_MAX_MEMORY');
  assert.match(emitted.message, /at most/);

  const sized = new MemoryBudget({
    maxMemory: 900_000,
    sampleIntervalMs: 0,
    memory: { hostMemoryBytes: 1_000_000 },
  });
  assert.equal(sized.hardCap, 750_000);

  const fine = new MemoryBudget({
    maxMemory: '50%',
    sampleIntervalMs: 0,
    memory: { hostMemoryBytes: 1_000_000 },
  });
  assert.equal(fine.hardCap, 500_000);
});

test('pressure reclaims everything above the target, in slices that yield to the event loop', async () => {
  const budget = new MemoryBudget({ maxMemory: 100_000_000, sampleIntervalMs: 0 });
  try {
    const client = holder(budget, 10_000, 100);
    const snapshot = budget.sample(critical);
    assert.equal(snapshot.pressureState, 'critical');
    assert.equal(snapshot.target, 700_000);
    // 3,000 evictions are needed; one slice does 1,024 and schedules the rest.
    assert.equal(client.evictions, 1024);
    assert.ok(budget.accountedBytes > budget.targetBytes);
    for (let turn = 0; turn < 5 && budget.accountedBytes > budget.targetBytes; turn += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.equal(budget.accountedBytes, 700_000);
    assert.equal(client.evictions, 3_000);
  } finally {
    budget.close();
  }
});

test('fail-safe snapshots, in tier 0, give up memory before live entries', () => {
  const budget = new MemoryBudget({ maxMemory: 100_000_000, sampleIntervalMs: 0 });
  try {
    const live = holder(budget, 100, 1_000);
    const stale = holder(budget, 100, 1_000, 0);
    budget.sample(critical);
    // 200 KB held, 140 KB kept: the 60 KB come from the stale tier alone.
    assert.equal(stale.evictions, 60);
    assert.equal(live.evictions, 0);

    budget.sample(critical);
    // 140 KB held, 98 KB kept: the 40 stale entries go, then 2 live ones.
    assert.equal(stale.evictions, 100);
    assert.equal(live.evictions, 2);
  } finally {
    budget.close();
  }
});

test('pressure shrinks a cache that is far below its cap', () => {
  const budget = new MemoryBudget({ maxMemory: 100_000_000, sampleIntervalMs: 0 });
  try {
    const client = holder(budget, 100, 1_000);
    const snapshot = budget.sample(critical);
    // 0.7 x the cap would be 70 MB and free nothing; 0.7 x what is held frees 30 KB.
    assert.equal(snapshot.target, 70_000);
    assert.equal(client.evictions, 30);
  } finally {
    budget.close();
  }
});

test('writes check the V8 heap between samples, and sampling starts until memory is normal', () => {
  let now = 0;
  const timers = [];
  // Every signal is supplied, so the machine running the test cannot affect it.
  const memory = {
    heapUsedBytes: 100,
    heapLimitBytes: 1_000,
    hostMemoryBytes: 8_000_000_000,
    availableMemoryBytes: 7_000_000_000,
    psiSomeAvg10: 0,
    readFile: () => undefined,
  };
  const budget = new MemoryBudget({
    maxMemory: 100_000_000,
    sampleIntervalMs: 0,
    recoveryWindowMs: 0,
    memory,
    now: () => now,
    setTimer: (fn, ms) => {
      const timer = { fn, ms, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => {
      timer.cleared = true;
    },
  });
  try {
    budget.register(() => false);
    for (let index = 0; index < 2_000; index += 1) assert.equal(budget.tryReserve(10), true);
    assert.equal(budget.pressureState, 'normal');
    assert.equal(timers.length, 0);

    // The heap nears its limit while sampling is off: within 1,024 writes the
    // budget notices, turns critical and refuses the write that found it.
    memory.heapUsedBytes = 960;
    let refused = 0;
    for (let index = 0; index < 1_024; index += 1) {
      if (!budget.tryReserve(10)) refused += 1;
    }
    assert.equal(budget.pressureState, 'critical');
    assert.ok(refused > 0);
    assert.equal(timers.length, 1);
    assert.equal(timers[0].ms, 5_000);

    // Once the heap is calm again, sampling raises the target and then stops.
    memory.heapUsedBytes = 100;
    for (let sample = 0; sample < 40 && !timers[0].cleared; sample += 1) {
      now += 5_000;
      timers[0].fn();
    }
    assert.equal(budget.pressureState, 'normal');
    assert.equal(budget.targetBytes, budget.hardCap);
    assert.equal(timers[0].cleared, true);
  } finally {
    budget.close();
  }
});

test('without maxProcessMemory, writes still check RSS against the memory the process can use', () => {
  // Memory outside the V8 heap, such as Buffers, shows only in RSS.
  const memory = {
    heapUsedBytes: 100,
    heapLimitBytes: 1_000,
    hostMemoryBytes: 1_000_000_000,
    availableMemoryBytes: 900_000_000,
    rssBytes: 100_000_000,
    psiSomeAvg10: 0,
    readFile: () => undefined,
  };
  const budget = new MemoryBudget({
    maxMemory: 100_000_000,
    sampleIntervalMs: 0,
    memory,
    setTimer: () => ({}),
    clearTimer: () => {},
  });
  try {
    assert.equal(budget.maxProcessMemory, 1_000_000_000);
    budget.register(() => false);
    memory.rssBytes = 1_000_000_000;
    let refused = 0;
    for (let index = 0; index < 1_024; index += 1) {
      if (!budget.tryReserve(10)) refused += 1;
    }
    assert.equal(budget.pressureState, 'critical');
    assert.deepEqual(budget.snapshot().pressureCauses, ['process']);
    assert.ok(refused > 0);
  } finally {
    budget.close();
  }
});

test('under pressure, new writes are stored by evicting older entries; critical memory refuses them', async () => {
  const budget = new MemoryBudget({
    maxMemory: 100_000,
    sampleIntervalMs: 0,
    pressureWindowMs: 0,
  });
  const store = new MemoryStore({
    memoryBudget: budget,
    levels: { L1: { maxEntries: 1_000, admission: { enabled: false } } },
  });
  try {
    for (let index = 0; index < 20; index += 1) {
      await store.setEncoded(`old:${index}`, Buffer.alloc(2_000, index));
    }
    const pressured = budget.sample({ ...calm, psiSomeAvg10: 20 });
    assert.equal(pressured.pressureState, 'pressure');

    await store.setEncoded('new', Buffer.alloc(2_000, 1));
    assert.equal(await store.has('new'), true);
    assert.ok(budget.accountedBytes <= budget.targetBytes);

    budget.sample(critical);
    await store.setEncoded('refused', Buffer.alloc(100, 1));
    assert.equal(await store.has('refused'), false);
  } finally {
    store.close();
    budget.close();
  }
});

test('stores configured the same way share the process-wide budget', () => {
  resetDefaultMemoryBudget();
  try {
    // 20% of this amount is not a whole number of bytes.
    const memory = { hostMemoryBytes: 1_000_003 };
    const first = getDefaultMemoryBudget({ maxMemory: '20%', sampleIntervalMs: 0, memory });
    assert.equal(getDefaultMemoryBudget({ maxMemory: '20%', sampleIntervalMs: 0, memory }), first);
    assert.throws(
      () => getDefaultMemoryBudget({ maxMemory: '30%', sampleIntervalMs: 0, memory }),
      /Configure L1 memory limits the same way/,
    );
  } finally {
    resetDefaultMemoryBudget();
  }
});

test('more than 1,000 caches on one budget produce a warning about unclosed caches', async () => {
  const budget = new MemoryBudget({ maxMemory: 1_000_000, sampleIntervalMs: 0 });
  try {
    const warning = once(process, 'warning');
    for (let index = 0; index <= 1_000; index += 1) budget.register(() => false);
    const [emitted] = await warning;
    assert.equal(emitted.code, 'LAZY_LAYERS_MANY_CACHES');
  } finally {
    budget.close();
  }
});
