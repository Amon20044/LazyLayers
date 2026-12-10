import { LazyLayersCache, type LazyLayersCacheOptions } from './cache/index.js';
import { buildLayeredCache, type LayeredCache, type LayeredCacheOptions } from './layers/index.js';
import type { CacheKey } from './types/index.js';
export type { CloudflareInvalidationPublisher } from './cloudflare/invalidationQueue.js';

/**
 * Create a cache.
 *
 * With `layers`, the cache is built from an ordered list of layers, nearest
 * first, and exposes them on `cache.layers`:
 *
 * ```ts
 * const cache = createCache({
 *   layers: [memory({ maxMemory: '64MB' }), redisLayer({ client }), kvLayer({ namespace: env.CACHE })],
 * })
 * ```
 *
 * Without it, the 8.x options (`l1`, `l2`) work unchanged.
 */
export function createCache<K extends CacheKey = string, V = unknown>(
  options: LayeredCacheOptions<K, V>,
): LayeredCache<K, V>;
export function createCache<K extends CacheKey = string, V = unknown>(
  options?: LazyLayersCacheOptions<K, V>,
): LazyLayersCache<K, V>;
export function createCache<K extends CacheKey = string, V = unknown>(
  options?: LazyLayersCacheOptions<K, V> | LayeredCacheOptions<K, V>,
): LazyLayersCache<K, V> {
  if (options !== undefined && (options as LayeredCacheOptions<K, V>).layers !== undefined) {
    return buildLayeredCache<K, V>(options as LayeredCacheOptions<K, V>);
  }
  return new LazyLayersCache<K, V>(options as LazyLayersCacheOptions<K, V> | undefined);
}

export * from './layers/index.js';

export type {
  CacheStartupOptions,
  SetupCacheOptions,
  SetupRedisOptions,
  SetupCloudflareKVOptions,
} from './setup.js';
export {
  CacheSetupError,
  ManagedLazyLayersCache,
  PRODUCTION_BROADCAST_SET_MAX_BYTES,
  PRODUCTION_INFLIGHT_MAX_ENTRIES,
  PRODUCTION_L1_TTL_MS,
  PRODUCTION_STARTUP_TIMEOUT_MS,
  PRODUCTION_REDIS_COMMAND_TIMEOUT_MS,
  PRODUCTION_REDIS_CONNECT_TIMEOUT_MS,
  setupCache,
} from './setup.js';

