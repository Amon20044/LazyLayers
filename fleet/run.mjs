#!/usr/bin/env node
/**
 * Fleet fault tests: several cache servers, each its own Node process in its
 * own container, against standalone Redis, Sentinel and Redis Cluster, with
 * real faults (pause, stop, kill) injected while traffic runs.
 *
 *   npm run build
 *   node fleet/run.mjs                 # every scenario
 *   node fleet/run.mjs steady stampede # some
 *   node fleet/run.mjs --down          # remove the fleet's containers
 *
 * Only containers of the `lazy-layers-fleet` Compose project are touched, and
 * faults only target the services listed in FAULT_TARGETS.
 */
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = 'lazy-layers-fleet';
const compose = ['compose', '-p', PROJECT, '-f', path.join(root, 'docker-compose.yml')];
// Any cluster node: after a failover, a former replica is the primary to stop.
const FAULT_TARGETS = new Set([
  'redis',
  'redis-primary',
  'redis-replica',
  ...[1, 2, 3, 4, 5, 6].map((n) => `cluster-${n}`),
]);
const TOPOLOGY_SERVICES = {
  standalone: ['origin', 'redis'],
  sentinel: ['origin', 'redis-primary', 'redis-replica', 'sentinel-1', 'sentinel-2', 'sentinel-3'],
  cluster: ['origin', ...[1, 2, 3, 4, 5, 6].map((n) => `cluster-${n}`)],
};

const traffic = { durationMs: 20_000, concurrency: 32, keys: 20_000, writeRatio: 0.01 };

/** Each scenario: topology, servers, the servers' config, faults at ms after start, and checks. */
const SCENARIOS = {
  steady: {
    about: 'Steady traffic: 6 servers, skewed reads, 1% writes, stream bus',
    topology: 'standalone',
    apps: 6,
    config: traffic,
  },
  stampede: {
    about: '6 servers x 200 callers ask for the same 20 cold keys at once (100 ms loader)',
    topology: 'standalone',
    apps: 6,
    config: { mode: 'stampede', hotKeys: 20, callers: 200, loaderMs: 100, staleSample: 0 },
    expect: (r) => [check('origin loads = one per key, fleet-wide', r.loads.total === 20, r.loads.total)],
  },
  'large-inline': {
    about: 'Large values (5% of keys 256 KiB-1 MiB), compression inline',
    topology: 'standalone',
    apps: 4,
    config: { ...traffic, keys: 2_000, largeRatio: 0.05, offThread: false },
  },
  'large-offthread': {
    about: 'The same, compression off the main thread',
    topology: 'standalone',
    apps: 4,
    config: { ...traffic, keys: 2_000, largeRatio: 0.05, offThread: true },
  },
  'outage-stream': {
    about: 'Redis frozen for 4 s mid-run (docker pause), Redis Stream bus',
    topology: 'standalone',
    apps: 6,
    config: { ...traffic, bus: 'stream' },
    faults: [
      { at: 6_000, action: 'pause', service: 'redis' },
      { at: 10_000, action: 'unpause', service: 'redis' },
    ],
  },
  'outage-pubsub': {
    about: 'The same outage with the Redis pub/sub bus',
    topology: 'standalone',
    apps: 6,
    config: { ...traffic, bus: 'pubsub' },
    faults: [
      { at: 6_000, action: 'pause', service: 'redis' },
      { at: 10_000, action: 'unpause', service: 'redis' },
    ],
  },
  'sentinel-failover': {
    about: 'Sentinel: the primary is stopped mid-run and the replica promoted',
    topology: 'sentinel',
    apps: 6,
    config: { ...traffic, durationMs: 25_000 },
    faults: [{ at: 6_000, action: 'stop', service: 'primary' }],
  },
  'cluster-steady': {
    about: 'Redis Cluster (3 primaries, 3 replicas), steady traffic',
    topology: 'cluster',
    apps: 6,
    config: traffic,
  },
  'cluster-failover': {
    about: 'Redis Cluster: one primary stopped mid-run, its replica promoted',
    topology: 'cluster',
    apps: 6,
    config: { ...traffic, durationMs: 25_000 },
    faults: [{ at: 6_000, action: 'stop', service: 'cluster-primary' }],
  },
  'app-crash': {
    about: 'A server is killed while it holds a key lease mid-load; 3 others wait on it',
    topology: 'standalone',
    apps: 4,
    config: { mode: 'crash', staleSample: 0 },
    faults: [{ at: 1_500, action: 'kill', service: 'app-0' }],
    expect: (r) => [check('every waiting server got a value', r.errors.total === 0, r.errors)],
  },
  'keep-fresh': {
    about: '50 kept-fresh keys with a 2 s TTL expire in Redis; each expiry reloads once per fleet',
    topology: 'standalone',
    apps: 6,
    config: {
      mode: 'keepFresh',
      freshKeys: 50,
      durationMs: 12_000,
      staleSample: 0,
      cache: { ttlMs: 2_000 },
    },
    expect: (r) => {
      // Each server hears every expiry; the first 50 loads fill the keys.
      const expiries = (r.cacheEvents['refresh:signal'] ?? 0) / r.servers;
      const perExpiry = (r.loads.total - 50) / Math.max(expiries, 1);
      return [check('about one origin load per expiry, fleet-wide', perExpiry <= 1.25, { expiries, perExpiry })];
    },
  },
};

