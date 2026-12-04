import type { InvalidationEvent } from '../types/event.types.js';

export interface EventBusHealth {
  ok: boolean;
  transport: string;
  error?: unknown;
}

/**
 * - `subscribed`: events are flowing; for a replaying bus, every missed event has been delivered.
 * - `gap`: a replaying bus could not deliver some missed events (they aged out of retention).
 */
export type EventBusStatus =
  | 'connecting'
  | 'ready'
  | 'subscribed'
  | 'disconnected'
  | 'error'
  | 'gap';

export interface EventBus {
  /**
   * True when events published while this subscriber was disconnected are
   * delivered after it reconnects, before it reports `subscribed` (an outbox,
   * such as `RedisStreamEventBus`). The cache then keeps its memory through
   * a disconnect instead of emptying it. A bus that cannot replay some events
   * reports `gap`.
   */
  readonly replaysMissedEvents?: boolean;

  connect?(): Promise<void>;

  healthCheck?(): Promise<EventBusHealth>;

  publish(event: InvalidationEvent): Promise<void>;

  subscribe(handler: (event: InvalidationEvent) => void | Promise<void>): Promise<void>;

  /** Observe transport/subscription loss. Optional for custom buses. */
  onStatus?(listener: (status: EventBusStatus) => void): () => void;

  disconnect?(): Promise<void>;
}

/**
 * Check a custom event bus's shape and return it unchanged. Throws `TypeError`
 * at the call site for a malformed bus, so a typo fails at startup.
 *
 * At run time the cache treats every bus defensively whether or not it went
 * through here: a `publish` that throws or rejects fails open (the write
 * still succeeds and an `event-bus:publish-error` event is emitted), a
 * failing `subscribe` marks remote invalidations untrusted, and `onStatus` or
 * `disconnect` throwing never breaks construction or close.
 */
export function defineEventBus<T extends EventBus>(bus: T): T {
  if (typeof bus !== 'object' || bus === null) {
    throw new TypeError('defineEventBus: a bus must be an object');
  }
  for (const method of ['publish', 'subscribe'] as const) {
    if (typeof bus[method] !== 'function') {
      throw new TypeError(`defineEventBus: ${method} must be a function`);
    }
  }
  for (const method of ['connect', 'healthCheck', 'onStatus', 'disconnect'] as const) {
    if (bus[method] !== undefined && typeof bus[method] !== 'function') {
      throw new TypeError(`defineEventBus: ${method} must be a function when given`);
    }
  }
  return bus;
}
