#!/usr/bin/env node
/**
 * How long a server waiting for another server's load takes to get the
 * value after that load finishes: woken over the event bus, or polling.
 *
 *   npm run build && node benchmarks/lease-wait.mjs [--rounds=200]
 *
 * Two caches share one Redis (the in-memory double from the test suite, so
 * the number is the cache's own delay, not network time) and, in the bus
 * case, an in-process event bus. Cache A loads a key with a 20 ms loader;
 * cache B asks for it 5 ms later and waits. The reported delay is the time
 * from A's load returning to B getting the value. Median and p95 of every
 * round. Prints a markdown table.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { AuditRedis } from '../test/helpers/audit-redis.mjs';

const { HybridCache, RedisStore } = await import('../dist/index.js');
const { BroadcastEventBus } = await import('../dist/coordination/index.js');

const rounds = Number(
  process.argv.find((value) => value.startsWith('--rounds='))?.slice('--rounds='.length) ?? 200,
);
const quiet = { enabled: false };

function joinedBuses() {
  const buses = [];
  for (let index = 0; index < 2; index += 1) {
    const bus = new BroadcastEventBus({
      send: async (payload) => {
        await Promise.all(
          buses.filter((other) => other !== bus).map((other) => other.deliver(payload)),
        );
      },
    });
    buses.push(bus);
  }
  return buses;
}

async function measure(label, { bus, tags }) {
  const redis = new AuditRedis();
  const [busA, busB] = bus ? joinedBuses() : [undefined, undefined];
  const make = (eventBus, source) =>
    new HybridCache({
      l2: new RedisStore(redis, { prefix: 'wait:', keyLayout: 'v2' }),
      eventBus,
      source,
      logging: quiet,
      distributedLock: { pollMs: 50, waitTimeoutMs: 10_000 },
    });
  const a = make(busA, 'a');
  const b = make(busB, 'b');
  await Promise.all([a.ready(), b.ready()]);
  const options = tags ? { tags: ['t'] } : undefined;
  const delays = [];
  for (let round = 0; round < rounds; round += 1) {
    const key = `k${round}`;
    let loadedAt = 0;
    const loading = a.getOrSet(
      key,
      async () => {
        await sleep(20);
        loadedAt = performance.now();
        return round;
      },
      options,
    );
    await sleep(5);
    await b.getOrSet(key, async () => -1, options);
    delays.push(performance.now() - loadedAt);
    await loading;
  }
  await Promise.all([a.close(), b.close()]);
  delays.sort((x, y) => x - y);
  const at = (share) => delays[Math.min(delays.length - 1, Math.floor(delays.length * share))];
  return { label, median: at(0.5), p95: at(0.95) };
}

const results = [
  await measure('Polling every 50 ms (no event bus)', { bus: false }),
  await measure('Woken by the `set` broadcast', { bus: true }),
  await measure('Woken by a lease announcement (tagged value)', { bus: true, tags: true }),
];

console.log(`Rounds: ${rounds}. Node ${process.version}.\n`);
console.log('| How the waiter learns the value is ready | Median delay | p95 delay |');
console.log('|---|---:|---:|');
for (const { label, median, p95 } of results) {
  console.log(`| ${label} | ${median.toFixed(2)} ms | ${p95.toFixed(2)} ms |`);
}
