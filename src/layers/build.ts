/**
 * Building a cache from a list of layers.
 *
 * Problems that make the cache unable to work (two memory layers, a duplicate
 * name, an unknown layer type, a coordinator that cannot lease) throw one
 * `CacheConfigError` listing all of them. Problems the cache can work around
 * (an unknown extension, a TTL above its cap) become diagnostics and the
 * cache starts anyway.
 */
import type { CacheEvent } from '../cache/events.js';
import { LazyLayersCache, type LazyLayersCacheOptions } from '../cache/hybridCache.js';
import { MemoryStore, policyFailureListener } from '../cache/memoryStore.js';
import type { CacheKey } from '../types/index.js';
import { type Duration, ms } from '../utils/duration.js';
import { adaptStore, detectCapabilities } from './define.js';
import { type Diagnostic, Diagnostics } from './diagnostics.js';
import { CacheConfigError, type ConfigIssue } from './errors.js';
import { type ExtensionDefinition, resolveExtensions } from './extensions.js';
import { isNamedSpec, memoryTier, registeredLayerTypes, resolveNamed } from './factories.js';
import {
  DEFAULT_LAYER_BREAKER_COOLDOWN_MS,
  DEFAULT_LAYER_BREAKER_FAILURES,
  DEFAULT_LAYER_DEADLINE_MS,
  DEFAULT_LAYER_MAX_CONCURRENT,
  DEFAULT_LAYER_MAX_QUEUE,
  type LayerConfig,
  LayerRuntime,
} from './runtime.js';
import { TieredStore } from './tieredStore.js';
import {
  LAYER_SPEC,
  type LayerCapabilities,
  type LayerDescription,
  type LayerOptions,
  type LayerSpec,
  type MemoryLayerOptions,
  type MemoryLayerSpec,
  type PromotePolicy,
  type StoreLayerSpec,
} from './types.js';

/** Options of a cache built from layers. Everything else is as in 8.x. */
export interface LayeredCacheOptions<K extends CacheKey = string, V = unknown>
  extends Omit<LazyLayersCacheOptions<K, V>, 'l1' | 'l2'> {
  /** Layers, nearest first. `memory()` may come first; without it a default one is added. */
  layers: readonly LayerSpec[];
  /** Extensions known only to this cache, in addition to registered ones. */
  extensions?: readonly ExtensionDefinition<never>[];
  /** Fail on any error-severity diagnostic. Use it in CI. Default false. */
  strict?: boolean;
  /** Receives each diagnostic once, as it is found. */
  onDiagnostic?: (diagnostic: Diagnostic) => void;
  /**
   * Second sweep of promotable layers after a write or delete, to remove a copy
   * a concurrent reader promoted from a farther layer. Default: twice the
   * longest layer deadline. `false` disables it.
   */
  resweep?: Duration | false;
}

/** A whole cache as plain data, for dashboards, logs and agents. */
export interface CacheDescription {
  layers: LayerDescription[];
  coordinator: string | null;
  diagnostics: readonly Diagnostic[];
}

/** What a layered cache exposes about its layers. */
export interface LayersView {
  /** Every layer, nearest first, as plain data. */
  describe(): CacheDescription;
  /** One layer by name. */
  get(name: string): LayerDescription | undefined;
  /** Non-fatal findings about the configuration and adapters. */
  diagnostics(): readonly Diagnostic[];
  /** `ok` is false when any layer is degraded or closed. */
  health(): { ok: boolean; layers: { name: string; state: LayerDescription['state'] }[] };
}

const MEMORY_CAPABILITIES: LayerCapabilities = {
  consistency: 'strong',
  nativeTtl: true,
  leases: false,
  readOrAcquire: false,
  atomicPublish: false,
  patternDelete: true,
};

/** A cache built from layers. The same API as `LazyLayersCache`, plus {@link LayersView}. */
export class LayeredCache<K extends CacheKey = string, V = unknown> extends LazyLayersCache<K, V> {
  /** The layers, their health and the configuration diagnostics. */
  readonly layers: LayersView;
  private readonly tiered?: TieredStore;

