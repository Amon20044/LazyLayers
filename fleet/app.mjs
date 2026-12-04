/**
 * One cache server in the fleet. Configured by FLEET_CONFIG (JSON) and
 * FLEET_APP_ID; started by fleet/run.mjs, which starts every server at the
 * same moment, injects faults, and aggregates what each one prints.
 *
 * The origin ("database") is its own Redis: loaders read item versions from
 * it, writers bump them there and then invalidate the cache. A read that
 * starts after an invalidation finished and still returns an older version
 * is a stale read; its age is how long after the invalidation it happened.
 */
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { Cluster, Redis } from 'ioredis';

const lib = await import('/app/lib/dist/index.js');
await lib.nativeCodecsReady;

const config = JSON.parse(process.env.FLEET_CONFIG ?? '{}');
const appId = Number(process.env.FLEET_APP_ID ?? 0);
const {
  topology = 'standalone',
  bus = 'stream',
  mode = 'traffic',
  startAt = Date.now() + 1_000,
  durationMs = 15_000,
  concurrency = 32,
  keys = 10_000,
  zipf = 1.1,
  writeRatio = 0.01,
  largeRatio = 0,
  loaderMs = 5,
  staleSample = 0.05,
  offThread = true,
  cache: cacheOptions = {},
} = config;

// ── Connections, configured like setupCache configures its own ─────────────

const clientOptions = {
  maxRetriesPerRequest: 2,
  enableAutoPipelining: true,
  enableOfflineQueue: false,
  autoResendUnfulfilledCommands: false,
  commandTimeout: 2_000,
  connectTimeout: 2_000,
  retryStrategy: (attempt) => Math.min(attempt * 200, 2_000) + Math.floor(Math.random() * 100),
};

function connect() {
  if (topology === 'standalone') return new Redis({ host: 'redis', ...clientOptions });
  if (topology === 'sentinel') {
    return new Redis({
      sentinels: [1, 2, 3].map((n) => ({ host: `sentinel-${n}`, port: 26379 })),
      name: 'fleet',
      // Reconnect as soon as Sentinel announces the new primary.
      failoverDetector: true,
      ...clientOptions,
    });
  }
  if (topology === 'cluster') {
    return new Cluster(
      [1, 2, 3, 4, 5, 6].map((n) => ({ host: `cluster-${n}`, port: 6379 })),
      {
        enableAutoPipelining: true,
        enableOfflineQueue: false,
        redisOptions: { ...clientOptions, enableOfflineQueue: false },
        clusterRetryStrategy: clientOptions.retryStrategy,
      },
    );
  }
  throw new Error(`unknown topology ${topology}`);
}

const origin = new Redis({ host: 'origin', enableAutoPipelining: true });
const redis = connect();
redis.on('error', () => {});
await waitReady(redis);

// ── Values ──────────────────────────────────────────────────────────────────

