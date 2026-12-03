#!/usr/bin/env node
/**
 * Builds a released version of this package from its git tag into
 * `.baseline/<version>/dist`.
 *
 * Two things depend on a baseline build:
 *   - paired benchmarks, which compare the working tree against a release on the
 *     same machine in the same run (`LAZY_AUDIT_MODULE=.baseline/<version>/dist/index.js`);
 *   - the mixed-version test, which proves a rolling deploy is safe.
 *
 * The baseline resolves its dependencies from this repository's `node_modules`,
 * so every runtime dependency of the baseline version must stay installed here
 * (as a dev dependency once the working tree no longer needs it at runtime).
 *
 * Usage: node scripts/build-baseline.mjs [version]   (default: 0.7.0)
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_BASELINE_VERSION = '0.7.0';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const version = process.argv[2] ?? DEFAULT_BASELINE_VERSION;

if (!/^\d+\.\d+\.\d+$/.test(version)) {
  throw new RangeError(`Baseline version must look like 1.2.3, received: ${version}`);
}

const tag = `v${version}`;
const baselineRoot = path.join(repositoryRoot, '.baseline', version);
const builtEntry = path.join(baselineRoot, 'dist', 'index.js');

function git(args, options = {}) {
  return execFileSync('git', args, { cwd: repositoryRoot, ...options });
}

function resolveTagCommit() {
  try {
    return git(['rev-parse', '--verify', `${tag}^{commit}`], { encoding: 'utf8' }).trim();
  } catch {
    throw new Error(`Git tag ${tag} does not exist. Create it before building a baseline.`);
  }
}

function extractSources() {
  rmSync(baselineRoot, { recursive: true, force: true });
  mkdirSync(baselineRoot, { recursive: true });

  const archive = git(['archive', '--format=tar', tag, 'src', 'tsconfig.json', 'package.json'], {
    maxBuffer: 256 * 1024 * 1024,
  });
  execFileSync('tar', ['-x', '-C', baselineRoot], { input: archive });
}

function compile() {
  const compiler = path.join(repositoryRoot, 'node_modules', '.bin', 'tsc');
  execFileSync(compiler, ['-p', path.join(baselineRoot, 'tsconfig.json')], {
    cwd: baselineRoot,
    stdio: 'inherit',
  });
}

const commit = resolveTagCommit();
const stampPath = path.join(baselineRoot, 'baseline.json');

extractSources();
compile();

if (!existsSync(builtEntry)) {
  throw new Error(`Baseline build did not produce ${builtEntry}`);
}

writeFileSync(stampPath, `${JSON.stringify({ version, tag, commit }, null, 2)}\n`);
console.log(
  `Built ${tag} (${commit.slice(0, 7)}) into ${path.relative(repositoryRoot, builtEntry)}`,
);
