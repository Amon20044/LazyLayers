/**
 * Rolling-deploy safety: an instance running the last release and an instance
 * running the working tree share one Redis and one event bus.
 *
 * Both directions are exercised, because a rolling deploy has old instances
 * reading what new ones wrote and new instances reading what old ones wrote.
 *
 * Requires REDIS_URL and a baseline build (`node scripts/build-baseline.mjs`).
 * Skips, with the reason, when either is missing.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';

process.env.NODE_ENV = 'production';

const BASELINE_VERSION = '0.7.0';
const PROPAGATION_TIMEOUT_MS = 2_000;
const POLL_INTERVAL_MS = 10;

const REDIS_URL = process.env.REDIS_URL;
const baselineEntry = new URL(`../.baseline/${BASELINE_VERSION}/dist/index.js`, import.meta.url);

const skipReason = !REDIS_URL
  ? 'REDIS_URL not provided'
  : !existsSync(baselineEntry)
    ? `baseline ${BASELINE_VERSION} not built; run node scripts/build-baseline.mjs`
    : undefined;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Poll until `probe` returns true, so the test waits for propagation instead of guessing a delay. */
async function waitFor(description, probe) {
  const deadline = Date.now() + PROPAGATION_TIMEOUT_MS;

  while (Date.now() < deadline) {
    if (await probe()) return;
    await sleep(POLL_INTERVAL_MS);
  }

  assert.fail(`Timed out after ${PROPAGATION_TIMEOUT_MS}ms waiting for: ${description}`);
}

/** One cache instance built entirely from one version of the package. */
async function startInstance(library, Redis, { label, prefix, channel }) {
  const client = new Redis(REDIS_URL, { maxRetriesPerRequest: 1 });
  const bus = new library.RedisEventBus(client, channel);
  await bus.connect();

  const events = [];
  const cache = new library.LazyLayersCache({
    source: label,
    l2: new library.RedisStore(client, { prefix }),
    eventBus: bus,
    broadcastSet: true,
    ttlMs: 30_000,
    logging: { enabled: false },
    events: [(event) => events.push(event)],
  });
  await cache.ready();

  return {
    label,
    cache,
    events,
    async stop() {
      await cache.close();
      await bus.disconnect();
      client.disconnect();
    },
  };
}

async function startPair(t) {
  const Redis = (await import('ioredis')).default;
  const baseline = await import(baselineEntry.href);
  const current = await import('../dist/index.js');

  const scope = `mixed-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const shared = { prefix: `${scope}:`, channel: `${scope}.events` };

  const older = await startInstance(baseline, Redis, { label: `v${BASELINE_VERSION}`, ...shared });
  const newer = await startInstance(current, Redis, { label: 'working-tree', ...shared });

  t.after(async () => {
    await older.stop();
    await newer.stop();
  });

  return { older, newer };
}

/** Every direction-specific check takes the writer first and the reader second. */
function bothDirections({ older, newer }) {
  return [
    { name: 'old writes, new reads', writer: older, reader: newer },
    { name: 'new writes, old reads', writer: newer, reader: older },
  ];
}

test('a value written by one version is read by the other', { skip: skipReason }, async (t) => {
  const pair = await startPair(t);

  for (const { name, writer, reader } of bothDirections(pair)) {
    const key = `value:${writer.label}`;
    const value = { id: 7, tags: ['a', 'b'], nested: { ok: true }, note: 'x'.repeat(2_000) };

    await writer.cache.set(key, value);

    assert.deepEqual(await reader.cache.get(key), value, name);
  }
});

test('null, numbers, strings and collections survive the trip in both directions', {
  skip: skipReason,
}, async (t) => {
  const pair = await startPair(t);
  const values = [null, 0, 42.5, '', 'text', [1, 2, 3], { deep: { empty: [] } }];

  for (const { name, writer, reader } of bothDirections(pair)) {
    for (const [index, value] of values.entries()) {
      const key = `kinds:${writer.label}:${index}`;

      await writer.cache.set(key, value);

      assert.deepEqual(await reader.cache.get(key), value, `${name}, value #${index}`);
    }
  }
});

