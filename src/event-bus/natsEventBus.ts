import type { ConsumerMessages, JetStreamManager } from '@nats-io/jetstream';
import type { NatsConnection, NodeConnectionOptions, Subscription } from '@nats-io/transport-node';
import { importPeer } from '../utils/optionalPeer.js';

import type { InvalidationEvent } from '../types/event.types.js';
import { configureCacheLogger, type CacheLoggerOptions } from '../utils/debugLog.js';
import { debugLog, errorLog, infoLog, warnLog } from '../utils/debugLog.js';
import { decodeInvalidationEvent, encodeInvalidationEvent } from './eventCodec.js';
import type { EventBus, EventBusHealth, EventBusStatus } from './eventBus.interface.js';
import { EventBusRetryQueue, type EventBusRetryQueueOptions } from './retryQueue.js';
import { EventBusHandlerQueue } from './handlerQueue.js';

export type NatsEventBusMode = 'core' | 'jetstream';

const RESUBSCRIBE_INITIAL_DELAY_MS = 200;
const RESUBSCRIBE_MAX_DELAY_MS = 30_000;
/** A subscription that survived this long counts as healthy, so the backoff resets. */
const RESUBSCRIBE_STABLE_MS = 10_000;
/** Teardown must remain finite even when a transport iterator does not settle. */
const TEARDOWN_TIMEOUT_MS = 1_000;

export interface NatsJetStreamOptions {
  stream?: string;
  durableName?: string;
  storage?: 'file' | 'memory';
  maxAgeMs?: number;
  maxMsgs?: number;
  ackWaitMs?: number;
  maxDeliver?: number;
  ensureStream?: boolean;
  ensureConsumer?: boolean;
}

export interface NatsEventBusOptions {
  mode?: NatsEventBusMode;
  connection?: NatsConnection;
  connectionOptions?: NodeConnectionOptions;
  subject?: string;
  retryQueue?: EventBusRetryQueueOptions;
  jetstream?: NatsJetStreamOptions;
  logging?: CacheLoggerOptions;
  handlerConcurrency?: number;
  handlerMaxSize?: number;
  handlerMaxBytes?: number;
}

export interface NatsEventBusHealth extends EventBusHealth {
  transport: 'nats';
  ok: boolean;
  mode: NatsEventBusMode;
  subject: string;
  server?: string;
  stream?: string;
  durableName?: string;
  error?: unknown;
}

export class NatsEventBus implements EventBus {
  private connection: NatsConnection | null = null;
  private ownsConnection: boolean;
  private readonly retryQueue: EventBusRetryQueue;
  private subscription: Subscription | null = null;
  private consumerMessages: ConsumerMessages | null = null;
  private subscribing = false;
  private abortController: AbortController | null = null;
  private handler: ((event: InvalidationEvent) => void | Promise<void>) | null = null;
  private resubscribeTimer: NodeJS.Timeout | null = null;
  private resubscribeAttempt = 0;
  private subscribedAt = 0;
  private subscriptionLost = false;
  private closed = false;
  private handlerQueue: EventBusHandlerQueue | null = null;
  private readonly statusListeners = new Set<(status: EventBusStatus) => void>();
  private statusMonitor?: {
    connection: NatsConnection;
    iterator: AsyncIterator<{ type: string }>;
    stopped: boolean;
  };
  private transportEpoch = 0;
  private needsReconciliation = false;

  constructor(private readonly options: NatsEventBusOptions = {}) {
    configureCacheLogger(options.logging);
    this.connection = options.connection ?? null;
    this.ownsConnection = options.connection === undefined;
    this.retryQueue = new EventBusRetryQueue(options.retryQueue);
  }

  async connect(): Promise<void> {
    this.closed = false;
    if (this.getMode() === 'jetstream') {
      this.getDurableName();
    }

    const connection = await this.getConnection();

    if (this.getMode() === 'jetstream') {
      const manager = await (await loadNats()).jetstream.jetstreamManager(connection);
      await this.ensureJetStreamResources(manager);
    } else {
      await connection.flush();
    }

    debugLog('nats event bus connected', {
      subject: this.getSubject(),
      mode: this.getMode(),
      server: this.getServer(connection),
    });
    this.emitStatus('ready');
  }

