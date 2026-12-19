import type { EventBus, EventBusStatus } from '../event-bus/index.js';
import { randomUUID } from 'node:crypto';
import { decodeInvalidationEvent, encodeInvalidationEventOnce } from '../event-bus/eventCodec.js';
import type { DeleteEvent, InvalidationEvent, SetEvent } from '../types/event.types.js';
import type {
  ScriptArgument,
  ScriptRunningStore,
  AtomicPublishStore,
  AtomicPublicationResult,
  LeaseReleaseResult,
  LeaseReadStore,
  CacheCodecOptions,
  CacheKey,
  CacheLevel,
  CacheLoader,
  CacheLoaderContext,
  CacheOptions,
  CacheStore,
  EncodedCacheStore,
  InflightEntry,
} from '../types/index.js';
import {
  decodeCacheRecord,
  decodeCacheRecordOffThread,
  encodeWithStats,
  encodeWithStatsOffThread,
  serialize,
} from '../utils/serializer.js';
import {
  OffThreadCompression,
  type OffThreadOptions,
  type OffThreadStats,
} from '../utils/offThread.js';
import { configureCacheLogger, type CacheLoggerOptions } from '../utils/debugLog.js';
import { callSafely, isThenable } from '../utils/failOpen.js';
import {
  MAX_BLOCKED_PATTERNS,
  MAX_REPAIR_KEYS,
  REPAIR_INTERVAL_MS,
  RepairSet,
} from './repairSet.js';
import {
  type DeletedKey,
  deleteEvents,
  UNSENT_RETRY_MS,
  UnsentInvalidations,
} from './unsentInvalidations.js';
import { onStoreReady } from './storeReady.js';
import { CacheLog, type CacheLogger } from '../utils/logger.js';
import {
  DEFAULT_FAIL_SAFE_MAX_BYTES,
  DEFAULT_FAIL_SAFE_MAX_ENTRIES,
  FailSafeStore,
  type SnapshotLimits,
} from './failSafeStore.js';
import {
  AdaptiveTtl,
  type AdaptiveTtlOptions,
  type Fingerprint,
  fingerprintBytes,
} from './adaptiveTtl.js';
import { CacheNamespace } from './namespace.js';
import { type RefreshOptions, startRefreshSources } from './refreshSources.js';
import { NegativeCache } from './negativeCache.js';
import { CircuitBreaker, type CircuitBreakerOptions } from './circuitBreaker.js';
import {
  DEFAULT_CACHE_TTL_MS,
  DEFAULT_INFLIGHT_TTL_MS,
  DEFAULT_INFLIGHT_MAX_ENTRIES,
  DEFAULT_LOADER_HARD_TIMEOUT_MS,
  DEFAULT_LOCK_TTL_MS,
  DEFAULT_LOCK_POLL_MS,
  DEFAULT_NEGATIVE_MAX_ENTRIES,
  DEFAULT_NEGATIVE_TTL_MS,
  DEFAULT_STALE_TTL_MS,
  DEFAULT_TAG_CHECK_MS,
} from './defaults.js';
import {
  DEFAULT_ORIGIN_MAX_CONCURRENT,
  DEFAULT_ORIGIN_MAX_QUEUED,
  OriginLoadGate,
  OriginLoadClosedError,
  OriginLoadOverloadError,
} from './originLoadGate.js';
import {
  L2OperationGate,
  L2OperationOverloadError,
  defaultL2OperationGateOptions,
  type L2OperationGateOptions,
} from './l2OperationGate.js';
import {
  DistributedLockLostError,
  DistributedLockTimeoutError,
  maintainLock,
  supportsDistributedLock,
  type DistributedLock,
  type DistributedLockOptions,
  type LoadLease,
} from './distributedLock.js';
import type { CacheEvent, CacheEventHandler, SyncReport } from './events.js';
import { coarseNow } from '../memory/coarseClock.js';
import {
  deferRefresh,
  MemoryStore,
  type MemoryStoreStats,
  policyFailureListener,
  type RemovalReason,
  removalListener,
  setRefreshIn,
  setTags,
  storeReference,
  storeTrustedEncoded,
} from './memoryStore.js';
import { TagTokens } from './tagTokens.js';
import { KEY_REVISION_BUCKETS, KeyRevisions } from './keyRevisions.js';
import { withTimeout, type LoadTimeoutReason } from './loadTimeout.js';
import { LeaseWaiters } from './leaseWaiters.js';
import {
  isTaggedRecord,
  newTagToken,
  stampCovers,
  TAG_TOKEN_TTL_MS,
  type TagStamp,
  tagKey,
  tagOfKey,
  unwrapTaggedRecord,
  validateTags,
  wrapTaggedRecord,
} from './tags.js';
import type { MemoryBudget } from './memoryBudget.js';
import { matchesPattern } from './pattern.js';
import { ObservabilityCollector } from '../observability/collector.js';
import { ObservabilityInspector, type RuntimeGauges } from '../observability/inspector.js';
import {
  createObservabilityHandler,
  type ObservabilityRequestHandler,
} from '../observability/handler.js';
import {
  startObservabilityServer,
  type ObservabilityServerHandle,
} from '../observability/server.js';
import {
  resolveObservabilityOptions,
  type CacheStats,
  type ObservabilityOptions,
} from '../observability/types.js';
import { guardTelemetry, type TelemetryAdapter } from '../observability/adapters.js';
import {
  hasTelemetrySubscribers,
  publishTelemetry,
  TELEMETRY_CHANNEL_NAME,
} from '../observability/telemetry.js';

interface MutationGuard<K extends CacheKey> {
  key: K;
  /** The key's counter in {@link KeyRevisions}, and its value when the work started. */
  bucket: number;
  revision: number;
  epoch: number;
  storageKey: K;
  signal?: AbortSignal;
  publicationAllowed?: boolean;
  /** Set when the store released the lease while publishing, so it is not released again. */
  leaseReleased?: boolean;
  /** False when the store saw nobody wait for the lease; undefined when it cannot tell. */
  leaseWaited?: boolean;
  /** Set once a `set` broadcast for this load went out, which also wakes waiting peers. */
  peersNotified?: boolean;
  /**
   * Present on an explicit `set` or `delete`. It then gives way only to a
   * later change of the same key or of the whole cache, never to another key
   * that happens to share its revision bucket.
   */
  pending?: PendingMutation;
}

/** An explicit `set` or `delete` still in progress. */
interface PendingMutation {
  key: CacheKey;
  /** A later change of the same key began: a set then stands down. */
  superseded: boolean;
  /**
   * A later set of the same key sent its value to L2. A delete then stands
   * down too; until then its DEL reaches L2 first, so it is still sent.
   */
  overwritten: boolean;
  /**
   * The change in progress before this one began in the same revision
   * bucket: of this key or of another that shares the bucket.
   */
  older: PendingMutation | undefined;
}

/** Closing is terminal; statistics remain available for shutdown diagnostics. */
export class CacheClosedError extends Error {
  readonly code = 'CACHE_CLOSED';
  constructor() {
    super('Cache is closed');
    this.name = 'CacheClosedError';
  }
}

export class InflightOverloadError extends Error {
  readonly code = 'INFLIGHT_OVERLOADED';
  constructor(readonly key: CacheKey) {
    super('The cache singleflight follower budget is full');
    this.name = 'InflightOverloadError';
  }
}

const MAX_GENERATION_ENTRIES = 10_000;

/**
 * With an event bus, a waiter reads the key again every this many polls'
 * worth of time, in case the notification that should wake it is lost.
 */
const RECONCILE_POLLS = 4;
const MAX_GENERATION_BYTES = 2 * 1024 * 1024;
const MAX_AUXILIARY_MAP_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_WAITERS = 10_000;
const FOLLOWER_METADATA_BYTES = 160;
/**
 * Followers are charged to the memory budget in blocks, so joining a load is a
 * counter increment instead of a ledger update per caller. Over-reserves by at
 * most one block.
 */
const FOLLOWER_BLOCK = 32;

/** An in-flight load, with the callers sharing it counted on the entry itself. */
type TrackedInflight<K extends CacheKey, V> = InflightEntry<K, V> & {
  bytes: number;
  followers: number;
};

/**
 * Marks the options of an early refresh. Its load must not be satisfied by
 * the cached entry it is replacing, so it skips the rechecks of ordinary loads.
 */
const EARLY_REFRESH: unique symbol = Symbol('lazy-layers.earlyRefresh');
/**
 * Marks a refresh for a key a source reported removed from L2. A value found
 * there afterwards was stored since, by another server's reload for the same
 * signal, so it is used instead of loading the key again.
 */
const AFTER_REMOVAL: unique symbol = Symbol('lazy-layers.afterRemoval');
type RefreshingOptions = CacheOptions & { [EARLY_REFRESH]?: boolean; [AFTER_REMOVAL]?: boolean };

/** A write whose shared-layer bytes were not encoded in advance. */
/** The codec policy of a level that sets none; shared so equal policies compare by reference. */
const NO_CODEC: CacheCodecOptions = Object.freeze({});
const NOT_PREPARED: unique symbol = Symbol('lazy-layers.notPrepared');

/** What `changeL2` resolves to when the change did not reach L2. */
const NOT_APPLIED: unique symbol = Symbol('lazy-layers.notApplied');

/** Whether a `changeL2` result is a change that reached L2. */
function landed(result: unknown): boolean {
  return result !== NOT_APPLIED;
}

function isEarlyRefresh(options: CacheOptions): boolean {
  return (options as RefreshingOptions)[EARLY_REFRESH] === true;
}

/**
 * A lease the read-through took, or found held, with its own L2 read. The
 * lock loop then skips its first acquisition and its double-check. Whatever
 * path the read-through takes instead releases a lease it took.
 */
interface ReadLease<K extends CacheKey> {
  readonly token: string;
  readonly ttlMs: number;
  /** When the read was sent, so the lease's expiry is not overestimated. */
  acquiredAt: number;
  storageKey?: K;
  /**
   * `pending` while the read is outstanding. Left so when it failed or timed
   * out, the outcome is unknown: it may have taken the lease. The lock loop
   * then fails open, as it does after an acquisition with an unknown outcome.
   */
  state?: 'pending' | 'acquired' | 'contended';
  /** Set once the read-through has moved on; a later reply is released at once. */
  decided?: boolean;
  /** Set once the lock loop owns the lease and will release it. */
  adopted?: boolean;
  released?: boolean;
}

/** Options for writing a tag token to L2. */
const TAG_TOKEN_OPTIONS: CacheOptions = {
  ttlMs: TAG_TOKEN_TTL_MS,
  levels: { L2: { ttlMs: TAG_TOKEN_TTL_MS } },
};

/** Options for calls that pass none: shared, so such a call allocates nothing and checks nothing. */
const NO_OPTIONS: CacheOptions = Object.freeze({});

/** Returned by an L2 call that failed, where `undefined` would mean a miss. */
const L2_FAILED: unique symbol = Symbol('lazy-layers.l2Failed');

/** The tags requested by `options`, checked; undefined when there are none. */
/** Default for `refresh.maxKeys`. */
const DEFAULT_MAX_KEPT_FRESH = 10_000;
/**
 * Peer `set` hints primed from L2 at once. Past this, a hint only drops this
 * server's copy, which the next read loads from L2.
 */
const MAX_BACKGROUND_PRIMES = 32;

/** L2 operations that read a value, and so must not read one a failed change left behind. */
const L2_READS = new Set(['get', 'has', 'prime-current', 'read-after-lease-loss']);

interface KeptFresh<K extends CacheKey, V> {
  key: K;
  loader: CacheLoader<V>;
  options: CacheOptions;
}

/** True when a call sets its own TTL, which adaptive TTL then leaves alone. */
function hasExplicitTtl(options: CacheOptions): boolean {
  return (
    options.ttlMs !== undefined ||
    options.levels?.L1?.ttlMs !== undefined ||
    options.levels?.L2?.ttlMs !== undefined
  );
}

function requestedTags(options: CacheOptions): string[] | undefined {
  if (options.tags === undefined) return undefined;
  const tags = validateTags(options.tags);
  return tags.length === 0 ? undefined : tags;
}

export interface HybridCacheResilienceOptions {
  l2CircuitBreaker?: CircuitBreakerOptions;
  l2OperationGate?: L2OperationGateOptions;
  eventBusCircuitBreaker?: CircuitBreakerOptions;
}

export type CacheLayer<K extends CacheKey = string, V = unknown> = CacheStore<K, V> | false;

/** See {@link HybridCacheOptions.sync}. */
export interface SyncOptions {
  /**
   * Compare memory with the shared layer when the bus recovers, instead of
   * emptying it. Default false: memory warms up again by itself, and a
   * replaying bus (`RedisStreamEventBus`) avoids both. Turn it on for a large
   * memory tier whose refill would load the origin.
   */
  onRecovery?: boolean;
  /**
   * Also compare every this many milliseconds while the bus is healthy. This
   * catches an invalidation lost without the bus noticing (Redis pub/sub does
   * not guarantee delivery). Each run costs one shared-layer read per key
   * checked. Default: off.
   */
  intervalMs?: number;
  /** Keys one periodic run checks; the next run continues from there. Default 10,000. */
  maxKeysPerRun?: number;
  /** Shared-layer reads in flight during a sync. Default 16. */
  concurrency?: number;
}

/** Shared-layer reads that fail in a row before a sync stops. */
const SYNC_MAX_CONSECUTIVE_FAILURES = 32;
/** Marks a failed shared-layer read during a sync, as distinct from a miss. */
const SYNC_READ_FAILED: unique symbol = Symbol('lazy-layers.syncReadFailed');

export interface HybridCacheOptions<K extends CacheKey = string, V = unknown> extends CacheOptions {
  l1?: CacheLayer<K, V>;
  l2?: CacheLayer<K, V>;
  eventBus?: EventBus;
  /** Events are accepted only from this exact scope when configured. */
  eventNamespace?: string;
  source?: string;
  subscribeToEvents?: boolean;
  resilience?: HybridCacheResilienceOptions;
  distributedLock?: DistributedLockOptions;
  events?: CacheEventHandler[];
  /**
   * Telemetry adapters that receive the event stream. Each is fault-isolated:
   * a throwing or rejecting adapter is logged, suspended after repeated
   * failures, and never affects a cache operation. Flushed and closed with
   * the cache.
   */
  telemetry?: readonly TelemetryAdapter[];
  eventDedupeMaxEntries?: number;
  eventDedupeTtlMs?: number;
  logging?: CacheLoggerOptions;
  /**
   * Where this cache writes log lines: a pino logger, any {@link CacheLogger},
   * or a list of them (each line goes to every one). When set, the
   * package-wide `logging` switch does not apply to this cache: the loggers'
   * own levels and `minLevel` decide. Debug lines are only built when some
   * logger has `debug`. A logger that throws or rejects never affects the cache.
   */
  logger?: CacheLogger | readonly CacheLogger[];
  /**
   * Check in-process memory against the shared layer (L2) after
   * invalidations may have been missed: identical entries are kept, the rest
   * removed. Sync only removes; it never writes memory, so it cannot bring
   * back an old value. Off by default: after a bus outage memory is emptied
   * and warms up again, or, with a replaying bus such as
   * `RedisStreamEventBus`, kept and brought up to date by the replayed events.
   */
  sync?: SyncOptions;
  /**
   * Size each key's TTL to how often its value changes, learned from what
   * this cache writes: a value that keeps coming back the same earns a longer
   * TTL, one that changes often a shorter one, within `[minMs, maxMs]`.
   * Applies to writes without their own TTL; `ttlJitter` still applies on
   * top. A per-level L1 TTL set on the cache caps the memory TTL. Default off.
   */
  adaptiveTtl?: AdaptiveTtlOptions;
  /**
   * Reload keys registered with `keepFresh` when a source says so, for
   * example `redisExpirySource` when the key expires in Redis. Default: no
   * sources; `cache.refresh(key)` still works.
   */
  refresh?: RefreshOptions;
  /**
   * Compress and decompress large shared-layer values on the libuv thread
   * pool instead of the event loop, so one big value does not stall every
   * other request. Values are packed on the calling thread either way, and
   * the stored bytes are identical. Default on, for payloads from 64 KiB;
   * `false` turns it off.
   */
  offThread?: false | OffThreadOptions;
  broadcastSet?: boolean;
  broadcastSetMaxBytes?: number;
  /**
   * With a shared L2 and no event bus, how long this cache trusts a tag token
   * it has read, in milliseconds: other instances see an `invalidateTags`
   * within this time. Tags in steady use are read again in the background
   * before it runs out, so reads do not wait for it. 0 reads the tokens
   * before every read of a tagged value. Default 1000, or the L1 TTL when
   * shorter. A trusted event bus announces each invalidation, so with one the
   * tokens are trusted until it does.
   */
  tagCheckMs?: number;
  /**
   * Enable the live observability dashboard. `true` uses defaults: a server on
   * 127.0.0.1:7077 at `/__lazylayers`, protected by a random token printed at
   * startup unless credentials are configured. Pass an options object to
   * change any of it. Disabled by default, with no hot-path cost when off.
   */
  observability?: boolean | ObservabilityOptions;
}

export class HybridCache<K extends CacheKey = string, V = unknown> implements CacheStore<K, V> {
  private readonly l1?: CacheStore<K, V>;
  /**
   * The L1 when it is the built-in store, which can be read synchronously and
   * hands out immutable stored bytes. Enables the allocation-free hit path.
   */
  private readonly syncL1?: MemoryStore<K, V>;
  /** True when `syncL1` keeps object references, so values are never encoded for L1. */
  private readonly referenceL1: boolean;
  /**
   * True when fail-safe snapshots come from the built-in L1 as entries expire or
   * are evicted, instead of being refreshed on every hit. The L1 already holds
   * the value while it is resident; a snapshot is only needed once it leaves.
   */
  private readonly l1RetainsFailSafe: boolean;
  private readonly l2?: CacheStore<K, V>;
  private readonly inflight = new Map<K, TrackedInflight<K, V>>();
  private readonly source: string;
  private readonly l2CircuitBreaker: CircuitBreaker;
  private readonly eventBusCircuitBreaker: CircuitBreaker;
  /** The token of each tag as last read from L2 or set here. See `invalidateTags`. */
  private readonly tagTokens: TagTokens;
  /** How long a tag token read from L2 is trusted without an event bus. See `tagCheckMs`. */
  private readonly tagCheckMs: number;
  /** True once this cache has seen a tag, so `has()` must check tags. */
  private tagsInUse = false;
  /** Callers waiting for another instance's load, woken when its lease is free. */
  private readonly leaseWaiters = new LeaseWaiters();
  /** Fail-safe snapshots: values kept after they leave the cache, for when the origin fails. */
  private readonly stale: FailSafeStore<K>;
  /** The fail-safe limits from the cache's own options, resolved once. */
  private ownFailSafeLimits?: SnapshotLimits;
  private readonly memoryBudget?: MemoryBudget;
  private readonly ownsL1: boolean;
  private readonly unregisterStaleBudget?: () => void;
  /** Keys recently confirmed missing at the origin. */
  private readonly negative: NegativeCache<K>;
  private readonly generations = new Map<string, number>();
  private readonly seenEvents = new Map<string, number>();
  /** Counters that tell work in flight its key was written or deleted meanwhile. */
  private readonly keyRevisions = new KeyRevisions();
  private readonly activeLeaders = new Set<AbortController>();
  private readonly maxActiveLeaders: number;
  private generationBytes = 0;
  private seenEventBytes = 0;
  private inflightBytes = 0;
  private activeFollowers = 0;
  private rejectedFollowers = 0;
  private followerBytes = 0;
  private readonly maxWaiters: number;
  private generationTrackingSaturated = false;
  private closed = false;
  private invalidationTrusted = true;
  private mutationEpoch = 0;
  private invalidationRevision = 0;
  private lastBusStatus?: EventBusStatus;
  private removeBusStatusListener?: () => void;
  private removeL2ReadyListener?: () => void;
  /** The sync in progress, so runs never overlap. */
  private syncRun: Promise<SyncReport> | undefined;
  /** Where the next periodic sync continues. */
  private syncCursor: Iterator<K> | undefined;
  private syncTimer: ReturnType<typeof setInterval> | undefined;
  /**
   * L2 keys whose delete or explicit write failed or was skipped, so L2 may
   * still hold the value it replaced. They are not read from L2 until a
   * delete of them succeeds, on the next read or the next repair round.
   */
  private readonly l2Repair = new RepairSet<K>({
    maxKeys: MAX_REPAIR_KEYS,
    maxPatterns: MAX_BLOCKED_PATTERNS,
    longestTtlMs: () => Math.max(this.resolveTtlMs(NO_OPTIONS, 'L2'), this.adaptiveTtl?.maxMs ?? 0),
  });
  private repairTimer: ReturnType<typeof setInterval> | undefined;
  private repairing = false;
  /** Invalidations the event bus did not take, sent again once it does. */
  private readonly unsent = new UnsentInvalidations();
  private unsentTimer: ReturnType<typeof setInterval> | undefined;
  private resending = false;
  /** A replaying bus reported events it could not deliver. */
  private replayGap = false;
  /** Trust was restored at least once, so memory holds only checked entries. */
  private trustedOnce = false;
  private readonly eventHandlers = new Set<CacheEventHandler>();
  private readonly telemetryShutdowns: (() => Promise<void>)[] = [];
  private readonly readyPromise: Promise<void>;
  private subscriptionError?: unknown;
  private closePromise?: Promise<void>;
  private observabilityHandler?: ObservabilityRequestHandler;
  private observabilityServer?: ObservabilityServerHandle;
  /** Counts lookups for `stats()`; set only while observability is on. */
  private statsCollector?: ObservabilityCollector;
  private readonly originGate: OriginLoadGate<K>;
  private readonly adaptiveTtl: AdaptiveTtl | undefined;
  private readonly offThread: OffThreadCompression | undefined;
  /**
   * Explicit sets and deletes still in progress, by revision bucket: the
   * latest, with earlier ones chained by `older`. Indexed by the bucket the
   * key is hashed to anyway, so a write pays no extra hashing. A later change
   * of the same key supersedes them; a change to another key in the same
   * bucket does not.
   */
  private readonly pendingByBucket: (PendingMutation | undefined)[] = new Array(
    KEY_REVISION_BUCKETS,
  ).fill(undefined);
  private pendingCount = 0;
  /** Keys `keepFresh` registered, by their string form. */
  private readonly keptFresh = new Map<string, KeptFresh<K, V>>();
  /** Peer `set` hints being primed from L2 now. */
  private backgroundPrimes = 0;
  private readonly maxKeptFresh: number;
  private readonly stopRefreshSources: (() => Promise<void>) | undefined;
  private readonly log: CacheLog;
  private readonly l2Gate: L2OperationGate;

