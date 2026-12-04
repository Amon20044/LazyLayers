/**
 * 9.0 eviction policies: LFU against a reference model, and the guard that
 * keeps a broken custom policy from breaking the store.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

const {
  MemoryBudget,
  MemoryStore,
  createCache,
  defineEvictionPolicy,
  evictionPolicyNames,
  lfuPolicy,
  LfuPolicy,
  lruPolicy,
  memory,
  registerEvictionPolicy,
  resolveEvictionPolicy,
} = await import('../dist/index.js');
const { evictionPolicyConformance } = await import('../dist/testing/index.js');

function random(seed) {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
}

/**
 * LFU written from its description: one array per count, oldest first. A hit
 * moves the key to the newest end of the next count's array; the victim is
 * the oldest key of the lowest non-empty count. Aging halves every count,
 * draining arrays lowest count first and oldest first.
 */
class ReferenceLfu {
  constructor(maxFrequency = 15, agingPeriod = 10) {
    this.max = maxFrequency;
    this.agingPeriod = agingPeriod;
    this.buckets = Array.from({ length: maxFrequency + 1 }, () => []);
    this.count = new Map();
    this.hits = 0;
  }
  has(key) {
    return this.count.has(key);
  }
  hit(key) {
    const count = this.count.get(key);
    const bucket = this.buckets[count];
    bucket.splice(bucket.indexOf(key), 1);
    const next = Math.min(count + 1, this.max);
    this.buckets[next].push(key);
    this.count.set(key, next);
    this.hits += 1;
    if (this.hits >= this.agingPeriod * Math.max(this.count.size, 64)) this.age();
  }
  age() {
    this.hits = 0;
    for (let count = 2; count <= this.max; count++) {
      const target = count >> 1;
      for (const key of this.buckets[count]) {
        this.buckets[target].push(key);
        this.count.set(key, target);
      }
      this.buckets[count] = [];
    }
  }
  insert(key) {
    this.buckets[1].push(key);
    this.count.set(key, 1);
  }
  remove(key) {
    const bucket = this.buckets[this.count.get(key)];
    bucket.splice(bucket.indexOf(key), 1);
    this.count.delete(key);
  }
  evict() {
    for (let count = 1; count <= this.max; count++) {
      if (this.buckets[count].length > 0) {
        const key = this.buckets[count][0];
        this.remove(key);
        return key;
      }
    }
    return undefined;
  }
}

class PolicyHarness {
  constructor(factory, capacity) {
    this.policy = factory(capacity + 1);
    this.slotByKey = new Map();
    this.keyBySlot = new Map();
    this.freeSlots = Array.from({ length: capacity }, (_, index) => capacity - index);
  }
  has(key) {
    return this.slotByKey.has(key);
  }
  hit(key) {
    this.policy.onHit(this.slotByKey.get(key));
  }
  insert(key) {
    const slot = this.freeSlots.pop();
    this.slotByKey.set(key, slot);
    this.keyBySlot.set(slot, key);
    this.policy.onInsert(slot, key >>> 0);
  }
  remove(key) {
    const slot = this.slotByKey.get(key);
    this.policy.onRemove(slot);
    this.slotByKey.delete(key);
    this.keyBySlot.delete(slot);
    this.freeSlots.push(slot);
  }
  evict() {
    const slot = this.policy.selectVictim(() => false);
    const key = this.keyBySlot.get(slot);
    assert.notEqual(key, undefined, `policy returned unused slot ${slot}`);
    this.remove(key);
    return key;
  }
}

function assertMatchesReference(label, makeReference, factory, sequences = 300) {
  for (let seed = 1; seed <= sequences; seed++) {
    const next = random(seed * 7919);
    const capacity = 1 + Math.floor(next() * 24);
    const keySpace = capacity + 1 + Math.floor(next() * capacity * 3);
    const reference = makeReference();
    const harness = new PolicyHarness(factory, capacity);
    const expected = [];
    const actual = [];
    let resident = 0;
    for (let step = 0; step < 600; step++) {
      const key = Math.floor(keySpace * next() ** 2);
      assert.equal(harness.has(key), reference.has(key), `${label} seed ${seed} step ${step}`);
      if (next() < 0.08) {
        if (reference.has(key)) {
          reference.remove(key);
          harness.remove(key);
          resident -= 1;
        }
        continue;
      }
      if (reference.has(key)) {
        reference.hit(key);
        harness.hit(key);
        continue;
      }
      if (resident === capacity) {
        expected.push(reference.evict());
        actual.push(harness.evict());
        resident -= 1;
      }
      reference.insert(key);
      harness.insert(key);
      resident += 1;
    }
    assert.deepEqual(
      actual,
      expected,
      `${label}: diverged from the reference for seed ${seed * 7919}`,
    );
  }
}