  async healthCheck(): Promise<NatsEventBusHealth> {
    try {
      await this.connect();

      const connection = await this.getConnection();

      return {
        // A lost subscription is not visible from the connection: publishing
        // keeps working while this instance receives nothing at all.
        ok: !this.subscriptionLost,
        transport: 'nats',
        mode: this.getMode(),
        subject: this.getSubject(),
        server: this.getServer(connection),
        stream: this.getMode() === 'jetstream' ? this.getStreamName() : undefined,
        durableName: this.getMode() === 'jetstream' ? this.getDurableName() : undefined,
        error: this.subscriptionLost
          ? new Error(
              'NatsEventBus lost its subscription and is retrying. This instance is not receiving invalidations.',
            )
          : undefined,
      };
    } catch (error) {
      return {
        ok: false,
        transport: 'nats',
        mode: this.getMode(),
        subject: this.getSubject(),
        stream: this.getMode() === 'jetstream' ? this.getStreamName() : undefined,
        durableName:
          this.getMode() === 'jetstream' ? this.options.jetstream?.durableName : undefined,
        error,
      };
    }
  }

  async publish(event: InvalidationEvent): Promise<void> {
    try {
      await this.retryQueue.flush((queuedEvent) => this.publishNow(queuedEvent));
      await this.publishNow(event);
    } catch (error) {
      this.retryQueue.enqueue(event);
      errorLog('nats event bus publish failed', { subject: this.getSubject(), error });
      throw error;
    }
  }

  async subscribe(handler: (event: InvalidationEvent) => void | Promise<void>): Promise<void> {
    if (this.subscription || this.consumerMessages || this.subscribing) {
      return;
    }

    this.subscribing = true;
    // Remembered so the subscription can be rebuilt if the iterator ends.
    this.handler = handler;
    this.closed = false;
    // Cleared before the reader starts, not after: an iterator that ends
    // immediately would otherwise have its "lost" flag overwritten right back
    // to healthy by this same call.
    this.subscribedAt = Date.now();
    this.subscriptionLost = false;

    try {
      if (this.getMode() === 'jetstream') {
        await this.subscribeJetStream(handler);
      } else {
        await this.subscribeCore(handler);
      }
      if (!this.subscriptionLost) this.emitStatus('subscribed');
    } catch (error) {
      this.emitStatus('error');
      throw error;
    } finally {
      this.subscribing = false;
    }
  }

  async disconnect(): Promise<void> {
    this.closed = true;
    this.transportEpoch++;
    this.emitStatus('disconnected');
    this.retryQueue.clear();
    this.handlerQueue?.close();
    this.handlerQueue = null;
    this.stopStatusMonitor();
    this.handler = null;
    this.subscriptionLost = false;

    if (this.resubscribeTimer) {
      clearTimeout(this.resubscribeTimer);
      this.resubscribeTimer = null;
    }

    this.resubscribeAttempt = 0;

    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }

    const messages = this.consumerMessages;
    const subscription = this.subscription;
    const connection = this.connection;

    // Cleared up front so a throwing close leaves the bus consistent and a
    // second disconnect() is a no-op.
    this.consumerMessages = null;
    this.subscription = null;

    if (messages) {
      await this.closeQuietly('close consumer', () => messages.close());
    }

    if (subscription) {
      try {
        subscription.unsubscribe();
      } catch {
        // ignore
      }
      await this.closeQuietly('drain subscription', () => subscription.drain());
    }

