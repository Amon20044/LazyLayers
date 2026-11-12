#!/usr/bin/env node
/**
 * Competitor benchmark: every library, every scenario, in fresh processes.
 *
 *   npm run build                      (in the repository root)
 *   npm ci                             (in benchmarks/competitors)
 *   node run.mjs [--repeats=5] [--only=sync:hit,async:herd] [--output=path.json]
 *
 * Each measurement runs in its own Node.js process. The reported number is the
 * median of the repeats; the minimum and maximum are kept so variance is
 * visible. Run on an otherwise idle machine.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ASYNC_ADAPTERS, SYNC_ADAPTERS } from './adapters.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const argument = (name, fallback) =>
  process.argv.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;

const repeats = Number(argument('repeats', '5'));
const only = argument('only', '').split(',').filter(Boolean);
const output = argument('output', path.join(here, 'results.json'));

const MATRIX = [
  ['sync:hit', Object.keys(SYNC_ADAPTERS)],
  ['sync:insert', Object.keys(SYNC_ADAPTERS).filter((name) => name !== 'map')],
  ['sync:zipf', Object.keys(SYNC_ADAPTERS).filter((name) => name !== 'map')],
  ['sync:memory', Object.keys(SYNC_ADAPTERS)],
  ['async:hit', Object.keys(ASYNC_ADAPTERS)],
  ['async:herd', Object.keys(ASYNC_ADAPTERS)],
  ['async:zipf', Object.keys(ASYNC_ADAPTERS)],
];

function runOnce(scenario, adapter) {
  const stdout = execFileSync(
    process.execPath,
    [
      '--expose-gc',
      '--max-old-space-size=2048',
      path.join(here, 'scenario.mjs'),
      scenario,
      adapter,
    ],
    {
      cwd: here,
      encoding: 'utf8',
      env: { ...process.env, NODE_ENV: 'production' },
      timeout: 180_000,
    },
  );
  return JSON.parse(stdout.trim().split('\n').at(-1));
}

function summarize(samples) {
  const summary = {};
  for (const field of Object.keys(samples[0])) {
    const values = samples
      .map((sample) => sample[field])
      .filter((value) => typeof value === 'number');
    if (values.length !== samples.length) continue;
    values.sort((a, b) => a - b);
    summary[field] = {
      median: values[Math.floor(values.length / 2)],
      min: values[0],
      max: values.at(-1),
    };
  }
  return summary;
}

const started = Date.now();
const rows = [];
const loadSamples = [];

// Rounds interleave the libraries: each round runs every library once, so a
// slow period on the machine affects every library instead of one.
for (const [scenario, adapters] of MATRIX) {
  if (only.length > 0 && !only.includes(scenario)) continue;
  const samples = new Map(adapters.map((name) => [name, []]));
  const errors = new Map();
  for (let round = 0; round < repeats; round++) {
    loadSamples.push(os.loadavg()[0]);
    for (const name of adapters) {
      if (errors.has(name)) continue;
      try {
        samples.get(name).push(runOnce(scenario, name));
      } catch (failure) {
        errors.set(
          name,
          String(failure.stderr || failure.message)
            .split('\n')
            .slice(-6)
            .join(' ')
            .slice(0, 400),
        );
      }
    }
  }
  for (const name of adapters) {
    const meta = (scenario.startsWith('sync') ? SYNC_ADAPTERS : ASYNC_ADAPTERS)[name];
    const error = errors.get(name);
    const collected = samples.get(name);
    rows.push({
      scenario,
      adapter: name,
      library: meta.library,
      version: meta.version,
      setting: meta.setting,
      repeats: collected.length,
      ...(error ? { error } : { summary: summarize(collected) }),
    });
    process.stderr.write(
      `${scenario.padEnd(12)} ${name.padEnd(24)} ${error ? `ERROR ${error}` : 'ok'}\n`,
    );
  }
}

const result = {
  metadata: {
    generatedAt: new Date().toISOString(),
    node: process.version,
    v8: process.versions.v8,
    os: `${os.type()} ${os.release()}`,
    arch: os.arch(),
    cpu: os.cpus()[0]?.model,
    logicalCpus: os.cpus().length,
    memoryBytes: os.totalmem(),
    repeats,
    elapsedMs: Date.now() - started,
    /** One-minute load average sampled at the start of each round; high values mean a busy machine. */
    loadAverages: loadSamples,
  },
  rows,
};
writeFileSync(output, `${JSON.stringify(result, null, 2)}\n`);
process.stderr.write(`wrote ${output}\n`);
