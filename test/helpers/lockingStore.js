/**
 * A MemoryStore that also hands out per-key leases, like Redis does. Used by
 * tests that need a lease coordinator without a Redis server.
 */
const { MemoryStore } = await import('../../dist/index.js');

export class LockingStore extends MemoryStore {
  locks = new Map();

  owner(key) {
    const lock = this.locks.get(key);
    if (lock && lock.expiresAt <= Date.now()) this.locks.delete(key);
    return this.locks.get(key);
  }

  async acquireLock(key, token, ttlMs) {
    if (this.owner(key)) return false;
    this.locks.set(key, { token, expiresAt: Date.now() + ttlMs });
    return true;
  }

  async releaseLock(key, token) {
    if (this.owner(key)?.token === token) this.locks.delete(key);
  }

  async renewLock(key, token, ttlMs) {
    if (this.owner(key)?.token !== token) return false;
    this.locks.set(key, { token, expiresAt: Date.now() + ttlMs });
    return true;
  }
}