    if (connection && this.ownsConnection) {
      this.connection = null;
      await this.closeQuietly('close connection', async () => {
        try {
          await Promise.race([
            connection.drain(),
            new Promise((resolve) => setTimeout(resolve, 200)),
          ]);
        } catch {
          // ignore
        }
        await connection.close();
      });
    }
  }

  private async closeQuietly(step: string, close: () => Promise<unknown>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        close(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`NATS teardown timed out after ${TEARDOWN_TIMEOUT_MS}ms`)),
            TEARDOWN_TIMEOUT_MS,
          );
          // This timeout resolves an awaited teardown operation. It must keep
          // the event loop alive, otherwise Node 20/22 can cancel disconnect()
          // before the timeout settles.
        }),
      ]);
    } catch (error) {
      // Teardown must never throw: a connection that is already gone rejects
      // every close, and one rejection would skip the remaining steps.
      warnLog('nats event bus teardown step failed', { subject: this.getSubject(), step, error });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * The message iterator only ends when the subscription or the whole connection
   * is gone. NATS reconnects and re-sends SUB on its own, and JetStream's
   * consume() resets itself on reconnect, so this fires when recovery has given
   * up (maxReconnectAttempts, default 10). Left alone the process would stay up
   * publishing happily while receiving nothing, forever.
   */
  private handleSubscriptionEnded(
    subscription: Subscription | null,
    messages: ConsumerMessages | null,
  ): void {
    if (subscription && this.subscription !== subscription) {
      return;
    }

    if (messages && this.consumerMessages !== messages) {
      return;
    }

    this.subscription = null;
    this.consumerMessages = null;

    if (this.closed) {
      return;
    }

    if (Date.now() - this.subscribedAt >= RESUBSCRIBE_STABLE_MS) {
      this.resubscribeAttempt = 0;
    }

    this.subscriptionLost = true;
    this.transportEpoch++;
    this.emitStatus('disconnected');
    errorLog('nats event bus subscription ended unexpectedly', {
      subject: this.getSubject(),
      mode: this.getMode(),
    });
    this.scheduleResubscribe();
  }

  private scheduleResubscribe(): void {
    if (this.closed || this.resubscribeTimer || !this.handler) {
      return;
    }

    this.resubscribeAttempt += 1;

    const delay = Math.min(
      RESUBSCRIBE_MAX_DELAY_MS,
      RESUBSCRIBE_INITIAL_DELAY_MS * 2 ** (this.resubscribeAttempt - 1),
    );

    warnLog('nats event bus scheduling resubscribe', {
      subject: this.getSubject(),
      attempt: this.resubscribeAttempt,
      delay,
    });

    this.resubscribeTimer = setTimeout(() => {
      this.resubscribeTimer = null;

      const handler = this.handler;

      if (this.closed || !handler) {
        return;
      }

      void this.subscribe(handler)
        .then(() => {
          infoLog('nats event bus resubscribed', {
            subject: this.getSubject(),
            mode: this.getMode(),
          });
        })
        .catch((error) => {
          errorLog('nats event bus resubscribe failed', { subject: this.getSubject(), error });
          this.scheduleResubscribe();
        });
    }, delay);
    // A dead server must not keep the process alive on its own.
    this.resubscribeTimer.unref?.();
  }

  private async publishNow(event: InvalidationEvent): Promise<void> {
    const connection = await this.getConnection();
    const subject = this.getSubject();
    const payload = encodeInvalidationEvent(event);

    if (this.getMode() === 'jetstream') {
      const js = (await loadNats()).jetstream.jetstream(connection);
      await js.publish(subject, payload);
    } else {
      connection.publish(subject, payload);
      await connection.flush();
    }

    debugLog('nats event bus published', { subject, type: event.type, mode: this.getMode() });
  }

  private async subscribeCore(
    handler: (event: InvalidationEvent) => void | Promise<void>,
  ): Promise<void> {
    const connection = await this.getConnection();
    const subject = this.getSubject();
    const queue = new EventBusHandlerQueue(handler, {
      concurrency: this.options.handlerConcurrency ?? 1,
      maxSize: this.options.handlerMaxSize,
      maxBytes: this.options.handlerMaxBytes,
      onError: (error) => {
        if (this.closed) return;
        errorLog('nats event bus handler failed', { subject, error });
        this.markHandlerGap();
      },
      onOverflow: () => this.markHandlerGap(),
      onIdle: () => {
        if (this.needsReconciliation) void this.reconcileSubscription();
      },
    });
    this.handlerQueue?.close();
    this.handlerQueue = queue;
    const accept = (data: Uint8Array) =>
      queue.enqueueEncoded(data, (raw) => {
        const event = decodeInvalidationEvent(raw);
        if (!event) this.markHandlerGap();
        return event;
      });
    // Real subscriptions use callbacks to avoid the client's unbounded
    // AsyncIterator backlog when application handlers are slow.
    const subscription = connection.subscribe(subject, {
      callback: (error, message) => {
        if (error) this.markHandlerGap();
        else accept(message.data);
      },
    });

    this.subscription = subscription;
    debugLog('nats event bus subscribed', { subject, mode: 'core' });

    const ended =
      subscription.closed ??
      (async () => {
        // Compatibility with minimal injected clients lacking `closed`.
        for await (const message of subscription) accept(message.data);
      })();
    void ended
      .catch((error) => {
        errorLog('nats event bus subscription failed', { subject, error });
      })
      .finally(() => {
        this.handleSubscriptionEnded(subscription, null);
      });
  }

  private async subscribeJetStream(
    handler: (event: InvalidationEvent) => void | Promise<void>,
  ): Promise<void> {
    const subject = this.getSubject();
    const stream = this.getStreamName();
    const durableName = this.getDurableName();
    const connection = await this.getConnection();
    const manager = await (await loadNats()).jetstream.jetstreamManager(connection);

    await this.ensureJetStreamResources(manager);

    const js = (await loadNats()).jetstream.jetstream(connection);
    const consumer = await js.consumers.get(stream, durableName);
    const messages = await consumer.consume({
      max_bytes: this.options.handlerMaxBytes ?? 16 * 1024 * 1024,
    });

    this.consumerMessages = messages;
    this.abortController = new AbortController();
    debugLog('nats event bus subscribed', { subject, stream, durableName, mode: 'jetstream' });

    const abortSignal = this.abortController.signal;

    void (async () => {
      for await (const message of messages) {
        if (abortSignal.aborted) {
          break;
        }

        const event = decodeInvalidationEvent(message.data);

        if (!event) {
          warnLog('nats event bus ignored invalid message', { subject, stream });
          message.term();
          this.markHandlerGap();
          await this.reconcileSubscription();
          continue;
        }

        try {
          await handler(event);
          message.ack();
        } catch (error) {
          errorLog('nats event bus handler failed', { subject, stream, error });
          this.markHandlerGap();
          message.nak();
          await this.reconcileSubscription();
        }
      }
    })()
      .catch((error) => {
        if (!abortSignal.aborted) {
          errorLog('nats event bus subscription failed', { subject, stream, error });
        }
      })
      .finally(() => {
        this.handleSubscriptionEnded(null, messages);
      });
  }

  private async ensureJetStreamResources(manager: JetStreamManager): Promise<void> {
    const stream = this.getStreamName();
    const durableName = this.getDurableName();

    if (this.options.jetstream?.ensureStream !== false) {
      await this.ensureStream(manager, stream);
    }

    if (this.options.jetstream?.ensureConsumer !== false) {
      await this.ensureConsumer(manager, stream, durableName);
    }
  }

  private async ensureStream(manager: JetStreamManager, stream: string): Promise<void> {
    const nats = await loadNats();
    try {
      await manager.streams.info(stream);
      return;
    } catch (error) {
      // Stream does not exist or is not visible to this client. Try creating it.
      // Logged because a permissions failure looks identical here and would
      // otherwise resurface as a confusing "create" error.
      debugLog('nats event bus stream lookup failed, attempting to create', { stream, error });
    }

    await manager.streams.add({
      name: stream,
      subjects: [this.getSubject()],
      retention: nats.jetstream.RetentionPolicy.Limits,
      storage:
        this.options.jetstream?.storage === 'memory'
          ? nats.jetstream.StorageType.Memory
          : nats.jetstream.StorageType.File,
      max_age:
        this.options.jetstream?.maxAgeMs === undefined
          ? undefined
          : nats.transport.nanos(this.options.jetstream.maxAgeMs),
      max_msgs: this.options.jetstream?.maxMsgs ?? -1,
    });
  }

  private async ensureConsumer(
    manager: JetStreamManager,
    stream: string,
    durableName: string,
  ): Promise<void> {
    const nats = await loadNats();
    try {
      await manager.consumers.info(stream, durableName);
      return;
    } catch (error) {
      // Consumer does not exist or is not visible to this client. Try creating it.
      // Same reasoning as ensureStream: keep the original cause visible.
      debugLog('nats event bus consumer lookup failed, attempting to create', {
        stream,
        durableName,
        error,
      });
    }

    await manager.consumers.add(stream, {
      durable_name: durableName,
      ack_policy: nats.jetstream.AckPolicy.Explicit,
      deliver_policy: nats.jetstream.DeliverPolicy.All,
      replay_policy: nats.jetstream.ReplayPolicy.Instant,
      filter_subject: this.getSubject(),
      ack_wait: nats.transport.nanos(this.options.jetstream?.ackWaitMs ?? 30_000),
      max_deliver: this.options.jetstream?.maxDeliver ?? 10,
    });
  }

  private async getConnection(): Promise<NatsConnection> {
    if (this.connection && !this.connection.isClosed()) {
      this.watchStatus(this.connection);
      return this.connection;
    }

    this.connection = await (await loadNats()).transport.connect(this.options.connectionOptions);
    // An injected connection that closed gets replaced by one this bus dialled,
    // and the replacement is ours to drain. Without this the replacement would
    // leak on every disconnect().
    this.ownsConnection = true;
    this.watchStatus(this.connection);

    return this.connection;
  }

  onStatus(listener: (status: EventBusStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  private emitStatus(status: EventBusStatus): void {
    for (const listener of this.statusListeners) {
      try {
        listener(status);
      } catch {
        /* observers cannot affect transport */
      }
    }
  }

  private markHandlerGap(): void {
    if (this.closed) return;
    this.needsReconciliation = true;
    this.emitStatus('error');
  }

  private async reconcileSubscription(): Promise<void> {
    const epoch = this.transportEpoch;
    try {
      await this.connection?.flush();
      if (this.closed || this.subscriptionLost || epoch !== this.transportEpoch) return;
      this.needsReconciliation = false;
      this.emitStatus('subscribed');
    } catch {
      this.emitStatus('error');
    }
  }

  private watchStatus(connection: NatsConnection): void {
    if (this.statusMonitor?.connection === connection || typeof connection.status !== 'function')
      return;
    this.stopStatusMonitor();
    const monitor = {
      connection,
      iterator: connection.status()[Symbol.asyncIterator](),
      stopped: false,
    };
    this.statusMonitor = monitor;
    void (async () => {
      while (!monitor.stopped) {
        const result = await monitor.iterator.next();
        if (result.done || monitor.stopped) return;
        const status = result.value.type;
        if (status === 'disconnect') {
          this.transportEpoch++;
          this.subscriptionLost = true;
          this.handlerQueue?.discardPending();
          this.emitStatus('disconnected');
        } else if (status === 'reconnect') {
          const epoch = this.transportEpoch;
          await connection.flush();
          if (monitor.stopped || this.closed || epoch !== this.transportEpoch) continue;
          this.subscriptionLost = false;
          this.emitStatus('ready');
          if (this.subscription || this.consumerMessages) this.emitStatus('subscribed');
        } else if (status === 'error') this.emitStatus('error');
      }
    })().catch(() => {
      if (!monitor.stopped) {
        this.subscriptionLost = true;
        this.emitStatus('disconnected');
      }
    });
  }

  private stopStatusMonitor(): void {
    const monitor = this.statusMonitor;
    this.statusMonitor = undefined;
    if (!monitor) return;
    monitor.stopped = true;
    try {
      void Promise.resolve(monitor.iterator.return?.()).catch(() => undefined);
    } catch {
      /* an ended transport is already detached */
    }
  }

  private getServer(connection: NatsConnection): string | undefined {
    try {
      return connection.getServer();
    } catch {
      return undefined;
    }
  }

  private getMode(): NatsEventBusMode {
    return this.options.mode ?? 'core';
  }

  private getSubject(): string {
    return this.options.subject ?? 'cache.invalidations';
  }

  private getStreamName(): string {
    return this.options.jetstream?.stream ?? 'CACHE_INVALIDATIONS';
  }

  private getDurableName(): string {
    const durableName = this.options.jetstream?.durableName;

    if (!durableName) {
      throw new Error(
        'NatsEventBus JetStream mode requires jetstream.durableName for persistent per-instance delivery.',
      );
    }

    return durableName;
  }
}

interface NatsModules {
  jetstream: typeof import('@nats-io/jetstream');
  transport: typeof import('@nats-io/transport-node');
}

let natsModules: Promise<NatsModules> | undefined;

/** The NATS client packages are optional peer dependencies, loaded on first use. */
function loadNats(): Promise<NatsModules> {
  natsModules ??= Promise.all([
    importPeer('@nats-io/jetstream', 'NatsEventBus', () => import('@nats-io/jetstream')),
    importPeer('@nats-io/transport-node', 'NatsEventBus', () => import('@nats-io/transport-node')),
  ]).then(([jetstream, transport]) => ({ jetstream, transport }));
  natsModules.catch(() => {
    natsModules = undefined;
  });
  return natsModules;
}