  constructor(private readonly options: HybridCacheOptions<K, V> = {}) {
    validateCacheBudgets(options);
    assertBudget('eventDedupeMaxEntries', options.eventDedupeMaxEntries, true);
    assertBudget('eventDedupeTtlMs', options.eventDedupeTtlMs);
    assertBudget('broadcastSetMaxBytes', options.broadcastSetMaxBytes, true);
    if (
      options.eventNamespace !== undefined &&
      (typeof options.eventNamespace !== 'string' ||
        Buffer.byteLength(options.eventNamespace) > 64 * 1024 ||
        /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(
          options.eventNamespace,
        ))
    ) {
      throw new TypeError('eventNamespace must be a well-formed Unicode string of at most 64 KiB');
    }
    configureCacheLogger(options.logging);
    this.log = new CacheLog(options.logger);
    if (
      options.tagCheckMs !== undefined &&
      (!Number.isFinite(options.tagCheckMs) || options.tagCheckMs < 0)
    ) {
      throw new RangeError('tagCheckMs must be a finite number of milliseconds, 0 or more');
    }
    this.tagCheckMs =
      options.tagCheckMs ?? Math.min(DEFAULT_TAG_CHECK_MS, this.resolveTtlMs({}, 'L1'));
    this.tagTokens = new TagTokens({
      checkMs: () => this.tagTokenCheckMs(),
      read: (tags) => this.readTagTokens(tags),
    });
    this.ownsL1 = options.l1 === undefined;
    this.l1 = options.l1 === false ? undefined : (options.l1 ?? new MemoryStore<K, V>(options));
    this.syncL1 = unmodifiedMemoryStore(this.l1);
    this.referenceL1 = this.syncL1?.valueMode === 'reference';
    this.l1RetainsFailSafe = this.installL1RemovalListener();
    this.memoryBudget =
      options.memoryBudget ??
      (this.l1 as { memoryBudget?: MemoryBudget } | undefined)?.memoryBudget;
    this.stale = new FailSafeStore<K>(this.memoryBudget);
    this.negative = new NegativeCache<K>(this.memoryBudget, MAX_AUXILIARY_MAP_BYTES);
    this.unregisterStaleBudget =
      this.memoryBudget && options.failSafe?.enabled !== false
        ? this.memoryBudget.register({ evictOne: () => this.stale.evictOldest(), tier: 0 })
        : undefined;
    this.l2 = options.l2 === false ? undefined : options.l2;
    this.source = options.source ?? createSourceId();
    this.l2CircuitBreaker = new CircuitBreaker(options.resilience?.l2CircuitBreaker);
    this.l2Gate = new L2OperationGate(
      defaultL2OperationGateOptions(options.resilience?.l2OperationGate),
    );
    this.eventBusCircuitBreaker = new CircuitBreaker(options.resilience?.eventBusCircuitBreaker);
    this.originGate = new OriginLoadGate(options.originLoad, this.memoryBudget);
    this.adaptiveTtl =
      options.adaptiveTtl === undefined ? undefined : new AdaptiveTtl(options.adaptiveTtl);
    this.offThread =
      options.offThread === false ? undefined : new OffThreadCompression(options.offThread);
    if (this.l2 !== undefined) {
      // The repair timer is armed only while a failed L2 change waits (scheduleRepair): an idle
      // cache holds no timer, so a host that sleeps when idle (a Durable Object) can hibernate.
      // Redis is back: probe it now, and repair what failed while it was away.
      this.removeL2ReadyListener = onStoreReady(
        this.l2,
        () => {
          this.l2CircuitBreaker.probeNow();
          void this.repairL2();
        },
        (error) => this.log.error('L2 ready listener failed', { error }),
      );
    }
    this.maxActiveLeaders =
      (options.originLoad?.maxConcurrent ?? DEFAULT_ORIGIN_MAX_CONCURRENT) +
      (options.originLoad?.maxQueued ?? DEFAULT_ORIGIN_MAX_QUEUED);
    this.maxWaiters = options.inflight?.maxWaiters ?? DEFAULT_MAX_WAITERS;
    for (const handler of options.events ?? []) this.eventHandlers.add(handler);
    for (const adapter of options.telemetry ?? []) {
      const guarded = guardTelemetry(adapter, (message, error) =>
        this.log.error(message, { error }),
      );
      this.eventHandlers.add(guarded.handler);
      this.telemetryShutdowns.push(guarded.shutdown);
    }

    this.startPeriodicSync(options.sync);
    this.maxKeptFresh = options.refresh?.maxKeys ?? DEFAULT_MAX_KEPT_FRESH;
    if (!Number.isSafeInteger(this.maxKeptFresh) || this.maxKeptFresh < 1) {
      throw new RangeError('refresh.maxKeys must be a whole number of at least 1');
    }
    this.stopRefreshSources =
      options.refresh?.sources === undefined
        ? undefined
        : startRefreshSources(
            options.refresh.sources,
            (key, source) => this.onRefreshSignal(key, source.reportsRemovals === true),
            (message, fields) => this.log.warn(message, fields),
          );

    if (options.eventBus && options.subscribeToEvents !== false) {
      this.invalidationTrusted = false;
      const bus = options.eventBus;
      // A custom bus is called defensively: a synchronous throw, or a return
      // value of the wrong type, is handled like a failed subscription.
      try {
        const remove = bus.onStatus?.((status: EventBusStatus) => {
          if (this.closed) return;
          this.lastBusStatus = status;
          if (status === 'gap') {
            this.replayGap = true;
            this.markInvalidationUntrusted();
          }
          if (status === 'connecting' || status === 'disconnected' || status === 'error')
            this.markInvalidationUntrusted();
          // The bus is reachable again: send what it missed now.
          if (status === 'ready' || status === 'subscribed') {
            this.eventBusCircuitBreaker.probeNow();
            void this.resendUnsent();
          }
          if (status === 'subscribed')
            void this.restoreInvalidationTrust().catch((error) => {
              this.markInvalidationUntrusted();
              this.log.error('failed to reconcile L1 after event-bus recovery', { error });
            });
        });
        if (typeof remove === 'function') this.removeBusStatusListener = remove;
      } catch (error) {
        this.log.error('event-bus onStatus failed; bus status is not observed', { error });
      }
      let subscribed: Promise<void>;
      try {
        subscribed = Promise.resolve(
          bus.subscribe(async (rawEvent) => {
            if (this.closed) return;
            // Custom adapters receive the same metadata checks as built-in buses.
            // Other scopes cannot affect trust or consume this cache's dedupe budget.
            if (
              this.options.eventNamespace !== undefined &&
              typeof rawEvent === 'object' &&
              rawEvent !== null &&
              !(rawEvent instanceof Uint8Array) &&
              rawEvent.namespace !== this.options.eventNamespace
            )
              return;
            const event = decodeInvalidationEvent(rawEvent);
            if (!event) {
              this.markInvalidationUntrusted();
              return;
            }
            if (
              this.options.eventNamespace !== undefined &&
              event.namespace !== this.options.eventNamespace
            )
              return;
            const eventId = event.id ?? this.getLegacyEventId(event);

            if (this.hasSeenEvent(eventId)) {
              this.emit({ type: 'invalidation:duplicate', eventId });
              return;
            }

            this.markEventSeen(eventId);

            if (event.source === this.source) {
              return;
            }

            this.emit({ type: 'invalidation:received', eventId, eventType: event.type });
            this.log.debug('event-bus invalidation received', { event });

            try {
              if (event.type === 'del') {
                await this.applyRemoteDelete(event, eventId);
                this.wakeLeaseWaiters(event.keys, event.leases);
                return;
              }

              if (event.type === 'set') {
                if (this.l2 === undefined) await this.applyRemoteSet(event, eventId);
                else this.primeInBackground(event, eventId);
                this.wakeLeaseWaiters(event.keys);
                return;
              }

              await this.deleteByPatternLocal(event.pattern, false);
            } catch (error) {
              // Forget the event so a redelivery can actually be retried. Left
              // marked as seen, the redelivery a durable transport pays for would
              // be dropped as a duplicate and the invalidation lost for good.
              this.removeSeenEvent(eventId);
              throw error;
            }
          }),
        );
      } catch (error) {
        subscribed = Promise.reject(error);
      }
      this.readyPromise = subscribed.catch((error) => {
        this.subscriptionError = error;
        this.log.error('event-bus subscription failed', { error });
        throw error;
      });
      this.readyPromise = this.readyPromise.then(() => this.restoreInvalidationTrust());
      // ready() still rejects for callers who await it. Nobody awaiting it must
      // not become an unhandled rejection, which Node turns into a crash.
      this.readyPromise.catch(() => {});
    } else {
      this.readyPromise = Promise.resolve();
    }

    this.setupObservability();
  }

  /**
   * Wire up the observability dashboard when enabled. The collector subscribes to
   * the same event stream `on()` uses, so the only hot-path cost is one extra
   * O(1) handler in the already-running emit loop. When disabled, this is a no-op.
   */
  private setupObservability(): void {
    const resolved = resolveObservabilityOptions(this.options.observability);

    if (!resolved.enabled) {
      return;
    }

    const collector = new ObservabilityCollector(resolved.maxEvents, undefined, {
      sharedLayer: this.l2 !== undefined,
      maxBufferBytes: resolved.maxBufferBytes,
    });
    this.eventHandlers.add(collector.handle);
    this.statsCollector = collector;

    const inspector = new ObservabilityInspector({
      l1: this.l1 as CacheStore<CacheKey, unknown> | undefined,
      l2: this.l2 as CacheStore<CacheKey, unknown> | undefined,
      options: this.options,
      source: this.source,
      route: resolved.route,
      maxValueBytes: resolved.maxValueBytes,
      l2CircuitBreaker: this.l2CircuitBreaker,
      eventBusCircuitBreaker: this.eventBusCircuitBreaker,
      eventBus: this.options.eventBus,
      runtime: () => this.runtimeGauges(),
      prometheus: resolved.prometheus.enabled
        ? {
            enabled: true,
            prefix: resolved.prometheus.prefix,
            endpoint: `${resolved.route}/metrics`,
          }
        : undefined,
      telemetryChannel: TELEMETRY_CHANNEL_NAME,
    });

    this.observabilityHandler = createObservabilityHandler({
      collector,
      inspector,
      options: resolved,
    });

    if (resolved.server) {
      try {
        this.observabilityServer = startObservabilityServer(this.observabilityHandler, {
          host: resolved.server.host,
          port: resolved.server.port,
          route: resolved.route,
        });
        this.log.debug('observability dashboard listening', { url: this.observabilityServer.url });
      } catch (error) {
        this.log.error('observability server failed to start', { error });
      }
    }

    // Counting only (no server, no event buffer) is for cache.stats(): no
    // dashboard notice, and a credential printed to the logs would serve nobody.
    const countingOnly = resolved.server === null && resolved.maxEvents === 0;
    if (!resolved.quiet && !countingOnly) {
      const where = this.observabilityServer
        ? ` at ${this.observabilityServer.url}`
        : ' (mounted handler)';
      // Intentionally console.warn (not the gated logger): this must surface even
      // in production, which is exactly where you do NOT want it left enabled.
      console.warn(
        `[lazy-layers-cache] Observability dashboard enabled${where}. ` +
          'It exposes cache contents + live activity and is intended for development/staging. ' +
          'Avoid leaving it on in production. ' +
          'Set observability.quiet=true (or LAZY_OBS_QUIET=1) to silence this notice.',
      );
    }
    if (resolved.auth.generatedToken && !countingOnly) {
      // Printed even when quiet: without it nobody can open the dashboard.
      const url = this.observabilityServer?.url ?? resolved.route;
      console.warn(
        `[lazy-layers-cache] No dashboard credentials configured; generated a one-time token. ` +
          `Open ${url}?token=${resolved.auth.token} ` +
          '(set observability.auth.token or LAZY_OBS_TOKEN to choose your own).',
      );
    }
  }

  /**
   * The framework-agnostic dashboard request handler, for mounting into an
   * existing HTTP server (Express/Fastify/raw http). Returns `undefined` when
   * observability is disabled. Returns `true` from the handler if it answered the
   * request, `false` to pass through.
   */
  getObservabilityHandler(): ObservabilityRequestHandler | undefined {
    return this.observabilityHandler;
  }

  /** The standalone dashboard server handle, if one was auto-started. */
  getObservabilityServer(): ObservabilityServerHandle | undefined {
    return this.observabilityServer;
  }

  /** Bounded origin-load health counters, suitable for a metrics adapter. */
  getOriginLoadStats(): ReturnType<OriginLoadGate<K>['stats']> {
    return this.originGate.stats();
  }

  /** Built-in L1 byte/admission counters, when the selected store exposes them. */
  getMemoryStats(): MemoryStoreStats | undefined {
    return this.l1 instanceof MemoryStore ? this.l1.stats() : undefined;
  }

  getL2OperationStats(): ReturnType<L2OperationGate['stats']> {
    return this.l2Gate.stats();
  }

  getCoordinationStats(): {
    activeLeaders: number;
    maxActiveLeaders: number;
    generationEntries: number;
    generationBytes: number;
    generationTrackingSaturated: boolean;
    negativeBytes: number;
    eventDedupeBytes: number;
    keyRevisionBytes: number;
    inflightBytes: number;
    inflightEntries: number;
    activeFollowers: number;
    maxWaiters: number;
    rejectedFollowers: number;
    followerBytes: number;
  } {
    return {
      activeLeaders: this.activeLeaders.size,
      maxActiveLeaders: this.maxActiveLeaders,
      generationEntries: this.generations.size,
      generationBytes: this.generationBytes,
      generationTrackingSaturated: this.generationTrackingSaturated,
      negativeBytes: this.negative.bytes,
      eventDedupeBytes: this.seenEventBytes,
      // Revisions live in a fixed table; no bytes are held per key.
      keyRevisionBytes: 0,
      inflightBytes: this.inflightBytes,
      inflightEntries: this.inflight.size,
      activeFollowers: this.activeFollowers,
      maxWaiters: this.maxWaiters,
      rejectedFollowers: this.rejectedFollowers,
      followerBytes: this.followerBytes,
    };
  }

  /** Stop the standalone observability server (if any). Safe to call when off. */
  async closeObservability(): Promise<void> {
    if (this.observabilityServer) {
      await this.observabilityServer.close();
      this.observabilityServer = undefined;
    }
  }

  /**
   * Wait until the event-bus subscription is active. Constructors cannot be
   * asynchronous, so managed startup calls this before accepting traffic.
   */
  async ready(): Promise<void> {
    this.ensureOpen();
    await this.readyPromise;

    if (this.subscriptionError !== undefined) {
      throw this.subscriptionError;
    }
  }

  /** Release resources owned by the cache. Safe to call more than once. */
  async close(): Promise<void> {
    this.closePromise ??= this.closeResources();
    await this.closePromise;
  }

  /** `await using cache = createCache(...)` closes the cache when the scope ends. */
  /** Eviction policy of the in-process layer, or undefined without one. */
  protected get memoryPolicyName(): string | undefined {
    return this.syncL1?.policyName;
  }

  /** Write one line through this cache's logger or loggers. Never throws. */
  protected logLine(
    level: 'debug' | 'info' | 'warn' | 'error',
    message: string,
    fields?: Record<string, unknown>,
  ): void {
    this.log[level](message, fields);
  }

  /** Route the in-process layer's eviction-policy failure report. */
  protected onMemoryPolicyFailure(listener: (message: string, error: unknown) => void): void {
    if (this.syncL1 !== undefined) this.syncL1[policyFailureListener] = listener;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.close();
  }

  private async closeResources(): Promise<void> {
    this.closed = true;
    this.mutationEpoch += 1;
    this.invalidationRevision += 1;
    this.tagTokens.close();
    // Reject queued origin work with its established gate error before aborting
    // the active leaders' cooperative cancellation signals.
    this.originGate.close();
    clearInterval(this.syncTimer);
    this.syncTimer = undefined;
    clearInterval(this.repairTimer);
    this.repairTimer = undefined;
    clearInterval(this.unsentTimer);
    this.unsentTimer = undefined;
    this.unsent.clear();
    this.removeL2ReadyListener?.();
    this.removeL2ReadyListener = undefined;
    this.keptFresh.clear();
    for (const controller of this.activeLeaders) controller.abort(new CacheClosedError());
    this.activeLeaders.clear();
    this.clearInflight();
    this.clearNegative();
    this.memoryBudget?.release(this.generationBytes, 'coordination-metadata');
    this.generations.clear();
    this.generationBytes = 0;
    this.memoryBudget?.release(this.seenEventBytes, 'coordination-metadata');
    this.seenEvents.clear();
    this.seenEventBytes = 0;
    try {
      this.removeBusStatusListener?.();
    } catch (error) {
      this.log.warn('event-bus status listener removal failed', { error });
    }
    this.removeBusStatusListener = undefined;
    this.l2Gate.close();
    this.clearStale();
    this.unregisterStaleBudget?.();
    if (this.l1RetainsFailSafe && this.syncL1 !== undefined)
      this.syncL1[removalListener] = undefined;
    if (this.ownsL1 && this.l1 instanceof MemoryStore) this.l1.close();
    const results = await Promise.allSettled([
      this.closeObservability(),
      this.stopRefreshSources?.(),
      Promise.resolve().then(() => this.options.eventBus?.disconnect?.()),
      // Bounded and never rejecting: telemetry cannot hold up or fail a close.
      ...this.telemetryShutdowns.map((shutdown) => shutdown()),
      this.log.flush(),
    ]);
    const failures = results.filter((result) => result.status === 'rejected');

    if (failures.length === 1) {
      throw failures[0].reason;
    }

    if (failures.length > 1) {
      throw new AggregateError(
        failures.map((failure) => failure.reason),
        'Cache cleanup failed',
      );
    }
  }

  async set(key: K, value: V, options: CacheOptions = NO_OPTIONS): Promise<void> {
    await this.setWithoutNotice(key, value, options);
    // Peers drop their in-process copy; they read the new value from L2.
    // Checked here so a cache without a bus does not pay for an extra await.
    if (this.options.eventBus !== undefined) await this.publishKeyInvalidation(key);
  }

  /** {@link set} without telling peers; the caller publishes the invalidation. */
  private async setWithoutNotice(key: K, value: V, options: CacheOptions): Promise<void> {
    this.ensureOpen();
    if (options !== NO_OPTIONS) validateCacheBudgets(options);
    const tags = requestedTags(options);
    const guard = this.beginMutation(key);
    try {
      let stamp: TagStamp | undefined;
      if (tags !== undefined) {
        stamp = await this.captureTagStamp(tags);
        if (stamp === undefined) {
          // The tags' tokens could not be read, so the value cannot be stored
          // with them. Remove the old value rather than leave it in place.
          await this.deleteLocal(key);
          return;
        }
      }
      await this.writeValue(key, value, this.withTtlJitter(options), guard, stamp);
    } finally {
      this.endMutation(guard);
    }
  }

  /**
   * @param stamp The tags of the value and their tokens when it was loaded.
   *   A tagged value is stored only in the built-in L1 and an encoded L2,
   *   which can keep its tags, and is never kept as a fail-safe snapshot.
   */
  private writeValue(
    key: K,
    value: V,
    options: CacheOptions,
    guard: MutationGuard<K>,
    stamp?: TagStamp,
  ): boolean | Promise<boolean> {
    if (!this.isCurrent(guard)) return false;
    if (this.offThread === undefined || !this.isEncodedStore(this.l2)) {
      return this.commitWrite(key, value, options, guard, stamp, NOT_PREPARED);
    }
    const encoded = this.encodeForL2(value, options);
    if (!isThenable(encoded)) {
      return this.commitWrite(key, value, options, guard, stamp, encoded);
    }
    return encoded.then((l2) =>
      // A change made while the value was compressed fences it, as it would any write.
      this.isCurrent(guard) ? this.commitWrite(key, value, options, guard, stamp, l2) : false,
    );
  }

  /**
   * `value` encoded for the shared layer, its compression run off the main
   * thread when it is large. Undefined when the value cannot be encoded;
   * never throws or rejects.
   */
  private encodeForL2(
    value: V,
    options: CacheOptions,
  ): Buffer | undefined | Promise<Buffer | undefined> {
    const codec = this.layerCodecOptions(options, 'L2');
    try {
      if (this.offThread === undefined) return encodeWithStats(value, codec).buffer;
      const encoded = encodeWithStatsOffThread(value, codec, this.offThread);
      return isThenable(encoded) ? encoded.then((result) => result.buffer) : encoded.buffer;
    } catch {
      /* value remains available to the caller */
      return undefined;
    }
  }

  /**
   * Write `value` to every layer. `preparedL2` is the value already encoded
   * for the shared layer (undefined: it could not be), or `NOT_PREPARED`.
   */
  private commitWrite(
    key: K,
    value: V,
    options: CacheOptions,
    guard: MutationGuard<K>,
    stamp: TagStamp | undefined,
    preparedL2: Buffer | undefined | typeof NOT_PREPARED,
  ): boolean | Promise<boolean> {
    const storageKey = guard.storageKey;

    const l1EncodedStore = this.isEncodedStore(this.l1) && !this.referenceL1;
    const l2EncodedStore = this.isEncodedStore(this.l2);
    const samePolicy =
      l1EncodedStore && l2EncodedStore && this.sameLayerCodecPolicy(options, 'L1', 'L2');
    let sharedEncoded: Buffer | undefined;
    let encodedL1: Buffer | undefined;
    let encodedL2: Buffer | undefined;
    if (samePolicy) {
      // The two layers share a codec policy, so the shared-layer bytes serve both.
      sharedEncoded =
        preparedL2 !== NOT_PREPARED ? preparedL2 : this.tryEncodeForLayer(value, options, 'L1');
      encodedL1 = sharedEncoded;
      encodedL2 = sharedEncoded;
    } else {
      if (l1EncodedStore) encodedL1 = this.tryEncodeForLayer(value, options, 'L1');
      if (l2EncodedStore) {
        encodedL2 =
          preparedL2 !== NOT_PREPARED ? preparedL2 : this.tryEncodeForLayer(value, options, 'L2');
      }
    }

    if (this.adaptiveTtl !== undefined && !hasExplicitTtl(options)) {
      options = this.withTtlJitter(
        this.withAdaptiveTtl(key, value, options, sharedEncoded ?? encodedL2 ?? encodedL1),
      );
    }
    if (stamp !== undefined && encodedL2 !== undefined)
      encodedL2 = wrapTaggedRecord(stamp, encodedL2);
    const l1Write = this.writeL1Tagged(storageKey, value, options, encodedL1, stamp);
    if (l1Write === undefined && !this.l2) {
      // The built-in L1 committed in place and there is no L2: nothing to wait for.
      this.recordRefreshTime(storageKey, options);
      if (!this.isCurrent(guard)) {
        const discarded = this.discardObsoleteL1(storageKey);
        return discarded === undefined ? false : discarded.then(() => false);
      }
      return this.finishWrite(key, value, options, guard, stamp, encodedL1 ?? encodedL2);
    }
    return this.writeShared(
      l1Write,
      key,
      value,
      options,
      guard,
      stamp,
      encodedL1,
      encodedL2,
      l2EncodedStore,
    );
  }

