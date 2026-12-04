// One million HTTP requests against a small user API, with and without LazyLayers.
//
//   docker run -d --rm --name ll-stress-redis -p 127.0.0.1:6390:6379 --cpus 1 --memory 256m redis:7-alpine
//   npm run build
//   node benchmarks/api-stress.mjs                 # both modes, 1,000,000 requests each
//   STRESS_MODES=lazylayers STRESS_REQUESTS=200000 node benchmarks/api-stress.mjs
//
// Three kinds of process, so the numbers for the API are not mixed with the load generator's:
//   - the API server: node:http, GET /users/:id and PUT /users/:id, one process, one event loop
//   - a simulated database: a pool of DB_POOL connections, each query holds one for DB_MS
//   - LOADERS load-generator processes, keep-alive connections, Zipf-distributed user ids
// The server samples process.cpuUsage() and process.memoryUsage() every 250 ms.
// Everything runs on one machine, so the generator competes with the server for CPU.

import { fork } from 'node:child_process';
import { createServer } from 'node:http';
import os from 'node:os';
import { writeFileSync, mkdirSync } from 'node:fs';

const env = (name, fallback) => Number(process.env[name] ?? fallback);
const CFG = {
  requests: env('STRESS_REQUESTS', 1_000_000),
  keys: env('STRESS_KEYS', 100_000),
  zipf: env('STRESS_ZIPF', 0.99),
  writeRatio: env('STRESS_WRITE_RATIO', 0.01),
  loaders: env('STRESS_LOADERS', 4),
  connections: env('STRESS_CONNECTIONS', 64), // per load-generator process
  dbPool: env('STRESS_DB_POOL', 10),
  dbMs: env('STRESS_DB_MS', 2),
  l1Entries: env('STRESS_L1_ENTRIES', 20_000),
  redisUrl: process.env.STRESS_REDIS_URL ?? 'redis://127.0.0.1:6390',
};
const role = process.argv[2] ?? 'main';

/* ── The simulated database: a fixed pool, every query holds a connection for DB_MS ── */

function database() {
  let free = CFG.dbPool;
  const waiting = [];
  const stats = { queries: 0, reads: 0, writes: 0, maxWaiting: 0 };
  const acquire = () =>
    free > 0
      ? (free--, Promise.resolve())
      : new Promise((resolve) => {
          waiting.push(resolve);
          if (waiting.length > stats.maxWaiting) stats.maxWaiting = waiting.length;
        });
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else free++;
  };
  const query = async (kind, id) => {
    await acquire();
    stats.queries++;
    stats[kind]++;
    try {
      await new Promise((r) => setTimeout(r, CFG.dbMs));
      return {
        id,
        name: `User ${id}`,
        email: `user${id}@example.com`,
        plan: id % 7 === 0 ? 'pro' : 'free',
        createdAt: '2026-01-01T00:00:00.000Z',
        settings: { theme: 'dark', locale: 'en-GB', notifications: { email: true, push: false } },
        tags: ['beta', 'newsletter', `cohort-${id % 12}`],
      };
    } finally {
      release();
    }
  };
  return { query, stats };
}

/* ── API server ──────────────────────────────────────────────────────────────────── */

