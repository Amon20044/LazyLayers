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
 * failed command resumes as soon as the connection is back. An aborted
 * `signal` ends the wait at once, so stopping the loop never waits out the
 * backoff.
 */
export function waitForReady(
  client: Partial<Pick<RedisClient, 'once' | 'off'>>,
  ms: number,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      client.off?.('ready', done);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    // Ref'd: whoever awaits this gets an answer within `ms`; the abort signal
    // is how a stopping loop ends the wait early.
    const timer = setTimeout(done, ms);
    client.once?.('ready', done);
    signal?.addEventListener('abort', done, { once: true });
  });
}