// ── Docker ──────────────────────────────────────────────────────────────────

function docker(args, { allowFailure = false, quiet = true } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => {
      out += chunk;
    });
    child.stderr.on('data', (chunk) => {
      err += chunk;
    });
    child.on('close', (code) => {
      if (code === 0 || allowFailure) resolve(out.trim());
      else reject(new Error(`docker ${args.join(' ')} failed (${code}): ${err.trim() || out.trim()}`));
      if (!quiet && err) process.stderr.write(err);
    });
  });
}

const dc = (...args) => docker([...compose, ...args]);
const redisCli = (service, ...args) => dc('exec', '-T', service, 'redis-cli', ...args);

async function up(topology) {
  await dc('up', '-d', '--wait', '--wait-timeout', '120', ...TOPOLOGY_SERVICES[topology]);
  if (topology === 'cluster') {
    await dc('up', 'cluster-init');
    await waitFor(async () => (await redisCli('cluster-1', 'cluster', 'info')).includes('cluster_state:ok'));
  }
  if (topology === 'sentinel') await sentinelPrimary();
}

async function sentinelPrimary() {
  let primary;
  await waitFor(async () => {
    const address = (await dc('exec', '-T', 'sentinel-1', 'redis-cli', '-p', '26379', 'sentinel', 'get-master-addr-by-name', 'fleet')).split('\n')[0];
    for (const service of ['redis-primary', 'redis-replica']) {
      const ip = await dc('exec', '-T', service, 'hostname', '-i').catch(() => '');
      if (ip.split(/\s+/).includes(address)) {
        const role = await redisCli(service, 'role').catch(() => '');
        if (role.startsWith('master')) primary = service;
      }
    }
    return primary !== undefined;
  });
  return primary;
}

async function clusterPrimary() {
  for (const service of ['cluster-1', 'cluster-2', 'cluster-3', 'cluster-4', 'cluster-5', 'cluster-6']) {
    if ((await redisCli(service, 'role').catch(() => '')).startsWith('master')) return service;
  }
  throw new Error('no cluster primary found');
}

/** Bring every service back and wait until the topology is healthy again. */
async function restore(topology) {
  await dc('unpause', ...TOPOLOGY_SERVICES[topology]).catch(() => {});
  await up(topology);
  if (topology === 'sentinel') {
    await waitFor(async () => {
      const primary = await sentinelPrimary();
      return (await redisCli(primary, 'info', 'replication')).includes('connected_slaves:1');
    });
  }
}

