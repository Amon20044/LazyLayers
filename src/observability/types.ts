import { randomBytes } from 'node:crypto';
import type { CacheEvent } from '../cache/events.js';
import type { StoreDescription } from '../types/index.js';

/** Default route the dashboard is served under. */
export const DEFAULT_OBSERVABILITY_ROUTE = '/__lazylayers';
/** Default standalone server binding — localhost only, opt into wider exposure. */
export const DEFAULT_OBSERVABILITY_HOST = '127.0.0.1';
export const DEFAULT_OBSERVABILITY_PORT = 7077;
/** Default ring-buffer size for the live event feed (never persisted). */
export const DEFAULT_OBSERVABILITY_MAX_EVENTS = 1000;
/** Default truncation threshold for decoded values shown in the dashboard. */
export const DEFAULT_OBSERVABILITY_MAX_VALUE_BYTES = 256 * 1024;
/** Default maximum encoded metadata per captured event and SSE event frame. */
export const DEFAULT_OBSERVABILITY_MAX_EVENT_BYTES = 64 * 1024;
/** Encoded bytes all buffered events may hold together, whatever `maxEvents` is. */
export const DEFAULT_OBSERVABILITY_MAX_BUFFER_BYTES = 1024 * 1024;
/** Default maximum concurrent SSE clients per shared request handler. */
export const DEFAULT_OBSERVABILITY_MAX_STREAM_CLIENTS = 64;
/**
 * Cookie that keeps a browser signed in after it opened the dashboard with
 * `?token=`, so the page's own API and event-stream requests are authorized.
 */
export const OBSERVABILITY_SESSION_COOKIE = 'lazylayers_obs';

export interface ObservabilityServerOptions {
  /** Interface to bind. Defaults to 127.0.0.1. */
  host?: string;
  /** Port to listen on. Defaults to 7077. */
  port?: number;
  /** Start the standalone server automatically. Defaults to true. */
  autoStart?: boolean;
}

export interface ObservabilityAuthOptions {
  /** Basic-auth username (or LAZY_OBS_USER). Basic auth needs both username and password. */
  username?: string;
  /** Basic-auth password (or LAZY_OBS_PASSWORD). */
  password?: string;
  /**
   * Shared token (or LAZY_OBS_TOKEN), accepted as `?token=` or `Authorization:
   * Bearer`. When no credentials or token are configured, a random token is
   * generated and printed once at startup; there are no built-in credentials.
   */
  token?: string;
  /** Disable all auth (NOT recommended). */
  disabled?: boolean;
}

export interface ObservabilityPrometheusOptions {
  /** Expose a Prometheus exposition endpoint at `{route}/metrics`. */
  enabled?: boolean;
  /** Metric name prefix. Defaults to `lazycache`. */
  prefix?: string;
  /** Allow unauthenticated scrapes of `{route}/metrics` (auth still guards the UI). */
  public?: boolean;
}

export interface ObservabilityOptions {
  /** Master switch. Also enabled when env LAZY_OBS_ENABLED is truthy. */
  enabled?: boolean;
  /** Base route for the dashboard. Defaults to `/__lazylayers`. */
  route?: string;
  /**
   * Max events held in the in-memory ring buffer (never persisted). 0 keeps
   * none: the cache only counts, which is all `cache.stats()` needs.
   */
  maxEvents?: number;
  /** Total encoded bytes the buffered events may hold. Defaults to 1 MiB. */
  maxBufferBytes?: number;
  /** Decoded values larger than this many bytes are truncated in the UI. */
  maxValueBytes?: number;
  /** Maximum simultaneous live-feed clients per handler. Defaults to 64. */
  maxStreamClients?: number;
  /** Maximum UTF-8 bytes per SSE event frame. Defaults to 64 KiB. */
  maxStreamEventBytes?: number;
  /** Standalone server config, or `false` to only expose the mountable handler. */
  server?: ObservabilityServerOptions | false;
  /** Dashboard credentials. */
  auth?: ObservabilityAuthOptions;
  /** Prometheus metrics endpoint. `true` enables with defaults. */
  prometheus?: boolean | ObservabilityPrometheusOptions;
  /** Suppress the one-time "dev/staging only" startup notice. */
  quiet?: boolean;
}

export interface ResolvedObservabilityOptions {
  enabled: boolean;
  route: string;
  maxEvents: number;
  /** Optional for compatibility with manually constructed resolved options. */
  maxBufferBytes?: number;
  maxValueBytes: number;
  /** Optional for compatibility with manually constructed resolved options. */
  maxStreamClients?: number;
  /** Optional for compatibility with manually constructed resolved options. */
  maxStreamEventBytes?: number;
  /** `null` when no standalone server should be started. */
  server: { host: string; port: number; autoStart: boolean } | null;
  auth: {
    username?: string;
    password?: string;
    token?: string;
    disabled: boolean;
    /** True when `token` was generated because nothing was configured. */
    generatedToken: boolean;
  };
  prometheus: { enabled: boolean; prefix: string; public: boolean };
  quiet: boolean;
}

