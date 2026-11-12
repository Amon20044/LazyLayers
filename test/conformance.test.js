/**
 * Every built-in store, eviction policy and event bus passes the public
 * conformance kits from lazy-layers-cache/testing — the same checks offered
 * to anyone writing an adapter.
 */
import { test } from 'node:test';

const lib = await import('../dist/index.js');
const coordination = await import('../dist/coordination/index.js');
const { evictionPolicyConformance, eventBusConformance, storeConformance } = await import(
  '../dist/testing/index.js'
);

function register(checks) {
  for (const check of checks) test(check.name, { timeout: 15_000 }, check.run);
}

function memoryStore(levels) {
  return () => {
    const memoryBudget = new lib.MemoryBudget({ maxMemory: 64 * 1024 * 1024, sampleIntervalMs: 0 });
    const store = new lib.MemoryStore({
      memoryBudget,
      levels: { L1: { freezeValues: false, ...levels } },
    });
    return {
      store,
      cleanup: () => {
        store.close();
        memoryBudget.close();
      },
    };
  };
}

// ── Stores ──────────────────────────────────────────────────────────────────

for (const [label, levels] of [
  ['MemoryStore (encoded, s3fifo default)', {}],
  ['MemoryStore (encoded, lru)', { policy: 'lru' }],
  ['MemoryStore (encoded, sieve)', { policy: 'sieve' }],
  ['MemoryStore (reference, fifo)', { valueMode: 'reference', policy: 'fifo' }],
]) {
  register(storeConformance(memoryStore(levels), { label }));
}

/** An in-memory stand-in for a Workers KV binding. */
function kvNamespace() {
  const entries = new Map();
  return {
    async get(key) {
      const entry = entries.get(key);
      if (!entry) return null;
      if (entry.expiresAt !== undefined && entry.expiresAt <= Date.now()) {
        entries.delete(key);
        return null;
      }
      return Uint8Array.from(entry.bytes).buffer;
    },
    async put(key, value, options) {
      const ttl = options?.expirationTtl;
      entries.set(key, {
        bytes: Uint8Array.from(value),
        expiresAt: ttl === undefined ? undefined : Date.now() + ttl * 1000,
      });
    },
    async delete(key) {
      entries.delete(key);
    },
    async list({ prefix = '', cursor, limit = 1000 } = {}) {
      const keys = [...entries.keys()]
        .filter((key) => key.startsWith(prefix) && (!cursor || key > cursor))
        .sort()
        .slice(0, limit);
      const last = keys.at(-1);
      return {
        keys: keys.map((name) => ({ name })),
        list_complete:
          !last || ![...entries.keys()].some((key) => key.startsWith(prefix) && key > last),
        cursor: last,
      };
    },
  };
}

// Workers KV's shortest TTL is 60 seconds, so the expiry check does not apply.
register(
  storeConformance(() => new lib.CloudflareKVStore(kvNamespace(), { prefix: 'conformance:' }), {
    label: 'CloudflareKVStore',
    ttl: false,
  }),
);

register(
  storeConformance(
    () => {
      const shared = coordination.localCoordination(
        coordination.createCoordinationCore(coordination.memoryCoordinationStorage()),
      );
      return new coordination.RemoteCacheStore(shared.cacheTier(), { ttlMs: 60_000 });
    },
    { label: 'RemoteCacheStore (local coordination)' },
  ),
);

const REDIS_URL = process.env.REDIS_URL;
if (REDIS_URL) {
  const { default: Redis } = await import('ioredis');
  for (const keyLayout of ['v2', 'legacy']) {
    register(
      storeConformance(
        async () => {
          const client = new Redis(REDIS_URL, { maxRetriesPerRequest: 1 });
          const prefix = `conformance:${keyLayout}:${process.pid}:${Math.random().toString(36).slice(2)}:`;
          const store = new lib.RedisStore(client, { prefix, keyLayout });
          return { store, cleanup: () => client.disconnect() };
        },
        { label: `RedisStore (${keyLayout})` },
      ),
    );
  }
} else {
  test('RedisStore conformance', { skip: 'REDIS_URL not provided' }, () => {});
}

// ── Eviction policies ───────────────────────────────────────────────────────

for (const [label, factory] of [
  ['lru', lib.lruPolicy()],
  ['sieve', lib.sievePolicy()],
  ['sieve-k3', lib.sievePolicy({ maxVisits: 3 })],
  ['fifo', lib.fifoPolicy()],
  ['s3fifo', lib.s3fifoPolicy()],
]) {
  register(evictionPolicyConformance(factory, { label: `policy ${label}` }));
}

// ── Event buses ─────────────────────────────────────────────────────────────

register(
  eventBusConformance(
    async () => {
      const buses = [];
      const make = () => {
        const bus = new coordination.BroadcastEventBus({
          transport: 'conformance',
          send: async (payload) => {
            await Promise.all(
              buses.filter((other) => other !== bus).map((other) => other.deliver(payload)),
            );
          },
        });
        buses.push(bus);
        return bus;
      };
      return { publisher: make(), subscriber: make() };
    },
    { label: 'BroadcastEventBus' },
  ),
);

if (REDIS_URL) {
  const { default: Redis } = await import('ioredis');
  register(
    eventBusConformance(
      async () => {
        const channel = `conformance:${process.pid}:${Math.random().toString(36).slice(2)}`;
        const publisherClient = new Redis(REDIS_URL, { maxRetriesPerRequest: 1 });
        const subscriberClient = new Redis(REDIS_URL, { maxRetriesPerRequest: 1 });
        return {
          publisher: new lib.RedisEventBus(publisherClient, channel),
          subscriber: new lib.RedisEventBus(subscriberClient, channel),
          cleanup: () => {
            publisherClient.disconnect();
            subscriberClient.disconnect();
          },
        };
      },
      { label: 'RedisEventBus' },
    ),
  );
}
