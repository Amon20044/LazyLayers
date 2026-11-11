import { COORDINATION_READS, type CoordinationCore } from './core.js';
import type {
  Coordination,
  CoordinationCacheTier,
  CoordinationCounter,
  CoordinationCounterOptions,
  CoordinationOperation,
  CoordinationSetOptions,
} from './types.js';

const sum = (values: number[]) => values.reduce((total, n) => total + n, 0);

function keyList(keys: string[]): string[] {
  if (!Array.isArray(keys)) throw new TypeError('keys must be an array');
  return keys;
}

/** In-process coordination over a core (one owner: tests, a single process). */
export function localCoordination(core: CoordinationCore): Coordination {
  const tier: CoordinationCacheTier = {
    get: async (key) => core.cacheGet(key),
    set: async (key, value, ttlMs) => core.cacheSet(key, value, ttlMs),
    delete: async (keys) => core.cacheDelete(keyList(keys)),
    deletePattern: async (pattern) => core.cacheDeletePattern(pattern),
    clear: async () => core.cacheClear(),
    size: async () => core.cacheSize(),
  };
  return {
    backend: 'memory',
    get: async (key) => core.get(key),
    mget: async (keys) => core.mget(keyList(keys)),
    set: async (key, value, options) => core.set(key, value, options),
    del: async (keys) => core.del(keyList(keys)),
    delIfEquals: async (key, value) => core.delIfEquals(key, value),
    incr: async (key, options) => core.incr(key, options),
    pttl: async (key) => core.pttl(key),
    ping: async () => core.ping() === 'PONG',
    cacheTier: () => tier,
  };
}