  /** @internal Use `createCache({ layers })`. */
  constructor(
    options: LazyLayersCacheOptions<K, V>,
    tiered: TieredStore | undefined,
    memory: { enabled: boolean; name: string; extensions: Record<string, unknown> },
    diagnostics: Diagnostics,
  ) {
    super({ ...options, l2: tiered as LazyLayersCacheOptions<K, V>['l2'] });
    this.tiered = tiered;
    this.onMemoryPolicyFailure((message, error) =>
      diagnostics.report(policyFailure(memory.name, message, error)),
    );
    const describeAll = (): CacheDescription => {
      const layers: LayerDescription[] = [];
      if (memory.enabled) {
        layers.push({
          index: 0,
          name: memory.name,
          kind: 'memory',
          scope: 'process',
          state: 'ready',
          coordinator: false,
          readOnly: false,
          promote: 'always',
          write: 'await',
          ...(this.memoryPolicyName !== undefined ? { policy: this.memoryPolicyName } : {}),
          capabilities: { ...MEMORY_CAPABILITIES },
          extensions: { ...memory.extensions },
          stats: {
            hits: 0,
            misses: 0,
            writes: 0,
            deletes: 0,
            promotions: 0,
            errors: 0,
            timeouts: 0,
            rejected: 0,
            skipped: 0,
            dropped: 0,
            latencyMs: 0,
          },
        });
      }
      if (tiered) layers.push(...tiered.describeLayers(memory.enabled ? 1 : 0));
      return {
        layers,
        coordinator: tiered?.coordinator?.name ?? null,
        diagnostics: diagnostics.all(),
      };
    };
    this.layers = Object.freeze({
      describe: describeAll,
      get: (name: string) => describeAll().layers.find((layer) => layer.name === name),
      diagnostics: () => diagnostics.all(),
      health: () => {
        const layers = describeAll().layers.map(({ name, state }) => ({ name, state }));
        return { ok: layers.every((layer) => layer.state === 'ready'), layers };
      },
    });
  }

  /** @internal Forward a layer event to this cache's handlers. */
  emitLayerEvent(event: CacheEvent): void {
    this.emit(event);
  }

  /** @internal Write a diagnostic through this cache's logger, at its severity. */
  logDiagnostic(diagnostic: Diagnostic): void {
    const level =
      diagnostic.severity === 'error'
        ? 'error'
        : diagnostic.severity === 'warning'
          ? 'warn'
          : 'info';
    this.logLine(level, `[${diagnostic.code}] ${diagnostic.message}`, {
      code: diagnostic.code,
      ...(diagnostic.layer !== undefined ? { layer: diagnostic.layer } : {}),
      ...(diagnostic.path !== undefined ? { path: diagnostic.path } : {}),
      ...(diagnostic.hint !== undefined ? { hint: diagnostic.hint } : {}),
    });
  }

  override async close(): Promise<void> {
    await super.close();
    await this.tiered?.close();
  }
}

/** What a layer name may contain. */
const LAYER_NAME = /^[\w.-]{1,64}$/;
const LAYER_NAME_RULE = 'a layer name is 1 to 64 letters, digits, dots, dashes or underscores';