async function flush(topology) {
  await redisCli('origin', 'flushall');
  if (topology === 'standalone') await redisCli('redis', 'flushall');
  if (topology === 'sentinel') await redisCli(await sentinelPrimary(), 'flushall');
  if (topology === 'cluster') {
    for (const service of TOPOLOGY_SERVICES.cluster.slice(1)) {
      if ((await redisCli(service, 'role')).startsWith('master')) await redisCli(service, 'flushall');
    }
  }
}

async function waitFor(condition, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await condition()) return;
    } catch {
      /* not yet */
    }
    await sleep(250);
  }
  throw new Error('timed out waiting for the topology');
}

// ── A scenario ──────────────────────────────────────────────────────────────

async function runScenario(name, scenario) {
  const { topology, apps } = scenario;
  console.log(`\n▶ ${name}: ${scenario.about}`);
  await up(topology);
  await flush(topology);
  const startAt = Date.now() + 4_000 + apps * 300;
  const config = { topology, ...scenario.config, startAt };
  const names = Array.from({ length: apps }, (_, i) => `${PROJECT}-app-${name}-${i}`);
  await Promise.all(names.map((container) => docker(['rm', '-f', container], { allowFailure: true })));
  await Promise.all(
    names.map((container, i) =>
      dc('--profile', 'app', 'run', '-d', '--no-deps', '--name', container,
        '-e', `FLEET_CONFIG=${JSON.stringify(config)}`, '-e', `FLEET_APP_ID=${i}`, 'app'),
    ),
  );

  const faultLog = [];
  const faults = (scenario.faults ?? []).map(async (fault) => {
    await sleep(Math.max(0, startAt + fault.at - Date.now()));
    const target = await resolveTarget(fault.service, names, topology);
    const startedAt = Date.now() - startAt;
    if (target.startsWith(`${PROJECT}-app-`)) {
      await docker([fault.action, target]);
    } else {
      if (!FAULT_TARGETS.has(target)) throw new Error(`refusing to touch ${target}`);
      await dc(fault.action, target);
    }
    faultLog.push({ atMs: startedAt, action: fault.action, target });
    console.log(`  ⚡ ${fault.action} ${target} at ${(startedAt / 1000).toFixed(1)} s`);
  });

  const timeoutMs = (config.durationMs ?? 0) + 120_000;
  await Promise.race([
    Promise.all(names.map((container) => docker(['wait', container], { allowFailure: true }))),
    sleep(startAt - Date.now() + timeoutMs),
  ]);
  await Promise.all(faults);
  const outputs = await Promise.all(
    names.map((container) => docker(['logs', container], { allowFailure: true })),
  );
  await Promise.all(names.map((container) => docker(['rm', '-f', container], { allowFailure: true })));
  await restore(topology);

  const results = [];
  const crashed = [];
  for (const [i, output] of outputs.entries()) {
    const line = output.split('\n').find((l) => l.startsWith('FLEET_RESULT '));
    if (line) results.push(JSON.parse(line.slice('FLEET_RESULT '.length)));
    else crashed.push({ app: i, tail: output.split('\n').slice(-6).join('\n') });
  }
  const summary = aggregate(name, scenario, results, faultLog);
  summary.serversWithoutResult = crashed.map((c) => c.app);
  if (crashed.length > 0 && name !== 'app-crash') {
    for (const c of crashed) console.log(`  ✖ server ${c.app} printed no result:\n${c.tail}`);
  }
  summary.checks = [
    // Other servers drop their copy when the invalidation reaches them, so a
    // read there can be stale for as long as the bus takes, and no longer.
    ...(scenario.faults === undefined && summary.stale.checked > 0
      ? [
          check(
            'stale reads last no longer than the bus takes to deliver',
            summary.stale.maxAgeMs <= Math.max(summary.busLagMs.max, 1) + 25,
            { ...summary.stale, busLagMaxMs: summary.busLagMs.max },
          ),
        ]
      : []),
    ...(scenario.expect?.(summary) ?? []),
  ];
  print(summary);
  return summary;
}

