/**
 * Numbers shown on the landing page. Every value is copied from BENCHMARKS.md
 * at the repository root, which names the command, machine and date behind it.
 * Update that file first, then this one; never quote a number only here.
 */

export const BENCH_SOURCE = {
  machine: 'Apple M5, 10 logical CPUs',
  node: 'Node 24.21',
  date: '2026-11-12',
  runs: 'fresh process per run, median of 5',
  url: 'https://github.com/Amon20044/LazyLayers/blob/main/BENCHMARKS.md',
};

/** 8.0.0 against 0.7.0, same machine and session. */
export const UPGRADE_STATS = [
  { value: '180', unit: 'ns', label: 'Warm read-through hit, reference mode', was: '6,490 ns in 0.7' },
  { value: '2', unit: 'trips', label: 'Redis round trips per miss, lock included', was: '7 in 0.7' },
  { value: '0.8', unit: 'ms', label: 'Until a waiting server has the value', was: '36 ms in 0.7' },
  { value: '1', unit: 'dep', label: 'Runtime dependency', was: '8 in 0.7' },
] as const;

export interface BenchBar {
  /** Library name as published on npm. */
  lib: string;
  version: string;
  /** How it was configured, for the tooltip and the table. */
  setting: string;
  value: number;
  /** min to max across runs, when recorded. */
  range?: string;
  ours?: boolean;
  /** Shown beside the name, e.g. "default". */
  note?: string;
}

export interface BenchChart {
  id: string;
  tab: string;
  title: string;
  question: string;
  unit: string;
  /** Fraction digits for the printed value. */
  digits: number;
  better: 'lower' | 'higher';
  /** A value no library can beat, drawn as a marker (e.g. the loader's own 20 ms). */
  floor?: { value: number; label: string };
  takeaway: string;
  method: string;
  bars: BenchBar[];
}

