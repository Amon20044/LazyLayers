#!/usr/bin/env node
/**
 * Eviction policy matrix: miss ratio and CPU cost.
 *
 * Part 1 replays synthetic traces through each policy at several cache sizes
 * and reports the miss ratio, next to the offline optimum (Bélády: evict the
 * key needed furthest in the future), which no real policy can beat.
 *
 * Part 2 measures CPU per request through the real MemoryStore, including
 * encoding, decoding and byte accounting, at one cache size per workload.
 *
 * Usage:
 *   npm run build
 *   node --expose-gc benchmarks/policies.mjs [--quick] [--output=path.json]
 *
 * Traces are generated from a fixed seed, so every run sees identical inputs.
 */
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import { performance } from 'node:perf_hooks';

const moduleUrl =
  process.env.LAZY_AUDIT_MODULE ?? new URL('../dist/index.js', import.meta.url).href;
const lib = await import(moduleUrl);

const quick = process.argv.includes('--quick');
const outputArgument = process.argv.find((argument) => argument.startsWith('--output='));
const outputPath = outputArgument?.slice('--output='.length);

const REQUESTS = quick ? 60_000 : 400_000;
const KEYS = quick ? 4_000 : 20_000;
const CACHE_FRACTIONS = [0.001, 0.01, 0.05, 0.1, 0.25];
const CPU_FRACTION = 0.1;
const CPU_REPEATS = quick ? 3 : 7;
const SEED = 0x5eed_c0de;
const NEVER_AGAIN = 2 ** 31 - 1;

const POLICIES = [
  { label: 'lru', factory: lib.lruPolicy() },
  { label: 'sieve', factory: lib.sievePolicy() },
  { label: 'sieve-k3', factory: lib.sievePolicy({ maxVisits: 3 }) },
  { label: 's3fifo', factory: lib.s3fifoPolicy() },
  { label: 's3fifo-p2', factory: lib.s3fifoPolicy({ promoteAfterHits: 2 }) },
  { label: 'fifo', factory: lib.fifoPolicy() },
];

// ── Traces ──────────────────────────────────────────────────────────────────

function random(seed) {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
}

function zipfSampler(keys, alpha, next) {
  const cdf = new Float64Array(keys);
  let total = 0;
  for (let rank = 0; rank < keys; rank++) {
    total += 1 / (rank + 1) ** alpha;
    cdf[rank] = total;
  }
  return () => {
    const target = next() * total;
    let low = 0;
    let high = keys - 1;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (cdf[middle] < target) low = middle + 1;
      else high = middle;
    }
    return low;
  };
}

/** Each workload returns an Int32Array of key ids. */
const WORKLOADS = {
  'zipf-0.6': () => fromSampler(zipfSampler(KEYS, 0.6, random(SEED))),
  'zipf-0.8': () => fromSampler(zipfSampler(KEYS, 0.8, random(SEED))),
  'zipf-1.0': () => fromSampler(zipfSampler(KEYS, 1.0, random(SEED))),
  'zipf-1.2': () => fromSampler(zipfSampler(KEYS, 1.2, random(SEED))),
  uniform: () => {
    const next = random(SEED);
    return fromSampler(() => Math.floor(next() * KEYS));
  },
  // A popular working set with a steady stream of keys seen exactly once.
  'zipf+one-hit-wonders': () => {
    const next = random(SEED);
    const hot = zipfSampler(KEYS, 1.0, next);
    let fresh = KEYS;
    return fromSampler(() => (next() < 0.3 ? fresh++ : hot()));
  },
  // Long sequential scans interleaved with a popular working set.
  'zipf+scans': () => {
    const next = random(SEED);
    const hot = zipfSampler(KEYS, 1.0, next);
    let scan = 0;
    let scanning = 0;
    return fromSampler(() => {
      if (scanning === 0 && next() < 0.001) scanning = KEYS / 2;
      if (scanning > 0) {
        scanning -= 1;
        return KEYS + (scan++ % (KEYS * 4));
      }
      return hot();
    });
  },
  // A loop slightly larger than most cache sizes: the classic LRU failure.
  loop: () => fromSampler(counter((i) => i % Math.floor(KEYS / 2))),
  // Popular keys change every 10% of the trace.
  'shifting-hot-set': () => {
    const next = random(SEED);
    const hot = zipfSampler(KEYS / 4, 1.0, next);
    return fromSampler(counter((i) => Math.floor(i / (REQUESTS / 10)) * (KEYS / 4) + hot()));
  },
};

function counter(map) {
  let i = 0;
  return () => map(i++);
}

function fromSampler(sample) {
  const trace = new Int32Array(REQUESTS);
  for (let i = 0; i < REQUESTS; i++) trace[i] = sample();
  return trace;
}

