// Runs a cache under simulated traffic with the observability dashboard on,
// for trying the dashboard and taking its screenshots.
//
//   npm run build && node scripts/demo-dashboard.mjs
//   open http://127.0.0.1:4717/__lazylayers?token=demo
//
// Memory is the L1. The shared L2 is Redis when REDIS_URL is set (the demo
// flushes that database), otherwise a second MemoryStore. The loader stands in
// for a database.

import { createCache, MemoryStore, RedisStore } from '../dist/index.js';

const port = Number(process.env.PORT ?? 4717);

/**
 * Redis when REDIS_URL is set, none with MEMORY_ONLY=1, otherwise a second
 * MemoryStore standing in for Redis.
 */
async function sharedLayer() {
  if (process.env.MEMORY_ONLY === '1') return false;
  if (!process.env.REDIS_URL) return new MemoryStore({ levels: { L1: { maxEntries: 50_000 } } });
  const { default: Redis } = await import('ioredis');
  const client = new Redis(process.env.REDIS_URL);
  await client.flushdb();
  return new RedisStore(client, { prefix: 'demo:' });
}
const shared = await sharedLayer();

const cache = createCache({
  l1: new MemoryStore({ levels: { L1: { maxEntries: 150 } } }),
  l2: shared,
  ttlMs: 60_000,
  observability: {
    enabled: true,
    quiet: true,
    auth: { token: process.env.LAZY_OBS_TOKEN ?? 'demo' },
    server: { host: '127.0.0.1', port },
    prometheus: true,
  },
});

/** Zipf-like popularity: a few hot products, a long tail. */
const hot = (n) => Math.floor(n * Math.random() ** 3);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const users = ['ada', 'linus', 'grace', 'ken', 'barbara', 'dennis', 'margaret', 'alan'];

async function fromDatabase(kind, id) {
  await sleep(8 + Math.random() * 30);
  if (Math.random() < 0.01) throw new Error(`${kind} ${id}: connection reset`);
  if (kind === 'product') {
    return {
      id,
      name: `Product ${id}`,
      price: Math.round(Math.random() * 9_900) / 100,
      stock: Math.floor(Math.random() * 40),
      tags: ['catalog', id % 2 ? 'apparel' : 'home'],
    };
  }
  if (kind === 'user') return { id, name: id, plan: id.length % 2 ? 'pro' : 'free', seats: 3 };
  return {
    id,
    items: Math.floor(Math.random() * 6),
    total: Math.round(Math.random() * 30_000) / 100,
  };
}

async function request() {
  const roll = Math.random();
  try {
    if (roll < 0.62) {
      const id = hot(600);
      await cache.getOrSet(`product:${id}`, () => fromDatabase('product', id), {
        tags: ['catalog'],
      });
    } else if (roll < 0.82) {
      const id = users[hot(users.length)];
      await cache.getOrSet(`user:${id}`, () => fromDatabase('user', id));
    } else if (roll < 0.95) {
      const id = `c-${hot(120)}`;
      await cache.getOrSet(`cart:${id}`, () => fromDatabase('cart', id), { ttlMs: 15_000 });
    } else if (roll < 0.985) {
      const id = hot(600);
      await cache.set(`product:${id}`, await fromDatabase('product', id), { tags: ['catalog'] });
    } else {
      await cache.delete(`cart:c-${hot(120)}`);
    }
  } catch {
    // A failed load is part of the demo: the dashboard counts it.
  }
}

async function traffic() {
  for (;;) {
    // Bursts and lulls, so the charts have a shape.
    const wave = 1 + Math.sin(Date.now() / 9_000);
    const batch = Math.round(12 + 30 * wave);
    // A stampede on one key now and then shows coalescing.
    if (Math.random() < 0.08) {
      const id = hot(600);
      await cache.delete(`product:${id}`);
      await Promise.all(
        Array.from({ length: 24 }, () =>
          cache.getOrSet(`product:${id}`, () => fromDatabase('product', id)).catch(() => {}),
        ),
      );
    }
    await Promise.all(Array.from({ length: batch }, request));
    await sleep(60);
  }
}

await cache.ready();
const server = cache.getObservabilityServer();
console.log(`dashboard: ${server?.url ?? `http://127.0.0.1:${port}/__lazylayers`}?token=demo`);
void traffic();

const stop = async () => {
  await cache.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
