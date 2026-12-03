#!/usr/bin/env node
/**
 * Bytes per entry of a MemoryStore holding 100,000 small values, and the
 * per-entry share of each of its arrays. Run one build and policy per
 * process: the first measurement in a process also pays for warm-up.
 *
 *   node --expose-gc benchmarks/ab/memory.mjs <path>/index.js lru
 */
const lazy = await import(process.argv[2] ?? '/Users/apple/Desktop/LazyLayers/dist/index.js');
const N = 100_000;
const keys = Array.from({ length: N }, (_, i) => `tenant:42:user:${i}`);
const values = Array.from({ length: N }, (_, i) => ({ id: i }));
function typedBytes(obj, seen = new Set(), path = '', out = []) {
  if (!obj || typeof obj !== 'object' || seen.has(obj)) return out;
  seen.add(obj);
  for (const [k, v] of Object.entries(obj)) {
    if (ArrayBuffer.isView(v)) out.push([`${path}${k}`, v.byteLength, v.length]);
    else if (Array.isArray(v) && v.length > 1000)
      out.push([`${path}${k}[]`, v.length * 8, v.length]);
    else if (v instanceof Map && v.size > 1000) out.push([`${path}${k}(Map)`, v.size, v.size]);
    else if (v && typeof v === 'object' && !(v instanceof Map) && path.split('.').length < 4)
      typedBytes(v, seen, `${path}${k}.`, out);
  }
  return out;
}
for (const policy of (process.argv[3] ?? 'lru,s3fifo').split(',')) {
  globalThis.gc();
  globalThis.gc();
  const before = process.memoryUsage();
  const store = new lazy.MemoryStore({
    memoryBudget: new lazy.MemoryBudget({ maxMemory: '1GiB', sampleIntervalMs: 0 }),
    ttlMs: 3_600_000,
    levels: {
      L1: {
        maxEntries: N,
        policy,
        valueMode: 'reference',
        freezeValues: false,
        admission: { enabled: false },
      },
    },
  });
  for (let i = 0; i < N; i++) store.set(keys[i], values[i]);
  globalThis.gc();
  globalThis.gc();
  const after = process.memoryUsage();
  const total = (after.heapUsed - before.heapUsed + after.arrayBuffers - before.arrayBuffers) / N;
  console.log(`\n${policy}: ${total.toFixed(1)} bytes/entry`);
  for (const [name, bytes, length] of typedBytes(store))
    console.log(
      `  ${name.padEnd(36)} ${(bytes / N).toFixed(1).padStart(6)} B/entry  (length ${length})`,
    );
  globalThis.__keep = store;
}