function distinctKeys(trace) {
  return new Set(trace).size;
}

// ── Miss ratio through a policy ─────────────────────────────────────────────

function policyMissRatio(factory, trace, capacity) {
  const policy = factory(capacity + 1);
  const slotByKey = new Map();
  const keyBySlot = new Int32Array(capacity + 1);
  const free = [];
  for (let slot = capacity; slot >= 1; slot--) free.push(slot);
  const never = () => false;
  let misses = 0;

  for (let i = 0; i < trace.length; i++) {
    const key = trace[i];
    const slot = slotByKey.get(key);
    if (slot !== undefined) {
      policy.onHit(slot);
      continue;
    }
    misses += 1;
    if (free.length === 0) {
      const victim = policy.selectVictim(never);
      policy.onRemove(victim);
      slotByKey.delete(keyBySlot[victim]);
      free.push(victim);
    }
    const target = free.pop();
    keyBySlot[target] = key;
    slotByKey.set(key, target);
    policy.onInsert(target, key);
  }
  return misses / trace.length;
}

/** Bélády's offline optimum, using a max-heap on next use with lazy deletion. */
function optimalMissRatio(trace, capacity) {
  const nextUse = new Int32Array(trace.length);
  const seen = new Map();
  for (let i = trace.length - 1; i >= 0; i--) {
    // A key never used again gets the largest next-use time, so it is evicted first.
    nextUse[i] = seen.get(trace[i]) ?? NEVER_AGAIN;
    seen.set(trace[i], i);
  }

  const residentNext = new Map();
  const heapNext = [];
  const heapKey = [];
  const push = (next, key) => {
    heapNext.push(next);
    heapKey.push(key);
    let index = heapNext.length - 1;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (heapNext[parent] >= heapNext[index]) break;
      swap(parent, index);
      index = parent;
    }
  };
  const pop = () => {
    const top = heapKey[0];
    const topNext = heapNext[0];
    const lastNext = heapNext.pop();
    const lastKey = heapKey.pop();
    if (heapNext.length > 0) {
      heapNext[0] = lastNext;
      heapKey[0] = lastKey;
      let index = 0;
      for (;;) {
        const left = index * 2 + 1;
        const right = left + 1;
        let largest = index;
        if (left < heapNext.length && heapNext[left] > heapNext[largest]) largest = left;
        if (right < heapNext.length && heapNext[right] > heapNext[largest]) largest = right;
        if (largest === index) break;
        swap(largest, index);
        index = largest;
      }
    }
    return [top, topNext];
  };
  const swap = (a, b) => {
    [heapNext[a], heapNext[b]] = [heapNext[b], heapNext[a]];
    [heapKey[a], heapKey[b]] = [heapKey[b], heapKey[a]];
  };

  let misses = 0;
  for (let i = 0; i < trace.length; i++) {
    const key = trace[i];
    if (residentNext.has(key)) {
      residentNext.set(key, nextUse[i]);
      push(nextUse[i], key);
      continue;
    }
    misses += 1;
    if (residentNext.size === capacity) {
      for (;;) {
        const [victim, next] = pop();
        // Skip heap entries made stale by a later access to the same key.
        if (residentNext.get(victim) === next) {
          residentNext.delete(victim);
          break;
        }
      }
    }
    residentNext.set(key, nextUse[i]);
    push(nextUse[i], key);
  }
  return misses / trace.length;
}

// ── CPU of the policy alone ─────────────────────────────────────────────────

/** Median wall time per request of the policy bookkeeping, without encoding or the store. */
function policyOnlyCost(factory, trace, capacity) {
  const samples = [];
  for (let repeat = 0; repeat < CPU_REPEATS; repeat++) {
    const started = performance.now();
    policyMissRatio(factory, trace, capacity);
    samples.push(((performance.now() - started) * 1e6) / trace.length);
  }
  samples.sort((a, b) => a - b);
  return samples[Math.floor(samples.length / 2)];
}

// ── CPU through MemoryStore ─────────────────────────────────────────────────