export const BENCH_CHARTS: BenchChart[] = [
  {
    id: 'hit',
    tab: 'Warm hit',
    title: 'Read-through warm hit',
    question: 'What does a cached getOrSet cost?',
    unit: 'ns per call',
    digits: 0,
    better: 'lower',
    takeaway:
      'The fastest read-through hit tested. Reference mode returns the stored object. Encoded mode, the default, decodes a private copy, so callers cannot change the cached value.',
    method: '10,000 resident keys, 500,000 awaited getOrSet calls in random order.',
    bars: [
      { lib: 'lazy-layers-cache', version: '8.0.0', setting: 'L1 reference mode', value: 180, range: '177 to 186', ours: true, note: 'reference' },
      { lib: 'layered-loader', version: '17.0.0', setting: 'Loader with in-memory cache', value: 220, range: '212 to 223' },
      { lib: 'async-cache-dedupe', version: '3.4.0', setting: 'memory storage', value: 658, range: '654 to 668' },
      { lib: '@epic-web/cachified', version: '5.6.3', setting: 'lru-cache store', value: 821, range: '810 to 862' },
      { lib: 'bentocache', version: '1.6.1', setting: 'memory driver, serialize: false', value: 1120, range: '1,117 to 1,136', note: 'no copy' },
      { lib: 'lazy-layers-cache', version: '8.0.0', setting: 'L1 encoded mode (default)', value: 1504, range: '1,499 to 1,536', ours: true, note: 'encoded' },
      { lib: 'bentocache', version: '1.6.1', setting: 'memory driver (default)', value: 2429, range: '2,398 to 2,495', note: 'default' },
      { lib: 'cache-manager', version: '7.2.9', setting: 'wrap, Keyv in-memory store', value: 9337, range: '9,287 to 9,438' },
      { lib: 'cacheable', version: '2.5.0', setting: 'getOrSet, in-memory primary', value: 9470, range: '9,334 to 9,685' },
    ],
  },
  {
    id: 'origin',
    tab: 'Database calls',
    title: 'Loader calls on real-world traffic',
    question: 'How often does the cache send you to the database?',
    unit: 'loader calls per 300,000 requests',
    digits: 0,
    better: 'lower',
    takeaway:
      'S3-FIFO, the default eviction policy, keeps the keys that are read again: 75.9% hits against 72.9%, so 11% fewer calls reach your database.',
    method: '300,000 getOrSet calls, Zipf α = 1.0 over 100,000 keys, cache holds 10%.',
    bars: [
      { lib: 'lazy-layers-cache', version: '8.0.0', setting: 'S3-FIFO (default), 75.89% hits', value: 72341, ours: true },
      { lib: 'layered-loader', version: '17.0.0', setting: '72.85% hits', value: 81442 },
      { lib: 'async-cache-dedupe', version: '3.4.0', setting: '72.85% hits', value: 81442 },
      { lib: '@epic-web/cachified', version: '5.6.3', setting: '72.85% hits', value: 81442 },
      { lib: 'bentocache', version: '1.6.1', setting: '72.85% hits', value: 81442 },
      { lib: 'cache-manager', version: '7.2.9', setting: '72.85% hits', value: 81442 },
      { lib: 'cacheable', version: '2.5.0', setting: '72.85% hits', value: 81442 },
    ],
  },
  {
    id: 'herd',
    tab: 'Stampede',
    title: '10,000 callers on one cold key',
    question: 'How long until every caller has a value?',
    unit: 'ms, loader takes 20 ms',
    digits: 1,
    better: 'lower',
    floor: { value: 20, label: '20 ms loader' },
    takeaway:
      'Every library ran the loader once. Lazy Layers is within 5 ms of the fastest, and is the only one that also coordinates the load across servers.',
    method: '10,000 concurrent getOrSet calls for one cold key, with a 20 ms loader.',
    bars: [
      { lib: 'async-cache-dedupe', version: '3.4.0', setting: 'memory storage', value: 25.1, range: '24.8 to 25.2' },
      { lib: 'layered-loader', version: '17.0.0', setting: 'Loader with in-memory cache', value: 25.6, range: '25.3 to 25.6' },
      { lib: 'lazy-layers-cache', version: '8.0.0', setting: 'L1 reference mode', value: 30.2, range: '29.7 to 31.3', ours: true },
      { lib: 'cache-manager', version: '7.2.9', setting: 'wrap, Keyv in-memory store', value: 35.6, range: '35.5 to 36.5' },
      { lib: '@epic-web/cachified', version: '5.6.3', setting: 'lru-cache store', value: 45.1, range: '45.1 to 45.9' },
      { lib: 'bentocache', version: '1.6.1', setting: 'memory driver, serialize: false', value: 89.8, range: '89.2 to 91.2' },
      { lib: 'cacheable', version: '2.5.0', setting: 'getOrSet, in-memory primary', value: 99.9, range: '99.8 to 102' },
    ],
  },
];

/* ── Features compared ───────────────────────────────────────────────── */

export const COMPARE_LIBS = [
  { id: 'll', name: 'Lazy Layers', version: '8.0.0' },
  { id: 'bento', name: 'bentocache', version: '1.6.1' },
  { id: 'cm', name: 'cache-manager', version: '7.2.9' },
  { id: 'cacheable', name: 'cacheable', version: '2.5.0' },
  { id: 'cachified', name: 'cachified', version: '5.6.3' },
  { id: 'acd', name: 'async-cache-dedupe', version: '3.4.0' },
  { id: 'll2', name: 'layered-loader', version: '17.0.0' },
] as const;

/** `true` = described in that library's README; a string = described, with a qualifier; `false` = not mentioned. */
export type Cell = boolean | string;

export interface CompareRow {
  feature: string;
  cells: [Cell, Cell, Cell, Cell, Cell, Cell, Cell];
}

export const COMPARE_ROWS: CompareRow[] = [
  { feature: 'Memory L1 in front of a shared L2', cells: [true, true, true, true, 'one store', 'one store', true] },
  { feature: 'One load per key per process', cells: [true, true, true, true, true, true, true] },
  { feature: 'One load per key across servers', cells: [true, false, false, false, false, false, false] },
  { feature: 'Waiting servers woken when the load ends', cells: [true, false, false, false, false, false, false] },
  { feature: 'Peer L1 caches kept in sync over a bus', cells: [true, true, false, true, false, false, true] },
  { feature: 'Peers warmed with the loaded value', cells: [true, false, false, true, false, false, false] },
  { feature: 'Stale value when the origin fails', cells: [true, true, false, false, false, false, false] },
  { feature: 'Stale-while-revalidate', cells: [true, true, false, false, true, true, true] },
  { feature: 'Invalidate by tag', cells: [true, true, false, true, false, 'partial', 'groups'] },
  { feature: 'Invalidate by pattern', cells: [true, false, false, false, false, false, false] },
  { feature: 'L1 limited by bytes and process memory', cells: [true, false, false, false, false, false, false] },
  { feature: 'Cloudflare Workers', cells: [true, false, false, false, 'KV adapter', false, false] },
  { feature: 'Prometheus metrics', cells: [true, true, false, false, false, false, false] },
];

