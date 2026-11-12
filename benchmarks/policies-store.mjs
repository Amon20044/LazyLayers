#!/usr/bin/env node
/**
 * Eviction policies end to end: miss ratio through the real MemoryStore,
 * with admission on (the default) and off.
 *
 * benchmarks/policies.mjs measures each policy on its own. A store also has
 * admission control, which may refuse a new key worth less per byte than the
 * entries it would displace, so this replays the same traces through
 * MemoryStore to confirm the default policy is still the best choice there.
 *
 * Usage:
 *   npm run build
 *   node benchmarks/policies-store.mjs [--quick] [--output=path.json]
 */
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import { distinctKeys, workloads } from './traces.mjs';

const moduleUrl =
  process.env.LAZY_AUDIT_MODULE ?? new URL('../dist/index.js', import.meta.url).href;
const lib = await import(moduleUrl);

const quick = process.argv.includes('--quick');
const outputArgument = process.argv.find((argument) => argument.startsWith('--output='));
const outputPath = outputArgument?.slice('--output='.length);

const REQUESTS = quick ? 60_000 : 200_000;
const KEYS = quick ? 4_000 : 10_000;
const SEED = 0x5eed_c0de;
const CACHE_FRACTIONS = [0.01, 0.05, 0.1, 0.25];
const POLICIES = ['lru', 'sieve', 's3fifo'];
const CONFIGS = POLICIES.flatMap((policy) => [
  { label: `${policy}+admission`, policy, admission: true },
  { label: policy, policy, admission: false },
]);

const payload = { id: 0, title: 'x'.repeat(200), tags: ['a', 'b', 'c'], price: 12.5 };

async function missRatio({ policy, admission }, trace, capacity) {
  const budget = new lib.MemoryBudget({ maxMemory: 1024 ** 3, sampleIntervalMs: 0 });
  const store = new lib.MemoryStore({
    memoryBudget: budget,
    levels: { L1: { maxEntries: capacity, policy, admission: { enabled: admission } } },
  });
  let misses = 0;
  try {
    for (let i = 0; i < trace.length; i++) {
      const key = `item:${trace[i]}`;
      if (store.getSync(key) === undefined) {
        misses += 1;
        await store.set(key, payload);
      }
    }
  } finally {
    store.close();
    budget.close();
  }
  return misses / trace.length;
}

const started = Date.now();
const rows = [];
for (const [workload, generate] of Object.entries(
  workloads({ requests: REQUESTS, keys: KEYS, seed: SEED }),
)) {
  const trace = generate();
  const distinct = distinctKeys(trace);
  for (const cacheFraction of CACHE_FRACTIONS) {
    const capacity = Math.max(4, Math.round(distinct * cacheFraction));
    const row = { workload, cacheFraction, capacity, missRatio: {} };
    for (const config of CONFIGS)
      row.missRatio[config.label] = await missRatio(config, trace, capacity);
    rows.push(row);
  }
  process.stderr.write(`${workload} done\n`);
}

const labels = CONFIGS.map(({ label }) => label);
const summary = Object.fromEntries(
  labels.map((label) => {
    const regrets = rows.map(
      (row) => row.missRatio[label] - Math.min(...labels.map((other) => row.missRatio[other])),
    );
    const againstLru = rows.map((row) => row.missRatio[label] - row.missRatio['lru+admission']);
    return [
      label,
      {
        meanMissRatio: rows.reduce((sum, row) => sum + row.missRatio[label], 0) / rows.length,
        meanRegret: regrets.reduce((sum, value) => sum + value, 0) / rows.length,
        worstRegret: Math.max(...regrets),
        worstAgainstLru: Math.max(...againstLru),
        bestAgainstLru: Math.min(...againstLru),
      },
    ];
  }),
);

const result = {
  metadata: {
    generatedAt: new Date().toISOString(),
    module: moduleUrl,
    node: process.version,
    os: `${os.type()} ${os.release()}`,
    arch: os.arch(),
    cpu: os.cpus()[0]?.model,
    requestsPerTrace: REQUESTS,
    keyUniverse: KEYS,
    seed: SEED,
    quick,
    elapsedMs: Date.now() - started,
  },
  rows,
  summary,
};

if (outputPath) writeFileSync(outputPath, `${JSON.stringify(result, null, 2)}\n`);

const pct = (value) => `${(value * 100).toFixed(2)}%`;
const points = (value) => `${value >= 0 ? '+' : '−'}${Math.abs(value * 100).toFixed(2)}`;
console.log(
  '\n| Configuration | Mean miss ratio | Mean regret | Worst regret | Worst vs LRU | Best vs LRU |',
);
console.log('|---|---:|---:|---:|---:|---:|');
for (const label of labels) {
  const s = summary[label];
  console.log(
    `| \`${label}\` | ${pct(s.meanMissRatio)} | ${(s.meanRegret * 100).toFixed(2)} | ${(s.worstRegret * 100).toFixed(2)} | ${points(s.worstAgainstLru)} | ${points(s.bestAgainstLru)} |`,
  );
}
console.log(`\n| Workload | Cache | ${labels.map((label) => `\`${label}\``).join(' | ')} |`);
console.log(`|---|---:|${labels.map(() => '---:').join('|')}|`);
for (const row of rows) {
  const best = Math.min(...labels.map((label) => row.missRatio[label]));
  const cells = labels.map((label) => {
    const text = pct(row.missRatio[label]);
    return row.missRatio[label] === best ? `**${text}**` : text;
  });
  console.log(`| ${row.workload} | ${pct(row.cacheFraction)} | ${cells.join(' | ')} |`);
}