/** Build a cache from `options.layers`. Called by `createCache` when `layers` is set. */
export function buildLayeredCache<K extends CacheKey = string, V = unknown>(
  options: LayeredCacheOptions<K, V>,
): LayeredCache<K, V> {
  const issues: ConfigIssue[] = [];
  const diagnostics = new Diagnostics(options.onDiagnostic);
  const local = new Map<string, ExtensionDefinition<never>>(
    (options.extensions ?? []).map((definition) => [definition.key, definition]),
  );
  const raw = options as unknown as Record<string, unknown>;
  if (raw.l1 !== undefined || raw.l2 !== undefined) {
    issues.push({
      code: 'LAYERS_WITH_L1_L2',
      path: 'layers',
      message: 'layers cannot be combined with l1 or l2',
      hint: 'Express the old l1 as memory() and the old l2 as a store layer.',
    });
  }
  if (!Array.isArray(options.layers) || options.layers.length === 0) {
    throw new CacheConfigError([
      {
        code: 'LAYERS_EMPTY',
        path: 'layers',
        message: 'layers must be a non-empty array',
        hint: 'For a memory-only cache use layers: [memory()].',
      },
    ]);
  }

  // 1. Resolve names and find the memory layers. `memory()` entries form a
  // prefix: the first is layer 0, the rest are extra in-process tiers.
  let memorySpec: MemoryLayerSpec | undefined;
  const storeSpecs: { spec: StoreLayerSpec; path: string }[] = [];
  let memoryPrefix = true;
  let memoryTiers = 0;
  options.layers.forEach((input, index) => {
    const path = `layers[${index}]`;
    let spec: LayerSpec | undefined = input;
    if (isNamedSpec(input)) {
      try {
        spec = resolveNamed(input);
      } catch (error) {
        issues.push({ code: 'LAYER_INVALID', path, message: messageOf(error) });
        return;
      }
      if (spec === undefined) {
        issues.push({
          code: 'LAYER_TYPE_UNKNOWN',
          path: `${path}.use`,
          message: `no layer type is registered as "${input.use}"`,
          hint: `Registered types: ${registeredLayerTypes().join(', ')}. Add one with registerLayerType().`,
        });
        return;
      }
    }
    const kind = (spec as { [LAYER_SPEC]?: unknown })?.[LAYER_SPEC];
    if (kind === 'memory') {
      const memoryOptions = (spec as MemoryLayerSpec).options ?? {};
      if (!memoryPrefix) {
        issues.push({
          code: 'LAYER_MEMORY_POSITION',
          path,
          message: 'memory() layers must come before every shared layer',
          hint: 'An in-process layer behind a network layer is never faster. Move it up.',
        });
        return;
      }
      if (index === 0) {
        memorySpec = spec as MemoryLayerSpec;
        return;
      }
      if (memoryOptions.enabled === false) return;
      memoryTiers += 1;
      if (memoryOptions.valueMode === 'reference') {
        diagnostics.report({
          code: 'LAYER_OPTION_IGNORED',
          severity: 'warning',
          layer: memoryOptions.name ?? `memory-${memoryTiers}`,
          path: `${path}.valueMode`,
          message:
            "extra memory tiers store encoded bytes; valueMode 'reference' applies to layer 0 only",
        });
      }
      storeSpecs.push({ spec: memoryTier(memoryOptions, `memory-${memoryTiers}`), path });
    } else if (kind === 'store') {
      memoryPrefix = false;
      storeSpecs.push({ spec: spec as StoreLayerSpec, path });
    } else {
      issues.push({
        code: 'LAYER_INVALID',
        path,
        message: 'not a layer',
        hint: 'Use memory(), redisLayer(), kvLayer(), storeLayer() or { use: "<type>" }.',
      });
    }
  });

  const memoryOptions: MemoryLayerOptions = memorySpec?.options ?? {};
  const memoryEnabled = memoryOptions.enabled !== false;
  const memoryName = memoryOptions.name ?? 'memory';
  if (typeof memoryName !== 'string' || !LAYER_NAME.test(memoryName)) {
    issues.push({
      code: 'LAYER_NAME_INVALID',
      path: 'layers[0].name',
      message: LAYER_NAME_RULE,
    });
  }
  for (const key of ['promote', 'maxTtl', 'admit'] as const) {
    if (memorySpec !== undefined && memoryOptions[key] !== undefined) {
      diagnostics.report({
        code: 'LAYER_OPTION_IGNORED',
        severity: 'warning',
        layer: memoryName,
        path: `layers[0].${key}`,
        message: `${key} applies to extra memory tiers and shared layers, not to layer 0`,
        hint: 'Layer 0 is filled by every read; size it with maxEntries or maxMemory.',
      });
    }
  }
  if (memorySpec === undefined) {
    diagnostics.report({
      code: 'LAYER_DEFAULT_MEMORY',
      severity: 'info',
      layer: 'memory',
      path: 'layers',
      message: 'No memory layer was listed, so the default in-process layer was added first',
      hint: 'Add memory() first to configure it, or memory({ enabled: false }) for none.',
    });
  }
  const memoryExtensions = resolveExtensions(
    memoryOptions.extensions,
    { layer: memoryName, kind: 'memory', scope: 'process', capabilities: MEMORY_CAPABILITIES },
    'layers[0].extensions',
    diagnostics,
    local,
  );

  // 2. Build each store layer's configuration.
  const names = new Set<string>(memoryEnabled ? [memoryName] : []);
  const configs: LayerConfig[] = [];
  for (const { spec, path } of storeSpecs) {
    const config = layerConfig(spec, path, configs.length, issues, diagnostics, local, names);
    if (config === undefined) continue;
    if (names.has(config.name)) {
      issues.push({
        code: 'LAYER_NAME_DUPLICATE',
        path: `${path}.name`,
        message: `two layers are named "${config.name}"`,
        hint: 'Give each layer a unique name.',
      });
      continue;
    }
    names.add(config.name);
    configs.push(config);
  }

  // 3. Choose the coordinator.
  const explicit = configs.filter((config) => config.coordinator);
  if (explicit.length > 1) {
    issues.push({
      code: 'LAYER_COORDINATOR_DUPLICATE',
      path: 'layers',
      message: `more than one layer is marked coordinator: ${explicit.map((c) => c.name).join(', ')}`,
    });
  }
  for (const config of explicit) {
    if (!config.capabilities.leases) {
      issues.push({
        code: 'LAYER_COORDINATOR_UNSUPPORTED',
        path: `layers.${config.name}.coordinator`,
        message: `layer "${config.name}" cannot hand out leases`,
        hint: 'Mark a Redis layer, or a store that declares leases, as the coordinator.',
      });
    }
  }
  if (explicit.length === 0) {
    const nearest = configs.find((config) => config.capabilities.leases && !config.readOnly);
    if (nearest) nearest.coordinator = true;
    else if (configs.length > 0) {
      diagnostics.report({
        code: 'LAYER_NO_COORDINATOR',
        severity: 'info',
        path: 'layers',
        message: 'No layer hands out leases, so one load per key is guaranteed per process only',
        hint: 'Add a Redis layer to get one load per key across the fleet.',
      });
    }
  }
  configs.forEach((config, index) => {
    const behind = configs.slice(index + 1);
    if (
      config.promote !== 'never' &&
      !config.readOnly &&
      behind.some((other) => other.capabilities.consistency === 'eventual')
    ) {
      diagnostics.report({
        code: 'LAYER_PROMOTE_UNSAFE',
        severity: 'info',
        layer: config.name,
        message: `copies promoted into "${config.name}" from an eventually consistent layer may lag it`,
        hint: 'This is expected with Cloudflare KV. Cap it with maxTtl if staleness matters.',
      });
    }
  });

  if (issues.length > 0) throw new CacheConfigError(issues);

  // 4. Build the runtimes and the cache.
  let cache: LayeredCache<K, V> | undefined;
  const runtimes = configs.map(
    (config) =>
      new LayerRuntime(config, {
        error: (layer, operation, reason, error) =>
          cache?.emitLayerEvent({
            type: 'layer:error',
            layer: layer.name,
            operation,
            reason,
            error,
          }),
        contract: (layer, error) => {
          diagnostics.report({
            code: 'LAYER_CONTRACT',
            severity: 'error',
            layer: layer.name,
            message: error.message,
            hint: 'Fix the adapter. Until then its answers count as misses.',
          });
        },
        state: (layer, state) =>
          cache?.emitLayerEvent({ type: 'layer:state', layer: layer.name, state }),
      }),
  );
  const longestDeadline = Math.max(0, ...configs.map((config) => config.deadlineMs));
  let resweepMs = 2 * longestDeadline;
  if (options.resweep === false) resweepMs = 0;
  else if (options.resweep !== undefined) {
    try {
      resweepMs = ms(options.resweep);
    } catch (error) {
      throw new CacheConfigError([
        { code: 'OPTION_INVALID', path: 'resweep', message: messageOf(error) },
      ]);
    }
  }
  const tiered =
    runtimes.length === 0
      ? undefined
      : new TieredStore(runtimes, {
          defaultTtlMs: options.ttlMs,
          resweepMs,
          onPromote: (layer, key, from) =>
            cache?.emitLayerEvent({
              type: 'layer:promoted',
              layer: layer.name,
              key,
              from: from.name,
            }),
          onDrop: (layer, key, reason) =>
            cache?.emitLayerEvent({ type: 'layer:dropped', layer: layer.name, key, reason }),
        });

  const {
    layers: _layers,
    extensions: _extensions,
    strict,
    onDiagnostic: _onDiagnostic,
    resweep: _resweep,
    ...cacheOptions
  } = options;
  const {
    enabled: _enabled,
    extensions: _memoryExtensions,
    name: _name,
    promote: _promote,
    maxTtl: _maxTtl,
    admit: _admit,
    ...l1Options
  } = memoryOptions;
  const hybridOptions: LazyLayersCacheOptions<K, V> = {
    ...cacheOptions,
    levels: { ...cacheOptions.levels, L1: { ...cacheOptions.levels?.L1, ...l1Options } },
    ...(memoryEnabled ? {} : { l1: false as const }),
  };

  try {
    cache = new LayeredCache<K, V>(
      hybridOptions,
      tiered,
      { enabled: memoryEnabled, name: memoryName, extensions: memoryExtensions.metadata },
      diagnostics,
    );
  } catch (error) {
    void tiered?.close();
    throw error;
  }
  const built = cache;
  const logDiagnostic = (diagnostic: Diagnostic) => built.logDiagnostic(diagnostic);
  for (const diagnostic of diagnostics.all()) logDiagnostic(diagnostic);
  diagnostics.setListener((diagnostic) => {
    logDiagnostic(diagnostic);
    try {
      options.onDiagnostic?.(diagnostic);
    } catch {
      // A throwing callback must not stop the event below.
    }
    built.emitLayerEvent({ type: 'diagnostic', diagnostic });
  });
  if (strict) {
    try {
      diagnostics.assertStrict();
    } catch (error) {
      void cache.close();
      throw error;
    }
  }
  return cache;
}

