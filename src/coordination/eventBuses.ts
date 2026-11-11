import type { EventBus, EventBusHealth, EventBusStatus } from '../event-bus/eventBus.interface.js';
import type { InvalidationEvent } from '../types/event.types.js';
import { deserializeCacheValue, serializeCacheValue } from '../utils/cacheSerializer.js';

type Handler = (event: InvalidationEvent) => void | Promise<void>;

/**
 * Events travel in the portable cache encoding (the one the Cloudflare entry point uses), so these
 * buses run on Workers without native codecs. LazyLayers validates every delivered event again.
 */
async function encodeEvent(event: InvalidationEvent): Promise<Uint8Array> {
  return serializeCacheValue(event);
}

async function decodeEvent(payload: Uint8Array): Promise<InvalidationEvent | null> {
  try {
    const event = await deserializeCacheValue(payload);
    const type = (event as { type?: unknown } | null)?.type;
    return typeof type === 'string' && ['del', 'pattern', 'set'].includes(type)
      ? (event as InvalidationEvent)
      : null;
  } catch {
    return null;
  }
}

class StatusEmitter {
  private status: EventBusStatus = 'connecting';
  private readonly listeners = new Set<(status: EventBusStatus) => void>();

  get current(): EventBusStatus {
    return this.status;
  }

  set(next: EventBusStatus): void {
    if (next === this.status) return;
    this.status = next;
    for (const listener of this.listeners) listener(next);
  }

  /** Reports a gap (lost or unreadable event): LazyLayers reconciles its L1 when trust returns. */
  pulse(during: EventBusStatus, after: EventBusStatus): void {
    this.set(during);
    this.set(after);
  }