  /** The rest of {@link writeValue} once it must wait: for L1, or to write L2. */
  private async writeShared(
    l1Write: Promise<void> | undefined,
    key: K,
    value: V,
    options: CacheOptions,
    guard: MutationGuard<K>,
    stamp: TagStamp | undefined,
    encodedL1: Buffer | undefined,
    encodedL2: Buffer | undefined,
    l2EncodedStore: boolean,
  ): Promise<boolean> {
    const storageKey = guard.storageKey;
    if (l1Write !== undefined) await l1Write;
    this.recordRefreshTime(storageKey, options);
    if (!this.isCurrent(guard)) {
      await this.discardObsoleteL1(storageKey);
      return false;
    }
    if (this.l2) {
      const written = landed(
        await this.changeL2(
          'set',
          storageKey,
          () => {
            if (!this.isCurrent(guard)) return Promise.resolve();
            // This write replaces whatever a failed change left; a repair must not delete it.
            this.l2Repair.delete(storageKey);
            if (guard.pending !== undefined) this.markOverwritten(guard);
            if (encodedL2 && l2EncodedStore && this.isEncodedStore(this.l2))
              return this.l2.setEncoded(storageKey, encodedL2, this.withL2Ttl(options));
            // A store of decoded values cannot keep tags: remove the old value instead.
            if (stamp !== undefined) return this.l2?.delete(storageKey) ?? Promise.resolve();
            return this.l2?.set(storageKey, value, this.withL2Ttl(options)) ?? Promise.resolve();
          },
          encodedL2?.byteLength ?? 0,
        ),
      );
      // An explicit write that did not land may leave the value it replaced in L2.
      if (!written && guard.pending !== undefined) {
        this.l2Repair.mark(storageKey);
        this.scheduleRepair();
      }
    }
    if (!this.isCurrent(guard)) {
      await this.discardObsoleteL1(storageKey);
      return false;
    }
    return this.finishWrite(key, value, options, guard, stamp, encodedL1 ?? encodedL2);
  }

  /** Bookkeeping once a write has landed in every layer. */
  private finishWrite(
    key: K,
    value: V,
    options: CacheOptions,
    guard: MutationGuard<K>,
    stamp: TagStamp | undefined,
    reusable: Buffer | undefined,
  ): true {
    if (stamp === undefined) {
      this.snapshotForFailSafe(key, guard.storageKey, value, options, reusable);
    } else {
      this.removeStale(key);
    }
    this.removeNegative(key);
    if (this.hasEventListeners()) this.emit({ type: 'set', key, levels: this.getActiveLevels() });
    if (this.log.debugEnabled) this.log.debug('cache set', { key, levels: this.getActiveLevels() });
    return true;
  }

  async get(key: K): Promise<V | undefined> {
    this.ensureOpen();
    return this.readKey(key);
  }

  /**
   * The body of `get`. With `lease`, an L2 miss also takes the key's lease.
   * `l1Checked`: the caller has just found no usable entry in the built-in L1.
   * `tags`: tags the read asks for; a value stored without all of them is a miss.
   */
  private async readKey(
    key: K,
    lease?: ReadLease<K>,
    l1Checked = false,
    tags?: unknown,
  ): Promise<V | undefined> {
    if (!this.versionedCacheSafe()) return undefined;

    // Fast path: a synchronous L1 hit. Nothing can interleave with a read that
    // never yields, so it needs no mutation guard, no copy and no await.
    const local = this.syncL1;
    if (!l1Checked && local !== undefined && this.invalidationTrusted && !this.hasNegative(key)) {
      const storageKey = this.toStorageKey(key);
      const value = local.getSync(storageKey);
      if (value !== undefined) {
        const state = this.l1TagState(local, storageKey, tags);
        if (state === true) {
          this.recordL1Hit(key, value, local.lastReadStored);
          return value;
        }
        if (state === undefined) {
          const verified = await this.verifyL1Tags(key, local, storageKey);
          if (verified !== undefined) return verified;
        }
      }
      l1Checked = true;
    }

    return this.readValue(key, this.observeKey(key), l1Checked, lease, tags);
  }

  /**
   * The L1 entry just read, once the tokens of its tags have been read from
   * L2 and are still the ones it was stored under. Undefined when one is
   * outdated, or when the entry changed while they were read.
   */
  private async verifyL1Tags(
    key: K,
    local: MemoryStore<K, V>,
    storageKey: K,
  ): Promise<V | undefined> {
    const stamp = local.lastReadTags as TagStamp;
    if (!(await this.tagStampCurrent(stamp)) || !this.invalidationTrusted) return undefined;
    const value = local.getSync(storageKey);
    if (value === undefined || local.lastReadTags !== stamp) return undefined;
    this.recordL1Hit(key, value, local.lastReadStored);
    return value;
  }

  /**
   * Read the local L1 synchronously, without a promise and without touching L2
   * or the network. Returns undefined on a miss, while invalidation is not
   * trusted, for a remembered miss (negative cache), and when L1 is not the
   * built-in store (only it can be read synchronously).
   *
   * Use it on paths that cannot await, or to skip a microtask for values that
   * are almost always local. A hit counts and reports exactly like `get()`.
   */
  peekLocal(key: K): V | undefined {
    this.ensureOpen();
    const local = this.syncL1;
    if (local === undefined || !this.invalidationTrusted || !this.versionedCacheSafe())
      return undefined;
    if (this.hasNegative(key)) return undefined;
    const storageKey = this.toStorageKey(key);
    const value = local.getSync(storageKey);
    if (value === undefined || this.l1TagState(local, storageKey) !== true) return undefined;
    this.recordL1Hit(key, value, local.lastReadStored);
    return value;
  }

  /** Point-in-time internal state, for gauges. Cheap; never called on a request path. */
  runtimeGauges(): RuntimeGauges {
    return {
      inflightKeys: this.inflight.size,
      inflightFollowers: this.activeFollowers,
      rejectedFollowers: this.rejectedFollowers,
      staleEntries: this.stale.size,
      staleBytes: this.stale.bytes,
      negativeEntries: this.negative.size,
      invalidationTrusted: this.invalidationTrusted,
    };
  }

  /** Bookkeeping for an L1 hit: refresh the fail-safe snapshot, then report the hit. */
  private recordL1Hit(key: K, value: V, stored: Buffer | string | undefined): void {
    // A tagged value is never kept as a fail-safe snapshot: one served after
    // its tag was invalidated would be exactly what invalidating it prevents.
    if (!this.l1RetainsFailSafe && this.syncL1?.lastReadTags === undefined) {
      if (this.referenceL1)
        this.rememberStaleReference(key, value, this.syncL1?.lastReadBytes ?? 0);
      else this.rememberStale(key, value, this.options, stored, true);
    }
    if (this.hasEventListeners()) this.emit({ type: 'hit', key, level: 'L1' });
    if (this.log.debugEnabled) this.log.debug('cache hit', { key, level: 'L1' });
  }

  /** True when an emitted event would reach anyone, so hot paths can skip building it. */
  private hasEventListeners(): boolean {
    return this.eventHandlers.size !== 0 || hasTelemetrySubscribers();
  }

  /**
   * @param l1Checked The caller already found no usable L1 entry synchronously,
   *   so L1 is not read again; the miss is still reported.
   */
  private async readValue(
    key: K,
    guard: MutationGuard<K>,
    l1Checked = false,
    lease?: ReadLease<K>,
    tags?: unknown,
  ): Promise<V | undefined> {
    if (this.invalidationTrusted && this.hasNegative(key)) {
      this.emit({ type: 'miss', key, level: 'negative' });
      return undefined;
    }

    const storageKey = guard.storageKey;

    if (l1Checked) {
      if (this.hasEventListeners()) this.emit({ type: 'miss', key, level: 'L1' });
      if (this.log.debugEnabled) this.log.debug('cache miss', { key, level: 'L1' });
    } else if (this.invalidationTrusted && this.l1) {
      let l1Encoded: { buffer: Buffer; ttlRemainingMs: number; originalBytes?: number } | undefined;
      let corruptL1 = false;
      let l1Value: V | undefined;
      if (this.isEncodedStore(this.l1)) {
        l1Encoded = await this.l1.getEncoded(storageKey);
        if (l1Encoded) {
          const record = decodeCacheRecord(l1Encoded.buffer, this.options.decodeLimits);
          corruptL1 = !record.hit;
          if (record.hit) l1Value = record.value as V;
        }
      } else {
        l1Value = await this.l1.get(storageKey);
      }

      if (corruptL1 && this.isCurrent(guard) && this.invalidationTrusted) {
        await this.l1.delete(storageKey);
      }

      // An L1 other than the built-in one never holds tagged values.
      if (l1Value !== undefined && stampCovers(undefined, tags)) {
        if (!this.isCurrent(guard) || !this.invalidationTrusted) return l1Value;
        this.rememberStale(key, l1Value, this.options, l1Encoded?.buffer);
        if (this.hasEventListeners()) this.emit({ type: 'hit', key, level: 'L1' });
        if (this.log.debugEnabled) this.log.debug('cache hit', { key, level: 'L1' });
        return l1Value;
      }

      if (this.hasEventListeners()) this.emit({ type: 'miss', key, level: 'L1' });
      if (this.log.debugEnabled) this.log.debug('cache miss', { key, level: 'L1' });
    }

    let encodedL2: { buffer: Buffer; ttlRemainingMs: number } | undefined;
    let stamp: TagStamp | undefined;
    // Without an L2 there is nothing to read; do not pay for the async call.
    if (!this.l2) return undefined;
    const l2ReadStarted = performance.now();
    let l2Value = await this.runL2(
      'get',
      storageKey,
      async () => {
        if (this.isEncodedStore(this.l2)) {
          encodedL2 =
            lease === undefined
              ? await this.l2.getEncoded(storageKey)
              : await this.readOrLease(storageKey, lease);
          if (encodedL2 !== undefined && isTaggedRecord(encodedL2.buffer)) {
            const tagged = unwrapTaggedRecord(encodedL2.buffer);
            if (tagged === undefined) {
              encodedL2 = undefined;
              return undefined;
            }
            stamp = tagged.stamp;
            encodedL2 = { buffer: tagged.record, ttlRemainingMs: encodedL2.ttlRemainingMs };
          }
          return encodedL2 ? this.decodeL2(encodedL2.buffer) : undefined;
        }
        return this.l2?.get(storageKey) ?? Promise.resolve(undefined);
      },
      undefined,
    );
    // A value read for tags it was not stored with is loaded again, with them.
    if (l2Value !== undefined && !stampCovers(stamp, tags)) l2Value = undefined;
    // A tagged value is served only while every one of its tags is current.
    if (l2Value !== undefined && stamp !== undefined && !(await this.tagStampCurrent(stamp))) {
      l2Value = undefined;
    }

    if (l2Value !== undefined) {
      if (!this.invalidationTrusted || !this.isCurrent(guard)) return l2Value;
      if (encodedL2 && encodedL2.ttlRemainingMs >= 0) {
        encodedL2.ttlRemainingMs = Math.max(
          0,
          encodedL2.ttlRemainingMs - (performance.now() - l2ReadStarted),
        );
      }
      const promoted = await this.promoteToL1(
        key,
        storageKey,
        l2Value,
        this.options,
        encodedL2,
        false,
        stamp,
      );
      if (!this.invalidationTrusted || !this.isCurrent(guard)) {
        await this.discardObsoleteL1(storageKey);
        return l2Value;
      }
      if (stamp === undefined) {
        this.snapshotForFailSafe(key, storageKey, l2Value, this.options, encodedL2?.buffer);
      } else {
        this.removeStale(key);
      }
      this.emit({ type: 'hit', key, level: 'L2' });
      if (this.log.debugEnabled)
        this.log.debug('cache hit', { key, level: 'L2', promotedTo: promoted ? 'L1' : undefined });
      return l2Value;
    }

    if (this.l2) {
      this.emit({ type: 'miss', key, level: 'L2' });
      if (this.log.debugEnabled) this.log.debug('cache miss', { key, level: 'L2' });
    }

    return undefined;
  }

  getOrSet(
    key: K,
    loader: CacheLoader<V>,
    options: CacheOptions = NO_OPTIONS,
  ): Promise<V | undefined> {
    // Not an async function: a miss hands back the leader's own promise
    // instead of wrapping it in another. A synchronous error still rejects.
    try {
      return this.readThrough(key, loader, options);
    } catch (error) {
      return Promise.reject(error);
    }
  }

  private readThrough(
    key: K,
    loader: CacheLoader<V>,
    options: CacheOptions,
  ): Promise<V | undefined> {
    this.ensureOpen();
    if (options !== NO_OPTIONS) validateCacheBudgets(options);
    const coalesce = !this.inflightDisabled(options);

    // A synchronous L1 hit needs no coordination. It is served even while the
    // key is being refreshed early: callers keep the current value until the
    // new one lands.
    const local = this.syncL1;
    let l1Checked = false;
    if (
      local !== undefined &&
      this.invalidationTrusted &&
      this.versionedCacheSafe() &&
      !this.hasNegative(key)
    ) {
      const storageKey = this.toStorageKey(key);
      const value = local.getSync(storageKey);
      const state = value === undefined ? false : this.l1TagState(local, storageKey, options.tags);
      if (state === true) {
        const refreshAt = local.lastReadRefreshAt;
        this.recordL1Hit(key, value as V, local.lastReadStored);
        if (refreshAt !== 0 && coalesce && refreshAt <= coarseNow()) {
          this.refreshEarly(key, loader, options);
        }
        return Promise.resolve(value as V);
      }
      // The read-through does not look again, which would count the miss
      // twice, unless the entry's tags' tokens must be read before it is served.
      l1Checked = state === false;
    }

    // A read or load already in progress for this key: share it.
    if (coalesce && this.inflight.size !== 0) {
      const existing = this.inflight.get(key);
      if (existing !== undefined) {
        if (this.isInflightExpired(existing)) {
          this.removeInflight(key);
        } else {
          const stale = this.serveStaleWhileRevalidating(key, loader, options);
          if (stale !== undefined) return Promise.resolve(stale);
          this.reportInflightReuse(key);
          return this.joinInflight(key, existing, options);
        }
      }
    }

    if (!coalesce) {
      if (this.log.debugEnabled) this.log.debug('cache lazy load', { key, inflight: false });
      return this.readThenLoad(key, loader, options, undefined, l1Checked);
    }

    const bytes = this.reserveInflight(key);
    if (bytes === undefined) {
      this.emit({ type: 'inflight:bypass', key, reason: 'maxEntries' });
      if (this.log.debugEnabled) {
        this.log.debug('cache inflight bypassed', { key, reason: 'maxEntries' });
      }
      return this.readThenLoad(key, loader, options, undefined, l1Checked);
    }

    // Become this key's leader before the first await. Callers arriving from
    // now on share the shared-tier read as well as the load, so a stampede
    // costs one L2 read and one origin call. The entry is registered before any
    // custom store or loader runs, because those can synchronously re-enter
    // close() and release every tracked reservation.
    if (this.log.debugEnabled) this.log.debug('cache inflight start', { key });
    const startedAt = Date.now();
    const entry: TrackedInflight<K, V> = {
      key,
      promise: undefined as unknown as Promise<V | undefined>,
      bytes,
      followers: 0,
      startedAt,
      expiresAt: this.getInflightExpiresAt(options),
    };
    const promise = this.readThenLoad(key, loader, options, entry, l1Checked, true);
    entry.promise = promise;
    this.inflight.set(key, entry);

    return promise;
  }

  /**
   * The body of a read-through: read the cache layers, then load on a miss.
   * Runs once per key at a time when `entry` is this key's in-flight leader.
   */
  private async readThenLoad(
    key: K,
    loader: CacheLoader<V>,
    options: CacheOptions,
    entry: TrackedInflight<K, V> | undefined,
    l1Checked = false,
    leading = false,
  ): Promise<V | undefined> {
    // As the key's in-flight leader, start on the next microtask, after the
    // caller has registered `entry`: a store or loader that calls back into
    // the cache then finds the key already in flight.
    if (leading) await undefined;
    const lease = this.leaseForRead(options);
    let handedOver = false;
    try {
      // With no L2, a key just missed in the built-in L1 has nowhere else to be.
      const cached =
        l1Checked && this.l2 === undefined
          ? this.reportLocalMiss(key)
          : await this.readKey(key, lease, l1Checked, options.tags);
      if (cached !== undefined) return cached;
      if (this.closed) throw new OriginLoadClosedError();

      if (this.invalidationTrusted && this.hasNegative(key)) {
        return undefined;
      }

      const stale = this.serveStaleWhileRevalidating(key, loader, options, entry);
      if (stale !== undefined) return stale;

      handedOver = true;
      return await this.loadWithDistributedLock(key, loader, options, lease);
    } finally {
      if (lease !== undefined) {
        lease.decided = true;
        if (!handedOver) this.dropLease(lease);
      }
      if (leading && entry !== undefined) {
        // An expired or invalidated entry may have been replaced while we waited.
        this.removeInflight(key, entry);
        this.releaseFollowers(entry);
        if (this.log.debugEnabled) this.log.debug('cache inflight complete', { key });
      }
    }
  }

  /**
   * `readKey` for a key the caller has just missed in the built-in L1, when
   * there is no L2: report the miss. Nothing is read, so no guard is needed.
   */
  private reportLocalMiss(key: K): undefined {
    if (!this.versionedCacheSafe()) return undefined;
    if (this.invalidationTrusted && this.hasNegative(key)) {
      this.emit({ type: 'miss', key, level: 'negative' });
      return undefined;
    }
    if (this.hasEventListeners()) this.emit({ type: 'miss', key, level: 'L1' });
    if (this.log.debugEnabled) this.log.debug('cache miss', { key, level: 'L1' });
    return undefined;
  }

