import type { CacheEvent } from '../cache/events.js';
import { encodeBoundedEvent, eventLimit } from './eventEncoding.js';
import { Histogram, type HistogramSnapshot } from './histogram.js';
import {
  DEFAULT_OBSERVABILITY_MAX_BUFFER_BYTES,
  DEFAULT_OBSERVABILITY_MAX_EVENT_BYTES,
} from './types.js';
import type { ObservabilityCounters, OverviewSnapshot, RecordedEvent } from './types.js';

type EventListener = (event: RecordedEvent) => void;

function emptyCounters(): ObservabilityCounters {
  return {
    hitsL1: 0,
    hitsL2: 0,
    missesL1: 0,
    missesL2: 0,
    missesNegative: 0,
    sets: 0,
    deletes: 0,
    deletePatterns: 0,
    deleteTags: 0,
    loaderStart: 0,
    loaderSuccess: 0,
    loaderError: 0,
    loaderTimeout: 0,
    inflightReuse: 0,
    inflightBypass: 0,
    earlyRefresh: 0,
    staleHit: 0,
    negativeSet: 0,
    l2Error: 0,
    l2Skipped: 0,
    eventBusPublishError: 0,
    eventBusPublishSkipped: 0,
    invalidationReceived: 0,
    invalidationDuplicate: 0,
    invalidationStale: 0,
    setReceived: 0,
    setBroadcast: 0,
    setBroadcastSkipped: 0,
  };
}

/**
 * Captures the cache's live `CacheEvent` stream for the observability dashboard.
 *
 * Counter/ring updates are constant work; metadata capture depends on bounded
 * encoded size and fan-out is linear in subscribers. Callbacks run synchronously
 * and must return promptly. A throwing callback cannot fail a cache operation.
 * The ring retains only bounded plain-data snapshots, never original values.
 */
export class ObservabilityCollector {
  private readonly buffer: Array<RecordedEvent | undefined>;
  /** Encoded size of each buffered event, by slot. */
  private readonly sizes: Uint32Array;
  /** Encoded bytes of every buffered event; never above `maxBufferBytes`. */
  private bufferedBytes = 0;
  private readonly maxBufferBytes: number;
  private readonly maxEvents: number;
  private readonly maxEventBytes: number;
  private writeIndex = 0;
  private buffered = 0;
  private seq = 0;
  private readonly counters = emptyCounters();
  private readonly listeners = new Set<EventListener>();
  private readonly startedAt = Date.now();
  /** When the counters were last reset, or when the collector started. */
  private countingSince = this.startedAt;
  /** True when the cache has a shared layer, so a memory miss is not yet a lookup miss. */
  private readonly sharedLayer: boolean;
  /** How long loader calls took, successful or not. */
  private readonly loaderDurations = new Histogram();
  /** Stale values served, by why they were served. */
  private readonly staleByReason = new Map<string, number>();

  /**
   * @param maxEvents Events kept for the dashboard's feed. 0 keeps none: the
   *   collector then only counts, and copies an event only for a live feed.
   * @param options.sharedLayer The cache reads a shared layer after a memory
   *   miss, so only a miss there (or a remembered miss) ends a lookup as a miss.
   */
  constructor(
    maxEvents: number,
    maxEventBytes = DEFAULT_OBSERVABILITY_MAX_EVENT_BYTES,
    options: { sharedLayer?: boolean; maxBufferBytes?: number } = {},
  ) {
    this.maxEvents = Number.isFinite(maxEvents) ? Math.max(0, Math.floor(maxEvents)) : 0;
    this.maxEventBytes = eventLimit(maxEventBytes, 'maxEventBytes');
    this.maxBufferBytes = eventLimit(
      options.maxBufferBytes ?? DEFAULT_OBSERVABILITY_MAX_BUFFER_BYTES,
      'maxBufferBytes',
    );
    this.buffer = new Array<RecordedEvent | undefined>(this.maxEvents);
    this.sizes = new Uint32Array(this.maxEvents);
    this.sharedLayer = options.sharedLayer === true;
  }

