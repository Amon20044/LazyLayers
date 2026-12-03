#!/usr/bin/env node
/**
 * Render competitor results as Markdown tables, ranked per scenario.
 *
 *   node report.mjs ../results/8.0.0-dev/competitors.json > ../results/8.0.0-dev/competitors.md
 */
import { readFileSync } from 'node:fs';

const input = process.argv[2];
if (!input) throw new Error('Usage: node report.mjs <results.json>');
const { metadata, rows } = JSON.parse(readFileSync(input, 'utf8'));

const SCENARIOS = {
  'sync:hit': {
    title: 'In-memory: warm hit',
    about: '100,000 resident entries, 2,000,000 reads in random order. Lower is better.',
    metric: 'nsPerOp',
    unit: 'ns per read',
  },
  'sync:insert': {
    title: 'In-memory: insert into a full cache',
    about: 'Capacity 10,000; 1,000,000 writes of new keys, so every write evicts. Lower is better.',
    metric: 'nsPerOp',
    unit: 'ns per write',
  },
  'sync:zipf': {
    title: 'In-memory: skewed traffic',
    about:
      'Zipf α = 1.0 over 100,000 keys, cache holds 10%; get, and set on a miss. Hit ratio: higher is better.',
    metric: 'nsPerOp',
    unit: 'ns per request',
    extra: [['hitRatio', 'hit ratio', (value) => `${(value * 100).toFixed(2)}%`]],
  },
  'sync:memory': {
    title: 'In-memory: retained memory',
    about:
      '100,000 entries with a small object value; heap and external memory (which includes array buffers) after GC.',
    metric: 'bytesPerEntry',
    unit: 'bytes per entry',
  },
  'async:hit': {
    title: 'Read-through: warm hit',
    about: '10,000 resident keys, 500,000 awaited getOrSet calls in random order. Lower is better.',
    metric: 'nsPerOp',
    unit: 'ns per call',
  },
  'async:herd': {
    title: 'Read-through: thundering herd',
    about:
      '10,000 concurrent callers ask for one cold key; the loader takes 20 ms, so 20 ms is the floor.',
    metric: 'wallMs',
    unit: 'ms until every caller has a value',
    extra: [['loaderCalls', 'loader calls', (value) => String(value)]],
  },
  'async:zipf': {
    title: 'Read-through: skewed traffic',
    about:
      'Zipf α = 1.0 over 100,000 keys, capacity 10%; 300,000 awaited getOrSet calls with an instant loader.',
    metric: 'nsPerOp',
    unit: 'ns per call',
    extra: [
      ['hitRatio', 'hit ratio', (value) => `${(value * 100).toFixed(2)}%`],
      ['loaderCalls', 'loader calls', (value) => value.toLocaleString('en-US')],
    ],
  },
};

const format = (value) =>
  value >= 100 ? Math.round(value).toLocaleString('en-US') : value.toFixed(1);

const lines = [];
const loads = metadata.loadAverages ?? [];
const meanLoad = loads.length ? loads.reduce((a, b) => a + b, 0) / loads.length : undefined;

lines.push('# Competitor benchmarks', '');
lines.push(
  `Generated ${metadata.generatedAt.slice(0, 10)} by \`node benchmarks/competitors/run.mjs\` on ` +
    `${metadata.cpu} (${metadata.logicalCpus} logical CPUs), Node ${metadata.node}, ${metadata.os}. ` +
    `Each cell is the median of ${metadata.repeats} runs, each in a fresh process; libraries are ` +
    'interleaved within every round. Raw data: [`competitors.json`](competitors.json).',
  '',
);
if (meanLoad !== undefined) {
  lines.push(
    `Mean one-minute load average during the run: ${meanLoad.toFixed(1)} on ` +
      `${metadata.logicalCpus} logical CPUs. ${
        meanLoad > metadata.logicalCpus * 0.5
          ? '**The machine was busy with other work: treat absolute numbers as provisional and rerun on an idle machine before quoting them.** Rankings are more robust than absolute values because libraries were interleaved.'
          : 'The machine was mostly idle.'
      }`,
    '',
  );
}
lines.push(
  'Each library is configured as its documentation shows for an in-memory cache with an entry ' +
    'limit; where a non-default setting is notably faster it appears as a separate row. ' +
    'lazy-layers `encoded` rows decode a private copy of a ~1 KiB record on every hit; every other ' +
    'in-memory library, and lazy-layers `reference` rows, return the stored object.',
  '',
);

for (const [scenario, spec] of Object.entries(SCENARIOS)) {
  const scenarioRows = rows.filter((row) => row.scenario === scenario);
  if (scenarioRows.length === 0) continue;
  lines.push(`## ${spec.title}`, '', spec.about, '');
  const extras = spec.extra ?? [];
  lines.push(
    `| Library | Version | Setting | ${spec.unit} (median) | min – max | ${extras.map(([, label]) => label).join(' | ')}${extras.length ? ' |' : ''}`,
  );
  lines.push(`|---|---|---|---:|---:|${extras.map(() => '---:|').join('')}`);
  const ranked = [...scenarioRows].sort((a, b) => {
    const left = a.summary?.[spec.metric]?.median ?? Number.POSITIVE_INFINITY;
    const right = b.summary?.[spec.metric]?.median ?? Number.POSITIVE_INFINITY;
    return left - right;
  });
  for (const row of ranked) {
    if (row.error) {
      lines.push(
        `| ${row.library} | ${row.version} | ${row.setting} | failed | ${row.error.slice(0, 80)} |`,
      );
      continue;
    }
    const value = row.summary[spec.metric];
    const extraCells = extras.map(([field, , render]) => {
      const stat = row.summary[field];
      return stat ? render(stat.median) : '—';
    });
    const name = row.library === 'lazy-layers-cache' ? `**${row.library}**` : row.library;
    lines.push(
      `| ${name} | ${row.version} | ${row.setting} | ${format(value.median)} | ${format(value.min)} – ${format(value.max)} |${extraCells.length ? ` ${extraCells.join(' | ')} |` : ''}`,
    );
  }
  lines.push('');
}

lines.push(
  '## Not measured here',
  '',
  '- Shared-tier (Redis) latency and multi-instance behaviour.',
  '- Production traces; all traffic is synthetic.',
  '- Throughput under many concurrent connections.',
  '',
);
process.stdout.write(`${lines.join('\n')}\n`);
