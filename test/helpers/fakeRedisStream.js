/**
 * Just enough of ioredis for RedisStreamEventBus: XADD with MAXLEN, XRANGE,
 * XREVRANGE and blocking XREAD over one shared in-memory stream. `faults`
 * makes reads or writes fail, to simulate an outage.
 */
export function fakeRedisStream() {
  const shared = {
    entries: [],
    counter: 0,
    waiters: new Set(),
    faults: { read: false, write: false },
  };
  const wake = () => {
    for (const waiter of shared.waiters) waiter();
    shared.waiters.clear();
  };
  const after = (id) =>
    shared.entries.filter((entry) => Number(entry.id.split('-')[0]) > Number(id.split('-')[0]));

  function client() {
    const pending = new Set();
    return {
      shared,
      on() {
        return this;
      },
      off() {
        return this;
      },
      duplicate: () => client(),
      async ping() {
        if (shared.faults.read || shared.faults.write) throw new Error('connection lost');
        return 'PONG';
      },
      disconnect() {
        for (const reject of pending) reject(new Error('Connection is closed.'));
        pending.clear();
      },
      async xadd(_key, _maxlen, _approx, maxLen, _star, field, value) {
        if (shared.faults.write) throw new Error('connection lost');
        shared.counter += 1;
        const id = `${shared.counter}-0`;
        shared.entries.push({ id, field, value: Buffer.from(value) });
        while (shared.entries.length > Number(maxLen)) shared.entries.shift();
        wake();
        return id;
      },
      async xrevrange() {
        if (shared.faults.write) throw new Error('connection lost');
        const last = shared.entries.at(-1);
        return last ? [[last.id, [last.field, 'x']]] : [];
      },
      async xrange() {
        if (shared.faults.write) throw new Error('connection lost');
        const first = shared.entries[0];
        return first ? [[first.id, [first.field, 'x']]] : [];
      },
      async xreadBuffer(...args) {
        const count = Number(args[args.indexOf('COUNT') + 1]);
        const blockAt = args.indexOf('BLOCK');
        const id = String(args.at(-1));
        const deadline = blockAt === -1 ? 0 : Date.now() + Number(args[blockAt + 1]);
        for (;;) {
          if (shared.faults.read) throw new Error('connection lost');
          const found = after(id).slice(0, count);
          if (found.length > 0) {
            return [
              [
                Buffer.from('stream'),
                found.map((e) => [Buffer.from(e.id), [Buffer.from(e.field), e.value]]),
              ],
            ];
          }
          const remaining = deadline - Date.now();
          if (remaining <= 0) return null;
          await new Promise((resolve, reject) => {
            const timer = setTimeout(resolve, Math.min(remaining, 20));
            const done = () => {
              clearTimeout(timer);
              pending.delete(fail);
              resolve();
            };
            const fail = (error) => {
              clearTimeout(timer);
              shared.waiters.delete(done);
              reject(error);
            };
            shared.waiters.add(done);
            pending.add(fail);
          });
        }
      },
    };
  }
  return client();
}