  /**
   * A lease request for the read-through's L2 read, when the lock is on and
   * the store can read and acquire in one operation.
   */
  private leaseForRead(options: CacheOptions): ReadLease<K> | undefined {
    const l2 = this.l2 as (CacheStore<K, V> & Partial<LeaseReadStore<K>>) | undefined;
    if (
      l2?.readOrAcquireSupported !== true ||
      typeof l2.getEncodedOrAcquireLock !== 'function' ||
      !this.distributedLockEnabled(options) ||
      !supportsDistributedLock(l2)
    ) {
      return undefined;
    }
    const ttlMs = this.lockTtlMs(options);
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) return undefined;
    return { token: createEventId(), ttlMs, acquiredAt: 0 };
  }

  /** Read a key from L2, taking its lease when it holds no value. */
  private async readOrLease(
    storageKey: K,
    lease: ReadLease<K>,
  ): Promise<{ buffer: Buffer; ttlRemainingMs: number } | undefined> {
    const l2 = this.l2 as unknown as LeaseReadStore<K>;
    lease.acquiredAt = Date.now();
    lease.storageKey = storageKey;
    lease.state = 'pending';
    const result = await l2.getEncodedOrAcquireLock(storageKey, lease.token, lease.ttlMs);
    lease.state = undefined;
    if (result.kind === 'hit')
      return { buffer: result.buffer, ttlRemainingMs: result.ttlRemainingMs };
    if (result.kind === 'acquired' || result.kind === 'contended') {
      lease.storageKey = storageKey;
      lease.state = result.kind;
      // The read-through gave up waiting for this reply: give the lease back.
      if (lease.decided) this.dropLease(lease);
    }
    return undefined;
  }

  /**
   * Release a lease the read-through took and the lock loop did not adopt.
   * One whose read failed may or may not have been taken; the release checks
   * the token, so sending it is harmless either way.
   */
  private dropLease(lease: ReadLease<K> | undefined): void {
    if (lease === undefined || lease.adopted) return;
    if (lease.state === 'acquired') {
      if (lease.released) return;
      lease.released = true;
    } else if (lease.state !== 'pending') {
      return;
    }
    const l2 = this.l2;
    const storageKey = lease.storageKey as K;
    if (!supportsDistributedLock(l2)) return;
    void this.runL2('releaseLock', storageKey, () => l2.releaseLock(storageKey, lease.token));
  }

  /**
   * True when peers announce here that a lease is free: over a subscribed,
   * trusted event bus. Waiters then rely on the announcement and poll less.
   */
  private leaseNotificationsArrive(): boolean {
    return (
      this.options.eventBus !== undefined &&
      this.options.subscribeToEvents !== false &&
      this.invalidationTrusted
    );
  }

  /**
   * The lease of `key` was released after a load: wake the callers waiting
   * for it on this instance, and tell peers over the bus, unless the load's
   * `set` broadcast already did or the store saw nobody wait.
   */
  private announceLeaseFree(key: K, guard: MutationGuard<K>): void {
    const name = String(key);
    this.leaseWaiters.wake(name);
    if (this.closed || this.options.eventBus === undefined) return;
    if (guard.peersNotified === true || guard.leaseWaited === false) return;
    // A delete of no keys: releases that do not know `leases` ignore it.
    void this.publishInvalidation({
      id: createEventId(),
      type: 'del',
      keys: [],
      keyTypes: [],
      leases: [name],
      source: this.source,
      ts: Date.now(),
    }).catch(() => {});
  }

  /** A peer stored, deleted or released these keys: wake whoever waits for them here. */
  private wakeLeaseWaiters(keys: readonly string[], leases?: readonly string[]): void {
    if (this.leaseWaiters.size === 0) return;
    for (const key of keys) this.leaseWaiters.wake(key);
    if (leases !== undefined) for (const key of leases) this.leaseWaiters.wake(key);
  }

  private lockTtlMs(options: CacheOptions): number {
    return (
      options.distributedLock?.ttlMs ?? this.options.distributedLock?.ttlMs ?? DEFAULT_LOCK_TTL_MS
    );
  }

  /** Warm one key through the full read-through and peer-priming path. */
  async prewarm(
    key: K,
    loader: CacheLoader<V>,
    options: CacheOptions = {},
  ): Promise<V | undefined> {
    return this.getOrSet(key, loader, options);
  }

  /**
   * Stale-while-revalidate: when enabled and a fail-safe snapshot exists, return
   * it at once and refresh the key in the background through the ordinary load
   * path (deduplicated, gated and guarded like any `getOrSet` load).
   */
  private serveStaleWhileRevalidating(
    key: K,
    loader: CacheLoader<V>,
    options: CacheOptions,
    ownEntry?: TrackedInflight<K, V>,
  ): V | undefined {
    if ((options.staleWhileRevalidate ?? this.options.staleWhileRevalidate) !== true) {
      return undefined;
    }
    if (!this.failSafeEnabled(options)) return undefined;
    const stale = this.getStale(key);
    if (stale === undefined) return undefined;

    // A leader serving the snapshot hands the key over, so the refresh gets an
    // in-flight entry of its own instead of joining the one returning stale.
    if (ownEntry !== undefined && this.inflight.get(key) === ownEntry) this.removeInflight(key);

    const refreshing = this.inflight.get(key);
    if (refreshing === undefined || this.isInflightExpired(refreshing)) {
      const refreshOptions = { ...options, staleWhileRevalidate: false };
      void this.getOrSet(key, loader, refreshOptions).catch((error: unknown) => {
        // The stale value was already served; the loader events report the failure.
        this.log.debug('background revalidation failed', { key, error });
      });
    }
    if (this.hasEventListeners()) this.emit({ type: 'stale:hit', key, reason: 'revalidate' });
    return stale;
  }

  /**
   * Reload a key whose L1 entry has passed its early-refresh time, in the
   * background, while callers keep reading the current value. The reload is
   * the key's in-flight load, so there is one at a time and callers that miss
   * L1 meanwhile join it. When it does not replace the entry, because the
   * loader failed or found nothing, the next attempt waits until halfway to
   * expiry instead of the next hit.
   */
  private refreshEarly(
    key: K,
    loader: CacheLoader<V>,
    options: CacheOptions,
    trigger: 'refresh:early' | 'refresh:signal' = 'refresh:early',
  ): void {
    if (this.closed || this.inflight.has(key)) return;
    const bytes = this.reserveInflight(key);
    if (bytes === undefined) return;
    const storageKey = this.toStorageKey(key);
    const entry: TrackedInflight<K, V> = {
      key,
      promise: undefined as unknown as Promise<V | undefined>,
      bytes,
      followers: 0,
      startedAt: Date.now(),
      expiresAt: this.getInflightExpiresAt(options),
    };
    const refreshOptions: RefreshingOptions = { ...options, [EARLY_REFRESH]: true };
    const promise = Promise.resolve()
      .then(() => this.loadWithDistributedLock(key, loader, refreshOptions))
      .finally(() => {
        if (this.inflight.get(key) === entry) this.removeInflight(key);
        this.releaseFollowers(entry);
        if (!this.closed) this.syncL1?.[deferRefresh](storageKey);
      });
    entry.promise = promise;
    this.inflight.set(key, entry);
    if (this.hasEventListeners()) this.emit({ type: trigger, key });
    promise.catch((error: unknown) => {
      // Callers already have the current value; loader events report the failure.
      this.log.debug('early refresh failed', { key, error });
    });
  }

  /**
   * Keep `key` fresh: whenever a refresh source names it (for example, it
   * expired in Redis) or `refresh(key)` is called, reload it with `loader` in
   * the background and store the result, while readers keep getting the
   * current value. Reloads go through the usual deduplication, origin gate
   * and lease, so a fleet reloads a key once. Registering a key again
   * replaces its loader. Returns a function that stops keeping it fresh.
   *
   * @throws RangeError when `refresh.maxKeys` keys are already registered.
   */
  keepFresh(key: K, loader: CacheLoader<V>, options: CacheOptions = NO_OPTIONS): () => void {
    this.ensureOpen();
    if (typeof loader !== 'function') throw new TypeError('keepFresh needs a loader function');
    if (options !== NO_OPTIONS) validateCacheBudgets(options);
    const name = String(key);
    if (!this.keptFresh.has(name) && this.keptFresh.size >= this.maxKeptFresh) {
      throw new RangeError(
        `keepFresh already holds refresh.maxKeys (${this.maxKeptFresh}) keys; raise it or stop some`,
      );
    }
    const registration: KeptFresh<K, V> = { key, loader, options };
    this.keptFresh.set(name, registration);
    return () => {
      if (this.keptFresh.get(name) === registration) this.keptFresh.delete(name);
    };
  }

  /**
   * Reload a key registered with `keepFresh` now, in the background. Use it
   * from any signal of your own: a webhook, a queue, a database change
   * stream. Returns false when the key is not kept fresh or the cache is
   * closed. A reload already running for the key is not started twice.
   */
  refresh(key: K): boolean {
    if (this.closed) return false;
    const registration = this.keptFresh.get(String(key));
    if (registration === undefined) return false;
    this.refreshEarly(
      registration.key,
      registration.loader,
      registration.options,
      'refresh:signal',
    );
    return true;
  }

  /**
   * A refresh source named `storageKey`; `removed` when the source reports
   * keys that left L2. With versioning, a key that expired under an earlier
   * generation is not the current value, so it is ignored.
   */
  private onRefreshSignal(storageKey: string, removed: boolean): void {
    let name = storageKey;
    if (this.options.versioning?.enabled === true) {
      const match = /^(.*)::v(\d+)$/s.exec(storageKey);
      if (match === null) return;
      name = match[1] as string;
      if (Number(match[2]) !== this.getGeneration(name)) return;
    }
    const registration = this.keptFresh.get(name);
    if (registration === undefined || this.closed) return;
    const options: RefreshingOptions = removed
      ? { ...registration.options, [AFTER_REMOVAL]: true }
      : registration.options;
    this.refreshEarly(registration.key, registration.loader, options, 'refresh:signal');
  }

  /**
   * Record when the L1 entry just written under `storageKey` should be
   * refreshed early: after `earlyRefresh` of the value's lifetime, which is
   * the L2 TTL when there is an L2 and the L1 TTL otherwise. `remainingMs`,
   * for a value read from L2, is how long it has left there, so its age counts.
   */
  private recordRefreshTime(storageKey: K, options: CacheOptions, remainingMs?: number): void {
    const fraction = options.earlyRefresh ?? this.options.earlyRefresh;
    const local = this.syncL1;
    if (fraction === undefined || local === undefined) return;
    const lifetimeMs = this.resolveTtlMs(options, this.l2 ? 'L2' : 'L1');
    const delayMs =
      remainingMs === undefined ? lifetimeMs * fraction : remainingMs - lifetimeMs * (1 - fraction);
    local[setRefreshIn](storageKey, delayMs);
  }

  // ── Tags ──────────────────────────────────────────────────────────────────

  /**
   * Invalidate every entry carrying any of `tags`, in every layer and on
   * every instance. Entries are not deleted one by one: each tag gets a new
   * token, and an entry whose recorded token no longer matches reads as a
   * miss. A load that started before this call stores its value under the old
   * token, so it cannot bring back what was invalidated.
   */
  async invalidateTags(tags: readonly string[]): Promise<void> {
    this.ensureOpen();
    const list = validateTags(tags, Number.POSITIVE_INFINITY);
    if (list.length === 0) return;
    this.tagsInUse = true;
    const tokens = list.map((tag) => {
      const token = newTagToken();
      this.tagTokens.replace(tag, token);
      return token;
    });
    const l2 = this.l2;
    if (this.isEncodedStore(l2)) {
      await Promise.all(
        list.map((tag, index) => {
          const key = tagKey(tag) as unknown as K;
          const encoded = serialize(tokens[index]);
          return this.runL2('set', key, () => l2.setEncoded(key, encoded, TAG_TOKEN_OPTIONS));
        }),
      );
    }
    this.emit({ type: 'delete-tags', tags: list });
    this.log.debug('cache delete tags', { tags: list });
    // Peers learn of it as a delete of each tag's reserved key. Releases
    // without tags delete that key, which they never hold, and carry on.
    await this.publishInvalidation({
      id: createEventId(),
      type: 'del',
      keys: list.map(tagKey),
      source: this.source,
      ts: Date.now(),
      keyTypes: list.map(() => 'string' as const),
    });
  }

  /**
   * Whether the L1 entry just read by `getSync` may be served, by its tags:
   * true when it may; false when it may not, because it lacks a tag in
   * `requested` or one of its tags was invalidated; undefined when the tokens
   * of its tags must first be read from L2.
   */
  private l1TagState(
    local: MemoryStore<K, V>,
    storageKey: K,
    requested?: unknown,
  ): boolean | undefined {
    const stamp = local.lastReadTags;
    if (!stampCovers(stamp, requested)) return false;
    if (stamp === undefined) return true;
    this.tagsInUse = true;
    const state = this.tagStampState(stamp);
    // Outdated for good: free it.
    if (state === false) void local.delete(storageKey).catch(() => {});
    return state;
  }

  /** True when every tag of `stamp` is current, false when one is not, undefined when unknown here. */
  private tagStampState(stamp: TagStamp): boolean | undefined {
    for (let index = 0; index < stamp.tags.length; index++) {
      const token = this.tagTokens.current(stamp.tags[index] as string);
      if (token === undefined) return undefined;
      if (token !== stamp.tokens[index]) return false;
    }
    return true;
  }

  /** Whether every tag of `stamp` is current, reading unknown tokens from L2. */
  private async tagStampCurrent(stamp: TagStamp): Promise<boolean> {
    const state = this.tagStampState(stamp);
    if (state !== undefined) return state;
    const current = await this.captureTagStamp(stamp.tags);
    return current !== undefined && current.tokens.every((token, i) => token === stamp.tokens[i]);
  }

  /**
   * The current token of every tag, read from L2 when not known here and
   * created when missing. When L2 cannot be read, the last token known here
   * is used, since nothing newer can be learned. Undefined when even that is
   * missing: the caller must then not store a tagged value.
   */
  private async captureTagStamp(tags: readonly string[]): Promise<TagStamp | undefined> {
    this.tagsInUse = true;
    const tokens: string[] = new Array(tags.length);
    const unknown: number[] = [];
    for (let index = 0; index < tags.length; index++) {
      const token = this.tagTokens.current(tags[index] as string);
      if (token === undefined) unknown.push(index);
      else tokens[index] = token;
    }
    if (unknown.length > 0) {
      const version = this.tagTokens.version;
      const read = await this.readTagTokens(unknown.map((index) => tags[index] as string));
      if (read === undefined) {
        for (const index of unknown) {
          const token = this.tagTokens.lastKnown(tags[index] as string);
          if (token === undefined) return undefined;
          tokens[index] = token;
        }
        return { tags, tokens };
      }
      // A token read while a tag was invalidated may be the old one: use it
      // for this stamp, which is then outdated, but do not remember it.
      const remember = version === this.tagTokens.version;
      for (const [position, index] of unknown.entries()) {
        const token = read[position] as string;
        tokens[index] = token;
        if (remember) this.tagTokens.remember(tags[index] as string, token);
      }
    }
    return { tags, tokens };
  }

  /**
   * Read tag tokens from L2, creating those that are missing. Without an
   * encoded L2, tagged values live only in this process, so its own tokens
   * are the authority and a new one is created.
   */
  private async readTagTokens(tags: readonly string[]): Promise<string[] | undefined> {
    const l2 = this.l2;
    if (!this.isEncodedStore(l2)) return tags.map(() => newTagToken());
    const tokens = await Promise.all(
      tags.map(async (tag) => {
        const key = tagKey(tag) as unknown as K;
        const read = await this.runL2<{ buffer: Buffer } | undefined | typeof L2_FAILED>(
          'get',
          key,
          () => l2.getEncoded(key),
          L2_FAILED,
        );
        if (read === L2_FAILED) return undefined;
        const stored = read === undefined ? undefined : this.decodeValue(read.buffer);
        if (typeof stored === 'string' && stored.length > 0) return stored;
        const created = newTagToken();
        const encoded = serialize(created);
        const written = await this.runL2(
          'set',
          key,
          () => l2.setEncoded(key, encoded, TAG_TOKEN_OPTIONS).then(() => true),
          false,
        );
        return written ? created : undefined;
      }),
    );
    return tokens.includes(undefined) ? undefined : (tokens as string[]);
  }

  /**
   * How long a token known here may be trusted: `tagCheckMs` when it lives
   * in a shared L2 and no trusted bus announces invalidations; otherwise
   * undefined, as this cache hears of every change.
   */
  private tagTokenCheckMs(): number | undefined {
    return this.isEncodedStore(this.l2) && !this.tagInvalidationsArrive()
      ? this.tagCheckMs
      : undefined;
  }

  /** True when peers announce tag invalidations here over a trusted event bus. */
  private tagInvalidationsArrive(): boolean {
    return (
      this.options.eventBus !== undefined &&
      this.options.subscribeToEvents !== false &&
      this.invalidationTrusted
    );
  }

  /** A peer invalidated `tag`. */
  private applyRemoteTagInvalidation(tag: string): void {
    this.tagsInUse = true;
    // With a shared L2 the new token is read from there when next needed.
    // Otherwise tokens are local, and any new one invalidates the old entries.
    this.tagTokens.replace(tag, this.isEncodedStore(this.l2) ? undefined : newTagToken());
  }

  /** Forget tokens read from L2, which may have changed while invalidations were missed. */
  private forgetTagTokens(): void {
    if (this.isEncodedStore(this.l2)) this.tagTokens.forget();
    else this.tagTokens.version += 1;
  }

  /** Write L1 and attach `stamp`; a tagged value is kept only by the built-in L1. */
  private writeL1Tagged(
    storageKey: K,
    value: V,
    options: CacheOptions,
    encoded: Uint8Array | undefined,
    stamp: TagStamp | undefined,
  ): Promise<void> | undefined {
    if (stamp === undefined) return this.writeL1(storageKey, value, options, encoded);
    const local = this.syncL1;
    if (local === undefined) return this.l1?.delete(storageKey);
    const pending = this.writeL1(storageKey, value, options, encoded);
    if (pending === undefined) {
      local[setTags](storageKey, stamp);
      return undefined;
    }
    return pending.then(() => local[setTags](storageKey, stamp));
  }

  /** Decode an L2 record, checking its tags when it has them. */
  private async decodeSharedRecord(buffer: Buffer): Promise<V | undefined> {
    if (!isTaggedRecord(buffer)) return this.decodeL2(buffer);
    const tagged = unwrapTaggedRecord(buffer);
    if (tagged === undefined || !(await this.tagStampCurrent(tagged.stamp))) return undefined;
    return this.decodeL2(tagged.record);
  }

  /** Decode bytes read from the shared layer, decompressing a large record off the main thread. */
  private decodeL2(encoded: Buffer): V | undefined | Promise<V | undefined> {
    if (this.offThread === undefined) return this.decodeValue(encoded);
    const result = decodeCacheRecordOffThread(encoded, this.options.decodeLimits, this.offThread);
    if (!isThenable(result)) return result.hit ? (result.value as V) : undefined;
    return result.then((decoded) => (decoded.hit ? (decoded.value as V) : undefined));
  }

  /** Counters of compression work sent to the thread pool; undefined when `offThread` is off. */
  offThreadStats(): OffThreadStats | undefined {
    return this.offThread?.stats();
  }

  /**
   * The TTL a write with `options` uses on `level`: per call, then the
   * cache's, then, for L2, the store's own default, then the package default.
   */
  private resolveTtlMs(options: CacheOptions, level: 'L1' | 'L2'): number {
    const own = this.options;
    return (
      options.levels?.[level]?.ttlMs ??
      options.ttlMs ??
      own.levels?.[level]?.ttlMs ??
      own.ttlMs ??
      (level === 'L2' ? this.l2?.defaultTtlMs : undefined) ??
      DEFAULT_CACHE_TTL_MS
    );
  }

  /**
   * `options` for an L2 write. When the call sets no TTL, the cache's own L2
   * TTL is passed on, so the store applies the TTL the cache resolved
   * instead of falling back to its own default.
   */
  private withL2Ttl(options: CacheOptions): CacheOptions {
    if (options.levels?.L2?.ttlMs !== undefined || options.ttlMs !== undefined) return options;
    const ttlMs = this.options.levels?.L2?.ttlMs ?? this.options.ttlMs;
    if (ttlMs === undefined) return options;
    return { ...options, levels: { ...options.levels, L2: { ...options.levels?.L2, ttlMs } } };
  }

  /** Scale this write's TTLs by one random factor when `ttlJitter` is set. */
  private withTtlJitter(options: CacheOptions): CacheOptions {
    const jitter = options.ttlJitter ?? this.options.ttlJitter;
    if (jitter === undefined || jitter === 0) return options;
    // Adaptive TTL picks the TTL when the value is written; jitter follows it there.
    if (this.adaptiveTtl !== undefined && !hasExplicitTtl(options)) return options;
    const factor = 1 + (Math.random() * 2 - 1) * jitter;
    const scale = (ttlMs: number): number => Math.max(1, Math.round(ttlMs * factor));
    const l1 = this.resolveTtlMs(options, 'L1');
    const l2 = this.resolveTtlMs(options, 'L2');
    return {
      ...options,
      ttlJitter: 0,
      levels: {
        ...options.levels,
        L1: { ...options.levels?.L1, ttlMs: scale(l1) },
        L2: { ...options.levels?.L2, ttlMs: scale(l2) },
      },
    };
  }

  /**
   * `options` with the TTLs adaptive TTL picks for this write of `key`. The
   * fingerprint is the caller's, or a hash of the bytes about to be stored
   * (encoded once more only when no layer stores bytes). A fingerprint that
   * fails leaves the configured TTL in place.
   */
  private withAdaptiveTtl(
    key: K,
    value: V,
    options: CacheOptions,
    encoded: Uint8Array | undefined,
  ): CacheOptions {
    const adaptive = this.adaptiveTtl as AdaptiveTtl;
    let fingerprint: Fingerprint;
    try {
      fingerprint =
        adaptive.fingerprint !== undefined
          ? adaptive.fingerprint(value)
          : fingerprintBytes(
              encoded ?? encodeWithStats(value, this.layerCodecOptions(options, 'L1')).buffer,
            );
    } catch (error) {
      this.log.warn('adaptive TTL could not fingerprint a value; using the configured TTL', {
        key,
        error,
      });
      return options;
    }
    const ttlMs = adaptive.next(
      String(key),
      fingerprint,
      this.resolveTtlMs(options, this.l2 ? 'L2' : 'L1'),
    );
    // Memory follows the adaptive TTL unless the cache caps memory on its own.
    const l1CapMs = this.options.levels?.L1?.ttlMs;
    const l1Ms = this.l2 !== undefined && l1CapMs !== undefined ? Math.min(l1CapMs, ttlMs) : ttlMs;
    return {
      ...options,
      levels: {
        ...options.levels,
        L1: { ...options.levels?.L1, ttlMs: l1Ms },
        L2: { ...options.levels?.L2, ttlMs },
      },
    };
  }

  // ── Batches ───────────────────────────────────────────────────────────────

  /** Read several keys. Results follow the order of `keys`; a miss is undefined. */
  async getMany(keys: readonly K[]): Promise<(V | undefined)[]> {
    this.ensureOpen();
    return mapInBatches(keys, (key) => this.get(key));
  }

  /** Write several entries with the same options. Peers hear of them in batched events. */
  async setMany(entries: Iterable<readonly [K, V]>, options: CacheOptions = {}): Promise<void> {
    this.ensureOpen();
    if (options !== NO_OPTIONS) validateCacheBudgets(options);
    const list = [...entries];
    try {
      await mapInBatches(list, ([key, value]) => this.setWithoutNotice(key, value, options));
    } finally {
      // Also after a failure: some entries may have been written.
      await this.publishKeysInvalidation(list.map(([key]) => key));
    }
  }

  /** Delete several keys from every layer and from peers, in batched events. */
  async deleteMany(keys: readonly K[]): Promise<void> {
    this.ensureOpen();
    try {
      await mapInBatches(keys, (key) => this.deleteLocal(key));
    } finally {
      await this.publishKeysInvalidation(keys);
    }
  }

  /**
   * Read several keys, loading every miss with one call to `loader`.
   *
   * `loader` receives the distinct keys that missed and returns their values,
   * either as a Map or as an array in the same order. A key it leaves out (or
   * returns as undefined) is a miss and is remembered by the negative cache.
   * Keys already being loaded by another call in this process are joined
   * rather than loaded again, and concurrent `getOrSet` calls for keys in this
   * batch join it. A batch takes no cross-process lease: two instances may
   * load the same missing key at the same time.
   *
   * A fill never overwrites a write or delete that happened while it loaded.
   */
  async getOrSetMany(
    keys: readonly K[],
    loader: BatchLoader<K, V>,
    options: CacheOptions = {},
  ): Promise<(V | undefined)[]> {
    this.ensureOpen();
    validateCacheBudgets(options);
    const tags = options.tags;
    const results =
      tags === undefined
        ? await this.getMany(keys)
        : await mapInBatches(keys, (key) => this.readKey(key, undefined, false, tags));
    const pending = new Map<K, Promise<V | undefined>>();
    const toLoad: K[] = [];

    for (const [index, key] of keys.entries()) {
      if (results[index] !== undefined || pending.has(key)) continue;
      if (this.invalidationTrusted && this.hasNegative(key)) {
        pending.set(key, Promise.resolve(undefined));
        continue;
      }
      const existing = this.inflight.get(key);
      if (existing && !this.isInflightExpired(existing)) {
        pending.set(key, this.joinInflight(key, existing, options));
        continue;
      }
      pending.set(key, Promise.resolve(undefined));
      toLoad.push(key);
    }

    if (toLoad.length > 0) {
      const batch = this.loadBatch(toLoad, loader, this.withTtlJitter(options));
      for (const key of toLoad) pending.set(key, this.trackBatchKey(key, batch, options));
    }

    // Await every key together: one failed batch rejects all of its keys, and
    // each rejection must be observed.
    const order = [...pending.keys()];
    const settled = await Promise.all(order.map((key) => pending.get(key)));
    const loaded = new Map(order.map((key, index) => [key, settled[index]]));
    for (const [index, key] of keys.entries()) {
      if (results[index] === undefined) results[index] = loaded.get(key);
    }
    return results;
  }

  /** Register one key of a batch load as in flight, so concurrent `getOrSet` calls join it. */
  private trackBatchKey(
    key: K,
    batch: Promise<ReadonlyMap<K, V | undefined>>,
    options: CacheOptions,
  ): Promise<V | undefined> {
    const promise = batch.then((values) => values.get(key));
    if (this.inflightDisabled(options)) return promise;
    const bytes = this.reserveInflight(key);
    if (bytes === undefined) return promise;
    const entry: TrackedInflight<K, V> = {
      key,
      promise: undefined as unknown as Promise<V | undefined>,
      bytes,
      followers: 0,
      startedAt: Date.now(),
      expiresAt: this.getInflightExpiresAt(options),
    };
    const tracked = promise.finally(() => {
      if (this.inflight.get(key) === entry) this.removeInflight(key);
      this.releaseFollowers(entry);
    });
    entry.promise = tracked;
    this.inflight.set(key, entry);
    return tracked;
  }

  /** Run one batch loader call and store what it returns. */
  private async loadBatch(
    keys: K[],
    loader: BatchLoader<K, V>,
    options: CacheOptions,
  ): Promise<ReadonlyMap<K, V | undefined>> {
    const guards = keys.map((key) => this.observeKey(key));
    const controller = new AbortController();
    const hardMs =
      options.timeouts?.hardMs ?? this.options.timeouts?.hardMs ?? DEFAULT_LOADER_HARD_TIMEOUT_MS;
    const startedAt = Date.now();
    let release: (() => void) | undefined;
    try {
      // One batch is one origin call, so it takes one origin slot.
      if (this.originLoadEnabled(options)) {
        release = await this.originGate.acquire(keys[0] as K, controller.signal);
      }
      const tags = requestedTags(options);
      const stamp = tags === undefined ? undefined : await this.captureTagStamp(tags);
      for (const key of keys) this.emit({ type: 'loader:start', key });
      const loaded = Promise.resolve().then(() => loader(keys, { signal: controller.signal }));
      const result = await withTimeout(loaded, hardMs, controller.signal, isCacheClosed, () => {
        controller.abort();
        for (const key of keys) this.emit({ type: 'loader:timeout', key, timeoutMs: hardMs });
        return new LoaderTimeoutError('hard-timeout');
      });
      if (result === undefined) {
        throw new TypeError('A batch loader must return a Map or an array');
      }
      const values = batchResultToMap(keys, result);
      const durationMs = Date.now() - startedAt;
      for (const [index, key] of keys.entries()) {
        const guard = guards[index] as MutationGuard<K>;
        const value = values.get(key);
        this.emit({ type: 'loader:success', key, durationMs });
        if (value === undefined) {
          if (tags === undefined && this.isCurrent(guard)) this.setNegative(key, options);
          continue;
        }
        // Without the tags' tokens the value is returned but not stored.
        if (tags !== undefined && stamp === undefined) continue;
        if (!(await this.writeValue(key, value, options, guard, stamp))) {
          values.set(key, undefined);
        }
      }
      return values;
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      for (const key of keys) this.emit({ type: 'loader:error', key, durationMs, error });
      throw error;
    } finally {
      release?.();
    }
  }

  // ── Namespaces ────────────────────────────────────────────────────────────

  /**
   * A view of this cache in which every key is prefixed with `name:`. It shares
   * this cache's layers, memory budget and connections. `clear()` on the view
   * invalidates only its own keys, here and on peers.
   */
  namespace(this: HybridCache<string, V>, name: string): CacheNamespace<V> {
    return new CacheNamespace<V>(this, name);
  }

  async has(key: K): Promise<boolean> {
    this.ensureOpen();
    if (!this.versionedCacheSafe()) return false;
    if (this.hasNegative(key)) {
      return false;
    }

    // Whether a tagged entry exists depends on its tags, which only a read checks.
    if (this.tagsInUse) return (await this.get(key)) !== undefined;

    const storageKey = this.toStorageKey(key);

    if (this.invalidationTrusted) {
      // The built-in L1 answers without a microtask, as in get().
      const local = this.syncL1;
      if (local !== undefined) {
        if (local.hasSync(storageKey)) return true;
      } else if (this.l1 && (await this.l1.has(storageKey))) {
        return true;
      }
    }
    if (this.l2 === undefined) return false;

    return this.runL2(
      'has',
      storageKey,
      () => this.l2?.has(storageKey) ?? Promise.resolve(false),
      false,
    );
  }

  async delete(key: K): Promise<void> {
    this.ensureOpen();
    await this.deleteLocal(key);
    if (this.log.debugEnabled) this.log.debug('cache delete', { key });

    await this.publishKeyInvalidation(key);
  }

  /** Tell peers to drop their copy of `key`. Free without an event bus. */
  private async publishKeyInvalidation(key: K): Promise<void> {
    if (this.closed || this.options.eventBus === undefined) return;
    const name = String(key);
    const generation = this.generationForEvent(name);
    await this.publishInvalidation({
      id: createEventId(),
      type: 'del',
      keys: [name],
      source: this.source,
      ts: Date.now(),
      ...(generation === undefined ? {} : { generation }),
      keyTypes: [typeof key === 'number' ? 'number' : 'string'],
    });
  }

  /**
   * Run a Lua script of your own, given in the L2 store's `scripts` option,
   * on the Redis keys of `keys`. Returns the script's reply. A script declared
   * with `writes: true` runs fenced: loads of these keys already in flight
   * here or on other servers do not write over its change, and afterwards the
   * keys are dropped from memory here and on peers, so the next read sees
   * what the script left in Redis. Errors reach the caller; nothing fails open.
   */
  async runScript(
    name: string,
    keys: readonly K[],
    args: readonly ScriptArgument[] = [],
  ): Promise<unknown> {
    this.ensureOpen();
    const store = this.l2 as Partial<ScriptRunningStore> | undefined;
    if (typeof store?.runScript !== 'function' || typeof store.scriptWrites !== 'function')
      throw new TypeError('runScript needs an L2 store that runs scripts, such as RedisStore');
    const writes = store.scriptWrites(name);
    if (writes === undefined)
      throw new TypeError(
        `The L2 store has no script named "${name}"; give it in its scripts option`,
      );
    const storageKeys = keys.map((key) => this.observeKey(key).storageKey);
    if (!writes) return store.runScript(name, storageKeys, args);
    const guards = keys.map((key) => this.beginMutation(key));
    try {
      return await store.runScript(name, storageKeys, args);
    } finally {
      for (const guard of guards) this.endMutation(guard);
      // Also after a failure: the script may have run before the reply was lost.
      for (const key of new Set(keys)) await this.deleteLocalOnly(key);
      await this.publishKeysInvalidation(keys);
    }
  }

  /** Tell peers to drop their copies of `keys`, up to 256 keys per event. */
  private async publishKeysInvalidation(keys: readonly K[]): Promise<void> {
    if (this.closed || this.options.eventBus === undefined || keys.length === 0) return;
    const named = new Map<string, DeletedKey>();
    for (const key of keys) {
      const name = String(key);
      const generation = this.generationForEvent(name);
      const keyType = typeof key === 'number' ? 'number' : 'string';
      named.set(name, generation === undefined ? { keyType } : { keyType, generation });
    }
    for (const event of deleteEvents(named)) {
      await this.publishInvalidation({
        ...event,
        id: createEventId(),
        source: this.source,
        ts: Date.now(),
      });
    }
  }

  /** Invalidate one key locally, in L2, and across the event bus. */
  async invalidate(key: K): Promise<void> {
    await this.delete(key);
  }

  async deleteByPattern(pattern: string): Promise<void> {
    this.ensureOpen();
    await this.deleteByPatternLocal(pattern);
    this.log.debug('cache delete pattern', { pattern });

    await this.publishInvalidation({
      id: createEventId(),
      type: 'pattern',
      pattern,
      source: this.source,
      ts: Date.now(),
    });
  }

  /** Invalidate every matching key locally, in L2, and across the event bus. */
  async invalidateByPattern(pattern: string): Promise<void> {
    await this.deleteByPattern(pattern);
  }

  async clear(): Promise<void> {
    await this.deleteByPattern('*');
  }

  async size(): Promise<number> {
    this.ensureOpen();
    if (!this.versionedCacheSafe()) return 0;
    if (this.l1) {
      return this.l1.size();
    }

    return this.runL2('size', '*', () => this.l2?.size() ?? Promise.resolve(0), 0);
  }

  /**
   * Hits, misses, hit rate and loader counts, or undefined while observability
   * is off: the counters are the observability collector's, so a cache without
   * it pays nothing for them. For counts without the dashboard, enable it with
   * `observability: { enabled: true, server: false, maxEvents: 0 }`, which keeps
   * no event copies.
   *
   * `reset: true` returns the counts and starts a new window, for example once a
   * minute to report a per-minute hit rate.
   */
  stats(options?: { reset?: boolean }): CacheStats | undefined {
    const collector = this.statsCollector;
    if (collector === undefined) return undefined;
    const c = collector.liveCounters();
    const { hits, misses } = collector.lookups();
    const served = hits + c.inflightReuse + c.loaderSuccess;
    const stats: CacheStats = {
      hits,
      misses,
      hitRate: hits + misses === 0 ? 0 : hits / (hits + misses),
      hitsByLevel: { L1: c.hitsL1, L2: c.hitsL2 },
      negativeHits: c.missesNegative,
      loads: c.loaderSuccess,
      loadErrors: c.loaderError,
      loadTimeouts: c.loaderTimeout,
      coalesced: c.inflightReuse,
      staleServed: c.staleHit,
      originOffload: served === 0 ? 0 : (hits + c.inflightReuse) / served,
      sets: c.sets,
      deletes: c.deletes,
      since: collector.countersSince(),
    };
    if (options?.reset === true) collector.resetCounters();
    return stats;
  }

  on(handler: CacheEventHandler): () => void {
    this.eventHandlers.add(handler);

    return () => {
      this.eventHandlers.delete(handler);
    };
  }

  private async loadAndStore(
    key: K,
    loader: CacheLoader<V>,
    options: CacheOptions,
    guard: MutationGuard<K>,
    controller: AbortController,
    lease?: LoadLease,
    leaseToken?: string,
  ): Promise<V | undefined> {
    const startedAt = Date.now();
    let value: V | undefined;
    const tags = requestedTags(options);
    /** The tags' tokens before the loader ran; a value loaded under them is stored with them. */
    let stamp: TagStamp | undefined;
    try {
      controller.signal.throwIfAborted();
      lease?.assertOwned();
      if (tags !== undefined) stamp = await this.captureTagStamp(tags);
      // Every caller has just read the key: the read-through, the lock's
      // double-check, or the wait for another owner. Read it again only after
      // waiting for an origin slot, when another writer may have filled it,
      // and not while holding the lease, which no other loader can publish
      // under. An early refresh never rereads: the cached entry is the one it
      // replaces.
      const refreshing = isEarlyRefresh(options);
      let releaseOrigin: (() => void) | undefined;
      try {
        let queued = false;
        if (this.originLoadEnabled(options)) {
          // A free slot is taken at once; only a full gate needs a promise.
          releaseOrigin = this.originGate.tryAcquire(controller.signal, key);
          if (releaseOrigin === undefined) {
            queued = true;
            releaseOrigin = await this.originGate.acquire(key, controller.signal);
          }
        }
        controller.signal.throwIfAborted();
        lease?.assertOwned();
        if (!refreshing && queued && lease === undefined) {
          const admittedCached = await this.get(key);
          controller.signal.throwIfAborted();
          if (admittedCached !== undefined || this.hasNegative(key)) return admittedCached;
        }
        // Once the loader starts, actual completion owns this reservation.
        // A caller timeout must not release a still-running origin operation.
        const reservation = releaseOrigin;
        releaseOrigin = undefined;
        if (this.hasEventListeners()) this.emit({ type: 'loader:start', key });
        const loading = this.runLoaderWithTimeouts(key, loader, controller, options, reservation);
        value = await (lease ? Promise.race([loading, lease.lost]) : loading);
        lease?.assertOwned();
      } finally {
        releaseOrigin?.();
      }
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      const stale = this.getStale(key);

      this.emit({ type: 'loader:error', key, durationMs, error });
      this.log.error('cache loader failed', { key, error });

      if (stale !== undefined && this.failSafeEnabled(options)) {
        this.emit({
          type: 'stale:hit',
          key,
          reason: error instanceof LoaderTimeoutError ? error.reason : 'loader-error',
        });
        return stale;
      }

      if (
        error instanceof OriginLoadOverloadError ||
        (error as { code?: string })?.code === 'ORIGIN_LOAD_CLOSED'
      ) {
        if (stale !== undefined && this.failSafeEnabled(options)) {
          this.emit({ type: 'stale:hit', key, reason: 'loader-error' });
          return stale;
        }
      }

      throw error;
    }

    if (this.hasEventListeners()) {
      this.emit({ type: 'loader:success', key, durationMs: Date.now() - startedAt });
    }

    if (value === undefined) {
      if (guard.publicationAllowed === false) return undefined;
      if (!this.isCurrent(guard)) return undefined;
      // A remembered miss has no tags, so invalidating them could not clear it.
      if (tags === undefined) this.setNegative(key, options);
      const stale = this.getStale(key);

      if (stale !== undefined && this.failSafeEnabled(options)) {
        return stale;
      }

      return undefined;
    }

    lease?.assertOwned();
    if (guard.publicationAllowed === false) return value;
    if (!this.isCurrent(guard)) return value;
    // The tags' tokens could not be read: return the value without storing it.
    if (tags !== undefined && stamp === undefined) return value;

    const atomicPublisher = lease && leaseToken ? this.getAtomicPublisher(this.l2) : undefined;

    if (atomicPublisher && lease && leaseToken) {
      const ownerToken = leaseToken;
      /* A value that cannot be represented on the L2 wire encodes to
       * undefined: it is still useful to this caller, but cannot satisfy the
       * encoded atomic publication contract. */
      const encoding = this.encodeForL2(value, options);
      const encodedL2 = isThenable(encoding) ? await encoding : encoding;
      // A change made while the value was compressed fences this fill.
      if (!this.isCurrent(guard)) return value;

      if (!encodedL2) {
        // No authoritative publication occurred. Return the loader's value
        // without emitting success or creating local/peer cache state.
        return value;
      } else {
        const record = stamp === undefined ? encodedL2 : wrapTaggedRecord(stamp, encodedL2);
        // Publish and release the lease in one operation where the store can.
        const publishAndRelease = atomicPublisher.publishAndRelease?.bind(atomicPublisher);
        const released = await this.runL2<LeaseReleaseResult | undefined>(
          'publishIfOwner',
          guard.storageKey,
          () =>
            this.isCurrent(guard)
              ? (publishAndRelease ?? atomicPublisher.publishIfOwner.bind(atomicPublisher))(
                  guard.storageKey,
                  ownerToken,
                  record,
                  this.withL2Ttl(options),
                )
              : Promise.resolve(undefined),
          undefined,
          encodedL2.byteLength,
        );
        // Released by the store, or never ours: nothing is left to release.
        if (publishAndRelease !== undefined && released !== undefined) {
          guard.leaseReleased = true;
        }
        if (released === 'published-unwaited') guard.leaseWaited = false;
        const publication: AtomicPublicationResult | undefined =
          released === 'published-unwaited' ? 'published' : released;

        if (publication === 'not-owner') {
          /* A clean rejection is not a Redis outage. Re-read the winner when
           * one exists. Otherwise a write or delete fenced this fill while it
           * loaded: the fence kept the value out of every layer, and the caller
           * still gets the value it loaded, uncached, as a read that overlapped
           * the write would. Nothing is promoted or broadcast. */
          /* Bypass L1 here. A peer may have won in L2 while this process still
           * holds an older local value from before the lease was acquired. */
          const winner = await this.runL2<V | undefined>(
            'read-after-lease-loss',
            guard.storageKey,
            async () => {
              if (this.isEncodedStore(this.l2)) {
                const encodedWinner = await this.l2.getEncoded(guard.storageKey);
                return encodedWinner ? this.decodeSharedRecord(encodedWinner.buffer) : undefined;
              }
              return this.l2?.get(guard.storageKey) ?? Promise.resolve(undefined);
            },
            undefined,
          );
          if (winner !== undefined) return winner;
          if (this.hasEventListeners()) this.emit({ type: 'load:fenced', key });
          return value;
        }

        if (publication !== 'published') {
          /* The command may have failed before or after Redis applied it. Do
           * not replay through set() and do not populate L1 from an uncertain
           * mutation; the caller can use the loader result and the next read
           * will reconcile against Redis. */
          return value;
        }
        // L2 now holds the current value, whatever a failed change left there.
        this.l2Repair.delete(guard.storageKey);
        if (!this.invalidationTrusted || !this.isCurrent(guard)) return value;

        /* L2 is committed. L1/stale/event publication is conditional on the
         * local invalidation epoch, so a concurrent delete cannot be undone by
         * this asynchronous promotion. */
        const encodedL1 = this.isEncodedStore(this.l1)
          ? this.sameLayerCodecPolicy(options, 'L1', 'L2')
            ? encodedL2
            : this.tryEncodeForLayer(value, options, 'L1')
          : undefined;
        await this.writeL1Tagged(guard.storageKey, value, options, encodedL1, stamp);
        this.recordRefreshTime(guard.storageKey, options);
        if (!this.invalidationTrusted || !this.isCurrent(guard)) {
          await this.discardObsoleteL1(guard.storageKey);
          return value;
        }
        if (stamp === undefined) {
          this.snapshotForFailSafe(key, guard.storageKey, value, options, encodedL1 ?? encodedL2);
        } else {
          this.removeStale(key);
        }
        this.removeNegative(key);
        this.emit({ type: 'set', key, levels: this.getActiveLevels() });
        if (this.log.debugEnabled)
          this.log.debug('cache set', {
            key,
            levels: this.getActiveLevels(),
            publication: 'atomic',
          });
      }
    } else {
      /* Custom lock stores from earlier releases do not expose an atomic
       * publisher. Keep their compatibility path; the optional capability is
       * what lets RedisStore provide the stronger lease-safe guarantee. */
      const written = this.writeValue(key, value, options, guard, stamp);
      if (!(typeof written === 'boolean' ? written : await written)) return value;
      lease?.assertOwned();
    }

    // Peers would store a primed value without its tags, so tagged values are
    // not broadcast; peers read them from L2 instead.
    if (stamp === undefined && this.shouldBroadcastSet() && this.isCurrent(guard)) {
      const generation = this.generationForEvent(String(key));
      const event: SetEvent = {
        id: createEventId(),
        type: 'set',
        keys: [String(key)],
        value,
        ttlMs: options.ttlMs ?? this.adaptiveTtl?.lastTtl(String(key)) ?? this.options.ttlMs,
        source: this.source,
        ts: Date.now(),
        ...(generation === undefined ? {} : { generation }),
        keyTypes: [typeof key === 'number' ? 'number' : 'string'],
      };

      /*
       * A value that cannot be encoded must not fail the read. The loader has
       * already succeeded and L1 holds the real object, so the correct
       * degradation is to skip the broadcast and let peers load it themselves.
       */
      let encodedBytes: number;

      try {
        encodedBytes = encodeInvalidationEventOnce(event).byteLength;
      } catch (error) {
        this.emit({ type: 'set:broadcast-skipped', key, reason: 'encode-failed' });
        this.log.error('cache set broadcast skipped because the value could not be encoded', {
          key,
          error,
        });
        return value;
      }

      const maxBytes = this.options.broadcastSetMaxBytes;

      if (maxBytes !== undefined && encodedBytes > maxBytes) {
        this.emit({
          type: 'set:broadcast-skipped',
          key,
          reason: 'max-bytes',
          bytes: encodedBytes,
          maxBytes,
        });
        this.log.debug('cache set broadcast skipped because payload is too large', {
          key,
          bytes: encodedBytes,
          maxBytes,
        });
      } else {
        this.emit({ type: 'set:broadcast', key });
        guard.peersNotified = true;
        await this.publishInvalidation(event);
      }
    }

    return value;
  }

  /**
   * @param lease A lease the read-through's L2 read took or found held. Used
   *   when it is for the same storage key and TTL, and released otherwise.
   */
  private async loadWithDistributedLock(
    key: K,
    loader: CacheLoader<V>,
    options: CacheOptions,
    lease?: ReadLease<K>,
  ): Promise<V | undefined> {
    try {
      this.ensureOpen();
      this.originGate.ensureOpen();
      if (this.activeLeaders.size >= this.maxActiveLeaders) {
        const stale = this.getStale(key);
        if (stale !== undefined && this.failSafeEnabled(options)) return stale;
        throw new OriginLoadOverloadError(key);
      }
      options = this.withTtlJitter(options);
      const controller = new AbortController();
      const guard = this.observeKey(key);
      guard.signal = controller.signal;
      this.activeLeaders.add(controller);
      try {
        return await this.loadWithDistributedLockInternal(
          key,
          loader,
          options,
          guard,
          controller,
          lease,
        );
      } finally {
        this.activeLeaders.delete(controller);
      }
    } finally {
      this.dropLease(lease);
    }
  }

  private loadWithDistributedLockInternal(
    key: K,
    loader: CacheLoader<V>,
    options: CacheOptions,
    guard: MutationGuard<K>,
    controller: AbortController,
    readLease?: ReadLease<K>,
  ): Promise<V | undefined> {
    const l2 = this.l2;
    if (!this.distributedLockEnabled(options) || !supportsDistributedLock(l2)) {
      return this.loadAndStore(key, loader, options, guard, controller);
    }
    return this.loadUnderLease(key, loader, options, guard, controller, l2, readLease);
  }

  /** Load `key` holding its distributed lease, or wait for the instance that holds it. */
  private async loadUnderLease(
    key: K,
    loader: CacheLoader<V>,
    options: CacheOptions,
    guard: MutationGuard<K>,
    controller: AbortController,
    l2: CacheStore<K, V> & DistributedLock,
    readLease?: ReadLease<K>,
  ): Promise<V | undefined> {
    /* Locks and data must be derived from the same versioned storage key. This
     * matters when per-key generations are enabled: a lease for v0 must never
     * authorize publication into v1. */
    const storageKey = guard.storageKey;

    const lockTtlMs = this.lockTtlMs(options);
    const pollMs =
      options.distributedLock?.pollMs ??
      this.options.distributedLock?.pollMs ??
      DEFAULT_LOCK_POLL_MS;
    const reconcileMs =
      options.distributedLock?.reconcileMs ??
      this.options.distributedLock?.reconcileMs ??
      pollMs * RECONCILE_POLLS;
    const waitTimeoutMs = this.getLockWaitTimeoutMs(options);
    const onTimeout =
      options.distributedLock?.onTimeout ?? this.options.distributedLock?.onTimeout ?? 'throw';
    if (
      !Number.isFinite(lockTtlMs) ||
      lockTtlMs <= 0 ||
      !Number.isFinite(waitTimeoutMs) ||
      waitTimeoutMs < 0 ||
      !Number.isFinite(pollMs) ||
      pollMs <= 0 ||
      !Number.isFinite(reconcileMs) ||
      reconcileMs <= 0
    ) {
      throw new RangeError(
        'Distributed lock ttlMs, pollMs and reconcileMs must be positive and finite, and waitTimeoutMs must be non-negative and finite',
      );
    }
    // What the read-through's own read found out about the lease, when it
    // applies to this storage key and TTL: the first round skips acquiring.
    let known: ReadLease<K>['state'] =
      readLease?.state !== undefined &&
      readLease.storageKey === storageKey &&
      readLease.ttlMs === lockTtlMs
        ? readLease.state
        : undefined;
    // The read whose lease the next round adopts: the read-through's at first,
    // then a waiter's own read once it finds the lease free.
    let held = readLease;
    let token = known === 'acquired' && held ? held.token : createEventId();
    const waitUntil = performance.now() + waitTimeoutMs;
    let contended = false;

    while (true) {
      controller.signal.throwIfAborted();
      this.ensureOpen();
      const fromRead = known === 'acquired';
      const acquiredAt = fromRead && held ? held.acquiredAt : Date.now();
      const acquired =
        known === 'pending'
          ? undefined
          : known !== undefined
            ? known === 'acquired'
            : await this.runL2<boolean | undefined>(
                'acquireLock',
                storageKey,
                () => l2.acquireLock(storageKey, token, lockTtlMs),
                undefined,
              );
      known = undefined;

      if (acquired) {
        // From here the lease is released by this loop.
        if (fromRead && held) held.adopted = true;
        const lease = maintainLock(
          key,
          lockTtlMs,
          acquiredAt,
          l2.renewLock
            ? () =>
                this.runL2(
                  'renewLock',
                  storageKey,
                  () => l2.renewLock!(storageKey, token, lockTtlMs),
                  false,
                )
            : undefined,
        );
        const abortLease = () => {
          if (controller.signal.reason instanceof CacheClosedError) lease.stop();
          lease.controller.abort(controller.signal.reason);
        };
        controller.signal.addEventListener('abort', abortLease, { once: true });
        if (controller.signal.aborted) abortLease();
        guard.signal = lease.controller.signal;
        try {
          // A previous owner may have filled L2 between our miss and acquisition.
          // Not when the read itself took the lease, which saw no value in the
          // same operation, and not for an early refresh: the cached entry is
          // the one it replaces.
          if (!fromRead && !isEarlyRefresh(options)) {
            const cached = await this.get(key);
            if (cached !== undefined) return cached;
            if (this.hasNegative(key)) return undefined;
          } else if (!fromRead && (options as RefreshingOptions)[AFTER_REMOVAL] === true) {
            // Another server may have reloaded it for the same signal, and
            // released the lease before the signal reached this one.
            const reloaded = await this.readValue(
              key,
              this.observeKey(key),
              true,
              undefined,
              options.tags,
            );
            if (reloaded !== undefined) return reloaded;
          }
          return await this.loadAndStore(
            key,
            loader,
            options,
            guard,
            lease.controller,
            lease,
            token,
          );
        } finally {
          controller.signal.removeEventListener('abort', abortLease);
          lease.stop();
          if (guard.leaseReleased !== true) {
            await this.runL2('releaseLock', storageKey, () => l2.releaseLock(storageKey, token));
          }
          this.announceLeaseFree(key, guard);
        }
      }

      // Preserve fail-open on Redis failure, but do not mistake contention for
      // an outage or bypass an owner we have already observed.
      if (acquired === undefined && !contended) {
        // A failed acquisition is not permission to replace a protected v2
        // winner. Fail open to this caller, without publishing an unleased fill.
        if (this.getAtomicPublisher(l2)) guard.publicationAllowed = false;
        return this.loadAndStore(key, loader, options, guard, controller);
      }
      contended = true;
      // Another owner is loading the key: an early refresh waits for its
      // result like any other load, instead of loading it a second time.
      if (isEarlyRefresh(options)) {
        const waiting: RefreshingOptions = { ...options, [EARLY_REFRESH]: false };
        options = waiting;
      }
      // Sleep until the lease is announced free, or until the next poll. With
      // a bus the announcement is what wakes a waiter, and polling only
      // reconciles a lost one.
      const remainingMs = waitUntil - performance.now();
      if (remainingMs > 0) {
        const intervalMs = this.leaseNotificationsArrive() ? reconcileMs : pollMs;
        await this.leaseWaiters.wait(
          String(key),
          Math.min(intervalMs, remainingMs),
          controller.signal,
        );
      }

      // Read the key, and where the store can, take the lease in the same
      // operation when it is free: one round trip per poll.
      const poll = this.leaseForRead(options);
      const cached = await this.readKey(key, poll, false, options.tags);
      if (poll !== undefined) poll.decided = true;
      if (cached !== undefined) return cached;
      if (this.hasNegative(key)) {
        this.dropLease(poll);
        return undefined;
      }
      if (poll?.state === 'acquired' && poll.storageKey === storageKey) {
        held = poll;
        token = poll.token;
        known = 'acquired';
        continue;
      }
      // A read whose reply was lost may have taken the lease: give it back.
      this.dropLease(poll);
      if (poll?.state === 'contended') known = 'contended';
      if (performance.now() >= waitUntil) break;
    }

    this.emit({ type: 'lock:timeout', key, timeoutMs: waitTimeoutMs, onTimeout });
    if (onTimeout === 'load') {
      if (this.getAtomicPublisher(l2)) guard.publicationAllowed = false;
      return this.loadAndStore(key, loader, options, guard, controller);
    }

    const stale = this.getStale(key);
    if (stale !== undefined && this.failSafeEnabled(options)) {
      this.emit({ type: 'stale:hit', key, reason: 'lock-timeout' });
      return stale;
    }
    throw new DistributedLockTimeoutError(key, waitTimeoutMs);
  }

  private async deleteLocal(key: K, generation?: number): Promise<void> {
    const guard = this.beginMutation(key);
    const { pending } = guard;
    this.removeInflight(key);
    this.removeNegative(key);
    this.removeStale(key);
    const storageKey = guard.storageKey;
    this.advanceGenerationAfterDelete(String(key), generation);

    try {
      await this.l1?.delete(storageKey);
      // Once a later set of this key has sent its value, that value is the
      // shared copy and must survive. Anything else, including a later delete
      // or a change to a key sharing this one's revision bucket, must not
      // keep the old value alive in L2 after this delete returns.
      const removed = landed(
        await this.changeL2('delete', storageKey, () =>
          !this.closed && (!pending.overwritten || storageKey !== this.toStorageKey(key))
            ? (this.l2?.delete(storageKey) ?? Promise.resolve())
            : Promise.resolve(),
        ),
      );
      if (this.l2 !== undefined) this.noteL2Change(storageKey, removed);
    } finally {
      this.endMutation(guard);
    }
    this.emit({ type: 'delete', key });
  }

  /** Received invalidations only evict this process; the publisher owns L2. */
  private async deleteLocalOnly(key: K, generation?: number): Promise<void> {
    const guard = this.observeKey(key, true);
    this.removeInflight(key);
    this.removeNegative(key);
    this.removeStale(key);
    this.advanceGenerationAfterDelete(String(key), generation);
    await this.l1?.delete(guard.storageKey);
    this.emit({ type: 'delete', key });
  }

  private async deleteByPatternLocal(pattern: string, shared = true): Promise<void> {
    this.mutationEpoch += 1;
    for (const key of this.inflight.keys()) {
      if (matchesPattern(String(key), pattern)) {
        this.removeInflight(key);
      }
    }

    for (const key of this.negative.keys()) {
      if (matchesPattern(String(key), pattern)) {
        this.removeNegative(key);
      }
    }

    for (const key of this.stale.keys()) {
      if (matchesPattern(String(key), pattern)) {
        this.removeStale(key);
      }
    }

    await this.l1?.deleteByPattern(pattern);
    if (shared && this.l2 !== undefined) {
      const removed = landed(
        await this.changeL2('deleteByPattern', pattern, () =>
          this.l2 === undefined ? Promise.resolve() : this.l2.deleteByPattern(pattern),
        ),
      );
      // What the pattern should have removed may still be in L2.
      if (!removed) {
        this.l2Repair.blockPattern(pattern);
        this.scheduleRepair();
      }
    }
    this.emit({ type: 'delete-pattern', pattern });
  }

  private async publishInvalidation(event: InvalidationEvent): Promise<void> {
    if (this.closed || !this.options.eventBus) {
      return;
    }

    if (!this.eventBusCircuitBreaker.canCall()) {
      this.log.debug('event-bus publish skipped because circuit is open', {
        type: event.type,
        state: this.eventBusCircuitBreaker.currentState,
      });
      this.emit({
        type: 'event-bus:publish-skipped',
        eventType: event.type,
        state: this.eventBusCircuitBreaker.currentState,
      });
      this.keepUnsent(event);
      return;
    }

    if (!(await this.sendEvent(event))) this.keepUnsent(event);
    else if (!this.unsent.empty) void this.resendUnsent();
  }

  /** Publish one event, recording the outcome in the event-bus breaker. */
  private async sendEvent(event: InvalidationEvent): Promise<boolean> {
    const bus = this.options.eventBus;
    if (bus === undefined) return false;
    try {
      await bus.publish(
        this.options.eventNamespace === undefined
          ? event
          : { ...event, namespace: this.options.eventNamespace },
      );
      this.eventBusCircuitBreaker.recordSuccess();
      return true;
    } catch (error) {
      const state = this.eventBusCircuitBreaker.recordFailure();
      this.emit({ type: 'event-bus:publish-error', eventType: event.type, state, error });
      this.log.error('event-bus publish failed open', { type: event.type, state, error });
      return false;
    }
  }

  /**
   * Remember an invalidation peers did not get, and retry it until the bus
   * takes it. Without this, they would serve the old value until it expired.
   */
  private keepUnsent(event: InvalidationEvent): void {
    if (this.closed) return;
    this.unsent.add(event);
    if (this.unsentTimer !== undefined || this.unsent.empty) return;
    this.unsentTimer = setInterval(() => void this.resendUnsent(), UNSENT_RETRY_MS);
    this.unsentTimer.unref?.();
  }

  /** Send the remembered invalidations, once the breaker lets a call through. */
  private async resendUnsent(): Promise<void> {
    if (this.resending || this.closed) return;
    if (!this.unsent.empty && !this.eventBusCircuitBreaker.canCall()) return;
    this.resending = true;
    try {
      const pending = this.unsent.take();
      for (const [index, resend] of pending.entries()) {
        const event: InvalidationEvent = {
          ...resend,
          id: createEventId(),
          source: this.source,
          ts: Date.now(),
        };
        if (this.closed) return;
        if (!(await this.sendEvent(event))) {
          for (const rest of pending.slice(index)) this.unsent.add(rest);
          return;
        }
      }
      this.log.debug('event-bus invalidations resent', { events: pending.length });
    } finally {
      this.resending = false;
      if (this.unsent.empty) {
        clearInterval(this.unsentTimer);
        this.unsentTimer = undefined;
      }
    }
  }

  private async runL2<T>(
    operation: string,
    keyOrPattern: CacheKey | string,
    call: () => Promise<T>,
    fallback: T,
    payloadBytes?: number,
  ): Promise<T>;
  private async runL2(
    operation: string,
    keyOrPattern: CacheKey | string,
    call: () => Promise<void>,
  ): Promise<void>;
  private async runL2<T>(
    operation: string,
    keyOrPattern: CacheKey | string,
    call: () => Promise<T>,
    fallback?: T,
    payloadBytes = 0,
  ): Promise<T | void> {
    if (!this.l2) {
      return fallback;
    }

    if (
      !this.l2Repair.clean &&
      L2_READS.has(operation) &&
      !(await this.repairBeforeRead(keyOrPattern as K))
    ) {
      return fallback;
    }

    if (!this.l2CircuitBreaker.canCall()) {
      this.log.debug('l2 cache operation skipped because circuit is open', {
        operation,
        key: keyOrPattern,
        state: this.l2CircuitBreaker.currentState,
      });
      this.emit({
        type: 'l2:skipped',
        operation,
        key: keyOrPattern,
        state: this.l2CircuitBreaker.currentState,
      });
      return fallback;
    }

    const epoch = this.l2CircuitBreaker.currentEpoch;
    try {
      const retainedBytes = payloadBytes + Buffer.byteLength(String(keyOrPattern)) * 2 + 128;
      let reserved = false;
      let dispatched = false;
      const releaseRetention = () => {
        if (!reserved) return;
        reserved = false;
        this.memoryBudget?.release(retainedBytes, 'queue');
      };
      if (this.memoryBudget) {
        if (!this.memoryBudget.tryReserve(retainedBytes, 'queue'))
          throw new L2OperationOverloadError(operation);
        reserved = true;
      }
      const boundedCall = () => {
        dispatched = true;
        try {
          return Promise.resolve(call()).finally(releaseRetention);
        } catch (error) {
          releaseRetention();
          throw error;
        }
      };
      let result: T;
      try {
        result = await this.l2Gate.run(operation, boundedCall, retainedBytes);
      } finally {
        // A queue rejection/expiry never dispatched this closure. A caller
        // timeout after dispatch keeps its reservation until actual settlement.
        if (!dispatched) releaseRetention();
      }
      this.l2CircuitBreaker.recordSuccess(epoch);
      // L2 answers again: repair what failed while it did not, before other
      // servers read the values those failures left behind.
      if (!this.l2Repair.clean && !this.repairing) void this.repairL2();
      return result;
    } catch (error) {
      const state = this.l2CircuitBreaker.recordFailure(epoch);
      this.emit({ type: 'l2:error', operation, key: keyOrPattern, state, error });
      this.log.error('l2 cache operation failed open', {
        operation,
        key: keyOrPattern,
        state,
        error,
      });
      return fallback;
    }
  }

  /**
   * Run an L2 change. Pass the result to `landed` to learn whether it reached
   * L2: it is `NOT_APPLIED` when the call failed or the breaker skipped it.
   * No extra promise is made for it; writes go through here.
   */
  private changeL2(
    operation: string,
    keyOrPattern: CacheKey | string,
    call: () => Promise<unknown>,
    payloadBytes = 0,
  ): Promise<unknown> {
    return this.runL2<unknown>(operation, keyOrPattern, call, NOT_APPLIED, payloadBytes);
  }

  /** Record whether a delete of `storageKey` reached L2. */
  private noteL2Change(storageKey: K, applied: boolean): void {
    if (applied) this.l2Repair.delete(storageKey);
    else {
      this.l2Repair.mark(storageKey);
      this.scheduleRepair();
    }
  }

  /**
   * Retry failed L2 changes every REPAIR_INTERVAL_MS, but only while some are left. A pending
   * timer keeps serverless hosts awake and billed (a Durable Object cannot hibernate while a
   * setInterval is set), so a clean cache never holds one.
   */
  private scheduleRepair(): void {
    if (
      this.closed ||
      this.l2 === undefined ||
      this.repairTimer !== undefined ||
      this.l2Repair.clean
    )
      return;
    this.repairTimer = setInterval(() => void this.repairL2(), REPAIR_INTERVAL_MS);
    this.repairTimer.unref?.();
  }

  /** Clear the repair timer once nothing is left to repair. */
  private stopRepairIfClean(): void {
    if (this.repairTimer === undefined || !this.l2Repair.clean) return;
    clearInterval(this.repairTimer);
    this.repairTimer = undefined;
  }

  /**
   * Whether L2 may be read for `storageKey`. A key whose last change failed
   * is deleted from L2 first; only once that succeeds is it read again.
   */
  private async repairBeforeRead(storageKey: K): Promise<boolean> {
    if (this.l2Repair.has(storageKey) && (await this.removeForRepair(storageKey))) {
      this.l2Repair.delete(storageKey);
    }
    return this.l2Repair.readable(storageKey);
  }

  /** Delete a key a failed change may have left in L2; whether that succeeded. */
  private async removeForRepair(storageKey: K): Promise<boolean> {
    const removed = landed(
      await this.changeL2(
        'repair',
        storageKey,
        () => this.l2?.delete(storageKey) ?? Promise.resolve(),
      ),
    );
    if (removed) this.announceRepaired(storageKey);
    return removed;
  }

  /**
   * Tell peers to drop a key whose old value was just removed from L2: one
   * may have read it back between L2 returning and this repair. With
   * versioning, reads already moved to the key's next generation.
   */
  private announceRepaired(storageKey: K): void {
    if (this.closed || this.options.eventBus === undefined) return;
    if (this.options.versioning?.enabled === true) return;
    void this.publishKeyInvalidation(storageKey);
  }

  /** Retry, in the background, the L2 deletes that failed. */
  private async repairL2(): Promise<void> {
    if (this.l2Repair.clean) this.stopRepairIfClean();
    if (this.closed || this.repairing || this.l2Repair.clean) return;
    this.repairing = true;
    try {
      await this.repairL2Now();
    } finally {
      this.repairing = false;
      this.stopRepairIfClean();
    }
  }

  private async repairL2Now(): Promise<void> {
    const unavailable = (removed: boolean) => {
      if (!removed) throw new Error('L2 is still unavailable');
    };
    await this.l2Repair.repairPatterns(async (pattern) => {
      unavailable(
        landed(
          await this.changeL2('deleteByPattern', pattern, () =>
            this.l2 === undefined ? Promise.resolve() : this.l2.deleteByPattern(pattern),
          ),
        ),
      );
      if (this.options.eventBus !== undefined) {
        void this.publishInvalidation({
          id: createEventId(),
          type: 'pattern',
          pattern,
          source: this.source,
          ts: Date.now(),
        });
      }
    });
    await this.l2Repair.repairSome((storageKey) =>
      this.removeForRepair(storageKey).then(unavailable),
    );
  }

  private inflightDisabled(options: CacheOptions): boolean {
    return options.inflight?.enabled === false || this.options.inflight?.enabled === false;
  }

  private originLoadEnabled(options: CacheOptions): boolean {
    return options.originLoad?.enabled !== false && this.options.originLoad?.enabled !== false;
  }

  /**
   * Opt-out. `loadWithDistributedLock` already falls through when L2 cannot
   * lock, so this costs a single-process cache nothing.
   */
  private distributedLockEnabled(options: CacheOptions): boolean {
    return (
      options.distributedLock?.enabled !== false && this.options.distributedLock?.enabled !== false
    );
  }

  private canTrackNewInflight(): boolean {
    const maxEntries = this.options.inflight?.maxEntries ?? DEFAULT_INFLIGHT_MAX_ENTRIES;

    return maxEntries === undefined || (maxEntries > 0 && this.inflight.size < maxEntries);
  }

  private reserveInflight(key: K): number | undefined {
    if (!this.canTrackNewInflight()) return undefined;
    const bytes = this.keyMetadataBytes(key);
    if (this.inflightBytes + bytes > MAX_AUXILIARY_MAP_BYTES) return undefined;
    if (this.memoryBudget && !this.memoryBudget.tryReserve(bytes, 'coordination-metadata'))
      return undefined;
    this.inflightBytes += bytes;
    return bytes;
  }

  /**
   * Join a load already in progress. The follower receives the leader's own
   * promise and is counted on the entry; the count is released in bulk when the
   * load settles, so joining allocates nothing.
   */
  private joinInflight(
    key: K,
    entry: InflightEntry<K, V>,
    options: CacheOptions,
  ): Promise<V | undefined> {
    const maxWaiters = Math.min(this.maxWaiters, options.inflight?.maxWaiters ?? this.maxWaiters);
    if (this.activeFollowers >= maxWaiters || !this.reserveFollowerBlock()) {
      this.rejectedFollowers += 1;
      return Promise.reject(new InflightOverloadError(key));
    }
    this.activeFollowers += 1;
    this.followerBytes += FOLLOWER_METADATA_BYTES;
    (entry as TrackedInflight<K, V>).followers += 1;
    return entry.promise;
  }

  /** Reserve another block of follower metadata when the current one is full. */
  private reserveFollowerBlock(): boolean {
    if (this.activeFollowers % FOLLOWER_BLOCK !== 0 || !this.memoryBudget) return true;
    return this.memoryBudget.tryReserve(
      FOLLOWER_BLOCK * FOLLOWER_METADATA_BYTES,
      'coordination-metadata',
    );
  }

  /** Release every follower of a settled load, and the blocks they no longer need. */
  private releaseFollowers(entry: TrackedInflight<K, V>): void {
    const count = entry.followers;
    if (count === 0) return;
    entry.followers = 0;
    const blocksBefore = Math.ceil(this.activeFollowers / FOLLOWER_BLOCK);
    this.activeFollowers -= count;
    this.followerBytes -= count * FOLLOWER_METADATA_BYTES;
    const blocksAfter = Math.ceil(this.activeFollowers / FOLLOWER_BLOCK);
    if (blocksBefore > blocksAfter) {
      this.memoryBudget?.release(
        (blocksBefore - blocksAfter) * FOLLOWER_BLOCK * FOLLOWER_METADATA_BYTES,
        'coordination-metadata',
      );
    }
  }

  /** Report a follower joining a load, building the event only when someone listens. */
  private reportInflightReuse(key: K): void {
    if (this.hasEventListeners()) this.emit({ type: 'inflight:reuse', key });
    if (this.log.debugEnabled) this.log.debug('cache inflight reuse', { key });
  }

  /** Forget the load in flight for `key`; with `expected`, only if it is still that one. */
  private removeInflight(key: K, expected?: InflightEntry<K, V>): void {
    const entry = this.inflight.get(key);
    if (!entry || (expected !== undefined && entry !== expected)) return;
    this.inflight.delete(key);
    this.inflightBytes -= entry.bytes;
    this.memoryBudget?.release(entry.bytes, 'coordination-metadata');
  }

  private clearInflight(): void {
    this.memoryBudget?.release(this.inflightBytes, 'coordination-metadata');
    this.inflightBytes = 0;
    this.inflight.clear();
  }

  private getInflightTtlMs(options: CacheOptions): number | undefined {
    const explicit = options.inflight?.ttlMs ?? this.options.inflight?.ttlMs;
    if (explicit !== undefined) return explicit;
    const hardMs =
      options.timeouts?.hardMs ?? this.options.timeouts?.hardMs ?? DEFAULT_LOADER_HARD_TIMEOUT_MS;
    const waitMs =
      this.distributedLockEnabled(options) && supportsDistributedLock(this.l2)
        ? this.getLockWaitTimeoutMs(options)
        : 0;
    // Keep local callers together throughout the default wait + loader budget.
    return Math.max(DEFAULT_INFLIGHT_TTL_MS, waitMs + hardMs + DEFAULT_LOCK_POLL_MS);
  }

  private getLockWaitTimeoutMs(options: CacheOptions): number {
    const lockTtlMs =
      options.distributedLock?.ttlMs ?? this.options.distributedLock?.ttlMs ?? DEFAULT_LOCK_TTL_MS;
    const hardMs =
      options.timeouts?.hardMs ?? this.options.timeouts?.hardMs ?? DEFAULT_LOADER_HARD_TIMEOUT_MS;
    const pollMs =
      options.distributedLock?.pollMs ??
      this.options.distributedLock?.pollMs ??
      DEFAULT_LOCK_POLL_MS;
    return (
      options.distributedLock?.waitTimeoutMs ??
      this.options.distributedLock?.waitTimeoutMs ??
      Math.max(lockTtlMs, hardMs) + pollMs
    );
  }

  /**
   * When a load in flight stops being shared, on the coarse monotonic clock:
   * every caller that joins a load checks it, and reading that clock costs
   * almost nothing where `Date.now()` costs a system call's worth.
   */
  private getInflightExpiresAt(options: CacheOptions): number | undefined {
    const ttlMs = this.getInflightTtlMs(options);
    return ttlMs === undefined ? undefined : coarseNow() + ttlMs;
  }

  private isInflightExpired(entry: InflightEntry<K, V>): boolean {
    return entry.expiresAt !== undefined && entry.expiresAt <= coarseNow();
  }

  /**
   * Start `loader` on the next microtask and settle with its value, within
   * the soft timeout (only when a fail-safe snapshot could answer instead)
   * and the hard timeout. `release` frees the origin slot when the loader
   * itself settles, which may be after a timeout gave up on it.
   */
  private runLoaderWithTimeouts(
    key: K,
    loader: CacheLoader<V>,
    controller: AbortController,
    options: CacheOptions,
    release?: () => void,
  ): Promise<V | undefined> {
    const signal = controller.signal;
    let loaderPromise = Promise.resolve().then(() => {
      signal.throwIfAborted();
      return loader({ signal });
    });
    if (release !== undefined) {
      loaderPromise = loaderPromise.then(
        (value) => {
          release();
          return value;
        },
        (error: unknown) => {
          release();
          throw error;
        },
      );
    }

    // A soft timeout applies only when a fail-safe snapshot could answer instead.
    const softMs = options.timeouts?.softMs ?? this.options.timeouts?.softMs;
    const soft =
      softMs !== undefined && this.failSafeEnabled(options) && this.getStale(key) !== undefined;
    const timeoutMs = soft
      ? softMs
      : (options.timeouts?.hardMs ??
        this.options.timeouts?.hardMs ??
        DEFAULT_LOADER_HARD_TIMEOUT_MS);
    const reason: LoaderTimeoutReason = soft ? 'soft-timeout' : 'hard-timeout';
    return withTimeout(loaderPromise, timeoutMs, signal, isCacheClosed, () => {
      controller.abort();
      this.emit({ type: 'loader:timeout', key, timeoutMs });
      return new LoaderTimeoutError(reason);
    });
  }

  /**
   * Keep a snapshot of the value for fail-safe reads after it leaves the cache.
   *
   * @param reusable Encoded bytes of `value`, to avoid encoding it again.
   * @param shared True when `reusable` is immutable and owned by the built-in
   *   L1. The snapshot then references those bytes instead of copying them, and
   *   refreshing an unchanged snapshot is a single timestamp update.
   */
  /**
   * @param reusable The value's record, to avoid encoding it again: bytes, or
   *   a one-byte string holding them, as the built-in L1 keeps small records.
   * @param shared True when `reusable` is the built-in L1's own record, which
   *   is never modified, so the snapshot may refer to it instead of a copy.
   */
  private rememberStale(
    key: K,
    value: V,
    options: CacheOptions,
    reusable?: Uint8Array | string,
    shared = false,
  ): void {
    if (this.closed || !this.versionedCacheSafe() || !this.failSafeEnabled(options)) {
      return;
    }
    const staleTtlMs = this.staleTtlMs(options);
    if (staleTtlMs <= 0) return;
    const expiresAt = coarseNow() + staleTtlMs;

    const shareable = shared && reusable !== undefined;
    if (shareable && this.stale.refresh(key, reusable, expiresAt)) return;

    let encoded: Uint8Array | string;
    try {
      encoded = reusable ?? encodeWithStats(value).buffer;
    } catch {
      this.stale.remove(key);
      return;
    }
    // A string is immutable, and bytes from the built-in L1 are exact-size,
    // unpooled and never written again, so both can be shared. Anything else
    // gets an owned copy so a small view cannot keep a larger allocation
    // alive or be changed by its owner.
    const owned =
      typeof encoded === 'string' ? encoded : shareable ? (encoded as Buffer) : ownedCopy(encoded);
    this.stale.store(
      key,
      owned,
      undefined,
      typeof encoded === 'string' ? encoded.length : encoded.byteLength,
      expiresAt,
      this.failSafeLimits(options),
    );
  }

  /**
   * Keep a fail-safe snapshot after a write, promotion or peer update. In L1
   * `reference` mode the snapshot is the object L1 now holds; otherwise it is
   * the encoded bytes.
   */
  private snapshotForFailSafe(
    key: K,
    storageKey: K,
    value: V,
    options: CacheOptions,
    encoded: Uint8Array | undefined,
  ): void {
    const local = this.syncL1;
    // The L1 holds the value and will hand over a snapshot when it leaves.
    if (this.l1RetainsFailSafe && local?.hasSync(storageKey)) {
      this.removeStale(key);
      return;
    }
    if (this.referenceL1 && local !== undefined) {
      this.rememberStaleReference(
        key,
        value,
        local.payloadBytesOf(storageKey) || (encoded?.byteLength ?? 0),
      );
      return;
    }
    this.rememberStale(key, value, options, encoded);
  }

  /**
   * Reference-mode fail-safe snapshot: keep the stored object itself. Refreshing
   * an unchanged snapshot is a single timestamp update.
   */
  private rememberStaleReference(key: K, value: V, payloadBytes: number): void {
    const options = this.options;
    if (this.closed || !this.versionedCacheSafe() || !this.failSafeEnabled(options)) return;
    const staleTtlMs = this.staleTtlMs(options);
    if (staleTtlMs <= 0) return;
    const expiresAt = coarseNow() + staleTtlMs;
    if (this.stale.refresh(key, value, expiresAt)) return;
    this.stale.store(key, undefined, value, payloadBytes, expiresAt, this.failSafeLimits(options));
  }

  /**
   * Take over the built-in L1's removal hook, so fail-safe snapshots are made
   * when values leave L1 instead of on every hit. Not used with versioning
   * (storage keys then differ from cache keys) or when another cache already
   * owns the hook on a shared store.
   */
  private installL1RemovalListener(): boolean {
    const local = this.syncL1;
    if (local === undefined || this.options.versioning?.enabled === true) return false;
    if (local[removalListener] !== undefined) return false;
    local[removalListener] = (key, stored, payloadBytes, expiresAt, reason, tagged) => {
      if (!tagged) this.retainLeavingL1Value(key, stored, payloadBytes, expiresAt, reason);
    };
    return true;
  }

  /**
   * A value left L1. Keep it as a fail-safe snapshot when it expired or was
   * evicted by the entry limit. Never after a delete or invalidation, never
   * when it was reclaimed to free bytes (keeping it would free nothing), and
   * never while memory is under pressure.
   *
   * An expired value stays usable for `staleTtlMs` past its expiry; an evicted
   * one for `staleTtlMs` from now. Snapshots share the L1's immutable bytes or
   * object, so nothing is copied.
   */
  private retainLeavingL1Value(
    key: K,
    stored: unknown,
    payloadBytes: number,
    expiresAt: number,
    reason: RemovalReason,
  ): void {
    if (reason !== 'expired' && reason !== 'evicted') return;
    const options = this.options;
    if (this.closed || !this.invalidationTrusted || !this.failSafeEnabled(options)) return;
    if (this.memoryBudget !== undefined && this.memoryBudget.pressureState !== 'normal') return;
    const staleTtlMs = this.staleTtlMs(options);
    if (staleTtlMs <= 0) return;
    const clock = coarseNow();
    const usableUntil = Math.min(expiresAt, clock) + staleTtlMs;
    if (usableUntil <= clock) {
      this.stale.remove(key);
      return;
    }
    this.stale.store(
      key,
      this.referenceL1 ? undefined : (stored as Buffer | string),
      stored,
      payloadBytes,
      usableUntil,
      this.failSafeLimits(options),
    );
  }

  /** Fail-safe limits for one operation: per-call options, then the cache's, then defaults. */
  private failSafeLimits(options: CacheOptions): SnapshotLimits {
    // Options without fail-safe settings of their own resolve to the cache's.
    if (options === this.options || options.failSafe === undefined) {
      this.ownFailSafeLimits ??= this.resolveFailSafeLimits(this.options);
      return this.ownFailSafeLimits;
    }
    return this.resolveFailSafeLimits(options);
  }

  private resolveFailSafeLimits(options: CacheOptions): SnapshotLimits {
    return {
      maxEntries:
        options.failSafe?.maxEntries ??
        this.options.failSafe?.maxEntries ??
        DEFAULT_FAIL_SAFE_MAX_ENTRIES,
      maxBytes:
        options.failSafe?.maxBytes ??
        this.options.failSafe?.maxBytes ??
        DEFAULT_FAIL_SAFE_MAX_BYTES,
    };
  }

  private staleTtlMs(options: CacheOptions): number {
    return (
      options.failSafe?.staleTtlMs ?? this.options.failSafe?.staleTtlMs ?? DEFAULT_STALE_TTL_MS
    );
  }

  private getStale(key: K): V | undefined {
    if (this.closed || !this.versionedCacheSafe() || !this.invalidationTrusted) return undefined;
    const entry = this.stale.get(key, coarseNow());
    if (entry === undefined) return undefined;
    if (entry.encoded === undefined) return entry.value as V;
    return this.decodeValue(
      typeof entry.encoded === 'string' ? Buffer.from(entry.encoded, 'latin1') : entry.encoded,
    );
  }

  private decodeValue(encoded: Uint8Array): V | undefined {
    const result = decodeCacheRecord(encoded, this.options.decodeLimits);
    return result.hit ? (result.value as V) : undefined;
  }

  private removeStale(key: K): void {
    this.stale.remove(key);
  }

  private clearStale(): void {
    this.stale.clear();
  }

  private isEncodedStore(store: CacheStore<K, V> | undefined): store is EncodedCacheStore<K, V> {
    return (
      (store as Partial<EncodedCacheStore<K, V>> | undefined)?.encodedFormat ===
        'lazy-layers-hc1' &&
      typeof (store as Partial<EncodedCacheStore<K, V>> | undefined)?.setEncoded === 'function' &&
      typeof (store as Partial<EncodedCacheStore<K, V>> | undefined)?.getEncoded === 'function'
    );
  }

  private layerCodecOptions(options: CacheOptions, level: CacheLevel): CacheCodecOptions {
    return options.levels?.[level]?.codec ?? this.options.levels?.[level]?.codec ?? NO_CODEC;
  }

  private sameLayerCodecPolicy(
    options: CacheOptions,
    left: CacheLevel,
    right: CacheLevel,
  ): boolean {
    const leftCodec = this.layerCodecOptions(options, left);
    const rightCodec = this.layerCodecOptions(options, right);
    // The common case, checked on every write: the same object, or no policy on either.
    if (leftCodec === rightCodec) return true;
    try {
      return JSON.stringify(leftCodec) === JSON.stringify(rightCodec);
    } catch {
      // A malformed policy is rejected by the serializer when it is selected;
      // do not reuse bytes across tiers when equality cannot be established.
      return false;
    }
  }

  private tryEncodeForLayer(
    value: V,
    options: CacheOptions,
    level: CacheLevel,
  ): Buffer | undefined {
    try {
      return encodeWithStats(value, this.layerCodecOptions(options, level)).buffer;
    } catch {
      return undefined;
    }
  }

  private getAtomicPublisher(
    store: CacheStore<K, V> | undefined,
  ): (CacheStore<K, V> & AtomicPublishStore<K>) | undefined {
    const capability = store as Partial<AtomicPublishStore<K>> | undefined;
    // The method alone is not enough to claim the stronger lease/fence
    // contract. Third-party stores must opt in explicitly so an old adapter
    // cannot accidentally publish stale loader results through the new path.
    return capability?.atomicPublicationSupported === true &&
      typeof capability.publishIfOwner === 'function'
      ? (store as CacheStore<K, V> & AtomicPublishStore<K>)
      : undefined;
  }

  /**
   * Write a value to L1, reusing `encoded` when given. Every caller passes bytes
   * this package encoded or has already decoded successfully, so the built-in
   * store may skip validating them on later reads. In `reference` mode the
   * value itself is stored and `encoded` only supplies its size.
   */
  /**
   * Write `value` to L1. Returns a promise only when the write has not
   * finished on return: the built-in L1 commits in place, so callers on the
   * hot path do not pay for a promise they would only wait on.
   */
  private writeL1(
    storageKey: K,
    value: V,
    options: CacheOptions,
    encoded?: Uint8Array,
  ): Promise<void> | undefined {
    const local = this.syncL1;
    if (local !== undefined) {
      if (this.referenceL1) {
        local[storeReference](storageKey, value, options, encoded?.byteLength);
        return undefined;
      }
      if (encoded) {
        local[storeTrustedEncoded](storageKey, encoded, options);
        return undefined;
      }
      return local.set(storageKey, value, options);
    }
    if (encoded && this.isEncodedStore(this.l1))
      return this.l1.setEncoded(storageKey, encoded, options);
    return this.l1?.set(storageKey, value, options);
  }

  private async promoteToL1(
    key: K,
    storageKey: K,
    value: V,
    options: CacheOptions,
    reusable?: { buffer: Buffer; ttlRemainingMs: number },
    invalidateOnBypass = false,
    stamp?: TagStamp,
  ): Promise<boolean> {
    if (!this.l1) return false;
    // Only the built-in L1 keeps tags.
    if (stamp !== undefined && this.syncL1 === undefined) return false;
    const promotionStarted = performance.now();
    // Reuse L2 bytes only when both tiers deliberately selected the same
    // representation. An explicit L1 policy must not inherit compression or
    // JSON choices made for L2 during promotion.
    let encoded =
      reusable && this.sameLayerCodecPolicy(options, 'L1', 'L2') ? reusable.buffer : undefined;
    if (!encoded && this.isEncodedStore(this.l1) && !this.referenceL1) {
      encoded = this.tryEncodeForLayer(value, options, 'L1');
      if (!encoded) {
        if (invalidateOnBypass) await this.l1.delete(storageKey);
        return false;
      }
    }
    const bytes = encoded
      ? encoded.byteLength + Buffer.byteLength(String(storageKey)) * 2 + 160
      : 0;
    if (this.memoryBudget && !this.memoryBudget.permitsPromotion(bytes)) {
      if (invalidateOnBypass) await this.l1.delete(storageKey);
      const reason =
        this.memoryBudget.snapshot().pressureState === 'normal' ? 'budget' : 'pressure';
      this.emit({ type: 'promotion:bypassed', key, reason, bytes: encoded?.byteLength });
      return false;
    }
    const remaining =
      reusable && reusable.ttlRemainingMs >= 0
        ? reusable.ttlRemainingMs - (performance.now() - promotionStarted)
        : undefined;
    if (remaining !== undefined && remaining <= 0) {
      if (invalidateOnBypass) await this.l1.delete(storageKey);
      return false;
    }
    let promotionOptions = options;
    if (remaining !== undefined) {
      const ttlMs = Math.min(
        options.levels?.L1?.ttlMs ?? options.ttlMs ?? DEFAULT_CACHE_TTL_MS,
        remaining,
      );
      promotionOptions = {
        ...options,
        ttlMs,
        levels: { ...options.levels, L1: { ...options.levels?.L1, ttlMs } },
      };
    }
    await this.writeL1Tagged(storageKey, value, promotionOptions, encoded, stamp);
    if (remaining !== undefined) this.recordRefreshTime(storageKey, options, remaining);
    return this.syncL1 !== undefined ? this.syncL1.hasSync(storageKey) : true;
  }

  /** Opt-out. Serving a slightly stale value beats serving an error. */
  private failSafeEnabled(options: CacheOptions): boolean {
    return options.failSafe?.enabled !== false && this.options.failSafe?.enabled !== false;
  }

  private hasNegative(key: K): boolean {
    if (this.negative.size === 0) return false;
    if (this.closed || !this.versionedCacheSafe() || !this.invalidationTrusted) return false;
    return this.negative.has(key, Date.now());
  }

  private setNegative(key: K, options: CacheOptions): void {
    if (this.closed || !this.versionedCacheSafe() || !this.invalidationTrusted) return;
    if (options.negativeCache?.enabled === false || this.options.negativeCache?.enabled === false) {
      return;
    }
    const ttlMs =
      options.negativeCache?.ttlMs ?? this.options.negativeCache?.ttlMs ?? DEFAULT_NEGATIVE_TTL_MS;
    if (ttlMs <= 0) return;
    const maxEntries =
      options.negativeCache?.maxEntries ??
      this.options.negativeCache?.maxEntries ??
      DEFAULT_NEGATIVE_MAX_ENTRIES;
    if (this.negative.remember(key, Date.now() + ttlMs, this.keyMetadataBytes(key), maxEntries)) {
      this.emit({ type: 'negative:set', key, ttlMs });
    }
  }

  private removeNegative(key: K): void {
    this.negative.remove(key);
  }

  private clearNegative(): void {
    this.negative.clear();
  }

  private toStorageKey(key: K): K {
    if (this.options.versioning?.enabled !== true) {
      return key;
    }

    return `${String(key)}::v${this.getGeneration(String(key))}` as K;
  }

  private getGeneration(key: string): number {
    return this.generations.get(key) ?? 0;
  }

  private advanceGenerationAfterDelete(key: string, generation?: number): void {
    const currentGeneration = this.getGeneration(key);

    if (generation !== undefined) {
      this.storeGeneration(key, Math.max(currentGeneration, generation));
      return;
    }

    this.storeGeneration(key, currentGeneration + 1);
  }

  private advanceGenerationAfterRemoteSet(key: string, generation?: number): void {
    if (generation === undefined) {
      return;
    }

    this.storeGeneration(key, Math.max(this.getGeneration(key), generation));
  }

  private storeGeneration(key: string, generation: number): void {
    const bytes = this.keyMetadataBytes(key);
    if (
      !Number.isSafeInteger(generation) ||
      generation < 0 ||
      (!this.generations.has(key) &&
        (this.generations.size >= MAX_GENERATION_ENTRIES ||
          this.generationBytes + bytes > MAX_GENERATION_BYTES ||
          (this.memoryBudget && !this.memoryBudget.tryReserve(bytes, 'coordination-metadata'))))
    ) {
      void this.saturateGenerationTracking('budget-or-invalid-generation').catch((error) =>
        this.log.error('failed to clear L1 after generation saturation', { error }),
      );
      return;
    }
    if (!this.generations.has(key)) this.generationBytes += bytes;
    this.generations.set(key, generation);
  }

  private saturateGenerationTracking(
    reason: 'budget-or-invalid-generation' | 'remote-generation-regression',
  ): Promise<void> {
    if (this.generationTrackingSaturated) return Promise.resolve();
    this.generationTrackingSaturated = true;
    this.mutationEpoch += 1;
    this.clearInflight();
    this.clearNegative();
    this.clearStale();
    this.log.debug('generation tracking unsafe; versioned cache requires recreation', {
      reason,
      generationEntries: this.generations.size,
      generationBytes: this.generationBytes,
      versioned: this.options.versioning?.enabled === true,
    });
    return this.l1?.deleteByPattern('*') ?? Promise.resolve();
  }

  private generationForEvent(key: string): number | undefined {
    return this.generationTrackingSaturated && !this.generations.has(key)
      ? undefined
      : this.getGeneration(key);
  }

  private versionedCacheSafe(): boolean {
    return this.options.versioning?.enabled !== true || !this.generationTrackingSaturated;
  }

  private ensureOpen(): void {
    if (this.closed) throw new CacheClosedError();
  }

  /**
   * Note the start of work on `key`: a load, a read from L2, or, with
   * `mutate`, a write or delete, which supersedes all work already noted.
   */
  private observeKey(key: K, mutate = false, pending?: PendingMutation): MutationGuard<K> {
    const revisions = this.keyRevisions;
    const bucket = revisions.bucketOf(key);
    if (mutate && this.pendingCount !== 0) {
      for (let older = this.pendingByBucket[bucket]; older !== undefined; older = older.older) {
        if (older.key === key) older.superseded = true;
      }
    }
    return {
      key,
      bucket,
      revision: mutate ? revisions.bump(bucket) : revisions.read(bucket),
      epoch: this.mutationEpoch,
      storageKey: this.toStorageKey(key),
      pending,
    };
  }

  /**
   * Start an explicit `set` or `delete` of `key`: it supersedes all work
   * already noted for the key, and is itself superseded only by a later
   * change of the same key. Pair with {@link endMutation}.
   */
  private beginMutation(key: K): MutationGuard<K> & { pending: PendingMutation } {
    const pending: PendingMutation = {
      key,
      superseded: false,
      overwritten: false,
      older: undefined,
    };
    // Observed before it is registered, so it does not supersede itself.
    const guard = this.observeKey(key, true, pending) as MutationGuard<K> & {
      pending: PendingMutation;
    };
    pending.older = this.pendingByBucket[guard.bucket];
    this.pendingByBucket[guard.bucket] = pending;
    this.pendingCount += 1;
    return guard;
  }

  private endMutation(guard: MutationGuard<K>): void {
    const pending = guard.pending;
    if (pending === undefined) return;
    const latest = this.pendingByBucket[guard.bucket];
    if (latest === pending) {
      this.pendingByBucket[guard.bucket] = pending.older;
    } else {
      // A later change in the bucket is still in progress: unlink this one.
      let newer = latest;
      while (newer !== undefined && newer.older !== pending) newer = newer.older;
      if (newer === undefined) return;
      newer.older = pending.older;
    }
    this.pendingCount -= 1;
  }

  /** A set is sending its value to L2: older deletes of the key must no longer remove it. */
  private markOverwritten(guard: MutationGuard<K>): void {
    for (let older = guard.pending?.older; older !== undefined; older = older.older) {
      if (older.key === guard.key) older.overwritten = true;
    }
  }

  private isCurrent(guard: MutationGuard<K>): boolean {
    return (
      !this.closed &&
      this.versionedCacheSafe() &&
      !guard.signal?.aborted &&
      guard.epoch === this.mutationEpoch &&
      (guard.pending !== undefined
        ? !guard.pending.superseded
        : guard.revision === this.keyRevisions.read(guard.bucket))
    );
  }

  private keyMetadataBytes(key: CacheKey): number {
    // V8 stores a key with at most two bytes per character.
    return (typeof key === 'string' ? key.length : String(key).length) * 2 + 96;
  }

  private discardObsoleteL1(storageKey: K): Promise<void> | undefined {
    // Built-in MemoryStore commits before yielding: a newer mutation already
    // superseded that insertion. Deleting here could remove the newer value.
    // Arbitrary asynchronous adapters cannot offer that local commit ordering;
    // conservative eviction prevents their late write from serving old data.
    if (!(this.l1 instanceof MemoryStore)) return this.l1?.delete(storageKey);
    return undefined;
  }

  isInvalidationTrusted(): boolean {
    return this.invalidationTrusted;
  }

  private markInvalidationUntrusted(): void {
    this.invalidationRevision += 1;
    this.invalidationTrusted = false;
    this.mutationEpoch += 1;
    this.clearInflight();
    this.clearNegative();
    this.clearStale();
    this.forgetTagTokens();
    // Memory is kept, unread, when it can be brought up to date on recovery:
    // by replayed events or by a sync.
    if (!this.keepsMemoryThroughOutage()) {
      void this.l1
        ?.deleteByPattern('*')
        .catch((error) => this.log.error('failed to flush untrusted L1', { error }));
    }
    this.emit({ type: 'invalidation:untrusted' });
  }

  private async restoreInvalidationTrust(): Promise<void> {
    const revision = this.invalidationRevision;
    this.mutationEpoch += 1;
    this.clearInflight();
    this.clearNegative();
    this.clearStale();
    const gap = this.replayGap;
    this.replayGap = false;
    if (this.busReplays() && !gap && this.trustedOnce) {
      // Every missed invalidation was replayed before `subscribed`: memory is current.
    } else if (this.syncOnRecovery() && this.trustedOnce) {
      const report = await this.runSync('recovery', Number.POSITIVE_INFINITY);
      // Entries that could not be checked must not be trusted.
      if (!report.complete) await this.l1?.deleteByPattern('*');
    } else {
      await this.l1?.deleteByPattern('*');
    }
    if (
      revision !== this.invalidationRevision ||
      this.closed ||
      this.lastBusStatus === 'connecting' ||
      this.lastBusStatus === 'disconnected' ||
      this.lastBusStatus === 'error'
    )
      return;
    this.invalidationTrusted = true;
    this.trustedOnce = true;
    this.emit({ type: 'invalidation:trusted' });
  }

  private busReplays(): boolean {
    return this.options.eventBus?.replaysMissedEvents === true;
  }

  private keepsMemoryThroughOutage(): boolean {
    return this.busReplays() || this.syncOnRecovery();
  }

  /**
   * Compare in-process memory with the shared layer now: keep identical
   * entries, remove the rest. Resolves with what was done; never rejects.
   * Without an encoded shared layer there is nothing to compare with, and
   * the report says so with `checked: 0`.
   */
  async sync(): Promise<SyncReport> {
    this.ensureOpen();
    return this.runSync('manual', Number.POSITIVE_INFINITY);
  }

  private startPeriodicSync(sync: SyncOptions | undefined): void {
    if (sync === undefined) return;
    for (const [name, value, min] of [
      ['sync.intervalMs', sync.intervalMs, 1_000],
      ['sync.maxKeysPerRun', sync.maxKeysPerRun, 1],
      ['sync.concurrency', sync.concurrency, 1],
    ] as const) {
      if (
        value !== undefined &&
        (!Number.isSafeInteger(value) || value < min || value > 2 ** 31 - 1)
      ) {
        throw new RangeError(`${name} must be a whole number of at least ${min}`);
      }
    }
    if (sync.intervalMs === undefined || !this.canSync()) return;
    const maxKeys = sync.maxKeysPerRun ?? 10_000;
    this.syncTimer = setInterval(() => {
      // Untrusted memory is synced in full on recovery; skip until then.
      if (this.closed || !this.invalidationTrusted || this.syncRun !== undefined) return;
      void this.runSync('interval', maxKeys);
    }, sync.intervalMs);
    this.syncTimer.unref?.();
  }

  /** Whether recovery compares memory with the shared layer instead of emptying it. */
  private syncOnRecovery(): boolean {
    return this.options.sync?.onRecovery === true && this.canSync();
  }

  private canSync(): boolean {
    return this.syncL1 !== undefined && this.isEncodedStore(this.l2);
  }

  /** Run one sync after any running one, so runs never overlap. */
  private async runSync(reason: SyncReport['reason'], maxKeys: number): Promise<SyncReport> {
    while (this.syncRun !== undefined) await this.syncRun;
    const run = this.syncMemory(reason, maxKeys).finally(() => {
      this.syncRun = undefined;
    });
    this.syncRun = run;
    return run;
  }

  private async syncMemory(reason: SyncReport['reason'], maxKeys: number): Promise<SyncReport> {
    const started = performance.now();
    const report: SyncReport = {
      reason,
      checked: 0,
      kept: 0,
      dropped: 0,
      failed: 0,
      complete: true,
      durationMs: 0,
    };
    const memory = this.syncL1;
    const shared = this.l2;
    if (memory !== undefined && shared !== undefined && this.isEncodedStore(shared)) {
      const full = !Number.isFinite(maxKeys);
      if (!full && this.syncCursor === undefined) this.syncCursor = memory.keysIterator();
      const keys = full ? memory.keysIterator() : (this.syncCursor as Iterator<K>);
      const concurrency = this.options.sync?.concurrency ?? 16;
      let failuresInRow = 0;
      const check = async (key: K): Promise<void> => {
        const local = memory.peekEncoded(key);
        if (local === undefined) return;
        report.checked += 1;
        const remote = await this.runL2<{ buffer: Buffer } | undefined | typeof SYNC_READ_FAILED>(
          'get',
          key,
          () => shared.getEncoded(key),
          SYNC_READ_FAILED,
        );
        if (remote === SYNC_READ_FAILED) {
          report.failed += 1;
          failuresInRow += 1;
          await memory.delete(key);
          return;
        }
        failuresInRow = 0;
        if (remote !== undefined && remote.buffer.equals(local)) {
          report.kept += 1;
          return;
        }
        await memory.delete(key);
        report.dropped += 1;
      };
      let budget = maxKeys;
      while (budget > 0) {
        if (this.closed || failuresInRow >= SYNC_MAX_CONSECUTIVE_FAILURES) {
          report.complete = false;
          break;
        }
        const batch: K[] = [];
        while (batch.length < concurrency && budget > 0) {
          const next = keys.next();
          if (next.done) break;
          batch.push(next.value);
          budget -= 1;
        }
        if (batch.length === 0) {
          if (!full) this.syncCursor = undefined;
          break;
        }
        await Promise.all(batch.map(check));
      }
    }
    report.durationMs = Math.round((performance.now() - started) * 1000) / 1000;
    this.emit({ type: 'sync:completed', ...report });
    if (report.dropped > 0 || report.failed > 0) {
      this.log.info('memory synced with the shared layer', { ...report });
    }
    return report;
  }

  protected emit(event: CacheEvent): void {
    // Called for every hit while anyone listens: no closure per handler. A
    // throw or an async rejection is logged and never reaches the caller.
    for (const handler of this.eventHandlers) {
      let result: unknown;
      try {
        result = handler(event);
      } catch (error) {
        this.reportHandlerError(event, error);
        continue;
      }
      if (isThenable(result)) {
        result.then(undefined, (error: unknown) => this.reportHandlerError(event, error));
      }
    }

    // Telemetry hook: a single boolean check unless an APM is subscribed.
    publishTelemetry(event);
  }

  private reportHandlerError(event: CacheEvent, error: unknown): void {
    callSafely(
      () => this.log.error('cache event handler failed', { event: event.type, error }),
      () => {},
    );
  }

  private hasSeenEvent(eventId: string): boolean {
    const seenAt = this.seenEvents.get(eventId);

    if (seenAt === undefined) {
      return false;
    }

    if (Date.now() - seenAt > this.getEventDedupeTtlMs()) {
      this.removeSeenEvent(eventId);
      return false;
    }

    return true;
  }

  private markEventSeen(eventId: string): void {
    const bytes = this.keyMetadataBytes(eventId);
    if (bytes > MAX_AUXILIARY_MAP_BYTES || this.getEventDedupeMaxEntries() === 0) return;
    this.removeSeenEvent(eventId);
    while (
      this.seenEvents.size >= this.getEventDedupeMaxEntries() ||
      this.seenEventBytes + bytes > MAX_AUXILIARY_MAP_BYTES
    ) {
      const oldestId = this.seenEvents.keys().next().value;

      if (oldestId === undefined) {
        return;
      }

      this.removeSeenEvent(oldestId);
    }
    if (this.memoryBudget && !this.memoryBudget.tryReserve(bytes, 'coordination-metadata')) return;
    this.seenEvents.set(eventId, Date.now());
    this.seenEventBytes += bytes;
  }

  private removeSeenEvent(eventId: string): void {
    if (!this.seenEvents.delete(eventId)) return;
    const bytes = this.keyMetadataBytes(eventId);
    this.seenEventBytes -= bytes;
    this.memoryBudget?.release(bytes, 'coordination-metadata');
  }

  private getEventDedupeMaxEntries(): number {
    return this.options.eventDedupeMaxEntries ?? 10_000;
  }

  private getEventDedupeTtlMs(): number {
    return this.options.eventDedupeTtlMs ?? 5 * 60_000;
  }

  private getActiveLevels(): CacheLevel[] {
    const levels: CacheLevel[] = [];

    if (this.l1) {
      levels.push('L1');
    }

    if (this.l2) {
      levels.push('L2');
    }

    return levels;
  }

  private getLegacyEventId(event: Parameters<EventBus['publish']>[0]): string {
    const suffix =
      event.type === 'del' || event.type === 'set' ? event.keys.join(',') : event.pattern;

    return `${event.source}:${event.ts}:${event.type}:${suffix}`;
  }

  private isStaleGeneration(source: string, key: string, generation?: number): boolean {
    if (generation === undefined) return false;
    // Every accepted remote mutation advances the same per-key maximum before
    // yielding. A second source/key map is redundant and duplicates large keys.
    void source;
    return generation < this.getGeneration(key);
  }

  private emitStaleInvalidation(event: DeleteEvent | SetEvent, eventId: string, key: K): void {
    const localGeneration = this.getGeneration(String(key));

    this.emit({
      type: 'invalidation:stale',
      eventId,
      eventType: event.type,
      key,
      generation: event.generation,
      localGeneration,
    });
    this.log.debug('event-bus invalidation ignored because generation is stale', {
      eventId,
      eventType: event.type,
      key,
      generation: event.generation,
      localGeneration,
    });
  }

  private async applyRemoteDelete(event: DeleteEvent, eventId: string): Promise<void> {
    // Process bounded event keys sequentially rather than allocating one
    // promise and local mutation per key at once.
    for (let index = 0; index < event.keys.length; index++) {
      if (this.closed) return;
      const rawKey = event.keys[index]!;
      const tag = tagOfKey(rawKey);
      if (tag !== undefined) {
        this.applyRemoteTagInvalidation(tag);
        continue;
      }
      const key = this.eventKey(rawKey, event.keyTypes?.[index]);

      if (this.isStaleGeneration(event.source, rawKey, event.generation)) {
        this.emitStaleInvalidation(event, eventId, key);
        if (this.options.versioning?.enabled === true) {
          // Delete generations are process-local and restart at zero. A lower
          // accepted delete can be a new mutation from a restarted peer. Scope
          // filtering has already run; never retain a higher-version value on
          // the assumption that this local counter is a durable global order.
          await this.saturateGenerationTracking('remote-generation-regression');
        }
        // Even unversioned caches keep delete counters for stale SET hints.
        // Those counters cannot justify retaining local data across a lower
        // delete from a restarted peer. Continue through exact/legacy eviction.
      }

      await this.deleteLocalOnly(key, event.generation);
      // A legacy event did not preserve the original key type. Deletion may
      // evict both aliases safely; payload priming must never guess a type.
      if (!event.keyTypes && String(Number(rawKey)) === rawKey && Number.isFinite(Number(rawKey))) {
        await this.deleteLocalOnly(Number(rawKey) as K, event.generation);
      }
    }
  }

  /**
   * Prime a peer's `set` hint from L2 without holding up the event stream.
   * Each key costs a read of L2; awaited one after another, those reads put
   * every later event behind them, deletes included, and under load the bus
   * fell seconds behind. The prime starts now, so it takes its guard before
   * any later event of the key and a later delete still fences it.
   */
  private primeInBackground(event: SetEvent, eventId: string): void {
    if (this.backgroundPrimes >= MAX_BACKGROUND_PRIMES) {
      this.dropForRemoteSet(event);
      return;
    }
    this.backgroundPrimes += 1;
    this.applyRemoteSet(event, eventId)
      .catch((error) => this.log.error('priming a peer set from L2 failed', { error }))
      .finally(() => {
        this.backgroundPrimes -= 1;
      });
  }

  /** The cheap answer to a peer's `set` hint: this server's copy of each key is dropped. */
  private dropForRemoteSet(event: SetEvent): void {
    for (const [index, rawKey] of event.keys.entries()) {
      if (this.isStaleGeneration(event.source, rawKey, event.generation)) continue;
      this.advanceGenerationAfterRemoteSet(rawKey, event.generation);
      const key = this.eventKey(rawKey, event.keyTypes?.[index]);
      const guard = this.observeKey(key, true);
      this.removeNegative(key);
      this.removeStale(key);
      void this.l1
        ?.delete(guard.storageKey)
        .catch((error) => this.log.error('dropping a peer-updated key failed', { error }));
    }
  }

  private async applyRemoteSet(event: SetEvent, eventId: string): Promise<void> {
    if (this.closed || !this.invalidationTrusted || !this.versionedCacheSafe()) return;
    if (this.generationTrackingSaturated && !this.l2) return;
    const localOptions: CacheOptions =
      event.ttlMs !== undefined ? { ...this.options, ttlMs: event.ttlMs } : this.options;

    for (let index = 0; index < event.keys.length; index++) {
      if (this.closed) return;
      const rawKey = event.keys[index]!;
      const key = this.eventKey(rawKey, event.keyTypes?.[index]);

      if (this.isStaleGeneration(event.source, rawKey, event.generation)) {
        this.emitStaleInvalidation(event, eventId, key);
        continue;
      }

      this.advanceGenerationAfterRemoteSet(rawKey, event.generation);
      const guard = this.observeKey(key, true);
      let value = event.value as V;
      let encoded: { buffer: Buffer; ttlRemainingMs: number } | undefined;
      if (this.l2) {
        // Peer events are hints when an authoritative shared tier exists.
        // Equal-generation late broadcasts must not install their old payload.
        const readStarted = performance.now();
        const authoritative = await this.runL2<V | undefined>(
          'prime-current',
          guard.storageKey,
          async () => {
            if (this.isEncodedStore(this.l2)) {
              encoded = await this.l2.getEncoded(guard.storageKey);
              return encoded ? this.decodeL2(encoded.buffer) : undefined;
            }
            return this.l2?.get(guard.storageKey) ?? Promise.resolve(undefined);
          },
          undefined,
        );
        if (encoded && encoded.ttlRemainingMs >= 0) {
          encoded.ttlRemainingMs = Math.max(
            0,
            encoded.ttlRemainingMs - (performance.now() - readStarted),
          );
        }
        if (authoritative === undefined) {
          if (!this.isCurrent(guard) || !this.invalidationTrusted) continue;
          await this.l1?.delete(guard.storageKey);
          this.removeNegative(key);
          this.removeStale(key);
          continue;
        }
        value = authoritative;
      }
      if (!this.isCurrent(guard) || !this.invalidationTrusted) continue;
      const promoted = await this.promoteToL1(
        key,
        guard.storageKey,
        value,
        localOptions,
        encoded,
        true,
      );
      if (
        !this.isCurrent(guard) ||
        !this.invalidationTrusted ||
        this.isStaleGeneration(event.source, rawKey, event.generation)
      ) {
        await this.discardObsoleteL1(guard.storageKey);
        continue;
      }
      this.snapshotForFailSafe(key, guard.storageKey, value, localOptions, encoded?.buffer);
      this.removeNegative(key);
      this.removeInflight(key);
      if (promoted) {
        this.emit({ type: 'set:received', key, level: 'L1' });
        this.log.debug('cache set:received', { key, level: 'L1' });
      }
    }
  }

  private eventKey(rawKey: string, type?: 'string' | 'number'): K {
    return (type === 'number' ? Number(rawKey) : rawKey) as K;
  }

  private shouldBroadcastSet(): boolean {
    if (!this.options.eventBus) {
      return false;
    }

    return this.options.broadcastSet !== false;
  }
}

