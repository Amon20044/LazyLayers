/**
 * Conformance kits: the checks every store, event bus and eviction policy
 * must pass to work with this package.
 *
 * Each kit returns named async checks that throw on failure, so they run under
 * any test runner:
 *
 * @example
 *   import { test } from 'node:test'
 *   import { storeConformance } from 'lazy-layers-cache/testing'
 *
 *   for (const check of storeConformance(() => new MyStore())) {
 *     test(check.name, check.run)
 *   }
 *
 * The built-in adapters run through these same kits in this package's own
 * test suite.
 */
import assert from 'node:assert/strict';
import type { EventBus } from '../event-bus/eventBus.interface.js';
import type { EvictionPolicyFactory } from '../memory/policies/types.js';
import type { InvalidationEvent } from '../types/event.types.js';
import type { CacheKey, CacheStore } from '../types/index.js';
import { isInspectableStore } from '../types/index.js';

/** One named check. `run` rejects with an assertion error when the subject does not conform. */
export interface ConformanceCheck {
  name: string;
  run: () => Promise<void>;
}

/** A store under test, with optional cleanup. */
export type StoreFactory<V> = () =>
  | CacheStore<CacheKey, V>
  | Promise<CacheStore<CacheKey, V>>
  | { store: CacheStore<CacheKey, V>; cleanup?: () => unknown }
  | Promise<{ store: CacheStore<CacheKey, V>; cleanup?: () => unknown }>;

export interface StoreConformanceOptions {
  /** Prefix for check names. Defaults to `store`. */
  label?: string;
  /** Run the expiry check. Turn off for stores with a minimum TTL (Cloudflare KV: 60 s). */
  ttl?: boolean;
  /** TTL used by the expiry check, in ms. Defaults to 50. */
  shortTtlMs?: number;
  /** Run checks that need exact `size()`. Turn off for eventually consistent stores. */
  exactSize?: boolean;
}

/** Pages the inspection check follows before giving up; generous for a busy shared Redis. */
const MAX_INSPECTION_PAGES = 10_000;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Poll until `probe` is true, so checks wait for eventual consistency instead of guessing. */
async function eventually(description: string, probe: () => Promise<boolean>, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await probe()) return;
    await sleep(10);
  }
  assert.fail(`Timed out after ${timeoutMs} ms waiting for: ${description}`);
}

async function open<V>(factory: StoreFactory<V>) {
  const created = await factory();
  if (created && typeof created === 'object' && 'store' in created) {
    return { store: created.store, cleanup: created.cleanup };
  }
  return { store: created as CacheStore<CacheKey, V>, cleanup: undefined };
}

/** Run `body` against a fresh store and always clean up. */
function withStore<V>(
  factory: StoreFactory<V>,
  body: (store: CacheStore<CacheKey, V>) => Promise<void>,
) {
  return async () => {
    const { store, cleanup } = await open(factory);
    try {
      await body(store);
    } finally {
      await store.clear().catch(() => {});
      await cleanup?.();
    }
  };
}

const SAMPLE_VALUES: ReadonlyArray<readonly [string, unknown]> = [
  ['object', { id: 7, name: 'Ada', tags: ['a', 'b'], nested: { ok: true } }],
  ['array', [1, 'two', { three: 3 }]],
  ['string', 'hello, cache'],
  ['empty string', ''],
  ['number', 42.5],
  ['zero', 0],
  ['boolean', false],
  ['null', null],
  ['large string', 'x'.repeat(64 * 1024)],
  ['unicode', 'naïve café 🚀 日本語'],
];