  /** Bound handler — register via `cache.on(collector.handle)`. */
  readonly handle = (event: CacheEvent): void => {
    this.count(event);
    // Counting only: nothing keeps or streams the event, so do not copy it.
    if (this.maxEvents === 0 && this.listeners.size === 0) {
      this.seq += 1;
      return;
    }

    let recorded: RecordedEvent = {
      seq: ++this.seq,
      ts: Date.now(),
      type: event.type,
      data: sanitize(event, this.maxEventBytes) ?? { truncated: true },
    };

    let encoded = encodeBoundedEvent(recorded, this.maxEventBytes);
    if (encoded === undefined) {
      recorded = { ...recorded, data: { truncated: true } };
      encoded = encodeBoundedEvent(recorded, this.maxEventBytes);
    }
    // An explicitly tiny byte limit may not fit even an event header.
    if (encoded === undefined) return;
    // Parsing this bounded encoding detaches arrays and string backing stores
    // from caller-owned payloads before retaining the snapshot in the ring.
    recorded = JSON.parse(encoded) as RecordedEvent;

    if (this.maxEvents !== 0 && encoded.length <= this.maxBufferBytes) {
      // Make room: the slot about to be overwritten, then the oldest events
      // until the buffer's bytes stay within its budget.
      if (this.buffered === this.maxEvents) this.dropOldest();
      while (this.buffered > 0 && this.bufferedBytes + encoded.length > this.maxBufferBytes) {
        this.dropOldest();
      }
      this.buffer[this.writeIndex] = recorded;
      this.sizes[this.writeIndex] = encoded.length;
      this.bufferedBytes += encoded.length;
      this.writeIndex = (this.writeIndex + 1) % this.maxEvents;
      this.buffered += 1;
    }

    if (this.listeners.size > 0) {
      for (const listener of this.listeners) {
        try {
          listener(recorded);
        } catch {
          // A failing SSE writer must never affect the cache hot path.
        }
      }
    }
  };

  /** Register a live listener (SSE). Returns an unsubscribe function. */
  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** The slot of the oldest buffered event. */
  private oldestSlot(): number {
    return (this.writeIndex - this.buffered + this.maxEvents) % this.maxEvents;
  }

  private dropOldest(): void {
    const slot = this.oldestSlot();
    this.bufferedBytes -= this.sizes[slot] as number;
    this.sizes[slot] = 0;
    this.buffer[slot] = undefined;
    this.buffered -= 1;
  }

  /** Snapshot of buffered events in chronological (oldest-first) order. */
  recentEvents(): RecordedEvent[] {
    const events: RecordedEvent[] = [];
    if (this.buffered === 0) return events;
    const start = this.oldestSlot();

    for (let i = 0; i < this.buffered; i += 1) {
      const event = this.buffer[(start + i) % this.maxEvents];
      if (event) {
        events.push(event);
      }
    }

    return events;
  }

  /** Loader call durations since start or the last reset. */
  loaderLatency(): HistogramSnapshot & { p50?: number; p95?: number; p99?: number } {
    return {
      ...this.loaderDurations.snapshot(),
      p50: this.loaderDurations.quantile(0.5),
      p95: this.loaderDurations.quantile(0.95),
      p99: this.loaderDurations.quantile(0.99),
    };
  }

  /** Stale values served, by reason: loader error, timeouts, lock timeout, revalidation. */
  staleHitsByReason(): Record<string, number> {
    return Object.fromEntries(this.staleByReason);
  }

  /** Reset the counters, loader timings and stale reasons; keep the event buffer. */
  resetCounters(): void {
    Object.assign(this.counters, emptyCounters());
    this.loaderDurations.reset();
    this.staleByReason.clear();
    this.countingSince = Date.now();
  }

  /** The live counters, read-only. */
  liveCounters(): Readonly<ObservabilityCounters> {
    return this.counters;
  }

  /** When the counters were last reset, or when the collector started. */
  countersSince(): number {
    return this.countingSince;
  }

  /**
   * Lookups that ended as a hit or a miss. A lookup that misses memory and
   * then reads the shared layer reports both levels; only its last one counts.
   */
  lookups(): { hits: number; misses: number } {
    const c = this.counters;
    return {
      hits: c.hitsL1 + c.hitsL2,
      misses: (this.sharedLayer ? c.missesL2 : c.missesL1) + c.missesNegative,
    };
  }

  /** Reset all live event counters and clear the circular buffer. */
  reset(): void {
    this.resetCounters();
    this.buffer.fill(undefined);
    this.sizes.fill(0);
    this.bufferedBytes = 0;
    this.buffered = 0;
    this.writeIndex = 0;
  }

  overview(): OverviewSnapshot {
    const { hits, misses } = this.lookups();
    const lookups = hits + misses;

    const inflight = this.counters.inflightReuse;
    const dbQueries = this.counters.loaderSuccess;
    const totalServiced = hits + inflight + dbQueries;
    const originOffloadRatio = totalServiced > 0 ? (hits + inflight) / totalServiced : 0;

    return {
      startedAt: this.startedAt,
      uptimeMs: Date.now() - this.startedAt,
      totalEvents: this.seq,
      bufferedEvents: this.buffered,
      maxEvents: this.maxEvents,
      hits,
      misses,
      hitRatio: lookups === 0 ? 0 : hits / lookups,
      originOffloadRatio,
      counters: { ...this.counters },
    };
  }