function hash(i) {
  let h = Math.imul(i ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  return (Math.imul(h, 0xc2b2ae35) ^ (h >>> 16)) >>> 0;
}

/** Packed size of key i's value: mostly small, `largeRatio` of keys 256 KiB to 1 MiB. */
function sizeOf(i) {
  const h = hash(i);
  if (h % 10_000 < largeRatio * 10_000) return 256 * 1024 + (h % (768 * 1024));
  return 200 + (h % 4_000);
}

const templates = new Map();
/** Rows that compress about 4:1, like typical API payloads. Built once per size. */
function rows(bytes) {
  const count = Math.max(1, Math.round(bytes / 80));
  let rows = templates.get(count);
  if (rows === undefined) {
    rows = Array.from({ length: count }, (_, r) => ({
      id: r,
      name: `customer-${r % 997}`,
      plan: r % 3 === 0 ? 'pro' : 'free',
      region: ['eu-west-1', 'us-east-1', 'ap-south-1'][r % 3],
      balance: (r * 37) % 10_000,
    }));
    templates.set(count, rows);
  }
  return rows;
}

// ── Traffic shape ───────────────────────────────────────────────────────────

const cdf = new Float64Array(keys);
{
  let sum = 0;
  for (let i = 0; i < keys; i++) cdf[i] = sum += 1 / (i + 1) ** zipf;
  for (let i = 0; i < keys; i++) cdf[i] /= sum;
}
function pickKey() {
  const u = Math.random();
  let lo = 0;
  let hi = keys - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cdf[mid] < u) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// ── Measurements ────────────────────────────────────────────────────────────

/** Log-linear histogram in microseconds; 16 buckets per power of two, mergeable. */
const BUCKETS = 512;
const histogram = (name) => ({ name, counts: new Array(BUCKETS).fill(0) });
const record = (h, ms) => {
  const us = Math.max(1, ms * 1_000);
  h.counts[Math.min(BUCKETS - 1, Math.floor(Math.log2(us) * 16))] += 1;
};
const latency = { read: histogram('read'), write: histogram('write') };
const counters = { reads: 0, writes: 0, loads: 0, errors: 0, staleReads: 0, staleChecked: 0 };
const errors = {};
const staleAges = [];
const loadsByKey = new Map();
const timeline = []; // per second: [reads, writes, errors, loads]
const loopDelay = monitorEventLoopDelay({ resolution: 5 });

function tick(index, field) {
  const second = Math.floor((Date.now() - startAt) / 1_000);
  if (second < 0) return;
  timeline[second] ??= [0, 0, 0, 0];
  timeline[second][index] += 1;
  counters[field] += 1;
}

function fail(error) {
  const name = error?.name ?? 'Error';
  errors[name] = (errors[name] ?? 0) + 1;
  tick(2, 'errors');
}

// ── The cache under test ────────────────────────────────────────────────────

const eventBus =
  bus === 'stream'
    ? new lib.RedisStreamEventBus(redis, { stream: 'fleet:invalidations' })
    : bus === 'pubsub'
      ? undefined // setupCache creates Redis pub/sub
      : false;

/** How long after it was published each server applied an invalidation, in ms. */
const busLag = histogram('busLag');
if (eventBus) {
  const subscribe = eventBus.subscribe.bind(eventBus);
  eventBus.subscribe = (handler) =>
    subscribe(async (event) => {
      await handler(event);
      if (event.source !== undefined) record(busLag, Math.max(0, Date.now() - event.ts));
    });
}

const refreshSources = [];
if (mode === 'keepFresh') {
  // Expiry notifications come from the node that owns each key; one source per node.
  const nodes = topology === 'cluster' ? redis.nodes('master') : [redis];
  const store = new lib.RedisStore(redis, { prefix: 'fleet:cache:' });
  for (const node of nodes) refreshSources.push(lib.redisExpirySource(node, { store }));
}

const cache = await lib.setupCache({
  namespace: 'fleet',
  redis: { client: redis, ...(eventBus === undefined ? {} : { eventBus: false }) },
  ...(eventBus ? { eventBus } : {}),
  offThread: offThread === true ? {} : offThread,
  ...(refreshSources.length > 0 ? { refresh: { sources: refreshSources } } : {}),
  ...cacheOptions,
});

/** Cache events other than per-request ones, counted by type. */
const PER_REQUEST = new Set(['hit', 'miss', 'set', 'delete', 'load', 'invalidation:received']);
const cacheEvents = {};
/** What failing L2 and bus calls said, counted by message; at most 10 messages. */
const failures = {};
cache.on((event) => {
  if (!PER_REQUEST.has(event.type)) cacheEvents[event.type] = (cacheEvents[event.type] ?? 0) + 1;
  if (event.error !== undefined) {
    const message = `${event.type}: ${String(event.error?.message ?? event.error).slice(0, 120)}`;
    if (message in failures || Object.keys(failures).length < 10) failures[message] = (failures[message] ?? 0) + 1;
  }
});

async function loader(i) {
  const started = performance.now();
  const version = Number(await origin.hget(`item:${i}`, 'v')) || 0;
  if (loaderMs > 0) await sleep(loaderMs);
  tick(3, 'loads');
  loadsByKey.set(i, (loadsByKey.get(i) ?? 0) + 1);
  return { key: i, v: version, loadedBy: appId, ms: performance.now() - started, rows: rows(sizeOf(i)) };
}

async function read(i) {
  const check = Math.random() < staleSample;
  const before = check ? await origin.hmget(`item:${i}`, 'iv', 'iat') : undefined;
  const started = performance.now();
  const startedAt = Date.now();
  try {
    const value = await cache.getOrSet(`k:${i}`, () => loader(i));
    record(latency.read, performance.now() - started);
    tick(0, 'reads');
    if (before?.[0] != null) {
      counters.staleChecked += 1;
      if (value !== undefined && value.v < Number(before[0])) {
        counters.staleReads += 1;
        staleAges.push(startedAt - Number(before[1]));
      }
    }
  } catch (error) {
    fail(error);
  }
}

async function write(i) {
  const started = performance.now();
  try {
    const version = await origin.hincrby(`item:${i}`, 'v', 1);
    await cache.invalidate(`k:${i}`);
    await origin.hset(`item:${i}`, 'iv', version, 'iat', Date.now());
    record(latency.write, performance.now() - started);
    tick(1, 'writes');
  } catch (error) {
    fail(error);
  }
}

// ── Modes ───────────────────────────────────────────────────────────────────

async function traffic() {
  const endAt = startAt + durationMs;
  const worker = async () => {
    while (Date.now() < endAt) {
      const i = pickKey();
      if (Math.random() < writeRatio) await write(i);
      else await read(i);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
}

/** Every server asks for the same cold keys at the same instant. */
async function stampede() {
  const { hotKeys = 20, callers = 200 } = config;
  await Promise.all(
    Array.from({ length: hotKeys * callers }, (_, n) => read(1_000_000 + (n % hotKeys))),
  );
}

/**
 * Server 0 starts a slow load and is killed while holding its lease; the
 * others ask for the same key and must still get a value.
 */
async function crash() {
  const key = 2_000_000;
  if (appId === 0) {
    await cache.getOrSet(`k:${key}`, async () => {
      await sleep(60_000);
      return { key, v: -1 };
    });
    return;
  }
  await sleep(500);
  await read(key);
}

/** Keys expire in Redis every `ttlMs`; keepFresh reloads them, once per fleet. */
async function keepFresh() {
  const { freshKeys = 50 } = config;
  for (let i = 0; i < freshKeys; i++) {
    cache.keepFresh(`k:${3_000_000 + i}`, () => loader(3_000_000 + i));
  }
  if (appId === 0) {
    await Promise.all(
      Array.from({ length: freshKeys }, (_, i) =>
        cache.getOrSet(`k:${3_000_000 + i}`, () => loader(3_000_000 + i)),
      ),
    );
  }
  await sleep(Math.max(0, startAt + durationMs - Date.now()));
}

// ── Run ─────────────────────────────────────────────────────────────────────

await sleep(Math.max(0, startAt - Date.now()));
loopDelay.enable();
const runStarted = performance.now();
await { traffic, stampede, crash, keepFresh }[mode]();
const elapsedMs = performance.now() - runStarted;
loopDelay.disable();

const loads = [...loadsByKey.values()];
const result = {
  appId,
  elapsedMs,
  counters,
  errors,
  latency: { read: latency.read.counts, write: latency.write.counts, busLag: busLag.counts },
  cacheEvents,
  failures,
  staleAges: staleAges.sort((a, b) => a - b).slice(-200),
  loadsByKey: mode === 'traffic' ? undefined : Object.fromEntries(loadsByKey),
  maxLoadsPerKey: loads.length === 0 ? 0 : Math.max(...loads),
  timeline,
  eventLoopMs: {
    p50: loopDelay.percentile(50) / 1e6,
    p99: loopDelay.percentile(99) / 1e6,
    max: loopDelay.max / 1e6,
  },
  rssMiB: Math.round(process.memoryUsage().rss / 2 ** 20),
  offThread: cache.offThreadStats?.(),
  layers: cache.layers?.health?.(),
};
console.log(`FLEET_RESULT ${JSON.stringify(result)}`);
await Promise.race([cache.close().catch(() => {}), sleep(3_000)]);
redis.disconnect();
origin.disconnect();
process.exit(0);

async function waitReady(client) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      await client.ping();
      return;
    } catch {
      await sleep(200);
    }
  }
  throw new Error('redis never became ready');
}
