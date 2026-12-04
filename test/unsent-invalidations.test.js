/**
 * An invalidation the event bus does not take (a failed publish, or one an
 * open breaker skipped) is sent again once the bus recovers, so peers do not
 * keep serving the old value from memory until it expires.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Network } from './helpers/faults.js';

const { createCache, MemoryStore } = await import('../dist/index.js');
const { UnsentInvalidations, MAX_UNSENT_KEYS, MAX_UNSENT_PATTERNS } = await import(
  '../dist/cache/unsentInvalidations.js'
);

const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, timeoutMs = 3_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await tick(20);
  }
  return false;
}

function fleet(breaker = {}) {
  const network = new Network();
  const l2 = new MemoryStore();
  const make = () =>
    createCache({
      l2,
      eventBus: network.bus(),
      logging: { enabled: false },
      resilience: { eventBusCircuitBreaker: { minCooldownMs: 1, ...breaker } },
    });
  return { network, l2, writer: make(), reader: make() };
}

test('a delete whose publish failed reaches peers once the bus is back', async () => {
  const { network, writer, reader } = fleet();
  try {
    await Promise.all([writer.ready(), reader.ready()]);
    await writer.set('k', 'old');
    assert.equal(await reader.get('k'), 'old', 'the reader holds it in memory');
    network.down = true;
    await writer.invalidate('k');
    assert.equal(await reader.get('k'), 'old', 'the reader did not hear of it');
    network.down = false;
    assert.ok(await until(async () => (await reader.get('k')) === undefined), 'resent');
  } finally {
    await Promise.all([writer.close(), reader.close()]);
  }
});

test('changes skipped by an open breaker are resent too, a set as a delete', async () => {
  const { network, writer, reader } = fleet({ failureThreshold: 1, cooldownMs: 60_000 });
  try {
    await Promise.all([writer.ready(), reader.ready()]);
    await writer.set('a', 'old');
    await writer.set('b', 'old');
    assert.equal(await reader.get('a'), 'old');
    assert.equal(await reader.get('b'), 'old');
    network.down = true;
    await writer.set('a', 'new'); // fails and opens the breaker
    await writer.set('b', 'new'); // skipped
    network.down = false;
    const before = network.published.length;
    assert.ok(
      await until(
        async () => (await reader.get('a')) === 'new' && (await reader.get('b')) === 'new',
      ),
      'the reader reads the current values from L2',
    );
    const resent = network.published.slice(before);
    assert.ok(resent.length > 0 && resent.every((event) => event.type === 'del'));
    assert.deepEqual(new Set(resent.flatMap((event) => event.keys)), new Set(['a', 'b']));
  } finally {
    await Promise.all([writer.close(), reader.close()]);
  }
});

test('a pattern delete whose publish failed is resent', async () => {
  const { network, writer, reader } = fleet();
  try {
    await Promise.all([writer.ready(), reader.ready()]);
    await writer.set('user:1', 'old');
    assert.equal(await reader.get('user:1'), 'old');
    network.down = true;
    await writer.invalidateByPattern('user:*');
    network.down = false;
    assert.ok(await until(async () => (await reader.get('user:1')) === undefined));
  } finally {
    await Promise.all([writer.close(), reader.close()]);
  }
});

test('a closed cache stops resending', async () => {
  const { network, writer, reader } = fleet();
  await Promise.all([writer.ready(), reader.ready()]);
  network.down = true;
  await writer.invalidate('k');
  await writer.close();
  network.down = false;
  const before = network.published.length;
  await tick(1_200);
  assert.equal(network.published.length, before);
  await reader.close();
});

test('when the bus reports it is back, what it missed is sent at once', async () => {
  const { network, writer, reader } = fleet({
    failureThreshold: 1,
    minCooldownMs: 60_000,
    cooldownMs: 60_000,
  });
  try {
    await Promise.all([writer.ready(), reader.ready()]);
    await writer.set('k', 'old');
    assert.equal(await reader.get('k'), 'old');
    network.down = true;
    await writer.invalidate('k'); // fails and opens the breaker for a minute
    network.down = false;
    await tick(1_100);
    assert.equal(await reader.get('k'), 'old', 'the breaker holds the resend back');
    network.status('ready');
    assert.ok(await until(async () => (await reader.get('k')) === undefined, 500));
  } finally {
    await Promise.all([writer.close(), reader.close()]);
  }
});

test('unsent keys batch into deletes, generations go one by one', () => {
  const unsent = new UnsentInvalidations();
  assert.equal(unsent.empty, true);
  unsent.add({ type: 'del', keys: [], leases: ['x'] }); // a lease announcement: nothing to resend
  assert.equal(unsent.empty, true);
  for (let i = 0; i < 300; i++) unsent.add({ type: 'del', keys: [`k${i}`] });
  unsent.add({ type: 'set', keys: ['n'], keyTypes: ['number'], value: 1 });
  unsent.add({ type: 'del', keys: ['g'], generation: 7 });
  unsent.add({ type: 'pattern', pattern: 'user:*' });
  const events = unsent.take();
  assert.equal(unsent.empty, true);
  assert.deepEqual(events[0], { type: 'pattern', pattern: 'user:*' });
  assert.deepEqual(
    events.find((event) => event.generation !== undefined),
    { type: 'del', keys: ['g'], keyTypes: ['string'], generation: 7 },
  );
  const plain = events.filter((event) => event.type === 'del' && event.generation === undefined);
  assert.deepEqual(
    plain.map((event) => event.keys.length),
    [256, 45],
  );
  assert.equal(plain[1].keyTypes.at(-1), 'number', 'key types are kept');
  assert.deepEqual(unsent.take(), []);
});

test('past the bounds, peers are told to drop everything', () => {
  const keys = new UnsentInvalidations();
  for (let i = 0; i <= MAX_UNSENT_KEYS; i++) keys.add({ type: 'del', keys: [`k${i}`] });
  assert.deepEqual(keys.take(), [{ type: 'pattern', pattern: '*' }]);
  assert.equal(keys.empty, true);

  const patterns = new UnsentInvalidations();
  for (let i = 0; i <= MAX_UNSENT_PATTERNS; i++)
    patterns.add({ type: 'pattern', pattern: `p${i}:*` });
  assert.deepEqual(patterns.take(), [{ type: 'pattern', pattern: '*' }]);

  const all = new UnsentInvalidations();
  all.add({ type: 'pattern', pattern: '*' });
  all.add({ type: 'del', keys: ['k'] });
  assert.deepEqual(all.take(), [{ type: 'pattern', pattern: '*' }]);
});