/** FNV-1a: a stable 32-bit hash, so a key always maps to the same shard. */
export function coordinationHash(key: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** The RPC surface of a coordination Durable Object (see createCoordinationObject). */
export interface CoordinationObjectStub {
  exec(op: CoordinationOperation, args: unknown[]): Promise<unknown>;
}

/** The part of a Durable Object namespace binding this package uses. */
export interface CoordinationNamespaceLike {
  idFromName(name: string): unknown;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  get(id: any, options?: { locationHint?: string }): CoordinationObjectStub;
}

export interface DurableObjectCoordinationOptions {
  namespace: CoordinationNamespaceLike;
  /**
   * Number of objects the keys are spread over (hash(key) % shards). Keep it fixed once keys
   * exist: changing it moves keys to other objects.
   */
  shards?: number;
  locationHint?: string;
  /** Object name for a shard index. Default `coordinator-${index}`. */
  objectName?: (index: number) => string;
}

/**
 * Coordination on Cloudflare Durable Objects: each key lives in one object (SQLite-backed,
 * single-threaded, so strongly consistent and atomic). Reads are retried once after a retryable
 * transport error; writes are not (they may have been applied).
 */
export function durableObjectCoordination(options: DurableObjectCoordinationOptions): Coordination {
  const { namespace, locationHint } = options;
  if (
    !namespace ||
    typeof namespace.get !== 'function' ||
    typeof namespace.idFromName !== 'function'
  ) {
    throw new TypeError('durableObjectCoordination needs a Durable Object namespace binding');
  }
  const shards = Math.max(1, Math.floor(options.shards ?? 4));
  const objectName = options.objectName ?? ((index: number) => `coordinator-${index}`);
  const stubOptions = locationHint ? { locationHint } : undefined;
  const shardOf = (key: string) => coordinationHash(key) % shards;

  async function call<T>(index: number, op: CoordinationOperation, args: unknown[]): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return (await namespace
          .get(namespace.idFromName(objectName(index)), stubOptions)
          .exec(op, args)) as T;
      } catch (error) {
        const e = error as { retryable?: boolean; overloaded?: boolean };
        if (attempt >= 2 || !COORDINATION_READS.has(op) || !e?.retryable || e?.overloaded)
          throw error;
      }
    }
  }

  /** One call per shard that holds some of the keys; results come back per shard. */
  async function grouped<T>(
    op: CoordinationOperation,
    keys: string[],
  ): Promise<{ positions: number[]; result: T }[]> {
    const groups = new Map<number, { keys: string[]; positions: number[] }>();
    keyList(keys).forEach((key, position) => {
      const index = shardOf(key);
      let group = groups.get(index);
      if (!group) {
        group = { keys: [], positions: [] };
        groups.set(index, group);
      }
      group.keys.push(key);
      group.positions.push(position);
    });
    return Promise.all(
      [...groups.entries()].map(async ([index, group]) => ({
        positions: group.positions,
        result: await call<T>(index, op, [group.keys]),
      })),
    );
  }

  const everyShard = <T>(op: CoordinationOperation, args: unknown[]) =>
    Promise.all(Array.from({ length: shards }, (_, index) => call<T>(index, op, args)));

  const tier: CoordinationCacheTier = {
    get: (key) => call<Uint8Array | null>(shardOf(key), 'cacheGet', [key]),
    set: (key, value, ttlMs) => call<boolean>(shardOf(key), 'cacheSet', [key, value, ttlMs]),
    delete: async (keys) => sum((await grouped<number>('cacheDelete', keys)).map((g) => g.result)),
    deletePattern: async (pattern) =>
      sum(await everyShard<number>('cacheDeletePattern', [pattern])),
    clear: async () => sum(await everyShard<number>('cacheClear', [])),
    size: async () => sum(await everyShard<number>('cacheSize', [])),
  };

  return {
    backend: 'durable-objects',
    get: (key) => call<string | null>(shardOf(key), 'get', [key]),
    async mget(keys) {
      const values: (string | null)[] = new Array(keys.length).fill(null);
      for (const group of await grouped<(string | null)[]>('mget', keys)) {
        group.positions.forEach((position, i) => {
          values[position] = group.result[i] ?? null;
        });
      }
      return values;
    },
    set: (key, value, setOptions?: CoordinationSetOptions) =>
      call<boolean>(shardOf(key), 'set', [key, String(value), setOptions ?? {}]),
    del: async (keys) => sum((await grouped<number>('del', keys)).map((g) => g.result)),
    delIfEquals: (key, value) => call<boolean>(shardOf(key), 'delIfEquals', [key, String(value)]),
    incr: (key, counterOptions?: CoordinationCounterOptions) =>
      call<CoordinationCounter>(shardOf(key), 'incr', [key, counterOptions ?? {}]),
    pttl: (key) => call<number>(shardOf(key), 'pttl', [key]),
    ping: async () => (await everyShard<string>('ping', [])).every((reply) => reply === 'PONG'),
    cacheTier: () => tier,
  };
}

/** The part of a MongoDB driver collection this package uses. */
export interface MongoCoordinationCollectionLike {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  findOne(filter: any, options?: any): Promise<any>;
  find(filter: any, options?: any): { toArray(): Promise<any[]> };
  updateOne(filter: any, update: any, options?: any): Promise<any>;
  deleteMany(filter: any): Promise<{ deletedCount: number }>;
  deleteOne(filter: any): Promise<{ deletedCount: number }>;
  findOneAndUpdate(filter: any, update: any, options?: any): Promise<any>;
  /* eslint-enable @typescript-eslint/no-explicit-any */
}

export interface MongoCoordinationOptions {
  /**
   * The collection (documents `{ _id: key, v, exp }`). Called for every operation, so it can throw
   * while the database is not connected (fail fast instead of queueing). Give it a TTL index on
   * `exp` (expireAfterSeconds: 0) so expired keys are removed.
   */
  collection: () => MongoCoordinationCollectionLike;
  now?: () => number;
}

/**
 * Coordination on MongoDB, for apps that run as many processes or serverless instances: every
 * operation is one atomic command on a shared collection. Expired keys read as absent until the
 * TTL index removes them. No cache tier (keep MongoDB for data, not cache traffic).
 */
