/**
 * Eviction policies are checked against reference models.
 *
 * Each reference is a deliberately slow, array-based implementation written
 * directly from the algorithm's description, so it is easy to verify by
 * reading. Seeded random operation sequences (accesses, inserts, deletes) are
 * applied to the reference and to the real policy, and the exact sequence of
 * evicted keys must match. A failure prints its seed.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

const {
  MemoryBudget,
  MemoryStore,
  evictionPolicyNames,
  fifoPolicy,
  lruPolicy,
  registerEvictionPolicy,
  s3fifoPolicy,
  resolveEvictionPolicy,
  sievePolicy,
} = await import('../dist/index.js');

const SEQUENCES_PER_POLICY = 300;
const OPERATIONS_PER_SEQUENCE = 400;

// ── Deterministic randomness ────────────────────────────────────────────────

function random(seed) {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
}

// ── Reference models ────────────────────────────────────────────────────────

/** LRU: array ordered oldest to newest; a hit moves the key to the end. */
class ReferenceLru {
  queue = [];
  has(key) {
    return this.queue.includes(key);
  }
  hit(key) {
    this.queue.splice(this.queue.indexOf(key), 1);
    this.queue.push(key);
  }
  insert(key) {
    this.queue.push(key);
  }
  remove(key) {
    this.queue.splice(this.queue.indexOf(key), 1);
  }
  evict() {
    return this.queue.shift();
  }
}

/** FIFO: array ordered oldest to newest; hits change nothing. */
class ReferenceFifo extends ReferenceLru {
  hit() {}
}

/**
 * SIEVE, from the paper's pseudocode. The queue is ordered oldest (index 0)
 * to newest. The hand is an index or null; null means "start at the oldest".
 */
class ReferenceSieve {
  queue = [];
  hand = null;
  constructor(maxVisits) {
    this.maxVisits = maxVisits;
  }
  find(key) {
    return this.queue.findIndex((node) => node.key === key);
  }
  has(key) {
    return this.find(key) >= 0;
  }
  hit(key) {
    const node = this.queue[this.find(key)];
    node.visits = Math.min(this.maxVisits, node.visits + 1);
  }
  insert(key) {
    this.queue.push({ key, visits: 0 });
  }
  remove(key) {
    this.removeAt(this.find(key));
  }
  removeAt(index) {
    this.queue.splice(index, 1);
    if (this.hand === null) return;
    if (index < this.hand) this.hand -= 1;
    else if (index === this.hand && this.hand >= this.queue.length) this.hand = null;
  }
  evict() {
    let index = this.hand ?? 0;
    while (this.queue[index].visits > 0) {
      this.queue[index].visits -= 1;
      index = index + 1 === this.queue.length ? 0 : index + 1;
    }
    const { key } = this.queue[index];
    this.hand = index;
    this.removeAt(index);
    return key;
  }
}

/**
 * S3-FIFO, from the authors' description: a small FIFO (10% of entries), a
 * main FIFO with reinsertion, and a ghost FIFO of recently evicted keys as
 * long as main. Counters cap at 3; hits move nothing.
 */
class ReferenceS3Fifo {
  small = [];
  main = [];
  ghost = [];
  constructor(promoteAfterHits = 1, smallFraction = 0.1) {
    this.promoteAfterHits = promoteAfterHits;
    this.smallFraction = smallFraction;
  }
  find(key) {
    return (
      this.small.find((node) => node.key === key) ?? this.main.find((node) => node.key === key)
    );
  }
  has(key) {
    return this.find(key) !== undefined;
  }
  hit(key) {
    const node = this.find(key);
    node.freq = Math.min(3, node.freq + 1);
  }
  insert(key) {
    const ghostIndex = this.ghost.indexOf(key);
    if (ghostIndex >= 0) {
      this.ghost.splice(ghostIndex, 1);
      this.main.push({ key, freq: 0 });
    } else {
      this.small.push({ key, freq: 0 });
    }
  }
  remove(key) {
    for (const queue of [this.small, this.main]) {
      const index = queue.findIndex((node) => node.key === key);
      if (index >= 0) queue.splice(index, 1);
    }
  }
  evict() {
    for (;;) {
      const resident = this.small.length + this.main.length;
      const smallTarget = Math.max(1, Math.ceil(resident * this.smallFraction));
      if (this.small.length > 0 && (this.main.length === 0 || this.small.length >= smallTarget)) {
        const tail = this.small.shift();
        if (tail.freq >= this.promoteAfterHits) {
          tail.freq = 0;
          this.main.push(tail);
          continue;
        }
        const limit = Math.max(1, this.main.length);
        while (this.ghost.length >= limit) this.ghost.shift();
        this.ghost.push(tail.key);
        return tail.key;
      }
      const tail = this.main.shift();
      if (tail.freq > 0) {
        tail.freq -= 1;
        this.main.push(tail);
        continue;
      }
      return tail.key;
    }
  }
}