function layerConfig(
  spec: StoreLayerSpec,
  path: string,
  index: number,
  issues: ConfigIssue[],
  diagnostics: Diagnostics,
  local: ReadonlyMap<string, ExtensionDefinition<never>>,
  taken: ReadonlySet<string>,
): LayerConfig | undefined {
  const options: LayerOptions = spec.options ?? {};
  // A default name is numbered when taken; only a duplicate the user wrote is an error.
  let name = options.name ?? spec.kind;
  if (options.name === undefined && taken.has(name)) {
    let suffix = 2;
    while (taken.has(`${spec.kind}-${suffix}`)) suffix++;
    name = `${spec.kind}-${suffix}`;
  }
  if (typeof name !== 'string' || !LAYER_NAME.test(name)) {
    issues.push({
      code: 'LAYER_NAME_INVALID',
      path: `${path}.name`,
      message: LAYER_NAME_RULE,
    });
    return undefined;
  }

  let store: ReturnType<typeof adaptStore>;
  try {
    const created = spec.create();
    if (created instanceof MemoryStore) {
      created[policyFailureListener] = (message, error) =>
        diagnostics.report(policyFailure(name, message, error));
    }
    store = adaptStore(created, spec.kind);
  } catch (error) {
    issues.push({ code: 'LAYER_CREATE_FAILED', path, message: messageOf(error) });
    return undefined;
  }
  const capabilities: LayerCapabilities = {
    ...detectCapabilities(store),
    ...options.capabilities,
  };

  const extensions = resolveExtensions(
    options.extensions,
    { layer: name, kind: spec.kind, scope: spec.scope, capabilities },
    `${path}.extensions`,
    diagnostics,
    local,
  );
  // Extension defaults first, explicit options last: what the user wrote wins.
  const merged: LayerOptions = Object.assign({}, ...extensions.options, stripUndefined(options));
  for (const wrap of extensions.wrappers) {
    try {
      const wrapped = wrap(store);
      store = adaptStore(wrapped, spec.kind);
    } catch (error) {
      diagnostics.report({
        code: 'EXTENSION_MOUNT_FAILED',
        severity: 'error',
        layer: name,
        path: `${path}.extensions`,
        message: `a store wrapper failed: ${messageOf(error)}`,
      });
    }
  }

  const duration = (key: string, value: Duration | undefined): number | undefined => {
    if (value === undefined) return undefined;
    try {
      const parsed = ms(value);
      if (parsed <= 0) throw new RangeError('must be greater than 0');
      return parsed;
    } catch (error) {
      issues.push({ code: 'OPTION_INVALID', path: `${path}.${key}`, message: messageOf(error) });
      return undefined;
    }
  };
  let ttlMs = duration('ttl', merged.ttl);
  const maxTtlMs = duration('maxTtl', merged.maxTtl);
  if (ttlMs !== undefined && maxTtlMs !== undefined && ttlMs > maxTtlMs) {
    diagnostics.report({
      code: 'LAYER_TTL_CAPPED',
      severity: 'warning',
      layer: name,
      path: `${path}.ttl`,
      message: `ttl (${ttlMs} ms) is above maxTtl (${maxTtlMs} ms) and was capped`,
    });
    ttlMs = maxTtlMs;
  }
  const deadlineMs =
    duration('limits.deadline', merged.limits?.deadline) ?? DEFAULT_LAYER_DEADLINE_MS;

  const promote = validPromote(merged.promote, `${path}.promote`, issues);
  const positive = (key: string, value: number | undefined, fallback: number): number => {
    if (value === undefined) return fallback;
    if (!Number.isSafeInteger(value) || value < 1) {
      issues.push({
        code: 'OPTION_INVALID',
        path: `${path}.${key}`,
        message: 'must be a whole number of at least 1',
      });
      return fallback;
    }
    return value;
  };
  const breaker =
    merged.breaker === false
      ? (false as const)
      : {
          failureThreshold: positive(
            'breaker.failureThreshold',
            merged.breaker?.failureThreshold,
            DEFAULT_LAYER_BREAKER_FAILURES,
          ),
          cooldownMs:
            duration('breaker.cooldown', merged.breaker?.cooldown) ??
            DEFAULT_LAYER_BREAKER_COOLDOWN_MS,
        };
  if (merged.write !== undefined && merged.write !== 'await' && merged.write !== 'background') {
    issues.push({
      code: 'OPTION_INVALID',
      path: `${path}.write`,
      message: "must be 'await' or 'background'",
    });
  }
  for (const bound of ['maxValueBytes', 'minValueBytes'] as const) {
    const value = merged.admit?.[bound];
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
      issues.push({
        code: 'OPTION_INVALID',
        path: `${path}.admit.${bound}`,
        message: 'must be a whole number of bytes',
      });
    }
  }

  return {
    index,
    name,
    kind: spec.kind,
    scope: spec.scope,
    store,
    capabilities,
    ttlMs,
    maxTtlMs,
    promote,
    admit: { ...merged.admit },
    readOnly: merged.readOnly === true,
    write: merged.write === 'background' ? 'background' : 'await',
    maxConcurrent: positive(
      'limits.maxConcurrent',
      merged.limits?.maxConcurrent,
      DEFAULT_LAYER_MAX_CONCURRENT,
    ),
    maxQueue: positive('limits.maxQueue', merged.limits?.maxQueue, DEFAULT_LAYER_MAX_QUEUE),
    deadlineMs,
    breaker,
    coordinator: merged.coordinator === true,
    extensions: extensions.metadata,
    owned: spec.owned,
  };
}

function validPromote(value: unknown, path: string, issues: ConfigIssue[]): PromotePolicy {
  if (value === undefined) return 'always';
  if (value === 'always' || value === 'never' || value === 'adaptive') return value;
  const minHits = (value as { minHits?: unknown })?.minHits;
  if (
    typeof minHits === 'number' &&
    Number.isSafeInteger(minHits) &&
    minHits >= 1 &&
    minHits <= 15
  ) {
    return { minHits };
  }
  issues.push({
    code: 'OPTION_INVALID',
    path,
    message: "must be 'always', 'never', 'adaptive' or { minHits: 1..15 }",
  });
  return 'always';
}

function policyFailure(layer: string, message: string, error: unknown): Diagnostic {
  return {
    code: 'POLICY_FAILED',
    severity: 'error',
    layer,
    message: `${message}: ${messageOf(error)}`,
    hint: 'Fix the custom policy. The layer keeps working with FIFO eviction until restarted.',
  };
}

function stripUndefined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, item]) => item !== undefined),
  ) as Partial<T>;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
