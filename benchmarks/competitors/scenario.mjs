/**
 * Runs one scenario for one adapter in this process and prints one JSON line.
 * Started by run.mjs in a fresh process per measurement, so JIT state and heap
 * contents never carry over between libraries.
 *
 * Usage: node --expose-gc scenario.mjs <scenario> <adapter>
 */
import { performance } from 'node:perf_hooks';
import { ASYNC_ADAPTERS, SYNC_ADAPTERS } from './adapters.mjs';

const [scenarioName, adapterName] = process.argv.slice(2);
const SEED = 0x2545f491;

function random(seed = SEED) {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
}

function zipfTrace(length, keys, alpha = 1.0) {
  const next = random();
  const cdf = new Float64Array(keys);
  let total = 0;
  for (let rank = 0; rank < keys; rank++) {
    total += 1 / (rank + 1) ** alpha;
    cdf[rank] = total;
  }
  const trace = new Int32Array(length);
  for (let i = 0; i < length; i++) {
    const target = next() * total;
    let low = 0;
    let high = keys - 1;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (cdf[middle] < target) low = middle + 1;
      else high = middle;
    }
    trace[i] = low;
  }
  return trace;
}

/** A realistic small API record of about 1 KiB when encoded. */
function record(id) {
  return {
    id,
    email: `user${id}@example.com`,
    name: `User ${id}`,
    roles: ['reader', 'writer'],
    createdAt: '2026-01-01T00:00:00.000Z',
    settings: { theme: 'dark', locale: 'en-GB', notifications: true },
    bio: 'x'.repeat(800),
  };
}

const keyNames = (count) => Array.from({ length: count }, (_, i) => `tenant:42:user:${i}`);

function gc() {
  globalThis.gc?.();
  globalThis.gc?.();
}

// ── Synchronous scenarios ───────────────────────────────────────────────────

const SYNC_SCENARIOS = {
  /** Warm reads of resident keys in random order. */
  hit(adapter) {
    const entries = 100_000;
    const reads = 2_000_000;
    const cache = adapter.create(entries);
    const keys = keyNames(entries);
    for (let i = 0; i < entries; i++) cache.set(keys[i], record(i));
    const next = random();
    const order = Int32Array.from({ length: reads }, () => Math.floor(next() * entries));
    let found = 0;
    for (let i = 0; i < 200_000; i++) if (cache.get(keys[order[i]]) !== undefined) found++;
    gc();
    const started = performance.now();
    for (let i = 0; i < reads; i++) if (cache.get(keys[order[i]]) !== undefined) found++;
    const elapsed = performance.now() - started;
    if (found !== reads + 200_000)
      throw new Error(`hit scenario found ${found} of ${reads + 200_000}`);
    return { nsPerOp: (elapsed * 1e6) / reads, operations: reads };
  },

  /** Writes of new keys into a full cache: every write evicts. */
  insert(adapter) {
    const capacity = 10_000;
    const writes = 1_000_000;
    const cache = adapter.create(capacity);
    const keys = keyNames(writes + capacity);
    const value = record(1);
    for (let i = 0; i < capacity; i++) cache.set(keys[i], value);
    gc();
    const started = performance.now();
    for (let i = capacity; i < capacity + writes; i++) cache.set(keys[i], value);
    const elapsed = performance.now() - started;
    return { nsPerOp: (elapsed * 1e6) / writes, operations: writes };
  },

  /** Skewed traffic into a cache holding 10% of the keys: get, and set on a miss. */
  zipf(adapter) {
    const keySpace = 100_000;
    const capacity = 10_000;
    const length = 2_000_000;
    const cache = adapter.create(capacity);
    const keys = keyNames(keySpace);
    const trace = zipfTrace(length, keySpace);
    const values = new Map();
    const valueFor = (id) => {
      let value = values.get(id);
      if (value === undefined) {
        value = record(id);
        values.set(id, value);
      }
      return value;
    };
    for (let i = 0; i < keySpace; i++) valueFor(i);
    gc();
    let hits = 0;
    const started = performance.now();
    for (let i = 0; i < length; i++) {
      const id = trace[i];
      if (cache.get(keys[id]) !== undefined) hits++;
      else cache.set(keys[id], values.get(id));
    }
    const elapsed = performance.now() - started;
    return { nsPerOp: (elapsed * 1e6) / length, operations: length, hitRatio: hits / length };
  },

  /** Retained heap per entry for 100,000 entries with a small value. */
  memory(adapter) {
    const entries = 100_000;
    const keys = keyNames(entries);
    const values = Array.from({ length: entries }, (_, i) => ({ id: i }));
    gc();
    const before = process.memoryUsage();
    const cache = adapter.create(entries);
    for (let i = 0; i < entries; i++) cache.set(keys[i], values[i]);
    gc();
    const after = process.memoryUsage();
    // `external` already includes `arrayBuffers` (typed arrays, Buffers):
    // adding both would count that memory twice.
    const retained = after.heapUsed - before.heapUsed + (after.external - before.external);
    if (cache.get(keys[entries - 1]) === undefined)
      throw new Error('memory scenario lost an entry');
    return { bytesPerEntry: retained / entries, entries };
  },
};

