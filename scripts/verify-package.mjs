import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const output = execFileSync(npm, ['pack', '--dry-run', '--json', '--ignore-scripts'], {
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'inherit'],
});
const packResult = JSON.parse(output);
const tarball = Array.isArray(packResult) ? packResult[0] : packResult['lazy-layers-cache'];

assert.ok(tarball, 'npm pack did not return tarball metadata');

const packagedPaths = new Set(tarball.files.map(({ path }) => path));
for (const path of [
  'README.md',
  'LICENSE',
  'dist/index.js',
  'dist/index.d.ts',
  'dist/transactions/index.js',
  'dist/transactions/index.d.ts',
  'dist/cloudflare-events/index.js',
  'dist/cloudflare-events/index.d.ts',
  'dist/cloudflare/index.js',
  'dist/cloudflare/index.d.ts',
  'dist/coordination/index.js',
  'dist/coordination/index.d.ts',
  'dist-cjs/index.js',
  'dist-cjs/transactions/index.js',
  'dist-cjs/cloudflare-events/index.js',
  'dist-cjs/cloudflare/index.js',
  'dist-cjs/coordination/index.js',
  'dist/testing/index.js',
  'dist/testing/index.d.ts',
  'dist-cjs/testing/index.js',
  'MIGRATION.md',
  'BENCHMARKS.md',
  'dist-cjs/package.json',
]) {
  assert.ok(packagedPaths.has(path), `published package is missing ${path}`);
}

assert.ok(
  ![...packagedPaths].some((path) => path.startsWith('src/') || path.startsWith('test/')),
  'published package must not contain source or test files',
);

const esm = await import('lazy-layers-cache');
const require = createRequire(import.meta.url);
const cjs = require('lazy-layers-cache');
const txEsm = await import('lazy-layers-cache/transactions');
const txCjs = require('lazy-layers-cache/transactions');
const cfEsm = await import('lazy-layers-cache/cloudflare-events');
const cfCjs = require('lazy-layers-cache/cloudflare-events');
const edgeEsm = await import('lazy-layers-cache/cloudflare');
const edgeCjs = require('lazy-layers-cache/cloudflare');
const coordEsm = await import('lazy-layers-cache/coordination');
const coordCjs = require('lazy-layers-cache/coordination');
const testingEsm = await import('lazy-layers-cache/testing');
const testingCjs = require('lazy-layers-cache/testing');
for (const [format, kit] of [
  ['ESM', testingEsm],
  ['CommonJS', testingCjs],
]) {
  for (const name of ['storeConformance', 'eventBusConformance', 'evictionPolicyConformance']) {
    assert.equal(typeof kit[name], 'function', `${format} testing entry is missing ${name}`);
  }
}

for (const [format, exported] of [
  ['ESM', esm],
  ['CommonJS', cjs],
]) {
  assert.equal(
    typeof exported.createCache,
    'function',
    `${format} createCache export is unavailable`,
  );
  assert.equal(
    typeof exported.LazyLayersCache,
    'function',
    `${format} LazyLayersCache export is unavailable`,
  );
  assert.equal(
    typeof exported.MemoryBudget,
    'function',
    `${format} MemoryBudget export is unavailable`,
  );
  assert.equal(
    typeof exported.getRedisCoreHealth,
    'function',
    `${format} Redis compatibility export is unavailable`,
  );
}

for (const [format, exported] of [
  ['ESM', cfEsm],
  ['CommonJS', cfCjs],
]) {
  assert.equal(
    typeof exported.parseCloudflarePlatformEvent,
    'function',
    `${format} Cloudflare events export is unavailable`,
  );
}

for (const [format, exported] of [
  ['ESM', edgeEsm],
  ['CommonJS', edgeCjs],
]) {
  assert.equal(
    typeof exported.CloudflareWorkerCache,
    'function',
    `${format} Cloudflare cache export is unavailable`,
  );
}

for (const [format, exported] of [
  ['ESM', coordEsm],
  ['CommonJS', coordCjs],
]) {
  for (const name of [
    'createCoordinationCore',
    'durableObjectCoordination',
    'mongoCoordination',
    'localCoordination',
    'createCoordinationObject',
    'consumeRateLimit',
    'RemoteCacheStore',
    'BroadcastEventBus',
    'MongoChangeStreamEventBus',
  ]) {
    assert.equal(
      typeof exported[name],
      'function',
      `${format} coordination export ${name} is unavailable`,
    );
  }
}

for (const [format, exported] of [
  ['ESM', txEsm],
  ['CommonJS', txCjs],
]) {
  assert.equal(
    typeof exported.RedisOperationStore,
    'function',
    `${format} transaction store export is unavailable`,
  );
  assert.equal(
    typeof exported.RedisOperationTransport,
    'function',
    `${format} transaction transport export is unavailable`,
  );
  assert.equal(
    typeof exported.operationKey,
    'function',
    `${format} transaction key export is unavailable`,
  );
}

console.log(`Package verification passed for ${tarball.name}@${tarball.version}.`);
