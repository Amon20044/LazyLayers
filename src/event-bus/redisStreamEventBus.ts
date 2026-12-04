/**
 * An event bus over a Redis Stream: an outbox every cache appends its
 * invalidations to and every cache reads from.
 *
 * Unlike pub/sub, a Stream keeps events. Each subscriber remembers the ID of
 * the last event it applied and, after a disconnect, reads on from there, so
 * the invalidations it missed are replayed instead of lost. The cache can then
 * trust its memory again without emptying it.
 *
 * The Stream is trimmed to about `maxLen` events. A subscriber that was away
 * longer than that cannot know what it missed; the bus reports `gap` and the
 * cache falls back to emptying (or, with `sync`, checking) its memory.
 *
 * Cost: one `XADD` per invalidation and one blocking `XREAD` connection per
 * cache. Memory in Redis is bounded by `maxLen`.
 */
import type { Redis as RedisClient } from 'ioredis';
import type { InvalidationEvent } from '../types/event.types.js';
import {
  type CacheLoggerOptions,
  configureCacheLogger,
  errorLog,
  warnLog,
} from '../utils/debugLog.js';
import type { EventBus, EventBusHealth, EventBusStatus } from './eventBus.interface.js';
import { decodeInvalidationEvent, encodeInvalidationEvent } from './eventCodec.js';
import { EventBusRetryQueue, type EventBusRetryQueueOptions } from './retryQueue.js';
import { ensureRedisConnected, waitForReady } from '../utils/redisReady.js';

export interface RedisStreamEventBusOptions {
  /** Stream key. Default `lazy-layers:invalidations`. */
  stream?: string;
  /** Events kept for replay, approximately (`MAXLEN ~`). Default 100,000. */
  maxLen?: number;
  /** How long one blocking read waits for new events. Default 5,000 ms. */
  blockMs?: number;
  /** Events read per call. Default 256. */
  batchSize?: number;
  /** First delay before retrying a failed read; doubles up to 5 s. Default 100 ms. */
  retryMs?: number;
  /** Attempts to apply one event before it is skipped and reported as a gap. Default 3. */
  maxHandlerAttempts?: number;
  /** Publishes that failed, retried before the next publish. */
  retryQueue?: EventBusRetryQueueOptions;
  logging?: CacheLoggerOptions;
}

export interface RedisStreamEventBusHealth extends EventBusHealth {
  transport: 'redis-stream';
  stream: string;
  /** ID of the last event applied. */
  lastId: string;
}

type Handler = (event: InvalidationEvent) => void | Promise<void>;
type StreamEntry = [id: Buffer | string, fields: (Buffer | string)[]];
type StreamReply = [key: Buffer | string, entries: StreamEntry[]][] | null;

const FIELD = 'e';
const MAX_RETRY_MS = 5_000;
const START = '0-0';

/** Compare two stream IDs (`ms-seq`). */
export function compareStreamIds(a: string, b: string): number {
  const [aMs = 0, aSeq = 0] = a.split('-').map(Number);
  const [bMs = 0, bSeq = 0] = b.split('-').map(Number);
  return aMs === bMs ? aSeq - bSeq : aMs - bMs;
}

function positiveInteger(name: string, value: number | undefined, fallback: number): number {
  const resolved = value ?? fallback;
  if (!Number.isSafeInteger(resolved) || resolved < 1) {
    throw new RangeError(`RedisStreamEventBus ${name} must be a whole number of at least 1`);
  }
  return resolved;
}

export class RedisStreamEventBus implements EventBus {
  /** Tells the cache that events missed while disconnected are delivered on reconnect. */
  readonly replaysMissedEvents = true;
  private readonly writer: RedisClient;
  private readonly reader: RedisClient;
  private readonly stream: string;
  private readonly maxLen: number;
  private readonly blockMs: number;
  private readonly batchSize: number;
  private readonly retryMs: number;
  private readonly maxHandlerAttempts: number;
  private readonly retryQueue: EventBusRetryQueue;
  private readonly statusListeners = new Set<(status: EventBusStatus) => void>();
  private handler: Handler | undefined;
  private lastId = START;
  private loop: Promise<void> | undefined;
  private stopped = false;
  /** Aborted by disconnect, so a loop waiting out a backoff ends at once. */
  private stopping: AbortController | undefined;

  constructor(redis: RedisClient, options: RedisStreamEventBusOptions = {}) {
    configureCacheLogger(options.logging);
    this.writer = redis;
    // A blocking read holds its connection, so reads get their own.
    this.reader = redis.duplicate();
    // ioredis emits 'error' events; without a listener Node would throw them.
    this.reader.on('error', () => {});
    this.stream = options.stream ?? 'lazy-layers:invalidations';
    this.maxLen = positiveInteger('maxLen', options.maxLen, 100_000);
    this.blockMs = positiveInteger('blockMs', options.blockMs, 5_000);
    this.batchSize = positiveInteger('batchSize', options.batchSize, 256);
    this.retryMs = positiveInteger('retryMs', options.retryMs, 100);
    this.maxHandlerAttempts = positiveInteger('maxHandlerAttempts', options.maxHandlerAttempts, 3);
    this.retryQueue = new EventBusRetryQueue(options.retryQueue);
  }

  async connect(): Promise<void> {
    // The reader is a fresh duplicate: wait for it, since a client without an
    // offline queue rejects commands sent before it is ready.
    await Promise.all([ensureRedisConnected(this.writer), ensureRedisConnected(this.reader)]);
    await Promise.all([this.writer.ping(), this.reader.ping()]);
  }

