import {
  COORDINATION_EXPIRING_WRITES,
  COORDINATION_OPERATIONS,
  createCoordinationCore,
  type CoordinationCore,
} from './core.js';
import { sqliteCoordinationStorage } from './storage.js';
import type { CoordinationOperation, SqlStorageLike } from './types.js';

/** The part of a Durable Object's `ctx` this package uses (SQLite-backed class). */
export interface CoordinationObjectStateLike {
  storage: {
    sql: SqlStorageLike;
    getAlarm(): Promise<number | null>;
    setAlarm(scheduledTime: number): Promise<void>;
  };
}

export interface CoordinationObjectOptions {
  /** Byte budget of this object's in-memory cache tier. Default 32 MiB. */
  cacheBytes?: number;
  /** How often expired keys are removed while any can expire. Default 10 minutes. */
  cleanupIntervalMs?: number;
  /** SQLite table name. Default `lazy_layers_coordination`. */
  table?: string;
}

export interface CoordinationObjectHandler {
  readonly core: CoordinationCore;
  /** The RPC entry point: call it from the class's `exec(op, args)`. */
  exec(op: CoordinationOperation, args?: unknown[]): Promise<unknown>;
  /** Call it from the class's `alarm()`. */
  alarm(): Promise<void>;
}

/**
 * The inside of a coordination Durable Object, without importing `cloudflare:workers`:
 *
 *   export class Coordinator extends DurableObject {
 *     constructor(ctx, env) { super(ctx, env); this.handler = createCoordinationObject(ctx); }
 *     exec(op, args) { return this.handler.exec(op, args); }
 *     alarm() { return this.handler.alarm(); }
 *   }
 *
 * Keys live in the object's SQLite storage; the cache tier lives in memory. An alarm removes
 * expired keys while any can expire.
 */
export function createCoordinationObject(
  state: CoordinationObjectStateLike,
  options: CoordinationObjectOptions = {},
): CoordinationObjectHandler {
  const cleanupIntervalMs = options.cleanupIntervalMs ?? 10 * 60 * 1000;
  const core = createCoordinationCore(sqliteCoordinationStorage(state.storage.sql, options.table), {
    cacheBytes: options.cacheBytes,
  });
  let cleanupPlanned = false;

  async function planCleanup(delayMs: number) {
    cleanupPlanned = true;
    if ((await state.storage.getAlarm()) === null)
      await state.storage.setAlarm(Date.now() + delayMs);
  }

  return {
    core,
    async exec(op, args = []) {
      if (!COORDINATION_OPERATIONS.has(op))
        throw new TypeError(`unknown coordination operation "${String(op)}"`);
      const result = (core[op] as (...values: unknown[]) => unknown)(...args);
      if (COORDINATION_EXPIRING_WRITES.has(op) && !cleanupPlanned)
        await planCleanup(cleanupIntervalMs);
      return result;
    },
    async alarm() {
      cleanupPlanned = false;
      if (core.purgeExpired(5000)) await planCleanup(1000);
      else if (core.hasExpiring()) await planCleanup(cleanupIntervalMs);
    },
  };
}