export type {
  BaseInvalidationEvent,
  AtomicPublicationResult,
  AtomicPublishStore,
  LeaseReadResult,
  LeaseReleaseResult,
  LeaseReadStore,
  CacheEntry,
  CacheCodecOptions,
  CacheKey,
  CacheLevel,
  CacheLevelOptions,
  CacheLoader,
  CacheLoaderContext,
  CacheOptions,
  CacheStore,
  EncodedCacheStore,
  ReadyNotifyingStore,
  ScriptArgument,
  ScriptRunningStore,
  DeleteEvent,
  InflightEntry,
  InflightOptions,
  InflightStore,
  OriginLoadOptions,
  InspectableStore,
  InvalidationEvent,
  InvalidationType,
  KeyInspection,
  PatternEvent,
  SetEvent,
  StoreDescription,
  DescribableStore,
  StoreInspectOptions,
  StoreInspection,
} from './types/index.js';
export { describeStore, isInspectableStore } from './types/index.js';
export type {
  CacheLayer,
  RedisCapabilityClient,
  RedisCapabilityDiscoveryLimits,
  RedisCapabilityDiscoveryOptions,
  RedisCapabilityManifest,
  RedisCapabilityName,
  RedisCapabilityReason,
  RedisCapabilityState,
  RedisCapabilityStateRecord,
  CircuitBreakerOptions,
  CircuitBreakerState,
  CacheEvent,
  CacheEventHandler,
  DistributedLock,
  DistributedLockOptions,
  HybridCacheOptions,
  BatchLoader,
  BatchLoaderResult,
  HybridCacheResilienceOptions,
  LazyLayersCacheOptions,
  RedisStoreOptions,
  RedisScript,
  CloudflareKVNamespace,
  CloudflareKVRestOptions,
  CloudflareKVStoreOptions,
  RedisCoreHealth,
  RedisHealthIssue,
  RedisHealthIssueKind,
  RedisInfoClient,
  RedisServerVersion,
  L2OperationGateOptions,
  MemoryBudgetClient,
  MemoryBudgetOptions,
  MemoryBudgetSnapshot,
  MemoryCategory,
  PressureCause,
  MemoryLimit,
  MemoryStoreStats,
  EncodedEntry,
  L1ValueMode,
  BuiltInEvictionPolicyName,
  EvictionPolicy,
  EvictionPolicyFactory,
  EvictionPolicyOption,
  LfuPolicyOptions,
  SievePolicyOptions,
  S3FifoPolicyOptions,
  AdaptiveTtlOptions,
  RefreshOptions,
  RefreshSource,
  RefreshStop,
  RedisExpiryEvent,
  RedisExpirySourceOptions,
} from './cache/index.js';
export type { OffThreadOptions, OffThreadStats } from './utils/offThread.js';
export {
  CircuitBreaker,
  DistributedLockLostError,
  DistributedLockTimeoutError,
  DEFAULT_CACHE_TTL_MS,
  DEFAULT_INFLIGHT_TTL_MS,
  DEFAULT_INFLIGHT_MAX_ENTRIES,
  DEFAULT_L1_MAX_ENTRIES,
  CacheClosedError,
  HybridCache,
  CacheNamespace,
  NAMESPACE_SEPARATOR,
  InflightOverloadError,
  LazyLayersCache,
  OriginLoadClosedError,
  OriginLoadGate,
  OriginLoadOverloadError,
  MemoryStore,
  AdaptiveTtl,
  defineRefreshSource,
  redisExpirySource,
  DEFAULT_EVICTION_POLICY,
  FifoPolicy,
  fifoPolicy,
  LfuPolicy,
  lfuPolicy,
  MAX_LFU_FREQUENCY,
  LruPolicy,
  lruPolicy,
  MAX_SIEVE_VISITS,
  SievePolicy,
  sievePolicy,
  S3FifoPolicy,
  s3fifoPolicy,
  defineEvictionPolicy,
  evictionPolicyNames,
  registerEvictionPolicy,
  resolveEvictionPolicy,
  RedisStore,
  CloudflareKVStore,
  CloudflareKVRestNamespace,
  L2OperationGate,
  L2OperationOverloadError,
  L2OperationTimeoutError,
  L2OperationClosedError,
  RedisPipelineCommandError,
  redisKeyDigest,
  validateRedisPipeline,
  MINIMUM_REDIS_MAJOR_VERSION,
  classifyRedisError,
  getRedisCoreHealth,
  parseRedisServerVersion,
  MAX_MEMORY_SHARE,
  MemoryBudget,
  getDefaultMemoryBudget,
  resetDefaultMemoryBudget,
  REDIS_CAPABILITY_CLIENT_CONTRACT,
  REDIS_CAPABILITY_COMMANDS,
  DEFAULT_REDIS_CAPABILITY_TIMEOUT_MS,
  DEFAULT_REDIS_CAPABILITY_MAX_COMMAND_NAMES,
  DEFAULT_REDIS_CAPABILITY_MAX_INFO_BYTES,
  DEFAULT_REDIS_CAPABILITY_MAX_COMMAND_REPLY_BYTES,
  MAX_REDIS_CAPABILITY_COMMAND_NAMES,
  MAX_REDIS_CAPABILITY_INFO_BYTES,
  MAX_REDIS_CAPABILITY_COMMAND_REPLY_BYTES,
  discoverRedisCapabilities,
  hasRedisCapability,
  RedisCapabilityRegistry,
  attachRedisReconnectInvalidation,
} from './cache/index.js';
export type { CacheLoggerOptions, CacheRuntimeEnv } from './utils/debugLog.js';
export type { CacheLogger, LogFields, LogLevel, LogMethod } from './utils/logger.js';
export { defineLogger } from './utils/logger.js';
export { ms } from './utils/duration.js';
export { MissingPeerDependencyError } from './utils/optionalPeer.js';
export type { Duration, DurationString, DurationUnit } from './utils/duration.js';
export type {
  BufferInspection,
  CacheEncoding,
  SerializedCacheValue,
  DeserializeOptions,
  DecodedCacheRecord,
} from './utils/serializer.js';
export {
  CacheSerializationError,
  configureCompression,
  getCompressionTiers,
  LZ4_AVAILABLE,
  nativeCodecsReady,
  registerNativeCodecs,
  NULL_SENTINEL,
  SNAPPY_AVAILABLE,
  ZSTD_AVAILABLE,
  GZIP_MIN_BYTES,
  GZIP_SAVINGS_THRESHOLD,
  deserialize,
  decodeCacheRecord,
  estimateValueBytes,
  getCompressionSavings,
  hasPrefix,
  inspectBuffer,
  serialize,
  serializeWithStats,
  shouldGzip,
  sizeSavings,
  stripPrefix,
} from './utils/serializer.js';
export {
  cacheSerializer,
  decodePortableCacheRecord,
  deserializeCacheValue,
  serializeCacheValue,
} from './utils/cacheSerializer.js';
export type { CacheSerializer } from './utils/cacheSerializer.js';
export {
  DEFAULT_OBSERVABILITY_MAX_EVENTS,
  DEFAULT_OBSERVABILITY_MAX_VALUE_BYTES,
  DEFAULT_OBSERVABILITY_PORT,
  DEFAULT_OBSERVABILITY_ROUTE,
  OBSERVABILITY_SESSION_COOKIE,
  ObservabilityCollector,
  Histogram,
  LATENCY_BUCKETS_SECONDS,
  ObservabilityInspector,
  TELEMETRY_CHANNEL_NAME,
  createObservabilityHandler,
  hasTelemetrySubscribers,
  normalizeRoute,
  publishTelemetry,
  renderDashboard,
  renderPrometheus,
  resolveObservabilityOptions,
  startObservabilityServer,
  subscribeTelemetry,
  defineTelemetry,
} from './observability/index.js';
export type { CacheEventType, TelemetryAdapter } from './observability/index.js';
export type {
  ConfigSnapshot,
  InspectorDeps,
  ObservabilityAuthOptions,
  ObservabilityCounters,
  ObservabilityHandlerDeps,
  ObservabilityOptions,
  ObservabilityPrometheusOptions,
  ObservabilityRequestHandler,
  ObservabilityServerHandle,
  ObservabilityServerOptions,
  OverviewSnapshot,
  CacheStats,
  PrometheusGauges,
  RecordedEvent,
  ResolvedObservabilityOptions,
  StartObservabilityServerOptions,
} from './observability/index.js';
export type {
  EventBus,
  EventBusHealth,
  EventBusRetryQueueOptions,
  NatsEventBusHealth,
  NatsEventBusMode,
  NatsEventBusOptions,
  NatsJetStreamOptions,
  RabbitMQEventBusHealth,
  RabbitMQEventBusOptions,
  RedisEventBusHealth,
  RedisEventBusOptions,
  RedisStreamEventBusHealth,
  RedisStreamEventBusOptions,
} from './event-bus/index.js';
export {
  defineEventBus,
  NatsEventBus,
  RabbitMQEventBus,
  RedisEventBus,
  RedisStreamEventBus,
} from './event-bus/index.js';

export type {
  CodecName,
  CompressionMode,
  CompressionTier,
  NativeCodec,
  SerializeOptions,
} from './utils/serializer.js';