/** Checks for a {@link CacheStore}: values, overwrites, deletes, patterns, TTLs and loading. */
export function storeConformance<V = unknown>(
  factory: StoreFactory<V>,
  options: StoreConformanceOptions = {},
): ConformanceCheck[] {
  const label = options.label ?? 'store';
  const shortTtlMs = options.shortTtlMs ?? 50;
  const checks: ConformanceCheck[] = [
    {
      name: `${label}: an absent key reads as undefined`,
      run: withStore(factory, async (store) => {
        assert.equal(await store.get('conformance:absent'), undefined);
        assert.equal(await store.has('conformance:absent'), false);
      }),
    },
    {
      name: `${label}: values round-trip unchanged`,
      run: withStore(factory, async (store) => {
        for (const [kind, value] of SAMPLE_VALUES) {
          const key = `conformance:value:${kind}`;
          await store.set(key, value as V);
          assert.deepEqual(await store.get(key), value, `${kind} changed on the way through`);
          assert.equal(await store.has(key), true, `${kind} is not reported as present`);
        }
      }),
    },
    {
      name: `${label}: a write replaces the previous value`,
      run: withStore(factory, async (store) => {
        await store.set('conformance:overwrite', { version: 1 } as V);
        await store.set('conformance:overwrite', { version: 2 } as V);
        assert.deepEqual(await store.get('conformance:overwrite'), { version: 2 });
      }),
    },
    {
      name: `${label}: delete removes only that key`,
      run: withStore(factory, async (store) => {
        await store.set('conformance:delete:a', 'a' as V);
        await store.set('conformance:delete:b', 'b' as V);
        await store.delete('conformance:delete:a');
        assert.equal(await store.get('conformance:delete:a'), undefined);
        assert.equal(await store.get('conformance:delete:b'), 'b');
        await store.delete('conformance:delete:never-written');
      }),
    },
    {
      name: `${label}: deleteByPattern removes matching keys and keeps the rest`,
      run: withStore(factory, async (store) => {
        await store.set('conformance:pattern:tenant-1:a', 1 as V);
        await store.set('conformance:pattern:tenant-1:b', 2 as V);
        await store.set('conformance:pattern:tenant-2:a', 3 as V);
        await store.deleteByPattern('conformance:pattern:tenant-1:*');
        await eventually('matching keys disappear', async () => {
          return (
            (await store.get('conformance:pattern:tenant-1:a')) === undefined &&
            (await store.get('conformance:pattern:tenant-1:b')) === undefined
          );
        });
        assert.equal(await store.get('conformance:pattern:tenant-2:a'), 3);
      }),
    },
    {
      name: `${label}: clear removes every key`,
      run: withStore(factory, async (store) => {
        await store.set('conformance:clear:a', 1 as V);
        await store.set('conformance:clear:b', 2 as V);
        await store.clear();
        await eventually('keys disappear after clear', async () => {
          return (
            (await store.get('conformance:clear:a')) === undefined &&
            (await store.get('conformance:clear:b')) === undefined
          );
        });
      }),
    },
    {
      name: `${label}: getOrSet loads once on a miss and serves the stored value after`,
      run: withStore(factory, async (store) => {
        let loads = 0;
        const loader = async () => {
          loads += 1;
          return { loaded: true } as V;
        };
        assert.deepEqual(await store.getOrSet('conformance:load', loader), { loaded: true });
        assert.deepEqual(await store.getOrSet('conformance:load', loader), { loaded: true });
        assert.equal(loads, 1, 'the second call must not run the loader');
      }),
    },
  ];

  if (options.exactSize !== false) {
    checks.push({
      name: `${label}: size counts live entries`,
      run: withStore(factory, async (store) => {
        await store.clear();
        await store.set('conformance:size:a', 1 as V);
        await store.set('conformance:size:b', 2 as V);
        await store.set('conformance:size:b', 3 as V);
        assert.equal(await store.size(), 2);
      }),
    });
  }

  if (options.ttl !== false) {
    checks.push({
      name: `${label}: an entry expires after its TTL`,
      run: withStore(factory, async (store) => {
        await store.set('conformance:ttl', 'short-lived' as V, { ttlMs: shortTtlMs });
        assert.equal(await store.get('conformance:ttl'), 'short-lived');
        await eventually(
          'the entry expires',
          async () => (await store.get('conformance:ttl')) === undefined,
          shortTtlMs * 40 + 1_000,
        );
      }),
    });
  }

  checks.push({
    name: `${label}: inspection, when supported, reports keys without changing them`,
    run: withStore(factory, async (store) => {
      if (!isInspectableStore(store)) return;
      await store.set('conformance:inspect', { visible: true } as V);
      // A page may legitimately be empty with a cursor to continue (Redis SCAN), so follow it.
      const found: string[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_INSPECTION_PAGES; page++) {
        const result = await store.inspect({ match: 'conformance:inspect', limit: 10, cursor });
        found.push(...result.keys.map((entry) => entry.key));
        cursor = result.cursor;
        if (cursor === undefined || cursor === '0' || found.length > 0) break;
      }
      assert.ok(
        found.some((key) => key.endsWith('conformance:inspect')),
        'inspect() does not list the key',
      );
      assert.deepEqual(await store.get('conformance:inspect'), { visible: true });
    }),
  });

  return checks;
}