function envString(name: string): string | undefined {
  const value = process.env[name];
  return value === undefined || value === '' ? undefined : value;
}

function envBool(name: string): boolean | undefined {
  const value = envString(name);
  if (value === undefined) return undefined;
  return value === '1' || value.toLowerCase() === 'true';
}

function envInt(name: string): number | undefined {
  const value = envString(name);
  if (value === undefined) return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * Merge explicit options with environment variables and defaults.
 * Precedence: explicit option > environment variable > default.
 *
 * Env vars: LAZY_OBS_ENABLED, LAZY_OBS_ROUTE, LAZY_OBS_HOST, LAZY_OBS_PORT,
 * LAZY_OBS_USER, LAZY_OBS_PASSWORD, LAZY_OBS_TOKEN, LAZY_OBS_NO_SERVER,
 * LAZY_OBS_NO_AUTH, LAZY_OBS_MAX_EVENTS, LAZY_OBS_MAX_VALUE_BYTES,
 * LAZY_OBS_MAX_STREAM_CLIENTS, LAZY_OBS_MAX_STREAM_EVENT_BYTES.
 */
export function resolveObservabilityOptions(
  input: boolean | ObservabilityOptions | undefined,
): ResolvedObservabilityOptions {
  const options: ObservabilityOptions =
    typeof input === 'boolean' ? { enabled: input } : (input ?? {});

  const enabled = options.enabled ?? envBool('LAZY_OBS_ENABLED') ?? false;
  const route = options.route ?? envString('LAZY_OBS_ROUTE') ?? DEFAULT_OBSERVABILITY_ROUTE;
  const maxEvents =
    options.maxEvents ?? envInt('LAZY_OBS_MAX_EVENTS') ?? DEFAULT_OBSERVABILITY_MAX_EVENTS;
  const maxBufferBytes = positiveLimit(
    options.maxBufferBytes ??
      envInt('LAZY_OBS_MAX_BUFFER_BYTES') ??
      DEFAULT_OBSERVABILITY_MAX_BUFFER_BYTES,
    'maxBufferBytes',
  );
  const maxValueBytes =
    options.maxValueBytes ??
    envInt('LAZY_OBS_MAX_VALUE_BYTES') ??
    DEFAULT_OBSERVABILITY_MAX_VALUE_BYTES;
  const maxStreamClients = positiveLimit(
    options.maxStreamClients ??
      envInt('LAZY_OBS_MAX_STREAM_CLIENTS') ??
      DEFAULT_OBSERVABILITY_MAX_STREAM_CLIENTS,
    'maxStreamClients',
  );
  const maxStreamEventBytes = positiveLimit(
    options.maxStreamEventBytes ??
      envInt('LAZY_OBS_MAX_STREAM_EVENT_BYTES') ??
      DEFAULT_OBSERVABILITY_MAX_EVENT_BYTES,
    'maxStreamEventBytes',
  );

  const serverDisabled = options.server === false || envBool('LAZY_OBS_NO_SERVER') === true;
  const serverInput: ObservabilityServerOptions = options.server ? options.server : {};
  const server = serverDisabled
    ? null
    : {
        host: serverInput.host ?? envString('LAZY_OBS_HOST') ?? DEFAULT_OBSERVABILITY_HOST,
        port: serverInput.port ?? envInt('LAZY_OBS_PORT') ?? DEFAULT_OBSERVABILITY_PORT,
        autoStart: serverInput.autoStart ?? true,
      };

  const auth = resolveAuth(options.auth);

  const promInput: ObservabilityPrometheusOptions =
    typeof options.prometheus === 'boolean'
      ? { enabled: options.prometheus }
      : (options.prometheus ?? {});
  const prometheus = {
    enabled: promInput.enabled ?? envBool('LAZY_OBS_PROMETHEUS') ?? false,
    prefix: promInput.prefix ?? envString('LAZY_OBS_PROMETHEUS_PREFIX') ?? 'lazycache',
    public: promInput.public ?? envBool('LAZY_OBS_PROMETHEUS_PUBLIC') ?? false,
  };

  const quiet = options.quiet ?? envBool('LAZY_OBS_QUIET') ?? false;

  return {
    enabled,
    route: normalizeRoute(route),
    maxEvents,
    maxBufferBytes,
    maxValueBytes,
    maxStreamClients,
    maxStreamEventBytes,
    server,
    auth,
    prometheus,
    quiet,
  };
}

function resolveAuth(
  input: ObservabilityAuthOptions | undefined,
): ResolvedObservabilityOptions['auth'] {
  const username = input?.username ?? envString('LAZY_OBS_USER');
  const password = input?.password ?? envString('LAZY_OBS_PASSWORD');
  const disabled = input?.disabled ?? envBool('LAZY_OBS_NO_AUTH') ?? false;
  if ((username === undefined) !== (password === undefined)) {
    throw new TypeError('Observability basic auth needs both a username and a password');
  }
  let token = input?.token ?? envString('LAZY_OBS_TOKEN');
  const generatedToken = !disabled && token === undefined && username === undefined;
  if (generatedToken) token = randomBytes(24).toString('base64url');
  return { username, password, token, disabled, generatedToken };
}

function positiveLimit(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }
  return value;
}

