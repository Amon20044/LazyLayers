import type { CoordinationRow, CoordinationStorage, SqlStorageLike } from './types.js';

/** Keys in memory: tests, and a single process that owns all of its state. */
export function memoryCoordinationStorage(): CoordinationStorage {
  const rows = new Map<string, CoordinationRow>();
  return {
    read: (key) => rows.get(key) ?? null,
    write: (key, v, exp) => {
      rows.set(key, { v, exp });
    },
    remove: (key) => {
      rows.delete(key);
    },
    purge(now, limit) {
      let removed = 0;
      for (const [key, row] of rows) {
        if (removed >= limit) break;
        if (row.exp !== null && row.exp <= now) {
          rows.delete(key);
          removed++;
        }
      }
      return removed;
    },
    count: () => rows.size,
    hasExpiring() {
      for (const row of rows.values()) if (row.exp !== null) return true;
      return false;
    },
  };
}

/**
 * Keys in a Cloudflare Durable Object's SQLite storage (`ctx.storage.sql`, SQLite-backed classes):
 * persisted, strongly consistent, and confirmed before the object answers. The table is created
 * on first use.
 */
export function sqliteCoordinationStorage(
  sql: SqlStorageLike,
  table = 'lazy_layers_coordination',
): CoordinationStorage {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table))
    throw new TypeError('table must be a plain SQL identifier');
  const run = (query: string, ...bindings: unknown[]): number => {
    const cursor = sql.exec(query, ...bindings);
    cursor.toArray();
    return cursor.rowsWritten;
  };
  sql.exec(
    `CREATE TABLE IF NOT EXISTS ${table} (k TEXT PRIMARY KEY, v TEXT NOT NULL, exp INTEGER)`,
  );
  sql.exec(`CREATE INDEX IF NOT EXISTS ${table}_exp ON ${table} (exp) WHERE exp IS NOT NULL`);
  return {
    read(key) {
      const [row] = sql.exec(`SELECT v, exp FROM ${table} WHERE k = ?`, key).toArray();
      if (!row) return null;
      return {
        v: String(row.v),
        exp: row.exp === null || row.exp === undefined ? null : Number(row.exp),
      };
    },
    write(key, v, exp) {
      run(
        `INSERT INTO ${table} (k, v, exp) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, exp = excluded.exp`,
        key,
        v,
        exp,
      );
    },
    remove(key) {
      run(`DELETE FROM ${table} WHERE k = ?`, key);
    },
    purge(now, limit) {
      return run(
        `DELETE FROM ${table} WHERE k IN (SELECT k FROM ${table} WHERE exp IS NOT NULL AND exp <= ? LIMIT ?)`,
        now,
        limit,
      );
    },
    count() {
      const [row] = sql.exec(`SELECT COUNT(*) AS n FROM ${table}`).toArray();
      return Number(row?.n ?? 0);
    },
    hasExpiring() {
      return (
        sql.exec(`SELECT 1 AS one FROM ${table} WHERE exp IS NOT NULL LIMIT 1`).toArray().length > 0
      );
    },
  };
}