async function resolveTarget(service, names, topology) {
  if (service.startsWith('app-')) return names[Number(service.slice(4))];
  if (service === 'primary' && topology === 'sentinel') return sentinelPrimary();
  if (service === 'cluster-primary') return clusterPrimary();
  return service;
}

// ── Aggregation ─────────────────────────────────────────────────────────────

function percentile(counts, p) {
  const total = counts.reduce((a, b) => a + b, 0);
  if (total === 0) return 0;
  let seen = 0;
  for (let i = 0; i < counts.length; i++) {
    seen += counts[i];
    if (seen >= total * p) return 2 ** ((i + 1) / 16) / 1_000; // bucket upper bound, ms
  }
  return Number.POSITIVE_INFINITY;
}

const merge = (lists) => lists.reduce((acc, list) => acc.map((v, i) => v + (list[i] ?? 0)));

function aggregate(name, scenario, results, faultLog) {
  const sum = (field) => results.reduce((acc, r) => acc + r.counters[field], 0);
  const durationS = Math.max(...results.map((r) => r.elapsedMs), 1) / 1_000;
  const read = results.length ? merge(results.map((r) => r.latency.read)) : [];
  const write = results.length ? merge(results.map((r) => r.latency.write)) : [];
  const busLag = results.length ? merge(results.map((r) => r.latency.busLag ?? [])) : [];
  const cacheEvents = {};
  const failures = {};
  for (const r of results) {
    for (const [k, v] of Object.entries(r.cacheEvents ?? {})) cacheEvents[k] = (cacheEvents[k] ?? 0) + v;
    for (const [k, v] of Object.entries(r.failures ?? {})) failures[k] = (failures[k] ?? 0) + v;
  }
  const errorsByName = {};
  for (const r of results)
    for (const [k, v] of Object.entries(r.errors)) errorsByName[k] = (errorsByName[k] ?? 0) + v;
  const ages = results.flatMap((r) => r.staleAges).sort((a, b) => a - b);
  const perKey = {};
  for (const r of results)
    for (const [k, v] of Object.entries(r.loadsByKey ?? {})) perKey[k] = (perKey[k] ?? 0) + v;
  const perKeyValues = Object.values(perKey);
  const seconds = Math.max(0, ...results.map((r) => r.timeline.length));
  const timeline = Array.from({ length: seconds }, (_, s) =>
    results.reduce(
      (acc, r) => acc.map((v, i) => v + (r.timeline[s]?.[i] ?? 0)),
      [0, 0, 0, 0],
    ),
  );
  return {
    scenario: name,
    about: scenario.about,
    topology: scenario.topology,
    servers: scenario.apps,
    reported: results.length,
    faults: faultLog,
    durationS: Number(durationS.toFixed(1)),
    throughput: {
      readsPerS: Math.round(sum('reads') / durationS),
      writesPerS: Math.round(sum('writes') / durationS),
    },
    readMs: { p50: percentile(read, 0.5), p99: percentile(read, 0.99), p999: percentile(read, 0.999) },
    writeMs: { p50: percentile(write, 0.5), p99: percentile(write, 0.99) },
    busLagMs: { p50: percentile(busLag, 0.5), p99: percentile(busLag, 0.99), max: percentile(busLag, 1) },
    cacheEvents,
    failures,
    errors: { total: sum('errors'), byName: errorsByName },
    loads: {
      total: sum('loads'),
      keys: perKeyValues.length || undefined,
      maxPerKey: perKeyValues.length ? Math.max(...perKeyValues) : undefined,
    },
    stale: {
      checked: sum('staleChecked'),
      stale: sum('staleReads'),
      maxAgeMs: ages.at(-1) ?? 0,
      over1s: ages.filter((age) => age > 1_000).length,
    },
    eventLoopMs: {
      p99: Math.max(0, ...results.map((r) => r.eventLoopMs.p99)),
      max: Math.max(0, ...results.map((r) => r.eventLoopMs.max)),
    },
    rssMiB: Math.max(0, ...results.map((r) => r.rssMiB)),
    offThread: results.some((r) => r.offThread)
      ? results.reduce((acc, r) => acc + (r.offThread?.offloaded ?? 0), 0)
      : undefined,
    timeline: timeline.map(([reads, writes, errors, loads]) => ({ reads, writes, errors, loads })),
  };
}