/** Ensure the route starts with `/` and has no trailing slash (except root). */
export function normalizeRoute(route: string): string {
  let normalized = route.trim();
  if (!normalized.startsWith('/')) normalized = `/${normalized}`;
  if (normalized.length > 1 && normalized.endsWith('/')) normalized = normalized.slice(0, -1);
  return normalized;
}

/** One captured event with monotonic sequence + capture timestamp. */
export interface RecordedEvent {
  seq: number;
  ts: number;
  type: CacheEvent['type'];
  /** Sanitized event payload (errors flattened to messages; no large values). */
  data: Record<string, unknown>;
}

export interface ObservabilityCounters {
  hitsL1: number;
  hitsL2: number;
  missesL1: number;
  missesL2: number;
  missesNegative: number;
  sets: number;
  deletes: number;
  deletePatterns: number;
  deleteTags: number;
  loaderStart: number;
  loaderSuccess: number;
  loaderError: number;
  loaderTimeout: number;
  inflightReuse: number;
  inflightBypass: number;
  earlyRefresh: number;
  staleHit: number;
  negativeSet: number;
  l2Error: number;
  l2Skipped: number;
  eventBusPublishError: number;
  eventBusPublishSkipped: number;
  invalidationReceived: number;
  invalidationDuplicate: number;
  invalidationStale: number;
  setReceived: number;
  setBroadcast: number;
  setBroadcastSkipped: number;
}

/** What `cache.stats()` returns: counts since the cache started or the last reset. */
export interface CacheStats {
  /** Lookups answered from a cache layer. */
  hits: number;
  /** Lookups no layer answered, remembered misses included. */
  misses: number;
  /** `hits / (hits + misses)`, in [0, 1]; 0 before the first lookup. */
  hitRate: number;
  /** Hits by layer: `L1` is memory, `L2` the shared layers. */
  hitsByLevel: { L1: number; L2: number };
  /** Lookups answered by a remembered miss (negative caching). Part of `misses`. */
  negativeHits: number;
  /** Loader calls that returned a value. */
  loads: number;
  /** Loader calls that threw. */
  loadErrors: number;
  /** Loader calls that ran past their hard timeout. */
  loadTimeouts: number;
  /** Callers that waited for a load another caller had started, instead of starting one. */
  coalesced: number;
  /** Stale values served because a load failed, ran late, or was refreshing. */
  staleServed: number;
  /** Share of answers that ran no loader: `(hits + coalesced) / (hits + coalesced + loads)`. */
  originOffload: number;
  sets: number;
  deletes: number;
  /** When counting started: the cache's start or the last reset, in ms since the epoch. */
  since: number;
}

export interface OverviewSnapshot {
  startedAt: number;
  uptimeMs: number;
  /** Total events observed since start (monotonic). */
  totalEvents: number;
  /** Events currently held in the ring buffer. */
  bufferedEvents: number;
  maxEvents: number;
  hits: number;
  misses: number;
  /** Hit ratio in [0, 1]; 0 when there have been no lookups yet. */
  hitRatio: number;
  /** Total traffic offloaded from origin database (hits + inflight dedupe). */
  originOffloadRatio: number;
  counters: ObservabilityCounters;
}

export interface ConfigSnapshot {
  source: string;
  route: string;
  /** The server and process this cache runs in. */
  instance?: {
    hostname?: string;
    pid: number;
    runtime: string;
    platform: string;
    rssBytes: number;
  };
  layers: {
    l1: {
      enabled: boolean;
      inspectable: boolean;
      description?: StoreDescription;
      maxEntries?: number;
      ttlMs?: number;
    };
    l2: {
      enabled: boolean;
      inspectable: boolean;
      description?: StoreDescription;
      prefix?: string;
      ttlMs?: number;
      useIndex?: boolean;
    };
  };
  features: {
    inflight?: unknown;
    negativeCache?: unknown;
    failSafe?: unknown;
    timeouts?: unknown;
    versioning?: unknown;
    distributedLock?: unknown;
    broadcastSet?: boolean;
  };
  resilience: {
    l2CircuitBreaker: string;
    eventBusCircuitBreaker: string;
  };
  eventBus: {
    configured: boolean;
    transport?: string;
    health?: { ok: boolean; transport: string; error?: string };
  };
  prometheus?: { enabled: boolean; prefix: string; endpoint: string };
  telemetry: { channel?: string };
}