export function mongoCoordination(options: MongoCoordinationOptions): Coordination {
  const now = options.now ?? Date.now;
  const collection = options.collection;
  const liveFilter = (t: number) => ({ $or: [{ exp: null }, { exp: { $gt: new Date(t) } }] });
  const expiry = (ttlMs: unknown, t: number) => {
    const ms = Number(ttlMs);
    return Number.isFinite(ms) && ms > 0 ? new Date(t + ms) : null;
  };

  return {
    backend: 'mongo',

    async get(key) {
      const doc = await collection().findOne(
        { _id: key, ...liveFilter(now()) },
        { projection: { v: 1 } },
      );
      return doc ? String(doc.v) : null;
    },

    async mget(keys) {
      if (!keyList(keys).length) return [];
      const docs = await collection()
        .find({ _id: { $in: keys }, ...liveFilter(now()) }, { projection: { v: 1 } })
        .toArray();
      const values = new Map(docs.map((doc) => [doc._id as string, String(doc.v)]));
      return keys.map((key) => values.get(key) ?? null);
    },

    async set(key, value, { ttlMs, ifAbsent = false }: CoordinationSetOptions = {}) {
      const t = now();
      const update = { $set: { v: String(value), exp: expiry(ttlMs, t) } };
      if (!ifAbsent) {
        await collection().updateOne({ _id: key }, update, { upsert: true });
        return true;
      }
      // Matches only an expired key; a live one makes the upsert collide on _id (= held).
      try {
        await collection().updateOne({ _id: key, exp: { $lte: new Date(t) } }, update, {
          upsert: true,
        });
        return true;
      } catch (error) {
        if ((error as { code?: number })?.code === 11000) return false;
        throw error;
      }
    },

    async del(keys) {
      if (!keyList(keys).length) return 0;
      const { deletedCount } = await collection().deleteMany({
        _id: { $in: keys },
        ...liveFilter(now()),
      });
      await collection().deleteMany({ _id: { $in: keys } }); // expired leftovers
      return deletedCount;
    },

    async delIfEquals(key, value) {
      const { deletedCount } = await collection().deleteOne({
        _id: key,
        v: String(value),
        ...liveFilter(now()),
      });
      return deletedCount === 1;
    },

    async incr(key, { by = 1, ttlMs }: CoordinationCounterOptions = {}) {
      if (!Number.isSafeInteger(by)) throw new TypeError('incr "by" must be a safe integer');
      const t = now();
      const isLive = {
        $and: [
          { $ne: [{ $type: '$exp' }, 'missing'] },
          { $or: [{ $eq: ['$exp', null] }, { $gt: ['$exp', new Date(t)] }] },
        ],
      };
      const update = [
        { $set: { _live: isLive } },
        {
          $set: {
            v: { $toString: { $add: [{ $cond: ['$_live', { $toLong: '$v' }, 0] }, by] } },
            exp: { $cond: ['$_live', '$exp', { $literal: expiry(ttlMs, t) }] },
          },
        },
        { $unset: '_live' },
      ];
      for (let attempt = 1; ; attempt++) {
        try {
          const doc = await collection().findOneAndUpdate({ _id: key }, update, {
            upsert: true,
            returnDocument: 'after',
            projection: { v: 1, exp: 1 },
          });
          // Drivers before v6 wrap the document as { value }.
          const result = doc && 'v' in doc ? doc : doc?.value;
          return {
            value: Number(result.v),
            expiresAt: result.exp ? new Date(result.exp).getTime() : null,
          };
        } catch (error) {
          // Two first increments of one key race to insert it; the loser retries as an update.
          if ((error as { code?: number })?.code !== 11000 || attempt >= 3) throw error;
        }
      }
    },

    async pttl(key) {
      const t = now();
      const doc = await collection().findOne(
        { _id: key, ...liveFilter(t) },
        { projection: { exp: 1 } },
      );
      if (!doc) return -2;
      return doc.exp ? new Date(doc.exp).getTime() - t : -1;
    },

    async ping() {
      await collection().findOne({ _id: '__lazy_layers_ping__' }, { projection: { _id: 1 } });
      return true;
    },

    cacheTier: () => null,
  };
}
