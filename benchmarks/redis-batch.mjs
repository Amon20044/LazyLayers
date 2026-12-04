#!/usr/bin/env node
/**
 * Script calls, Redis CPU time and wall time for bursts of reads, writes and
 * deletes, with RedisStore's batch scripts on (the default) and off.
 *
 *   npm run build && REDIS_URL=redis://127.0.0.1:6379 node benchmarks/redis-batch.mjs [--keys=500] [--rounds=5]
 *
 * Use a Redis you can reset: every round resets its command statistics and
 * flushes the database. Script calls are counted by Redis itself (INFO
 * commandstats), so they do not depend on the machine's load; Redis CPU time
 * and wall time do. Each case runs once to load its scripts, then `rounds`
 * times; the median is reported. Prints a markdown table and writes JSON to
 * benchmarks/results/<version>/redis-batch.json.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const arg = (name, fallback) =>
  Number(process.argv.find((value) => value.startsWith(`--${name}=`))?.split('=')[1] ?? fallback);
const keyCount = arg('keys', 500);
const rounds = arg('rounds', 5);
const url = process.env.REDIS_URL;
if (!url) {
  console.error('Set REDIS_URL to a Redis this benchmark may flush.');
  process.exit(1);
}

const { setupCache } = await import('../dist/index.js');
const Redis = createRequire(import.meta.url)('ioredis');
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
const admin = new Redis(url);
const keys = Array.from({ length: keyCount }, (_, index) => `item:${index}`);
const quiet = { enabled: false };

async function scriptStats() {
  const info = await admin.info('commandstats');
  let scripts = 0;
  let usec = 0;
  for (const match of info.matchAll(/cmdstat_([\w|]+):calls=(\d+),usec=(\d+)/g)) {
    if (match[1] === 'evalsha' || match[1] === 'eval') scripts += Number(match[2]);
    if (match[1] !== 'info' && !match[1].startsWith('config')) usec += Number(match[3]);
  }
  return { scripts, usec };
}

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

/** One case: `prepare` sets the data up, `run` is what is measured. */
async function measure(batchScripts, prepare, run) {
  const make = () =>
    setupCache({
      namespace: 'bench',
      redis: { url, store: { batchScripts } },
      logging: quiet,
    });
  const samples = [];
  for (let round = 0; round <= rounds; round++) {
    await admin.flushdb();
    const writer = await make();
    const reader = await make();
    try {
      await prepare(writer);
      await admin.config('RESETSTAT');
      const started = performance.now();
      await run(writer, reader);
      const wallMs = performance.now() - started;
      const { scripts, usec } = await scriptStats();
      if (round > 0) samples.push({ scripts, redisCpuMs: usec / 1_000, wallMs });
    } finally {
      await Promise.all([writer.close(), reader.close()]);
    }
  }
  return {
    scripts: median(samples.map((sample) => sample.scripts)),
    redisCpuMs: median(samples.map((sample) => sample.redisCpuMs)),
    wallMs: median(samples.map((sample) => sample.wallMs)),
  };
}

const fill = (cache) => cache.setMany(keys.map((key) => [key, { key }]));
const cases = [
  ['setMany', async () => {}, (writer) => fill(writer)],
  ['getMany, from Redis', fill, (_writer, reader) => reader.getMany(keys)],
  [
    'concurrent get, from Redis',
    fill,
    (_writer, reader) => Promise.all(keys.map((key) => reader.get(key))),
  ],
  ['deleteMany', fill, (writer) => writer.deleteMany(keys)],
  ['invalidateByPattern', fill, (writer) => writer.invalidateByPattern('item:*')],
];

const results = [];
for (const [name, prepare, run] of cases) {
  const off = await measure(false, prepare, run);
  const on = await measure(undefined, prepare, run);
  results.push({ name, off, on });
}
await admin.quit();

const fmt = (value) => value.toLocaleString('en-US', { maximumFractionDigits: 1 });
console.log(`\n${keyCount} keys, median of ${rounds} rounds\n`);
console.log('| Operation | Script calls, off → on | Redis CPU ms, off → on | Wall ms, off → on |');
console.log('| --- | ---: | ---: | ---: |');
for (const { name, off, on } of results) {
  console.log(
    `| ${name} | ${off.scripts} → ${on.scripts} | ${fmt(off.redisCpuMs)} → ${fmt(on.redisCpuMs)} | ${fmt(off.wallMs)} → ${fmt(on.wallMs)} |`,
  );
}
const directory = new URL(`./results/${version}/`, import.meta.url);
mkdirSync(directory, { recursive: true });
writeFileSync(
  new URL('redis-batch.json', directory),
  `${JSON.stringify({ version, keys: keyCount, rounds, node: process.version, results }, null, 2)}\n`,
);
