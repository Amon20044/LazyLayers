#!/usr/bin/env node
/**
 * Compare builds on MemoryStore inserts into a full cache, side by side in
 * one process, interleaved, minimum and median of 9 rounds.
 *
 *   node --expose-gc benchmarks/ab/insert.mjs before=<path>/index.js after=<path>/index.js \
 *     [policy:s3fifo|lru|sieve] [mode:reference|encoded]
 */
const pairs = process.argv.slice(2).filter((a) => a.includes('='));
const policy = process.argv.find((a) => a.startsWith('policy:'))?.slice(7) ?? 's3fifo';
const mode = process.argv.find((a) => a.startsWith('mode:'))?.slice(5) ?? 'reference';
const builds = [];
for (const pair of pairs) {
  const [label, path] = pair.split('=');
  builds.push({ label, lazy: await import(path) });
}
const record = (id) => ({
  id,
  email: `user${id}@example.com`,
  name: `User ${id}`,
  roles: ['reader', 'writer'],
  createdAt: '2026-01-01T00:00:00.000Z',
  settings: { theme: 'dark', locale: 'en-GB', notifications: true },
  bio: 'x'.repeat(800),
});
const capacity = 10_000;
const writes = 300_000;
const keys = Array.from({ length: writes + capacity }, (_, i) => `tenant:42:user:${i}`);
const value = record(1);
function run(lazy) {
  const store = new lazy.MemoryStore({
    memoryBudget: new lazy.MemoryBudget({ maxMemory: '1GiB', sampleIntervalMs: 0 }),
    ttlMs: 3_600_000,
    levels: {
      L1: {
        maxEntries: capacity,
        policy,
        valueMode: mode,
        freezeValues: false,
        admission: { enabled: false },
        codec: { compression: 'none' },
      },
    },
  });
  const put = (store.setSync ?? store.set).bind(store);
  for (let i = 0; i < capacity; i++) put(keys[i], value);
  globalThis.gc?.();
  const started = performance.now();
  for (let i = capacity; i < capacity + writes; i++) put(keys[i], value);
  const ns = ((performance.now() - started) * 1e6) / writes;
  store.close?.();
  return ns;
}
const samples = Object.fromEntries(builds.map((b) => [b.label, []]));
for (let round = 0; round < 9; round++) for (const b of builds) samples[b.label].push(run(b.lazy));
for (const [label, values] of Object.entries(samples)) {
  values.sort((a, b) => a - b);
  console.log(
    `${label.padEnd(10)} min ${values[0].toFixed(0)} ns  median ${values[4].toFixed(0)} ns  (${policy}, ${mode})`,
  );
}