// ── Harness: a minimal cache driving a real policy ──────────────────────────

/** Fixed-capacity cache around a real policy, with its own slot bookkeeping. */
class PolicyHarness {
  constructor(factory, capacity) {
    this.capacity = capacity;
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
    this.policy.onInsert(slot, typeof key === 'number' ? key >>> 0 : key.length);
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

/** Apply one random sequence to two caches; return both eviction logs. */
function replay(seed, makeReference, makeHarness) {
  const next = random(seed);
  const capacity = 1 + Math.floor(next() * 24);
  const keySpace = capacity + 1 + Math.floor(next() * capacity * 3);
  const reference = makeReference();
  const harness = makeHarness(capacity);
  const referenceEvictions = [];
  const harnessEvictions = [];
  let resident = 0;

  for (let step = 0; step < OPERATIONS_PER_SEQUENCE; step++) {
    // Skewed popularity, so hits and misses are both common.
    const key = Math.floor(keySpace * next() ** 2);
    const deleting = next() < 0.08;

    assert.equal(harness.has(key), reference.has(key), `seed ${seed} step ${step}: residency`);

    if (deleting) {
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
      referenceEvictions.push(reference.evict());
      harnessEvictions.push(harness.evict());
      resident -= 1;
    }
    reference.insert(key);
    harness.insert(key);
    resident += 1;
  }
  return { referenceEvictions, harnessEvictions };
}

function assertMatchesReference(name, makeReference, factory) {
  for (let seed = 1; seed <= SEQUENCES_PER_POLICY; seed++) {
    const { referenceEvictions, harnessEvictions } = replay(
      seed * 7919,
      makeReference,
      (capacity) => new PolicyHarness(factory, capacity),
    );
    assert.deepEqual(
      harnessEvictions,
      referenceEvictions,
      `${name}: eviction order diverged from the reference for seed ${seed * 7919}`,
    );
  }
}

// ── Policy-level tests ──────────────────────────────────────────────────────

test('LRU evicts in the same order as the reference model', () => {
  assertMatchesReference('lru', () => new ReferenceLru(), lruPolicy());
});

test('FIFO evicts in the same order as the reference model', () => {
  assertMatchesReference('fifo', () => new ReferenceFifo(), fifoPolicy());
});

test('SIEVE evicts in the same order as the paper pseudocode', () => {
  assertMatchesReference('sieve', () => new ReferenceSieve(1), sievePolicy());
});

test('SIEVE with a visit counter evicts in the same order as the reference model', () => {
  for (const maxVisits of [2, 3, 7]) {
    assertMatchesReference(
      `sieve-k${maxVisits}`,
      () => new ReferenceSieve(maxVisits),
      sievePolicy({ maxVisits }),
    );
  }
});

test('S3-FIFO evicts in the same order as the reference model', () => {
  assertMatchesReference('s3fifo', () => new ReferenceS3Fifo(1), s3fifoPolicy());
  assertMatchesReference(
    's3fifo-promote-2',
    () => new ReferenceS3Fifo(2),
    s3fifoPolicy({ promoteAfterHits: 2 }),
  );
});

test('S3-FIFO admits a returning key straight into its main queue', () => {
  const harness = new PolicyHarness(s3fifoPolicy(), 10);
  for (let key = 0; key < 10; key++) harness.insert(key);
  const evicted = harness.evict();
  harness.insert(evicted);
  assert.equal(harness.policy.stats().ghostHits, 1);
  assert.equal(harness.policy.stats().mainEntries, 1);
});

test('SIEVE keeps a hot key that LRU would lose to a one-time burst', () => {
  // Classic case: one popular key, then a burst of keys seen once.
  const capacity = 4;
  const outcome = (factory) => {
    const harness = new PolicyHarness(factory, capacity);
    const access = (key) => {
      if (harness.has(key)) return harness.hit(key);
      if (harness.slotByKey.size === capacity) harness.evict();
      harness.insert(key);
    };
    access('hot');
    access('hot');
    for (let i = 0; i < 4; i++) access(`once:${i}`);
    return harness.has('hot');
  };
  assert.equal(outcome(sievePolicy()), true, 'SIEVE protects the visited key');
  assert.equal(outcome(lruPolicy()), false, 'LRU evicts the least recently used key');
});

test('SIEVE prefers an expired entry even when it was visited', () => {
  const harness = new PolicyHarness(sievePolicy(), 3);
  for (const key of ['a', 'b', 'c']) harness.insert(key);
  for (const key of ['a', 'b', 'c']) harness.hit(key);
  const expiredSlot = harness.slotByKey.get('b');
  const victim = harness.policy.selectVictim((slot) => slot === expiredSlot);
  assert.equal(harness.keyBySlot.get(victim), 'b');
});

test('SIEVE reports hand walk statistics', () => {
  const harness = new PolicyHarness(sievePolicy(), 8);
  for (let i = 0; i < 8; i++) harness.insert(i);
  for (let i = 0; i < 8; i++) harness.hit(i);
  harness.evict();
  const stats = harness.policy.stats();
  assert.equal(stats.evictions, 1);
  assert.equal(stats.maxHandWalk, 8, 'every entry was visited, so the hand walks a full lap');
});

test('peekVictims is bounded and does not change eviction order', () => {
  for (const factory of [
    lruPolicy(),
    fifoPolicy(),
    sievePolicy(),
    sievePolicy({ maxVisits: 3 }),
    s3fifoPolicy(),
  ]) {
    const peeked = new PolicyHarness(factory, 64);
    const untouched = new PolicyHarness(factory, 64);
    for (const harness of [peeked, untouched]) {
      for (let i = 0; i < 64; i++) harness.insert(i);
      for (let i = 0; i < 64; i += 3) harness.hit(i);
    }
    let visited = 0;
    peeked.policy.peekVictims(8, () => {
      visited += 1;
      return true;
    });
    assert.ok(visited >= 1 && visited <= 8, `${peeked.policy.name} reported ${visited} victims`);
    const order = (harness) => Array.from({ length: 16 }, () => harness.evict());
    assert.deepEqual(
      order(peeked),
      order(untouched),
      `${peeked.policy.name}: peeking changed state`,
    );
  }
});

test('sievePolicy rejects an invalid visit limit', () => {
  for (const maxVisits of [0, -1, 1.5, 256, Number.NaN]) {
    assert.throws(() => sievePolicy({ maxVisits }), RangeError);
  }
});

// ── Registry ────────────────────────────────────────────────────────────────

test('policies resolve by name and unknown names fail at configuration time', () => {
  assert.deepEqual(evictionPolicyNames().slice(0, 4), ['lru', 'sieve', 's3fifo', 'fifo']);
  assert.equal(resolveEvictionPolicy(undefined)(8).name, 's3fifo');
  assert.equal(resolveEvictionPolicy('sieve')(8).name, 'sieve');
  assert.throws(() => resolveEvictionPolicy('no-such-policy'), /Unknown eviction policy/);
  assert.throws(
    () => new MemoryStore({ levels: { L1: { policy: 'no-such-policy' } } }),
    /Unknown eviction policy/,
  );
});

test('a registered policy is selectable by name and names cannot be reused', () => {
  const name = `test-fifo-${process.pid}`;
  registerEvictionPolicy(name, fifoPolicy());
  assert.equal(resolveEvictionPolicy(name)(8).name, 'fifo');
  assert.throws(() => registerEvictionPolicy(name, fifoPolicy()), /already registered/);
  assert.throws(() => registerEvictionPolicy('lru', fifoPolicy()), /already registered/);
  assert.throws(() => registerEvictionPolicy('Bad Name', fifoPolicy()), TypeError);
});

// ── Through MemoryStore ─────────────────────────────────────────────────────

function storeWith(policy, maxEntries) {
  const budget = new MemoryBudget({ maxMemory: 64 * 1024 * 1024, sampleIntervalMs: 0 });
  const store = new MemoryStore({
    memoryBudget: budget,
    levels: { L1: { maxEntries, policy, admission: { enabled: false } } },
  });
  return { store, budget };
}

test('MemoryStore follows each policy exactly under a count limit', async () => {
  const cases = [
    ['lru', () => new ReferenceLru()],
    ['fifo', () => new ReferenceFifo()],
    ['sieve', () => new ReferenceSieve(1)],
    [sievePolicy({ maxVisits: 3 }), () => new ReferenceSieve(3)],
  ];
  for (const [policy, makeReference] of cases) {
    for (let seed = 1; seed <= 20; seed++) {
      const next = random(seed * 104729);
      const capacity = 2 + Math.floor(next() * 30);
      const { store, budget } = storeWith(policy, capacity);
      const reference = makeReference();
      let resident = 0;
      try {
        for (let step = 0; step < 300; step++) {
          const key = `k${Math.floor(capacity * 3 * next() ** 2)}`;
          const cached = await store.get(key);
          assert.equal(cached !== undefined, reference.has(key), `seed ${seed} step ${step}`);
          if (cached !== undefined) {
            reference.hit(key);
            continue;
          }
          if (resident === capacity) {
            reference.evict();
            resident -= 1;
          }
          await store.set(key, step);
          reference.insert(key);
          resident += 1;
        }
        assert.equal(await store.size(), resident);
      } finally {
        store.close();
        budget.close();
      }
    }
  }
});

test('MemoryStore reports its policy and keeps the byte ledger exact', async () => {
  const { store, budget } = storeWith('sieve', 32);
  try {
    for (let i = 0; i < 500; i++) {
      await store.set(`key:${i % 97}`, { i, payload: 'x'.repeat(i % 300) });
      if (i % 3 === 0) await store.get(`key:${(i * 7) % 97}`);
      if (i % 11 === 0) await store.delete(`key:${(i * 5) % 97}`);
    }
    const stats = store.stats();
    assert.equal(stats.policy, 'sieve');
    assert.ok(stats.entries <= 32);
    assert.equal(stats.retainedBytes, budget.snapshot().categories.fresh);
    await store.clear();
    assert.equal(store.stats().retainedBytes, 0);
    assert.equal(budget.snapshot().categories.fresh, 0);
  } finally {
    store.close();
    budget.close();
  }
  assert.equal(budget.snapshot().accountedBytes, 0, 'close releases every reservation');
});

test('MemoryStore releases expired entries on later writes without being read', async () => {
  const { store, budget } = storeWith('lru', 64);
  try {
    for (let i = 0; i < 16; i++) await store.set(`short:${i}`, i, { ttlMs: 5 });
    const withShort = budget.snapshot().categories.fresh;
    await new Promise((resolve) => setTimeout(resolve, 20));
    await store.set('trigger', 'value');
    assert.ok(budget.snapshot().categories.fresh < withShort, 'expired bytes were reclaimed');
  } finally {
    store.close();
    budget.close();
  }
});

test('an overwritten key keeps its value fresh and is counted once', async () => {
  for (const policy of ['lru', 'sieve', 'fifo']) {
    const { store, budget } = storeWith(policy, 4);
    try {
      await store.set('a', 1);
      await store.set('a', 2);
      await store.set('a', 3);
      assert.equal(await store.get('a'), 3);
      assert.equal(await store.size(), 1);
    } finally {
      store.close();
      budget.close();
    }
  }
});

test('the memory budget can evict through any policy', async () => {
  for (const policy of ['lru', 'sieve', 'fifo']) {
    const budget = new MemoryBudget({ maxMemory: 8_000, sampleIntervalMs: 0 });
    const store = new MemoryStore({
      memoryBudget: budget,
      levels: { L1: { maxEntries: 1000, policy, admission: { enabled: false } } },
    });
    try {
      for (let i = 0; i < 200; i++) await store.set(`k${i}`, 'v'.repeat(100));
      const snapshot = budget.snapshot();
      assert.ok(snapshot.accountedBytes <= snapshot.target, `${policy} stayed within budget`);
      assert.ok((await store.size()) > 0);
    } finally {
      store.close();
      budget.close();
    }
  }
});
