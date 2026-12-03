#!/usr/bin/env node
/**
 * Copy the source of the competitor packages that beat Lazy Layers somewhere
 * into ./packages, at the exact versions the benchmarks pin, for reading.
 *
 *   (cd benchmarks/competitors && npm ci)
 *   node research/competitors/sync.mjs
 *
 * ./packages is gitignored: it is third-party code, kept only for study. The
 * notes in README.md are what this repository keeps.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const installed = path.join(here, '../../benchmarks/competitors/node_modules');
const target = path.join(here, 'packages');

/** Fastest at something in BENCHMARKS.md, or ahead of us on a feature. */
const PACKAGES = [
  'quick-lru',
  'lru-cache',
  '@isaacs/ttlcache',
  'mnemonist',
  'tiny-lru',
  'toad-cache',
  'layered-loader',
  'async-cache-dedupe',
  '@epic-web/cachified',
  'bentocache',
];

if (!existsSync(installed)) {
  throw new Error('Install the pinned versions first: (cd benchmarks/competitors && npm ci)');
}
rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
for (const name of PACKAGES) {
  const from = path.join(installed, name);
  const { version } = JSON.parse(readFileSync(path.join(from, 'package.json'), 'utf8'));
  const to = path.join(target, `${name.replace('/', '__')}@${version}`);
  cpSync(from, to, {
    recursive: true,
    // Their own dependencies are not part of what we study.
    filter: (source) => !path.relative(from, source).split(path.sep).includes('node_modules'),
  });
  console.log(`${name}@${version}`);
}