// ── Asynchronous scenarios ──────────────────────────────────────────────────

const ASYNC_SCENARIOS = {
  /** Awaited getOrSet on resident keys: the read-through hit path. */
  async hit(adapter) {
    const entries = 10_000;
    const reads = 500_000;
    const cache = adapter.create(entries);
    try {
      const keys = keyNames(entries);
      for (let i = 0; i < entries; i++) await cache.getOrSet(keys[i], async () => record(i));
      const next = random();
      const order = Int32Array.from({ length: reads }, () => Math.floor(next() * entries));
      let loads = 0;
      const load = async () => {
        loads += 1;
        return record(0);
      };
      for (let i = 0; i < 50_000; i++) await cache.getOrSet(keys[order[i]], load);
      gc();
      const started = performance.now();
      for (let i = 0; i < reads; i++) await cache.getOrSet(keys[order[i]], load);
      const elapsed = performance.now() - started;
      if (loads !== 0) throw new Error(`hit scenario loaded ${loads} times`);
      return { nsPerOp: (elapsed * 1e6) / reads, operations: reads };
    } finally {
      await cache.close();
    }
  },

  /** 10,000 concurrent callers ask for one cold key; the loader takes 20 ms. */
  async herd(adapter) {
    const callers = 10_000;
    const cache = adapter.create(1_000);
    try {
      let loads = 0;
      const load = async () => {
        loads += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return record(7);
      };
      gc();
      const started = performance.now();
      const results = await Promise.allSettled(
        Array.from({ length: callers }, () => cache.getOrSet('cold:key', load)),
      );
      const elapsed = performance.now() - started;
      const fulfilled = results.filter((result) => result.status === 'fulfilled').length;
      return { loaderCalls: loads, callers, fulfilled, wallMs: elapsed };
    } finally {
      await cache.close();
    }
  },

  /** Skewed read-through traffic: hit ratio, loader calls and cost per request. */
  async zipf(adapter) {
    const keySpace = 100_000;
    const capacity = 10_000;
    const length = 300_000;
    const cache = adapter.create(capacity);
    try {
      const keys = keyNames(keySpace);
      const trace = zipfTrace(length, keySpace);
      let loads = 0;
      const value = record(1);
      const load = async () => {
        loads += 1;
        return value;
      };
      gc();
      const started = performance.now();
      for (let i = 0; i < length; i++) await cache.getOrSet(keys[trace[i]], load);
      const elapsed = performance.now() - started;
      return {
        nsPerOp: (elapsed * 1e6) / length,
        operations: length,
        hitRatio: 1 - loads / length,
        loaderCalls: loads,
      };
    } finally {
      await cache.close();
    }
  },
};

// ── Entry point ─────────────────────────────────────────────────────────────

const [kind, scenario] = scenarioName.split(':');
const adapters = kind === 'sync' ? SYNC_ADAPTERS : ASYNC_ADAPTERS;
const scenarios = kind === 'sync' ? SYNC_SCENARIOS : ASYNC_SCENARIOS;
const adapter = adapters[adapterName];
if (!adapter || !scenarios[scenario]) {
  throw new Error(`Unknown scenario or adapter: ${scenarioName} ${adapterName}`);
}
await adapter.init?.();
const result = await scenarios[scenario](adapter);
process.stdout.write(`${JSON.stringify(result)}\n`);
process.exit(0);
