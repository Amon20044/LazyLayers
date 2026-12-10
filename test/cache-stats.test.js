import assert from 'node:assert/strict';
import { test } from 'node:test';

const { createCache, MemoryStore, ObservabilityCollector } = await import('../dist/index.js');

const statsOnly = { enabled: true, server: false, maxEvents: 0 };

test('stats() is undefined while observability is off', async () => {
  const cache = createCache();
  await cache.set('a', 1);
  await cache.get('a');
  assert.equal(cache.stats(), undefined);
  await cache.close();
});

test('stats() counts hits, misses and loads per lookup in memory', async () => {
  const cache = createCache({ observability: statsOnly });
  await cache.set('a', 1);
  assert.equal(await cache.get('a'), 1);
  assert.equal(cache.peekLocal('a'), 1);
  assert.equal(await cache.get('missing'), undefined);
  assert.equal(await cache.getOrSet('b', async () => 2), 2);
  assert.equal(await cache.getOrSet('b', async () => 3), 2);

  const s = cache.stats();
  assert.equal(s.hits, 3);
  assert.equal(s.misses, 2);
  assert.equal(s.hitRate, 3 / 5);
  assert.deepEqual(s.hitsByLevel, { L1: 3, L2: 0 });
  assert.equal(s.loads, 1);
  assert.equal(s.sets, 2);
  await cache.close();
});

test('a memory miss answered by the shared layer is one hit, not a hit and a miss', async () => {
  const shared = new MemoryStore();
  const writer = createCache({ l2: shared });
  await writer.set('k', 'v');

  const reader = createCache({ l2: shared, observability: statsOnly });
  assert.equal(await reader.get('k'), 'v'); // L1 miss, L2 hit
  assert.equal(await reader.get('k'), 'v'); // L1 hit
  assert.equal(await reader.get('none'), undefined); // L1 miss, L2 miss

  const s = reader.stats();
  assert.equal(s.hits, 2);
  assert.equal(s.misses, 1);
  assert.equal(s.hitRate, 2 / 3);
  assert.deepEqual(s.hitsByLevel, { L1: 1, L2: 1 });
  await Promise.all([writer.close(), reader.close()]);
});

test('coalesced callers count once as a load and the rest as coalesced', async () => {
  const cache = createCache({ observability: statsOnly });
  let calls = 0;
  const loader = async () => {
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 10));
    return 'v';
  };
  await Promise.all(Array.from({ length: 5 }, () => cache.getOrSet('hot', loader)));
  const s = cache.stats();
  assert.equal(calls, 1);
  assert.equal(s.loads, 1);
  assert.equal(s.coalesced, 4);
  assert.equal(s.originOffload, 4 / 5);
  await cache.close();
});

test('stats({ reset: true }) returns the window and starts a new one', async () => {
  const cache = createCache({ observability: statsOnly });
  await cache.set('a', 1);
  await cache.get('a');
  const first = cache.stats({ reset: true });
  assert.equal(first.hits, 1);
  const second = cache.stats();
  assert.equal(second.hits, 0);
  assert.equal(second.sets, 0);
  assert.ok(second.since >= first.since);
  await cache.close();
});

test('maxEvents: 0 keeps no event copies but still counts', async () => {
  const cache = createCache({ observability: statsOnly });
  for (let i = 0; i < 100; i += 1) await cache.set(`k${i}`, i);
  const handler = cache.getObservabilityHandler();
  assert.equal(typeof handler, 'function');
  assert.equal(cache.stats().sets, 100);
  await cache.close();

  const collector = new ObservabilityCollector(0);
  collector.handle({ type: 'hit', key: 'a', level: 'L1' });
  assert.deepEqual(collector.recentEvents(), []);
  const o = collector.overview();
  assert.equal(o.totalEvents, 1);
  assert.equal(o.bufferedEvents, 0);
  assert.equal(o.hits, 1);
});

test('maxEvents: 0 still streams to a live feed', () => {
  const collector = new ObservabilityCollector(0);
  const seen = [];
  collector.subscribe((event) => seen.push(event.type));
  collector.handle({ type: 'set', key: 'a', levels: ['L1'] });
  assert.deepEqual(seen, ['set']);
  assert.deepEqual(collector.recentEvents(), []);
});

test('overview hitRatio counts a lookup once when a shared layer is present', () => {
  const collector = new ObservabilityCollector(10, undefined, { sharedLayer: true });
  collector.handle({ type: 'miss', key: 'a', level: 'L1' });
  collector.handle({ type: 'hit', key: 'a', level: 'L2' });
  collector.handle({ type: 'miss', key: 'b', level: 'L1' });
  collector.handle({ type: 'miss', key: 'b', level: 'L2' });
  const o = collector.overview();
  assert.equal(o.hits, 1);
  assert.equal(o.misses, 1);
  assert.equal(o.hitRatio, 0.5);
});

test('the event buffer stays within maxBufferBytes and keeps the newest events', () => {
  const collector = new ObservabilityCollector(1000, undefined, { maxBufferBytes: 2048 });
  for (let i = 0; i < 500; i += 1) {
    collector.handle({ type: 'hit', key: `key-${i}-${'x'.repeat(40)}`, level: 'L1' });
  }
  const events = collector.recentEvents();
  const bytes = events.reduce((sum, event) => sum + JSON.stringify(event).length, 0);
  assert.ok(events.length > 0 && events.length < 500, `kept ${events.length}`);
  assert.ok(bytes <= 2048, `buffer holds ${bytes} bytes`);
  assert.equal(events.at(-1).data.key.startsWith('key-499-'), true, 'newest kept');
  assert.deepEqual(
    events.map((e) => e.seq),
    [...events.map((e) => e.seq)].sort((a, b) => a - b),
    'chronological',
  );
  assert.equal(collector.overview().totalEvents, 500);
});

test('counting only prints no dashboard notice and no generated token', async () => {
  const warnings = [];
  const original = console.warn;
  console.warn = (message) => warnings.push(String(message));
  try {
    const cache = createCache({ observability: statsOnly });
    await cache.close();
  } finally {
    console.warn = original;
  }
  assert.deepEqual(warnings, []);
});