async function storeCpu(policyFactory, trace, capacity) {
  const keyNames = new Map();
  const name = (id) => {
    let value = keyNames.get(id);
    if (value === undefined) {
      value = `tenant:42:item:${id}`;
      keyNames.set(id, value);
    }
    return value;
  };
  const payload = { id: 0, title: 'x'.repeat(200), tags: ['a', 'b', 'c'], price: 12.5 };
  const samples = [];
  let misses = 0;

  for (let repeat = 0; repeat < CPU_REPEATS; repeat++) {
    const budget = new lib.MemoryBudget({ maxMemory: 1024 * 1024 * 1024, sampleIntervalMs: 0 });
    const store = new lib.MemoryStore({
      memoryBudget: budget,
      levels: {
        L1: { maxEntries: capacity, policy: policyFactory, admission: { enabled: false } },
      },
    });
    globalThis.gc?.();
    misses = 0;
    const cpuStart = process.cpuUsage();
    const started = performance.now();
    for (let i = 0; i < trace.length; i++) {
      const key = name(trace[i]);
      if (store.getSync(key) === undefined) {
        misses += 1;
        await store.set(key, payload);
      }
    }
    const elapsedMs = performance.now() - started;
    const cpu = process.cpuUsage(cpuStart);
    samples.push({ elapsedMs, cpuMs: (cpu.user + cpu.system) / 1000 });
    store.close();
    budget.close();
  }

  samples.sort((a, b) => a.cpuMs - b.cpuMs);
  const median = samples[Math.floor(samples.length / 2)];
  return {
    nsPerRequest: (median.cpuMs * 1e6) / trace.length,
    wallNsPerRequest: (median.elapsedMs * 1e6) / trace.length,
    missRatio: misses / trace.length,
    repeats: CPU_REPEATS,
  };
}

// ── Run ─────────────────────────────────────────────────────────────────────

const started = Date.now();
const rows = [];

for (const [workload, generate] of Object.entries(WORKLOADS)) {
  const trace = generate();
  const distinct = distinctKeys(trace);
  const sizes = CACHE_FRACTIONS.map((fraction) => Math.max(2, Math.round(distinct * fraction)));

  for (const [index, capacity] of sizes.entries()) {
    const row = {
      workload,
      distinctKeys: distinct,
      cacheFraction: CACHE_FRACTIONS[index],
      capacity,
      optimal: optimalMissRatio(trace, capacity),
      missRatio: {},
    };
    for (const { label, factory } of POLICIES) {
      row.missRatio[label] = policyMissRatio(factory, trace, capacity);
    }
    rows.push(row);
  }

  const cpuCapacity = Math.max(2, Math.round(distinct * CPU_FRACTION));
  const cpu = { workload, capacity: cpuCapacity, policies: {} };
  for (const { label, factory } of POLICIES) {
    cpu.policies[label] = {
      ...(await storeCpu(factory, trace, cpuCapacity)),
      policyOnlyNsPerRequest: policyOnlyCost(factory, trace, cpuCapacity),
    };
  }
  rows.push({ ...cpu, kind: 'cpu' });
  process.stderr.write(`${workload} done\n`);
}

const result = {
  metadata: {
    generatedAt: new Date().toISOString(),
    module: moduleUrl,
    node: process.version,
    v8: process.versions.v8,
    os: `${os.type()} ${os.release()}`,
    arch: os.arch(),
    cpu: os.cpus()[0]?.model,
    requestsPerTrace: REQUESTS,
    keyUniverse: KEYS,
    seed: SEED,
    quick,
    elapsedMs: Date.now() - started,
  },
  missRatio: rows.filter((row) => row.kind !== 'cpu'),
  cpu: rows.filter((row) => row.kind === 'cpu'),
};

if (outputPath) writeFileSync(outputPath, `${JSON.stringify(result, null, 2)}\n`);
printTables(result);

function printTables({ missRatio, cpu }) {
  const labels = POLICIES.map(({ label }) => label);
  const pct = (value) => `${(value * 100).toFixed(2)}%`;
  console.log(`\n| Workload | Cache | Optimal | ${labels.join(' | ')} |`);
  console.log(`|---|---:|---:|${labels.map(() => '---:').join('|')}|`);
  for (const row of missRatio) {
    const best = Math.min(...labels.map((label) => row.missRatio[label]));
    const cells = labels.map((label) => {
      const text = pct(row.missRatio[label]);
      return row.missRatio[label] === best ? `**${text}**` : text;
    });
    console.log(
      `| ${row.workload} | ${pct(row.cacheFraction)} | ${pct(row.optimal)} | ${cells.join(' | ')} |`,
    );
  }
  console.log('\nCPU per request: policy bookkeeping alone / through MemoryStore (ns)');
  console.log(`\n| Workload | Cache entries | ${labels.join(' | ')} |`);
  console.log(`|---|---:|${labels.map(() => '---:').join('|')}|`);
  for (const row of cpu) {
    const cells = labels.map((label) => {
      const { policyOnlyNsPerRequest, nsPerRequest } = row.policies[label];
      return `${policyOnlyNsPerRequest.toFixed(0)} / ${nsPerRequest.toFixed(0)}`;
    });
    console.log(`| ${row.workload} | ${row.capacity} | ${cells.join(' | ')} |`);
  }
}
