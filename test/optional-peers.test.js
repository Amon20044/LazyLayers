/**
 * Redis, RabbitMQ, NATS and the native codecs are optional peers: importing
 * the package must not load them, and a feature that needs a missing one must
 * say exactly what to install.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';

const OPTIONAL_PEERS = /node_modules\/(ioredis|amqplib|@nats-io|lz4-napi|snappy)\//;

function loadedPeers(script) {
  const output = execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' });
  return JSON.parse(output);
}

test('the CommonJS root entry loads no optional peer', () => {
  const peers = loadedPeers(`
    require('./dist-cjs/index.js');
    const peers = Object.keys(require.cache).filter((p) => ${OPTIONAL_PEERS}.test(p));
    console.log(JSON.stringify(peers));
  `);
  assert.deepEqual(peers, []);
});

test('the ESM root entry loads no client library for Redis, RabbitMQ or NATS', async () => {
  const output = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
      import { registerHooks } from 'node:module';
      const seen = [];
      registerHooks({
        resolve(specifier, context, next) {
          if (/^(ioredis|amqplib|@nats-io\\/)/.test(specifier)) seen.push(specifier);
          return next(specifier, context);
        },
      });
      await import('./dist/index.js');
      console.log(JSON.stringify(seen));
      `,
    ],
    { encoding: 'utf8' },
  );
  assert.deepEqual(JSON.parse(output), []);
});

test('a missing optional peer is reported with the package to install', async () => {
  const { importPeer } = await import('../dist/utils/optionalPeer.js');
  const { MissingPeerDependencyError } = await import('../dist/index.js');
  await assert.rejects(
    importPeer(
      'lazy-layers-no-such-package',
      'TestFeature',
      () => import('lazy-layers-no-such-package'),
    ),
    (error) => {
      assert.ok(error instanceof MissingPeerDependencyError);
      assert.equal(error.code, 'MISSING_PEER_DEPENDENCY');
      assert.match(error.message, /npm install lazy-layers-no-such-package/);
      return true;
    },
  );
});

test('native codecs can be registered synchronously and are found in the background', async () => {
  const lib = await import('../dist/index.js');
  await lib.nativeCodecsReady;
  assert.equal(lib.LZ4_AVAILABLE(), true, 'lz4-napi is installed for development');
  assert.throws(() => lib.registerNativeCodecs({ lz4: {} }), /compressSync/);
});