  on(listener: (status: EventBusStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

export interface BroadcastEventBusOptions {
  /**
   * Delivers an encoded event to every other instance (for example: RPC to each peer Durable
   * Object, which calls `deliver(payload)` on its own bus). Reject when a peer could not be reached.
   */
  send(payload: Uint8Array): Promise<void>;
  /** Name reported by healthCheck(). Default `broadcast`. */
  transport?: string;
}

/**
 * An EventBus over any transport you can broadcast with, such as Durable Object RPC between the
 * shards of a Worker. publish() encodes the event and calls `send`; the receiving side passes the
 * bytes to `deliver()`. A payload that cannot be decoded is treated as a gap: LazyLayers stops
 * trusting its L1 and reconciles it, so nothing stale is served.
 */
export class BroadcastEventBus implements EventBus {
  private handler: Handler | null = null;
  private readonly status = new StatusEmitter();

  constructor(private readonly options: BroadcastEventBusOptions) {
    if (typeof options?.send !== 'function')
      throw new TypeError('BroadcastEventBus needs a send(payload) function');
  }

  async publish(event: InvalidationEvent): Promise<void> {
    await this.options.send(await encodeEvent(event));
  }

  async subscribe(handler: Handler): Promise<void> {
    this.handler = handler;
    this.status.set('subscribed');
  }

  /** Hands an event another instance published to this instance's cache. */
  async deliver(payload: Uint8Array): Promise<void> {
    if (!this.handler) return;
    const event = await decodeEvent(
      payload instanceof Uint8Array ? payload : new Uint8Array(payload),
    );
    if (!event) {
      this.status.pulse('error', 'subscribed');
      return;
    }
    await this.handler(event);
  }

  onStatus(listener: (status: EventBusStatus) => void): () => void {
    return this.status.on(listener);
  }

  async healthCheck(): Promise<EventBusHealth> {
    return {
      ok: this.status.current === 'subscribed',
      transport: this.options.transport ?? 'broadcast',
    };
  }

  async disconnect(): Promise<void> {
    this.handler = null;
    this.status.set('disconnected');
  }
}

/** The part of a MongoDB change stream this package uses. */
export interface ChangeStreamLike {
  on(
    event: 'change',
    listener: (change: { fullDocument?: Record<string, unknown> | null }) => void,
  ): unknown;
  on(event: 'error', listener: (error: unknown) => void): unknown;
  once(event: 'resumeTokenChanged', listener: () => void): unknown;
  removeAllListeners(): unknown;
  close(): Promise<unknown>;
}

/** The part of a MongoDB driver collection this package uses. */
export interface MongoEventCollectionLike {
  insertOne(document: Record<string, unknown>): Promise<unknown>;
  watch(pipeline: Record<string, unknown>[], options?: Record<string, unknown>): ChangeStreamLike;
}

export interface MongoChangeStreamEventBusOptions {
  /**
   * The events collection (documents `{ payload, source, at }`). Called when publishing and when
   * the stream (re)starts, so it can throw while the database is not connected. Give it a TTL
   * index on `at` (one hour is plenty).
   */
  collection: () => MongoEventCollectionLike;
  /** Resolves when the database is connected (for example `() => mongoose.connection.asPromise()`). */
  ready?: () => Promise<unknown>;
  /** Identifies this instance; its own events are not delivered back to it. */
  source?: string;
  retry?: { minDelayMs?: number; maxDelayMs?: number };
  /** Called with stream errors (for logging). */
  onError?: (error: unknown) => void;
}

/**
 * An EventBus on MongoDB change streams, for apps that already run on MongoDB with many processes
 * or serverless instances: publish() inserts an event, every instance watches the collection.
 * Change streams need a replica set (MongoDB Atlas is one). While the stream is not open the bus
 * reports `disconnected`, and LazyLayers stops trusting its L1 until it is back and reconciled.
 * On a standalone server (no change streams) the bus stays `disconnected` and stops retrying.
 */
export class MongoChangeStreamEventBus implements EventBus {
  private readonly source: string;
  private readonly status = new StatusEmitter();
  private handler: Handler | null = null;
  private stream: ChangeStreamLike | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;
  private failures = 0;
  private lastError: unknown = null;
  private starting = false;

  constructor(private readonly options: MongoChangeStreamEventBusOptions) {
    if (typeof options?.collection !== 'function')
      throw new TypeError('MongoChangeStreamEventBus needs a collection() function');
    this.source = options.source ?? globalThis.crypto.randomUUID();
  }

  async publish(event: InvalidationEvent): Promise<void> {
    await this.options
      .collection()
      .insertOne({ payload: await encodeEvent(event), source: this.source, at: new Date() });
  }

  async subscribe(handler: Handler): Promise<void> {
    this.handler = handler;
    this.stopped = false;
    void this.start();
  }

  onStatus(listener: (status: EventBusStatus) => void): () => void {
    return this.status.on(listener);
  }

  async healthCheck(): Promise<EventBusHealth & { status: EventBusStatus }> {
    const status = this.status.current;
    return {
      ok: status === 'subscribed',
      transport: 'mongodb-change-stream',
      status,
      ...(this.lastError ? { error: this.lastError } : {}),
    };
  }

  async disconnect(): Promise<void> {
    this.stopped = true;
    this.handler = null;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.closeStream();
    this.status.set('disconnected');
  }

  private closeStream(): void {
    const stream = this.stream;
    this.stream = null;
    stream?.removeAllListeners();
    stream?.close().catch(() => {});
  }

  private scheduleRetry(): void {
    if (this.stopped || this.retryTimer) return;
    const min = this.options.retry?.minDelayMs ?? 500;
    const max = this.options.retry?.maxDelayMs ?? 30_000;
    const delay = Math.min(max, min * 2 ** Math.min(this.failures, 10));
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.start();
    }, delay);
    this.retryTimer.unref?.();
  }

  private fail(error: unknown): void {
    this.lastError = error;
    this.failures++;
    this.options.onError?.(error);
    this.closeStream();
    this.status.set('disconnected');
    const e = error as { code?: number; message?: string };
    // A standalone server cannot stream: stay disconnected (LazyLayers bypasses L1) without retrying.
    if (e?.code === 40573 || /only supported on replica sets/i.test(e?.message ?? '')) return;
    this.scheduleRetry();
  }

  private async start(): Promise<void> {
    if (this.stopped || this.stream || this.starting || !this.handler) return;
    this.starting = true;
    try {
      if (this.options.ready) await this.options.ready();
      if (this.stopped || this.stream) return;
      const stream = this.options
        .collection()
        .watch(
          [{ $match: { operationType: 'insert', 'fullDocument.source': { $ne: this.source } } }],
          {
            fullDocument: 'default',
          },
        );
      this.stream = stream;
      stream.on('change', (change) => {
        const payload = change.fullDocument?.payload as
          | { buffer?: ArrayBufferLike; byteOffset?: number; length?: number }
          | Uint8Array
          | undefined;
        if (!payload || !this.handler) return;
        const bytes = payload instanceof Uint8Array ? payload : toBytes(payload);
        const handler = this.handler;
        void (bytes ? decodeEvent(bytes) : Promise.resolve(null))
          .then(async (event) => {
            if (!event) {
              this.status.pulse('error', 'subscribed');
              return;
            }
            await handler(event);
          })
          .catch((error) => this.options.onError?.(error));
      });
      stream.on('error', (error) => this.fail(error));
      stream.once('resumeTokenChanged', () => {
        this.failures = 0;
        this.lastError = null;
        this.status.set('subscribed');
      });
    } catch (error) {
      this.fail(error);
    } finally {
      this.starting = false;
    }
  }
}

/** A BSON Binary (driver) exposes its bytes as `.buffer`. */
function toBytes(value: {
  buffer?: ArrayBufferLike | Uint8Array;
  byteOffset?: number;
  length?: number;
}): Uint8Array | null {
  const raw = value.buffer;
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer)
    return new Uint8Array(raw, value.byteOffset ?? 0, value.length ?? raw.byteLength);
  return null;
}