export type LazyLayersCacheOptions<K extends CacheKey = string, V = unknown> = HybridCacheOptions<
  K,
  V
>;

export class LazyLayersCache<K extends CacheKey = string, V = unknown> extends HybridCache<K, V> {
  constructor(options: LazyLayersCacheOptions<K, V> = {}) {
    super(options);
  }
}

/**
 * The store, if it is a built-in MemoryStore whose read and write methods have
 * not been replaced. The synchronous hit path calls the store's internals
 * directly, so a subclass or wrapper that overrides these methods must keep
 * going through them.
 */
function unmodifiedMemoryStore<K extends CacheKey, V>(
  store: CacheStore<K, V> | undefined,
): MemoryStore<K, V> | undefined {
  if (!(store instanceof MemoryStore)) return undefined;
  const builtIn = MemoryStore.prototype;
  const unmodified =
    store.get === builtIn.get &&
    store.getEncoded === builtIn.getEncoded &&
    store.has === builtIn.has &&
    store.setEncoded === builtIn.setEncoded;
  return unmodified ? (store as MemoryStore<K, V>) : undefined;
}

/** An exact-size, unpooled copy, so a small view cannot keep a larger allocation alive. */
function ownedCopy(bytes: Uint8Array): Buffer {
  const owned = Buffer.allocUnsafeSlow(bytes.byteLength);
  owned.set(bytes);
  return owned;
}