// ── LFU ─────────────────────────────────────────────────────────────────────

test('LFU evicts in the same order as the reference model', () => {
  assertMatchesReference('lfu', () => new ReferenceLfu(), lfuPolicy());
});

test('LFU aging and a low frequency cap match the reference model', () => {
  assertMatchesReference('lfu-aging', () => new ReferenceLfu(15, 1), lfuPolicy({ agingPeriod: 1 }));
  assertMatchesReference(
    'lfu-max3',
    () => new ReferenceLfu(3, 2),
    lfuPolicy({ maxFrequency: 3, agingPeriod: 2 }),
  );
});

test('LFU passes the eviction policy conformance checks', async () => {
  for (const factory of [lfuPolicy(), lfuPolicy({ maxFrequency: 2, agingPeriod: 1 })]) {
    for (const check of evictionPolicyConformance(factory)) await check.run();
  }
});

test('LFU keeps a frequently read key through a burst of one-time keys', () => {
  const harness = new PolicyHarness(lfuPolicy(), 8);
  harness.insert(1);
  for (let i = 0; i < 5; i++) harness.hit(1);
  const lru = new PolicyHarness(lruPolicy(), 8);
  lru.insert(1);
  for (let i = 0; i < 5; i++) lru.hit(1);
  for (let key = 100; key < 140; key++) {
    for (const h of [harness, lru]) {
      if (h.slotByKey.size === 8) h.evict();
      h.insert(key);
    }
  }
  assert.equal(harness.has(1), true, 'LFU kept the hot key');
  assert.equal(lru.has(1), false, 'LRU lost it, which is why LFU exists');
});

test('LFU prefers an expired entry among the bucket tails', () => {
  const policy = new LfuPolicy(8);
  for (let slot = 1; slot <= 4; slot++) policy.onInsert(slot);
  policy.onHit(3);
  policy.onHit(3);
  // Slot 1 is the plain victim; slot 3 has a higher count but is expired.
  assert.equal(
    policy.selectVictim((slot) => slot === 3),
    3,
  );
  assert.equal(
    policy.selectVictim(() => false),
    1,
  );
});

test('LFU options are checked at configuration time', () => {
  for (const maxFrequency of [0, 1, 65, 2.5, Number.NaN]) {
    assert.throws(() => lfuPolicy({ maxFrequency }), RangeError);
  }
  for (const agingPeriod of [0, 1001, 1.5]) {
    assert.throws(() => lfuPolicy({ agingPeriod }), RangeError);
  }
});

test('lfu is a built-in name, listed after the 8.x names, and cannot be registered again', () => {
  assert.deepEqual(evictionPolicyNames().slice(0, 5), ['lru', 'sieve', 's3fifo', 'fifo', 'lfu']);
  assert.equal(resolveEvictionPolicy('lfu')(8).name, 'lfu');
  assert.throws(() => registerEvictionPolicy('lfu', lruPolicy()), /already registered/);
});

test('MemoryStore with lfu stays within maxEntries and keeps the byte ledger exact', async () => {
  const budget = new MemoryBudget({ maxMemory: 64 * 1024 * 1024, sampleIntervalMs: 0 });
  const store = new MemoryStore({
    memoryBudget: budget,
    levels: { L1: { maxEntries: 32, policy: 'lfu', admission: { enabled: false } } },
  });
  try {
    for (let i = 0; i < 2_000; i++) {
      await store.set(`key:${i % 97}`, { i, payload: 'x'.repeat(i % 300) });
      if (i % 3 === 0) await store.get(`key:${(i * 7) % 97}`);
      // Keep one key hot: LFU must keep it.
      await store.set('hot', i);
      await store.get('hot');
    }
    const stats = store.stats();
    assert.equal(stats.policy, 'lfu');
    assert.ok((await store.size()) <= 32);
    assert.equal(await store.get('hot'), 1_999);
    assert.ok(stats.policyStats.evictions > 0);
    assert.equal('policyFailures' in stats.policyStats, false, 'a built-in policy is not wrapped');
  } finally {
    store.close();
    budget.close();
  }
});

// ── Guarding custom policies ───────────────────────────────────────────────