  private count(event: CacheEvent): void {
    const c = this.counters;

    switch (event.type) {
      case 'hit':
        if (event.level === 'L1') c.hitsL1 += 1;
        else c.hitsL2 += 1;
        break;
      case 'miss':
        if (event.level === 'L1') c.missesL1 += 1;
        else if (event.level === 'L2') c.missesL2 += 1;
        else c.missesNegative += 1;
        break;
      case 'set':
        c.sets += 1;
        break;
      case 'delete':
        c.deletes += 1;
        break;
      case 'delete-pattern':
        c.deletePatterns += 1;
        break;
      case 'delete-tags':
        c.deleteTags += 1;
        break;
      case 'loader:start':
        c.loaderStart += 1;
        break;
      case 'loader:success':
        c.loaderSuccess += 1;
        this.loaderDurations.observeMs(event.durationMs);
        break;
      case 'loader:error':
        c.loaderError += 1;
        this.loaderDurations.observeMs(event.durationMs);
        break;
      case 'loader:timeout':
        c.loaderTimeout += 1;
        break;
      case 'inflight:reuse':
        c.inflightReuse += 1;
        break;
      case 'inflight:bypass':
        c.inflightBypass += 1;
        break;
      case 'refresh:early':
        c.earlyRefresh += 1;
        break;
      case 'stale:hit':
        c.staleHit += 1;
        this.staleByReason.set(event.reason, (this.staleByReason.get(event.reason) ?? 0) + 1);
        break;
      case 'negative:set':
        c.negativeSet += 1;
        break;
      case 'l2:error':
        c.l2Error += 1;
        break;
      case 'l2:skipped':
        c.l2Skipped += 1;
        break;
      case 'event-bus:publish-error':
        c.eventBusPublishError += 1;
        break;
      case 'event-bus:publish-skipped':
        c.eventBusPublishSkipped += 1;
        break;
      case 'invalidation:received':
        c.invalidationReceived += 1;
        break;
      case 'invalidation:duplicate':
        c.invalidationDuplicate += 1;
        break;
      case 'invalidation:stale':
        c.invalidationStale += 1;
        break;
      case 'set:received':
        c.setReceived += 1;
        break;
      case 'set:broadcast':
        c.setBroadcast += 1;
        break;
      case 'set:broadcast-skipped':
        c.setBroadcastSkipped += 1;
        break;
    }
  }
}

/** Flatten an event to a plain, JSON-safe record (errors → messages). */
function sanitize(event: CacheEvent, maxBytes: number): Record<string, unknown> | undefined {
  const data: Record<string, unknown> = Object.create(null);
  let fields = 0;
  try {
    for (const key in event) {
      if (key === 'type' || !Object.hasOwn(event, key)) continue;
      if (++fields > 256) return undefined;
      const property = Object.getOwnPropertyDescriptor(event, key);
      if (!property || !('value' in property)) return undefined;
      const value = property.value;
      if (key === 'error') {
        if (value instanceof Error) {
          const message = Object.getOwnPropertyDescriptor(value, 'message');
          if (message && (!('value' in message) || typeof message.value !== 'string'))
            return undefined;
          data.error = message?.value ?? '';
        } else if (
          value === null ||
          typeof value === 'string' ||
          typeof value === 'number' ||
          typeof value === 'boolean' ||
          value === undefined
        ) {
          data.error = String(value);
        } else if (typeof value === 'bigint') {
          const text = boundedBigint(value, maxBytes);
          if (text === undefined) return undefined;
          data.error = text;
        } else if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
          data.error = '[object Object]';
        } else return undefined;
      } else if (typeof value === 'bigint') {
        const text = boundedBigint(value, maxBytes);
        if (text === undefined) return undefined;
        data[key] = text;
      } else data[key] = value;
    }
    return data;
  } catch {
    return undefined;
  }
}

function boundedBigint(value: bigint, maxBytes: number): string | undefined {
  // Compare with a bounded threshold. Shifting a hostile input right would
  // itself copy most of that input before rejection. Even an explicitly large
  // capture limit does not create an unbounded threshold allocation here.
  const digits = Math.min(maxBytes, DEFAULT_OBSERVABILITY_MAX_EVENT_BYTES);
  const threshold = 1n << BigInt(digits * 4);
  if (value >= threshold || value <= -threshold) return undefined;
  return value.toString();
}