async function server(mode) {
  process.env.NODE_ENV = 'production';
  const db = database();
  const hits = { joined: 0 };
  let cache;
  if (mode === 'lazylayers') {
    const { setupCache } = await import('../dist/index.js');
    cache = await setupCache({
      namespace: `stress-${process.pid}`,
      redis: { url: CFG.redisUrl, eventBus: false },
      levels: { L1: { maxEntries: CFG.l1Entries, maxMemory: '64MB' } },
    });
    cache.on((e) => {
      if (e.type === 'hit') hits[e.level] = (hits[e.level] ?? 0) + 1;
      else if (e.type === 'inflight:reuse') hits.joined++;
    });
  }
  const read = (id) =>
    cache
      ? cache.getOrSet(`user:${id}`, () => db.query('reads', id), { ttl: '10m' })
      : db.query('reads', id);
  const write = async (id) => {
    await db.query('writes', id);
    if (cache) await cache.delete(`user:${id}`);
  };

  let served = 0;
  let errors = 0;
  let errorKinds = {};
  const http = createServer((req, res) => {
    const id = Number(req.url.slice(7));
    const work = req.method === 'PUT' ? write(id).then(() => ({ ok: true })) : read(id);
    work.then(
      (body) => {
        served++;
        const json = JSON.stringify(body);
        res.writeHead(200, {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(json),
        });
        res.end(json);
      },
      (err) => {
        errors++;
        const kind = err?.name ?? 'Error';
        errorKinds[kind] = (errorKinds[kind] ?? 0) + 1;
        res.writeHead(500).end();
      },
    );
  });
  http.keepAliveTimeout = 60_000;
  await new Promise((r) => http.listen(0, '127.0.0.1', r));

  // Sampling: CPU as % of one core over each 250 ms window, memory at each tick.
  const samples = [];
  let sampler;
  let started;
  let cpu0;
  const start = () => {
    served = 0;
    errors = 0;
    errorKinds = {};
    Object.assign(db.stats, { queries: 0, reads: 0, writes: 0, maxWaiting: 0 });
    for (const k of Object.keys(hits)) hits[k] = 0;
    started = performance.now();
    cpu0 = process.cpuUsage();
    let lastCpu = cpu0;
    let lastAt = started;
    sampler = setInterval(() => {
      const now = performance.now();
      const c = process.cpuUsage();
      const used = c.user - lastCpu.user + (c.system - lastCpu.system);
      const m = process.memoryUsage();
      samples.push({
        t: Math.round(now - started),
        cpuPct: +((used / 1000 / (now - lastAt)) * 100).toFixed(1),
        rssMB: +(m.rss / 2 ** 20).toFixed(1),
        heapMB: +(m.heapUsed / 2 ** 20).toFixed(1),
        served,
      });
      lastCpu = c;
      lastAt = now;
    }, 250);
  };
  const stop = async () => {
    clearInterval(sampler);
    const ms = performance.now() - started;
    const c = process.cpuUsage(cpu0);
    if (cache) await cache.close();
    const cpuPcts = samples.map((s) => s.cpuPct).sort((a, b) => a - b);
    return {
      wallMs: Math.round(ms),
      served,
      errors,
      errorKinds,
      cpu: {
        userMs: Math.round(c.user / 1000),
        systemMs: Math.round(c.system / 1000),
        avgPctOfOneCore: +(((c.user + c.system) / 1000 / ms) * 100).toFixed(1),
        p95PctOfOneCore: cpuPcts[Math.floor(cpuPcts.length * 0.95)] ?? 0,
        microsPerRequest: +((c.user + c.system) / served).toFixed(1),
      },
      memory: {
        peakRssMB: Math.max(...samples.map((s) => s.rssMB)),
        peakHeapMB: Math.max(...samples.map((s) => s.heapMB)),
        endRssMB: samples.at(-1)?.rssMB ?? 0,
      },
      db: { ...db.stats },
      hits: { ...hits },
      samples,
    };
  };

  process.on('message', async (msg) => {
    if (msg === 'start') start();
    if (msg === 'stop') {
      process.send({ result: await stop() });
      http.close();
      setTimeout(() => process.exit(0), 50);
    }
  });
  process.send({ port: http.address().port });
}

/* ── Load generator ──────────────────────────────────────────────────────────────── */

function zipfSampler(n, s, seed) {
  const cdf = new Float64Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) cdf[i] = sum += 1 / (i + 1) ** s;
  for (let i = 0; i < n; i++) cdf[i] /= sum;
  let x = seed >>> 0 || 1;
  const rnd = () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
  return {
    rnd,
    next() {
      const u = rnd();
      let lo = 0;
      let hi = n - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cdf[mid] < u) lo = mid + 1;
        else hi = mid;
      }
      return lo + 1;
    },
  };
}

async function loader(port, count, seed) {
  const { Pool } = await import('undici');
  const pool = new Pool(`http://127.0.0.1:${port}`, {
    connections: CFG.connections,
    pipelining: 1,
    keepAliveTimeout: 60_000,
  });
  const z = zipfSampler(CFG.keys, CFG.zipf, seed);
  // Latency histogram in 10 µs buckets up to 2 s.
  const hist = new Uint32Array(200_001);
  let sent = 0;
  let failed = 0;
  const reasons = {};
  const one = async () => {
    while (sent < count) {
      sent++;
      const id = z.next();
      const write = z.rnd() < CFG.writeRatio;
      const t0 = performance.now();
      try {
        const { statusCode, body } = await pool.request({
          path: `/users/${id}`,
          method: write ? 'PUT' : 'GET',
        });
        await body.dump();
        if (statusCode !== 200) {
          failed++;
          reasons[statusCode] = (reasons[statusCode] ?? 0) + 1;
        }
      } catch (err) {
        failed++;
        reasons[err.code ?? err.name] = (reasons[err.code ?? err.name] ?? 0) + 1;
      }
      hist[Math.min(200_000, Math.round((performance.now() - t0) * 100))]++;
    }
  };
  await Promise.all(Array.from({ length: CFG.connections }, one));
  await pool.close();
  process.send({ hist: Array.from(hist), failed, reasons, cpu: process.cpuUsage() });
}