/** Two connected buses on one channel, with optional cleanup. */
export type EventBusPairFactory = () => Promise<{
  publisher: EventBus;
  subscriber: EventBus;
  cleanup?: () => unknown;
}>;

/** Checks for an {@link EventBus}: delivery of each event kind between two connected buses. */
export function eventBusConformance(
  factory: EventBusPairFactory,
  options: { label?: string } = {},
): ConformanceCheck[] {
  const label = options.label ?? 'event bus';
  const withPair =
    (
      body: (
        pair: Awaited<ReturnType<EventBusPairFactory>>,
        received: InvalidationEvent[],
      ) => Promise<void>,
    ) =>
    async () => {
      const pair = await factory();
      const received: InvalidationEvent[] = [];
      try {
        await pair.publisher.connect?.();
        await pair.subscriber.connect?.();
        await pair.subscriber.subscribe((event) => {
          received.push(event);
        });
        await body(pair, received);
      } finally {
        await pair.publisher.disconnect?.();
        await pair.subscriber.disconnect?.();
        await pair.cleanup?.();
      }
    };

  const event = (type: 'del' | 'pattern', extra: Record<string, unknown>): InvalidationEvent =>
    ({
      id: `conformance-${type}-${Math.random().toString(36).slice(2)}`,
      type,
      source: 'conformance-publisher',
      ts: Date.now(),
      ...extra,
    }) as InvalidationEvent;

  return [
    {
      name: `${label}: a delete event reaches the other bus intact`,
      run: withPair(async ({ publisher }, received) => {
        const sent = event('del', { keys: ['user:1', 'user:2'] });
        await publisher.publish(sent);
        await eventually('the event arrives', async () => received.some((e) => e.id === sent.id));
        const delivered = received.find((e) => e.id === sent.id) as InvalidationEvent & {
          keys?: string[];
        };
        assert.deepEqual(delivered.keys, ['user:1', 'user:2']);
        assert.equal(delivered.type, 'del');
      }),
    },
    {
      name: `${label}: a pattern event reaches the other bus intact`,
      run: withPair(async ({ publisher }, received) => {
        const sent = event('pattern', { pattern: 'tenant:42:*' });
        await publisher.publish(sent);
        await eventually('the event arrives', async () => received.some((e) => e.id === sent.id));
        const delivered = received.find((e) => e.id === sent.id) as InvalidationEvent & {
          pattern?: string;
        };
        assert.equal(delivered.pattern, 'tenant:42:*');
      }),
    },
    {
      name: `${label}: disconnect can be called twice`,
      run: async () => {
        const { publisher, subscriber, cleanup } = await factory();
        try {
          await publisher.connect?.();
          await publisher.disconnect?.();
          await publisher.disconnect?.();
        } finally {
          await subscriber.disconnect?.();
          await cleanup?.();
        }
      },
    },
  ];
}

