// One million callers ask for the same cold key at once. How many database queries run?
//
//   docker run -d --rm --name ll-stress-redis -p 127.0.0.1:6390:6379 --cpus 1 --memory 256m redis:7-alpine
//   npm run build
//   node benchmarks/herd-million.mjs
//
// Two runs:
//   in-process   one process, HERD_CALLERS concurrent getOrSet on one cold key
//   distributed  HERD_PROCESSES processes sharing Redis (lease + event bus), HERD_CALLERS split
//                between them, released at the same moment
// The loader stands in for a database query: it counts itself and waits HERD_LOADER_MS.
// Every caller checks it got the value from the single load (same loadId).
// `inflight.maxWaiters` is raised to the callers per process; the default of 10,000 bounds memory
// and rejects the rest with InflightOverloadError.

import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';

const env = (name, fallback) => Number(process.env[name] ?? fallback);
const CFG = {
  callers: env('HERD_CALLERS', 1_000_000),
  processes: env('HERD_PROCESSES', 10),
  loaderMs: env('HERD_LOADER_MS', 25),
  redisUrl: process.env.HERD_REDIS_URL ?? 'redis://127.0.0.1:6390',
};
const role = process.argv[2] ?? 'main';

async function herd(cache, n, key, loader) {
  const t0 = performance.now();
  const settled = await Promise.allSettled(
    Array.from({ length: n }, () => cache.getOrSet(key, loader)),
  );
  const ms = performance.now() - t0;
  const ids = new Set();
  const errors = {};
  for (const s of settled) {
    if (s.status === 'fulfilled') ids.add(s.value?.loadId);
    else errors[s.reason?.name ?? 'Error'] = (errors[s.reason?.name ?? 'Error'] ?? 0) + 1;
  }
  return {
    ms,
    fulfilled: settled.filter((s) => s.status === 'fulfilled').length,
    loadIds: [...ids],
    errors,
  };
}

function makeLoader(stats) {
  return async () => {
    stats.loaderCalls++;
    await new Promise((r) => setTimeout(r, CFG.loaderMs));
    return { loadId: randomUUID(), id: 1, name: 'Ada Lovelace', plan: 'pro' };
  };
}

/* ── One process ── */
async function inProcess() {
  process.env.NODE_ENV = 'production';
  const { LazyLayersCache } = await import('../dist/index.js');
  const cache = new LazyLayersCache({ inflight: { maxWaiters: CFG.callers } });
  const stats = { loaderCalls: 0 };
  const cpu0 = process.cpuUsage();
  const r = await herd(cache, CFG.callers, 'user:1', makeLoader(stats));
  const cpu = process.cpuUsage(cpu0);
  const rssMB = +(process.memoryUsage().rss / 2 ** 20).toFixed(1);
  await cache.close();
  return {
    mode: 'in-process',
    callers: CFG.callers,
    loaderCalls: stats.loaderCalls,
    servedFromOneLoad: r.loadIds.length === 1 ? r.fulfilled - stats.loaderCalls : null,
    fulfilled: r.fulfilled,
    distinctValues: r.loadIds.length,
    errors: r.errors,
    allServedMs: +r.ms.toFixed(1),
    cpuMs: Math.round((cpu.user + cpu.system) / 1000),
    rssMBAfter: rssMB,
  };
}

/* ── Many processes sharing Redis ── */
async function worker(namespace, n) {
  process.env.NODE_ENV = 'production';
  const { setupCache } = await import('../dist/index.js');
  const cache = await setupCache({
    namespace,
    redis: { url: CFG.redisUrl },
    inflight: { maxWaiters: n },
  });
  const stats = { loaderCalls: 0 };
  process.send({ ready: true });
  await new Promise((r) => process.once('message', r));
  const cpu0 = process.cpuUsage();
  const r = await herd(cache, n, 'user:1', makeLoader(stats));
  const cpu = process.cpuUsage(cpu0);
  const rssMB = +(process.memoryUsage().rss / 2 ** 20).toFixed(1);
  await cache.close();
  process.send({
    ...r,
    loaderCalls: stats.loaderCalls,
    cpuMs: Math.round((cpu.user + cpu.system) / 1000),
    rssMB,
  });
  setTimeout(() => process.exit(0), 50);
}

async function distributed() {
  const namespace = `herd-${Date.now()}`;
  const per = Math.ceil(CFG.callers / CFG.processes);
  const kids = Array.from({ length: CFG.processes }, () =>
    fork(new URL(import.meta.url), ['worker', namespace, String(per)], {
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    }),
  );
  const next = (p) => new Promise((resolve) => p.once('message', resolve));
  await Promise.all(kids.map(next));
  const t0 = performance.now();
  const results = kids.map(next);
  for (const k of kids) k.send('go');
  const parts = await Promise.all(results);
  const wallMs = performance.now() - t0;
  const loadIds = new Set(parts.flatMap((p) => p.loadIds));
  const fulfilled = parts.reduce((a, p) => a + p.fulfilled, 0);
  const loaderCalls = parts.reduce((a, p) => a + p.loaderCalls, 0);
  const errors = {};
  for (const p of parts)
    for (const [k, v] of Object.entries(p.errors)) errors[k] = (errors[k] ?? 0) + v;
  return {
    mode: 'distributed',
    processes: CFG.processes,
    callers: per * CFG.processes,
    loaderCalls,
    servedFromOneLoad: loadIds.size === 1 ? fulfilled - loaderCalls : null,
    fulfilled,
    distinctValues: loadIds.size,
    errors,
    allServedMs: +wallMs.toFixed(1),
    slowestProcessMs: +Math.max(...parts.map((p) => p.ms)).toFixed(1),
    cpuMsPerProcess: parts.map((p) => p.cpuMs),
    rssMBPerProcess: parts.map((p) => p.rssMB),
  };
}

if (role === 'worker') await worker(process.argv[3], Number(process.argv[4]));
else {
  const modes = (process.env.HERD_MODES ?? 'in-process,distributed').split(',');
  const runs = [];
  for (const m of modes) {
    const r = m === 'in-process' ? await inProcess() : await distributed();
    runs.push(r);
    console.log(
      `${r.mode.padEnd(12)} callers=${r.callers.toLocaleString()}  loaderCalls=${r.loaderCalls}  ` +
        `distinctValues=${r.distinctValues}  fulfilled=${r.fulfilled.toLocaleString()}  ` +
        `allServed=${r.allServedMs} ms  errors=${JSON.stringify(r.errors)}`,
    );
  }
  const out =
    process.env.HERD_OUTPUT ??
    new URL('./results/8.0.0/herd-million.json', import.meta.url).pathname;
  mkdirSync(new URL('.', `file://${out}`).pathname, { recursive: true });
  writeFileSync(
    out,
    JSON.stringify(
      {
        metadata: {
          date: new Date().toISOString(),
          node: process.version,
          cpu: os.cpus()[0]?.model,
          cpus: os.cpus().length,
          memoryGB: Math.round(os.totalmem() / 2 ** 30),
          config: CFG,
          notes:
            'Redis 7 in Docker capped at 1 CPU; all processes on one machine; loader is a timer standing in for a query.',
        },
        runs,
      },
      null,
      2,
    ),
  );
  console.log(`wrote ${out}`);
}