test('a delete on one version removes the value from the other', {
  skip: skipReason,
}, async (t) => {
  const pair = await startPair(t);

  for (const { name, writer, reader } of bothDirections(pair)) {
    const key = `delete:${writer.label}`;

    await writer.cache.set(key, { live: true });
    assert.deepEqual(await reader.cache.get(key), { live: true }, `${name}: reader warmed`);

    await writer.cache.delete(key);

    await waitFor(
      `${name}: reader stops serving the deleted key`,
      async () => (await reader.cache.get(key)) === undefined,
    );
  }
});

test('a pattern invalidation on one version clears matching keys on the other', {
  skip: skipReason,
}, async (t) => {
  const pair = await startPair(t);

  for (const { name, writer, reader } of bothDirections(pair)) {
    const family = `catalog:${writer.label}`;

    await writer.cache.set(`${family}:1`, { item: 1 });
    await writer.cache.set(`${family}:2`, { item: 2 });
    await writer.cache.set(`keep:${writer.label}`, { item: 'kept' });
    await reader.cache.get(`${family}:1`);
    await reader.cache.get(`${family}:2`);

    await writer.cache.deleteByPattern(`${family}:*`);

    await waitFor(
      `${name}: reader drops the whole family`,
      async () =>
        (await reader.cache.get(`${family}:1`)) === undefined &&
        (await reader.cache.get(`${family}:2`)) === undefined,
    );
    assert.deepEqual(
      await reader.cache.get(`keep:${writer.label}`),
      { item: 'kept' },
      `${name}: unrelated key kept`,
    );
  }
});

test('a load on one version primes the local layer of the other', {
  skip: skipReason,
}, async (t) => {
  const pair = await startPair(t);

  for (const { name, writer, reader } of bothDirections(pair)) {
    const key = `prime:${writer.label}`;

    await writer.cache.getOrSet(key, async () => ({ loadedBy: writer.label }));

    await waitFor(`${name}: reader receives the peer set event`, async () =>
      reader.events.some((event) => event.type === 'set:received' && event.key === key),
    );
    assert.deepEqual(await reader.cache.get(key), { loadedBy: writer.label }, name);
  }
});

test('concurrent cold loads across versions run the loader once', {
  skip: skipReason,
}, async (t) => {
  const { older, newer } = await startPair(t);
  const key = 'herd:shared';
  let loaderCalls = 0;

  const loader = async () => {
    loaderCalls += 1;
    await sleep(100);
    return { loaded: true };
  };

  const results = await Promise.all([
    older.cache.getOrSet(key, loader),
    newer.cache.getOrSet(key, loader),
    older.cache.getOrSet(key, loader),
    newer.cache.getOrSet(key, loader),
  ]);

  assert.equal(loaderCalls, 1, 'the cross-process lease admits one loader');
  for (const result of results) assert.deepEqual(result, { loaded: true });
});

test('a tagged value written by the new version is a miss for the old one, and its invalidation is harmless there', {
  skip: skipReason,
}, async (t) => {
  const { older, newer } = await startPair(t);
  const key = 'tagged:product';

  await newer.cache.set(key, { id: 1 }, { tags: ['products'] });
  assert.deepEqual(await newer.cache.get(key), { id: 1 });
  // 0.7 cannot check tags, so it must not serve the value.
  assert.equal(await older.cache.get(key), undefined);

  // The old version's own data survives the tag invalidation it receives.
  await older.cache.set('untagged:old', { kept: true });
  await newer.cache.invalidateTags(['products']);
  await waitFor(
    'the new version drops the tagged value',
    async () => (await newer.cache.get(key)) === undefined,
  );
  await sleep(50);
  assert.deepEqual(await older.cache.get('untagged:old'), { kept: true });
  assert.equal(
    older.events.some((event) => event.type === 'invalidation:untrusted'),
    false,
    'the old version treats the tag invalidation as an ordinary delete, not a gap',
  );
});