function check(name, ok, actual) {
  return { name, ok, actual };
}

function print(s) {
  const f = (n) => (n >= 100 ? n.toFixed(0) : n.toFixed(2));
  console.log(
    `  ${s.reported}/${s.servers} servers  ${s.throughput.readsPerS.toLocaleString()} reads/s  ` +
      `${s.throughput.writesPerS.toLocaleString()} writes/s  read p50 ${f(s.readMs.p50)} ms  ` +
      `p99 ${f(s.readMs.p99)} ms  p99.9 ${f(s.readMs.p999)} ms`,
  );
  console.log(
    `  errors ${s.errors.total} ${JSON.stringify(s.errors.byName)}  origin loads ${s.loads.total}` +
      `${s.loads.maxPerKey === undefined ? '' : ` (max ${s.loads.maxPerKey} per key over ${s.loads.keys} keys)`}  ` +
      `stale ${s.stale.stale}/${s.stale.checked} (max age ${s.stale.maxAgeMs} ms, ${s.stale.over1s} over 1 s)`,
  );
  console.log(
    `  event loop p99 ${f(s.eventLoopMs.p99)} ms, max ${f(s.eventLoopMs.max)} ms  RSS ${s.rssMiB} MiB` +
      `${s.offThread === undefined ? '' : `  off-thread jobs ${s.offThread}`}`,
  );
  if (s.busLagMs.p50 > 0) {
    console.log(`  bus lag p50 ${f(s.busLagMs.p50)} ms, p99 ${f(s.busLagMs.p99)} ms, max ${f(s.busLagMs.max)} ms`);
  }
  if (Object.keys(s.cacheEvents).length > 0) console.log(`  cache events ${JSON.stringify(s.cacheEvents)}`);
  for (const [message, count] of Object.entries(s.failures).sort((a, b) => b[1] - a[1]).slice(0, 6)) {
    console.log(`    ${count}x ${message}`);
  }
  if (s.faults.length > 0) {
    const line = s.timeline.map((t) => (t.errors > 0 ? '!' : t.reads > 0 ? '▇' : '_')).join('');
    console.log(`  per second (▇ serving, ! errors, _ idle): ${line}`);
  }
  for (const c of s.checks) console.log(`  ${c.ok ? '✔' : '✖'} ${c.name} (${JSON.stringify(c.actual)})`);
}

// ── Main ────────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
if (args.includes('--down')) {
  await dc('--profile', 'app', 'down', '--remove-orphans', '--volumes');
  process.exit(0);
}
const selected = args.length > 0 ? args : Object.keys(SCENARIOS);
for (const name of selected) if (!SCENARIOS[name]) throw new Error(`unknown scenario ${name}`);

await dc('--profile', 'app', 'build', 'app');
const out = path.join(root, 'results');
await mkdir(out, { recursive: true });
const file = path.join(out, `fleet-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
const summaries = [];
for (const name of selected) {
  summaries.push(await runScenario(name, SCENARIOS[name]));
  // Saved after every scenario, so a later failure keeps what already ran.
  await writeFile(file, `${JSON.stringify({ node: process.version, summaries }, null, 2)}\n`);
}
console.log(`\nResults: ${file}`);
const failed = summaries.flatMap((s) => s.checks.filter((c) => !c.ok));
process.exit(failed.length > 0 ? 1 : 0);
