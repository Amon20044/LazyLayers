/**
 * Shared layers and buses that can be taken down mid-test, like Redis or a
 * broker during a failover.
 */
const { MemoryStore } = await import('../../dist/index.js');

/** An L2 that fails every call while `down`, and says when it is back. */
export class FlakyStore extends MemoryStore {
  down = false;
  readyListeners = new Set();
  onReady(listener) {
    this.readyListeners.add(listener);
    return () => this.readyListeners.delete(listener);
  }
  /** Come back, telling the cache as a reconnected Redis client does. */
  reconnect() {
    this.down = false;
    for (const listener of this.readyListeners) listener();
  }
  check() {
    if (this.down) throw new Error('connection lost');
  }
  async getEncoded(key) {
    this.check();
    return super.getEncoded(key);
  }
  async setEncoded(key, value, options) {
    this.check();
    return super.setEncoded(key, value, options);
  }
  async delete(key) {
    this.check();
    return super.delete(key);
  }
  async deleteByPattern(pattern) {
    this.check();
    return super.deleteByPattern(pattern);
  }
}

/** An event bus shared by every cache in a test, unreachable while `down`. */
export class Network {
  down = false;
  handlers = new Set();
  statusListeners = new Set();
  published = [];
  /** Report a status to every bus, as a transport does when it reconnects. */
  status(status) {
    for (const listener of this.statusListeners) listener(status);
  }
  bus() {
    const network = this;
    return {
      onStatus(listener) {
        network.statusListeners.add(listener);
        return () => network.statusListeners.delete(listener);
      },
      async publish(event) {
        if (network.down) throw new Error('bus unreachable');
        network.published.push(event);
        await Promise.all([...network.handlers].map((handler) => handler(event)));
      },
      async subscribe(handler) {
        network.handlers.add(handler);
      },
    };
  }
}
