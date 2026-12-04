/**
 * Wait until an ioredis connection can take commands. With
 * `enableOfflineQueue: false` (how setupCache configures its clients) a
 * command sent before the connection is ready fails at once, so anything that
 * opens or duplicates a connection waits for it here first.
 */
import type { Redis as RedisClient } from 'ioredis';

export async function ensureRedisConnected(
  client: Pick<RedisClient, 'status' | 'connect' | 'once' | 'off'>,
): Promise<void> {
  // A client that does not report ioredis connection states is taken as usable.
  if (
    client.status === 'ready' ||
    typeof client.status !== 'string' ||
    typeof client.once !== 'function'
  ) {
    return;
  }
  if (client.status === 'wait') {
    await client.connect();
    return;
  }
  if (client.status === 'end') {
    throw Object.assign(new Error('Redis connection has ended'), { code: 'ECONNRESET' });
  }
  await new Promise<void>((resolve, reject) => {
    const ready = () => {
      cleanup();
      resolve();
    };
    const failed = (error: Error) => {
      cleanup();
      reject(error);
    };
    const cleanup = () => {
      client.off('ready', ready);
      client.off('error', failed);
      client.off('end', failed);
    };
    client.once('ready', ready);
    client.once('error', failed);
    client.once('end', failed);
  });
}

/**
 * Wait `ms`, or less if `client` becomes ready first, so a loop retrying a
 * failed command resumes as soon as the connection is back.
 */
export function waitForReady(
  client: Partial<Pick<RedisClient, 'once' | 'off'>>,
  ms: number,
): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      client.off?.('ready', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    timer.unref?.();
    client.once?.('ready', done);
  });
}