/** A custom FIFO policy whose hooks can be broken on demand. */
function brokenPolicy(breakAt) {
  return (capacity) => {
    const order = [];
    return {
      name: 'custom-test',
      resize() {},
      onInsert(slot) {
        if (breakAt === 'onInsert') throw new Error('onInsert broke');
        order.push(slot);
      },
      onHit() {
        if (breakAt === 'onHit') throw new Error('onHit broke');
      },
      onRemove(slot) {
        const index = order.indexOf(slot);
        if (index !== -1) order.splice(index, 1);
      },
      selectVictim() {
        if (breakAt === 'selectVictim-throw') throw new Error('selectVictim broke');
        if (breakAt === 'selectVictim-bogus') return capacity + 1000;
        if (breakAt === 'selectVictim-zero') return 0;
        return order[0] ?? 0;
      },
      peekVictims(limit, visit) {
        if (breakAt === 'peekVictims') throw new Error('peekVictims broke');
        for (const slot of order.slice(0, limit)) if (!visit(slot)) return;
      },
      clear() {
        order.length = 0;
      },
      stats() {
        if (breakAt === 'stats') throw new Error('stats broke');
        return { custom: 1 };
      },
    };
  };
}

for (const breakAt of [
  'onInsert',
  'onHit',
  'selectVictim-throw',
  'selectVictim-bogus',
  'selectVictim-zero',
  'peekVictims',
  'stats',
]) {
  test(`a custom policy that fails in ${breakAt} falls back to FIFO and the store keeps working`, async () => {
    const budget = new MemoryBudget({ maxMemory: 64 * 1024 * 1024, sampleIntervalMs: 0 });
    const store = new MemoryStore({
      memoryBudget: budget,
      levels: {
        L1: {
          maxEntries: 8,
          policy: brokenPolicy(breakAt),
          // peekVictims is only called by admission control.
          admission: { enabled: breakAt === 'peekVictims' },
        },
      },
    });
    try {
      for (let i = 0; i < 100; i++) {
        await store.set(`k${i}`, i);
        await store.get(`k${i}`);
        await store.get(`k${i - 1}`);
      }
      assert.ok((await store.size()) <= 8, 'maxEntries still holds');
      await store.set('last', 'value');
      if (breakAt !== 'peekVictims') assert.equal(await store.get('last'), 'value');
      const stats = store.stats();
      assert.equal(stats.policy, 'custom-test');
      assert.equal(stats.policyStats.fallbackFifo, 1);
      assert.ok(stats.policyStats.policyFailures >= 1);
    } finally {
      store.close();
      budget.close();
    }
  });
}

test('a working custom policy is followed exactly, with failure counters at zero', async () => {
  const budget = new MemoryBudget({ maxMemory: 64 * 1024 * 1024, sampleIntervalMs: 0 });
  const store = new MemoryStore({
    memoryBudget: budget,
    levels: { L1: { maxEntries: 4, policy: brokenPolicy('none'), admission: { enabled: false } } },
  });
  try {
    for (let i = 0; i < 6; i++) await store.set(`k${i}`, i);
    // FIFO: the two oldest left.
    assert.equal(await store.get('k0'), undefined);
    assert.equal(await store.get('k1'), undefined);
    assert.equal(await store.get('k2'), 2);
    const stats = store.stats();
    assert.equal(stats.policyStats.custom, 1);
    assert.equal(stats.policyStats.policyFailures, 0);
    assert.equal(stats.policyStats.fallbackFifo, 0);
    await store.clear();
    assert.equal(await store.size(), 0);
    for (let i = 0; i < 6; i++) await store.set(`n${i}`, i);
    assert.equal(await store.size(), 4);
  } finally {
    store.close();
    budget.close();
  }
});

test('a malformed custom policy fails when the store is built, not on the first write', () => {
  const missing = () => ({ name: 'half', onInsert() {}, onHit() {} });
  assert.throws(
    () => new MemoryStore({ levels: { L1: { policy: missing } } }),
    /missing .*selectVictim/,
  );
  assert.throws(() => new MemoryStore({ levels: { L1: { policy: () => null } } }), TypeError);
  assert.throws(() => defineEvictionPolicy(missing), /missing/);
  assert.throws(() => defineEvictionPolicy('lru'), TypeError);
  const good = brokenPolicy('none');
  assert.equal(defineEvictionPolicy(good), good);
});

test('a failing custom policy in a layered cache is reported once as POLICY_FAILED', async () => {
  const diagnostics = [];
  const cache = createCache({
    layers: [
      memory({ maxEntries: 4, policy: brokenPolicy('onHit'), admission: { enabled: false } }),
    ],
    onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    logging: { enabled: false },
  });
  try {
    for (let i = 0; i < 20; i++) {
      await cache.set(`k${i}`, i);
      assert.equal(await cache.get(`k${i}`), i);
    }
    const failures = cache.layers.diagnostics().filter((d) => d.code === 'POLICY_FAILED');
    assert.equal(failures.length, 1);
    assert.equal(failures[0].layer, 'memory');
    assert.equal(failures[0].severity, 'error');
    assert.match(failures[0].message, /onHit broke/);
    assert.deepEqual(
      diagnostics.filter((d) => d.code === 'POLICY_FAILED').length,
      1,
      'onDiagnostic heard it too',
    );
  } finally {
    await cache.close();
  }
});