  async healthCheck(): Promise<RedisStreamEventBusHealth> {
    const base = { transport: 'redis-stream' as const, stream: this.stream, lastId: this.lastId };
    try {
      await this.connect();
      return { ok: true, ...base };
    } catch (error) {
      return { ok: false, ...base, error };
    }
  }

  async publish(event: InvalidationEvent): Promise<void> {
    try {
      await this.retryQueue.flush((queued) => this.append(queued));
      await this.append(event);
    } catch (error) {
      this.retryQueue.enqueue(event);
      errorLog('redis stream event bus publish failed', { stream: this.stream, error });
      throw error;
    }
  }

  async subscribe(handler: Handler): Promise<void> {
    if (this.handler !== undefined) return;
    this.stopped = false;
    this.stopping = new AbortController();
    await ensureRedisConnected(this.reader);
    // Start at the current end: earlier events predate this cache's memory.
    this.lastId = await this.tailId();
    this.handler = handler;
    this.emitStatus('subscribed');
    this.loop = this.readLoop();
  }

  onStatus(listener: (status: EventBusStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  async disconnect(): Promise<void> {
    this.stopped = true;
    this.stopping?.abort();
    this.handler = undefined;
    this.retryQueue.clear();
    // Unblocks a pending XREAD, which ends the loop.
    this.reader.disconnect();
    await this.loop?.catch(() => {});
    this.loop = undefined;
    this.emitStatus('disconnected');
  }

  private async append(event: InvalidationEvent): Promise<void> {
    await this.writer.xadd(
      this.stream,
      'MAXLEN',
      '~',
      String(this.maxLen),
      '*',
      FIELD,
      encodeInvalidationEvent(event),
    );
  }

  private async tailId(): Promise<string> {
    const last = (await this.writer.xrevrange(this.stream, '+', '-', 'COUNT', 1)) as [
      string,
      string[],
    ][];
    return last[0]?.[0] ?? START;
  }

  private async headId(): Promise<string | undefined> {
    const first = (await this.writer.xrange(this.stream, '-', '+', 'COUNT', 1)) as [
      string,
      string[],
    ][];
    return first[0]?.[0];
  }

  /**
   * Read and apply events until stopped. After a failed read, the next
   * success first checks for a gap, then catches up without blocking, and
   * only then reports `subscribed`, so the cache trusts its memory again only
   * once every missed event has been applied.
   */
  private async readLoop(): Promise<void> {
    let delay = this.retryMs;
    let recovering = false;
    while (!this.stopped) {
      let reply: StreamReply;
      try {
        if (recovering) await this.checkGap();
        reply = (await (recovering
          ? this.reader.xreadBuffer('COUNT', this.batchSize, 'STREAMS', this.stream, this.lastId)
          : this.reader.xreadBuffer(
              'COUNT',
              this.batchSize,
              'BLOCK',
              this.blockMs,
              'STREAMS',
              this.stream,
              this.lastId,
            ))) as StreamReply;
      } catch (error) {
        if (this.stopped) return;
        if (!recovering) {
          recovering = true;
          warnLog('redis stream event bus read failed; will replay on reconnect', {
            stream: this.stream,
            error,
          });
          this.emitStatus('disconnected');
        }
        // Retry once the connection is back, or after the backoff.
        await waitForReady(this.reader, delay, this.stopping?.signal);
        delay = Math.min(delay * 2, MAX_RETRY_MS);
        continue;
      }
      delay = this.retryMs;
      const entries = reply?.[0]?.[1] ?? [];
      for (const [rawId, fields] of entries) {
        if (this.stopped) return;
        await this.apply(String(rawId), fields);
      }
      if (recovering && entries.length < this.batchSize) {
        recovering = false;
        this.emitStatus('subscribed');
      }
    }
  }

  /** Report `gap` when events after the last applied one may have been trimmed. */
  private async checkGap(): Promise<void> {
    if (this.lastId === START) return;
    const head = await this.headId();
    if (head === undefined || compareStreamIds(head, this.lastId) > 0) {
      warnLog('redis stream event bus missed events beyond the stream retention', {
        stream: this.stream,
        lastId: this.lastId,
        head,
      });
      this.emitStatus('gap');
    }
  }

  /** Apply one event, retrying a failing handler; a poison event is skipped as a gap. */
  private async apply(id: string, fields: (Buffer | string)[]): Promise<void> {
    const handler = this.handler;
    const index = fields.findIndex((field) => String(field) === FIELD);
    const event = index === -1 ? null : decodeInvalidationEvent(fields[index + 1]);
    if (event === null || handler === undefined) {
      if (event === null) this.emitStatus('gap');
      this.lastId = id;
      return;
    }
    for (let attempt = 1; ; attempt++) {
      try {
        await handler(event);
        break;
      } catch (error) {
        if (attempt >= this.maxHandlerAttempts) {
          errorLog('redis stream event bus skipped an event its handler kept rejecting', {
            stream: this.stream,
            id,
            error,
          });
          this.emitStatus('gap');
          break;
        }
        // A plain pause (no client to watch), cut short by disconnect.
        await waitForReady({}, this.retryMs, this.stopping?.signal);
        if (this.stopped) return;
      }
    }
    this.lastId = id;
  }

  private emitStatus(status: EventBusStatus): void {
    for (const listener of this.statusListeners) {
      try {
        listener(status);
      } catch (error) {
        errorLog('redis stream event bus status listener failed', { error });
      }
    }
  }
}