function createSourceId(): string {
  return `cache-${randomUUID()}`;
}

function createEventId(): string {
  return randomUUID();
}

function assertBudget(
  name: string,
  value: number | undefined,
  integer = false,
  max = Number.MAX_SAFE_INTEGER,
): void {
  if (
    value !== undefined &&
    (!Number.isFinite(value) ||
      value < 0 ||
      value > max ||
      (integer && !Number.isSafeInteger(value)))
  ) {
    throw new RangeError(
      `${name} budget must be non-negative and finite${integer ? ' (a safe integer)' : ''}`,
    );
  }
}

/** Validate before allocating an owned L1 or executing an operation. */
function validateCacheBudgets(options: CacheOptions): void {
  if (options.ttlMs !== undefined && (!Number.isFinite(options.ttlMs) || options.ttlMs <= 0)) {
    throw new RangeError('ttlMs must be positive and finite');
  }
  if (
    options.ttlJitter !== undefined &&
    (!Number.isFinite(options.ttlJitter) || options.ttlJitter < 0 || options.ttlJitter >= 1)
  ) {
    throw new RangeError('ttlJitter must be a fraction from 0 up to, but not including, 1');
  }
  if (
    options.earlyRefresh !== undefined &&
    (!Number.isFinite(options.earlyRefresh) ||
      options.earlyRefresh <= 0 ||
      options.earlyRefresh >= 1)
  ) {
    throw new RangeError('earlyRefresh must be a fraction between 0 and 1, such as 0.8');
  }
  if (options.tags !== undefined) validateTags(options.tags);
  if (options.inflight) {
    assertBudget('inflight.maxEntries', options.inflight.maxEntries, true);
    assertBudget('inflight.maxWaiters', options.inflight.maxWaiters, true);
    assertBudget('inflight.ttlMs', options.inflight.ttlMs);
  }
  if (options.negativeCache) {
    assertBudget('negativeCache.maxEntries', options.negativeCache.maxEntries, true);
    assertBudget('negativeCache.ttlMs', options.negativeCache.ttlMs);
  }
  if (options.failSafe) {
    assertBudget('failSafe.maxEntries', options.failSafe.maxEntries, true);
    assertBudget('failSafe.maxBytes', options.failSafe.maxBytes, true);
    assertBudget('failSafe.staleTtlMs', options.failSafe.staleTtlMs);
  }
  if (options.timeouts) {
    assertBudget('timeouts.softMs', options.timeouts.softMs, false, 2 ** 31 - 1);
    assertBudget('timeouts.hardMs', options.timeouts.hardMs, false, 2 ** 31 - 1);
  }
  if (options.originLoad) {
    assertBudget('originLoad.maxConcurrent', options.originLoad.maxConcurrent, true);
    if (options.originLoad.maxConcurrent === 0)
      throw new RangeError('originLoad.maxConcurrent must be a positive safe integer');
    assertBudget('originLoad.maxQueued', options.originLoad.maxQueued, true);
    assertBudget('originLoad.queueTimeoutMs', options.originLoad.queueTimeoutMs, true, 2 ** 31 - 1);
    assertBudget(
      'originLoad.perTenant.maxConcurrent',
      options.originLoad.perTenant?.maxConcurrent,
      true,
    );
    assertBudget('originLoad.perTenant.maxQueued', options.originLoad.perTenant?.maxQueued, true);
  }
}

