#!/usr/bin/env node
/**
 * Compare builds on the read-through path, side by side in one process:
 * Zipf traffic (as benchmarks/competitors) and misses into a full cache.
 * Rounds are interleaved; the minimum and median of 7 are printed.
 *
 *   npm run build
 *   node scripts/build-baseline.mjs 0.7.0      # or any other build to compare
 *   node --expose-gc benchmarks/ab/read-through.mjs \
 *     before=$PWD/.baseline/0.7.0/dist/index.js after=$PWD/dist/index.js
 *
 * MODE=encoded compares encoded L1s (the default) instead of reference ones.
 */
const builds = [];
for (const pair of process.argv.slice(2).filter((a) => a.includes('='))) {
  const [label, path] = pair.split('=');
  builds.push({ label, lazy: await import(path) });
}
const mode = process.env.MODE ?? 'reference';
function random(seed = 0x2545f491) {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
}
function zipfTrace(length, keys) {
  const next = random();
  const cdf = new Float64Array(keys);
  let total = 0;
  for (let rank = 0; rank < keys; rank++) cdf[rank] = total += 1 / (rank + 1);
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
const value = {
  id: 1,
  email: 'user1@example.com',
  name: 'User 1',
  roles: ['reader', 'writer'],
  createdAt: '2026-01-01T00:00:00.000Z',
  settings: { theme: 'dark', locale: 'en-GB', notifications: true },
  bio: 'x'.repeat(800),
};
const KEYS = 100_000;
const keys = Array.from({ length: KEYS }, (_, i) => `tenant:42:user:${i}`);
const trace = zipfTrace(300_000, KEYS);
const missKeys = Array.from({ length: 200_000 }, (_, i) => `miss:${i}`);

function make(lazy) {
  return new lazy.LazyLayersCache({
    memoryBudget: new lazy.MemoryBudget({ maxMemory: '1GiB', sampleIntervalMs: 0 }),
    ttlMs: 3_600_000,
    logging: { enabled: false },
    inflight: { maxWaiters: 1_000_000 },
    levels: {
      L1: {
        maxEntries: 10_000,
        policy: 's3fifo',
        valueMode: mode,
        freezeValues: false,
        admission: { enabled: false },
        codec: { compression: 'none' },
      },
    },
  });
}
const load = async () => value;
async function zipf(lazy) {
  const cache = make(lazy);
  globalThis.gc?.();
  const started = performance.now();
  for (let i = 0; i < trace.length; i++) await cache.getOrSet(keys[trace[i]], load);
  const ns = ((performance.now() - started) * 1e6) / trace.length;
  await cache.close();
  return ns;
}
async function misses(lazy) {
  const cache = make(lazy);
  for (let i = 0; i < 20_000; i++) await cache.getOrSet(`warm:${i}`, load);
  globalThis.gc?.();
  const started = performance.now();
  for (let i = 0; i < missKeys.length; i++) await cache.getOrSet(missKeys[i], load);
  const ns = ((performance.now() - started) * 1e6) / missKeys.length;
  await cache.close();
  return ns;
}
const results = {};
for (let round = 0; round < 7; round++) {
  for (const { label, lazy } of builds) {
    for (const [name, fn] of [
      ['zipf', zipf],
      ['miss', misses],
    ]) {
      const key = `${name} ${label}`;
      if (results[key] === undefined) results[key] = [];
      results[key].push(await fn(lazy));
    }
  }
}
for (const [key, values] of Object.entries(results)) {
  values.sort((a, b) => a - b);
  console.log(
    `${key.padEnd(18)} min ${values[0].toFixed(0).padStart(6)} ns  median ${values[3].toFixed(0).padStart(6)} ns  (${mode})`,
  );
}