/* ── Orchestrator ────────────────────────────────────────────────────────────────── */

function child(args) {
  const p = fork(new URL(import.meta.url), args, {
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  const next = () => new Promise((resolve) => p.once('message', resolve));
  return { p, next };
}

function percentile(hist, total, q) {
  let seen = 0;
  const want = total * q;
  for (let i = 0; i < hist.length; i++) {
    seen += hist[i];
    if (seen >= want) return +(i / 100).toFixed(2);
  }
  return Infinity;
}

async function run(mode) {
  const srv = child(['server', mode]);
  const { port } = await srv.next();
  // Warm-up: 5,000 requests so JIT and sockets settle; they are not counted.
  const warm = child(['loader', port, 5_000, 7]);
  await warm.next();
  srv.p.send('start');
  const t0 = performance.now();
  const per = Math.ceil(CFG.requests / CFG.loaders);
  const gens = Array.from({ length: CFG.loaders }, (_, i) =>
    child(['loader', port, per, 1000 + i]),
  );
  const parts = await Promise.all(gens.map((g) => g.next()));
  const wallMs = performance.now() - t0;
  srv.p.send('stop');
  const { result } = await srv.next();

  const hist = new Array(200_001).fill(0);
  for (const part of parts) {
    for (let i = 0; i < part.hist.length; i++) hist[i] += part.hist[i];
  }
  const total = hist.reduce((a, b) => a + b, 0);
  const reads = result.served - result.db.writes;
  return {
    mode,
    requests: total,
    failed: parts.reduce((a, p) => a + p.failed, 0),
    failures: parts.map((p) => p.reasons),
    wallMs: Math.round(wallMs),
    rps: Math.round(total / (wallMs / 1000)),
    latencyMs: {
      p50: percentile(hist, total, 0.5),
      p90: percentile(hist, total, 0.9),
      p99: percentile(hist, total, 0.99),
      p999: percentile(hist, total, 0.999),
    },
    hitsByLayer: result.hits,
    dbQueries: result.db.queries,
    dbReads: result.db.reads,
    dbWrites: result.db.writes,
    readsServedWithoutDb:
      mode === 'lazylayers' ? +(1 - result.db.reads / Math.max(1, reads)).toFixed(4) : 0,
    server: result,
    loaderCpuMs: parts.map((p) => Math.round((p.cpu.user + p.cpu.system) / 1000)),
  };
}

if (role === 'server') await server(process.argv[3]);
else if (role === 'loader')
  await loader(Number(process.argv[3]), Number(process.argv[4]), Number(process.argv[5]));
else {
  const modes = (process.env.STRESS_MODES ?? 'lazylayers,no-cache').split(',');
  const runs = [];
  for (const mode of modes) {
    console.log(`\n${mode}: ${CFG.requests.toLocaleString()} requests …`);
    const r = await run(mode);
    runs.push(r);
    console.log(
      `  ${r.rps.toLocaleString()} req/s  p50 ${r.latencyMs.p50} ms  p99 ${r.latencyMs.p99} ms  ` +
        `db ${r.dbQueries.toLocaleString()} queries  cpu avg ${r.server.cpu.avgPctOfOneCore}% of a core  ` +
        `peak rss ${r.server.memory.peakRssMB} MB  failed ${r.failed}`,
    );
  }
  const out =
    process.env.STRESS_OUTPUT ??
    new URL('./results/8.0.0/api-stress.json', import.meta.url).pathname;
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
          platform: `${os.platform()} ${os.release()}`,
          config: CFG,
          notes:
            'One API server process; simulated database with a fixed connection pool; Redis 7 in Docker; load generators on the same machine.',
        },
        runs,
      },
      null,
      2,
    ),
  );
  console.log(`\nwrote ${out}`);
}