/** Values for a batch of keys: a Map, or an array in the order of the keys. */
export type BatchLoaderResult<K, V> = ReadonlyMap<K, V | undefined> | readonly (V | undefined)[];

/** Loads every key in `keys` with one call. */
export type BatchLoader<K, V> = (
  keys: K[],
  context: CacheLoaderContext,
) => Promise<BatchLoaderResult<K, V>>;

/** Concurrent operations a batch method starts at once, so a large batch cannot flood L2. */
const BATCH_CONCURRENCY = 64;

async function mapInBatches<T, R>(items: readonly T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  for (let start = 0; start < items.length; start += BATCH_CONCURRENCY) {
    const end = Math.min(items.length, start + BATCH_CONCURRENCY);
    const chunk: Promise<R>[] = [];
    for (let index = start; index < end; index++) chunk.push(run(items[index] as T));
    const settled = await Promise.all(chunk);
    for (let index = start; index < end; index++) results[index] = settled[index - start] as R;
  }
  return results;
}

function batchResultToMap<K, V>(
  keys: readonly K[],
  result: BatchLoaderResult<K, V>,
): Map<K, V | undefined> {
  if (result instanceof Map) return new Map(result);
  if (Array.isArray(result)) {
    if (result.length !== keys.length) {
      throw new TypeError('A batch loader array must have one entry per requested key');
    }
    return new Map(keys.map((key, index) => [key, result[index]]));
  }
  throw new TypeError('A batch loader must return a Map or an array');
}

type LoaderTimeoutReason = LoadTimeoutReason;

/**
 * close() signals cancellation and forbids publication, while an already
 * running loader that ignores cancellation keeps its response contract within
 * its original deadline.
 */
function isCacheClosed(reason: unknown): boolean {
  return reason instanceof CacheClosedError;
}

class LoaderTimeoutError extends Error {
  constructor(readonly reason: LoaderTimeoutReason) {
    super(reason);
  }
}