/** Checks for an {@link EvictionPolicy}: the protocol the L1 store relies on. */
export function evictionPolicyConformance(
  factory: EvictionPolicyFactory,
  options: { label?: string; capacity?: number } = {},
): ConformanceCheck[] {
  const capacity = options.capacity ?? 64;
  const label = options.label ?? `policy ${factory(2).name}`;

  /** Insert slots 1..count, hit every third, and return the live slot set. */
  const filled = (count: number) => {
    const policy = factory(capacity + 1);
    const live = new Set<number>();
    for (let slot = 1; slot <= count; slot++) {
      policy.onInsert(slot, slot);
      live.add(slot);
    }
    for (let slot = 1; slot <= count; slot += 3) policy.onHit(slot);
    return { policy, live };
  };

  return [
    {
      name: `${label}: an empty policy has no victim`,
      run: async () => {
        const policy = factory(capacity + 1);
        assert.equal(
          policy.selectVictim(() => false),
          0,
        );
      },
    },
    {
      name: `${label}: victims are always live slots, and every slot is evicted exactly once`,
      run: async () => {
        const { policy, live } = filled(capacity);
        const evicted = new Set<number>();
        while (live.size > 0) {
          const victim = policy.selectVictim(() => false);
          assert.ok(live.has(victim), `victim ${victim} is not a live slot`);
          policy.onRemove(victim);
          live.delete(victim);
          evicted.add(victim);
        }
        assert.equal(evicted.size, capacity);
        assert.equal(
          policy.selectVictim(() => false),
          0,
        );
      },
    },
    {
      name: `${label}: a removed slot is never chosen, and a reused slot behaves as new`,
      run: async () => {
        const { policy, live } = filled(16);
        for (const slot of [3, 7, 11]) {
          policy.onRemove(slot);
          live.delete(slot);
        }
        policy.onInsert(7, 7);
        live.add(7);
        for (let i = 0; i < 16; i++) {
          const victim = policy.selectVictim(() => false);
          if (victim === 0) break;
          assert.ok(live.has(victim), `chose removed slot ${victim}`);
          policy.onRemove(victim);
          live.delete(victim);
        }
      },
    },
    {
      name: `${label}: peekVictims is bounded, reports live slots and changes nothing`,
      run: async () => {
        const first = filled(capacity);
        const second = filled(capacity);
        const seen: number[] = [];
        first.policy.peekVictims(8, (slot) => {
          seen.push(slot);
          return true;
        });
        assert.ok(seen.length <= 8, `peekVictims reported ${seen.length} slots for a limit of 8`);
        for (const slot of seen) assert.ok(first.live.has(slot), `peeked slot ${slot} is not live`);
        for (let i = 0; i < capacity; i++) {
          const a = first.policy.selectVictim(() => false);
          const b = second.policy.selectVictim(() => false);
          assert.equal(a, b, 'peeking changed which slot is evicted');
          first.policy.onRemove(a);
          second.policy.onRemove(b);
        }
      },
    },
    {
      name: `${label}: resize keeps existing state`,
      run: async () => {
        const policy = factory(4);
        for (let slot = 1; slot <= 3; slot++) policy.onInsert(slot, slot);
        policy.resize(capacity + 1);
        for (let slot = 4; slot <= capacity; slot++) policy.onInsert(slot, slot);
        const victims = new Set<number>();
        for (let i = 0; i < capacity; i++) {
          const victim = policy.selectVictim(() => false);
          assert.ok(victim >= 1 && victim <= capacity, `victim ${victim} out of range`);
          victims.add(victim);
          policy.onRemove(victim);
        }
        assert.equal(victims.size, capacity);
      },
    },
    {
      name: `${label}: clear forgets every slot`,
      run: async () => {
        const { policy } = filled(capacity);
        policy.clear();
        assert.equal(
          policy.selectVictim(() => false),
          0,
        );
        policy.onInsert(5, 5);
        assert.equal(
          policy.selectVictim(() => false),
          5,
        );
      },
    },
    {
      name: `${label}: stats are finite numbers`,
      run: async () => {
        const { policy } = filled(capacity);
        policy.selectVictim(() => false);
        for (const [name, value] of Object.entries(policy.stats())) {
          assert.ok(Number.isFinite(value), `stat ${name} is ${value}`);
        }
      },
    },
  ];
}