/** Where another library is the better choice. From BENCHMARKS.md. */
export const ALTERNATIVES = [
  {
    when: 'You need a bounded Map and nothing else',
    pick: 'lru-cache, quick-lru',
    why: 'They insert 2 to 3× faster and hold less per entry, because they skip TTLs, byte budgets and eviction bookkeeping.',
  },
  {
    when: 'You need a storage driver we do not ship',
    pick: 'bentocache',
    why: 'It ships SQL, DynamoDB, file and Upstash drivers. Lazy Layers ships Redis, Cloudflare KV, Durable Objects and MongoDB, plus a conformance kit for your own.',
  },
  {
    when: 'One process, and the lowest cost per miss',
    pick: 'layered-loader, async-cache-dedupe',
    why: 'A miss costs them a few hundred nanoseconds less. Lazy Layers spends that on bookkeeping that pays off once you run several servers.',
  },
];

/* ── Works with ──────────────────────────────────────────────────────── */

export type CompatIcon =
  | 'node' | 'cloudflare' | 'ts' | 'redis' | 'rabbit' | 'nats' | 'mongodb' | 'msgpack'
  | 'hono' | 'express' | 'fastify' | 'prometheus' | 'otel' | 'memory' | 'do' | 'dashboard';

export interface CompatGroup {
  id: string;
  title: string;
  lead: string;
  items: Array<{ icon: CompatIcon; name: string; note: string }>;
}

export const COMPAT: CompatGroup[] = [
  {
    id: 'run',
    title: 'Runs on',
    lead: 'One API on servers and at the edge.',
    items: [
      { icon: 'node', name: 'Node.js 20+', note: 'ESM and CommonJS' },
      { icon: 'cloudflare', name: 'Cloudflare Workers', note: 'Worker-safe entry' },
      { icon: 'hono', name: 'Hono', note: 'Workers or Node.js' },
      { icon: 'express', name: 'Express', note: 'or any Node.js server' },
      { icon: 'fastify', name: 'Fastify', note: 'dashboard mounts in' },
      { icon: 'ts', name: 'TypeScript', note: 'types built in' },
    ],
  },
  {
    id: 'store',
    title: 'Stores in',
    lead: 'Start in memory. Add a shared L2 when you need one.',
    items: [
      { icon: 'memory', name: 'Memory', note: 'S3-FIFO, LRU, SIEVE, FIFO' },
      { icon: 'redis', name: 'Redis', note: 'ioredis, Upstash, ElastiCache' },
      { icon: 'cloudflare', name: 'Cloudflare KV', note: 'binding or REST' },
      { icon: 'do', name: 'Durable Objects', note: 'keys, locks, counters' },
      { icon: 'mongodb', name: 'MongoDB', note: 'keys, locks, counters' },
    ],
  },
  {
    id: 'sync',
    title: 'Syncs over',
    lead: 'Keep every server’s L1 current.',
    items: [
      { icon: 'redis', name: 'Redis Pub/Sub', note: 'at most once' },
      { icon: 'nats', name: 'NATS · JetStream', note: 'core or durable' },
      { icon: 'rabbit', name: 'RabbitMQ', note: 'durable queues' },
      { icon: 'do', name: 'Durable Object RPC', note: 'no broker' },
      { icon: 'mongodb', name: 'Change streams', note: 'gaps reconciled' },
    ],
  },
  {
    id: 'observe',
    title: 'Reports to',
    lead: 'See hits, misses and loads per layer.',
    items: [
      { icon: 'prometheus', name: 'Prometheus', note: '/__lazylayers/metrics' },
      { icon: 'otel', name: 'OpenTelemetry', note: 'diagnostics_channel' },
      { icon: 'dashboard', name: 'Live dashboard', note: 'token-protected' },
    ],
  },
];
