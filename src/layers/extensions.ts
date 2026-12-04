/**
 * Layer extensions: custom properties that ride on a layer.
 *
 * Any layer accepts `extensions: { 'vendor.name': value }`. A key is one of:
 * - **Registered** (`defineExtension`): its value is validated. When the layer
 *   has the capabilities the extension requires, it is mounted, which can
 *   adjust the layer's options or wrap its store.
 * - **Unregistered:** kept as JSON metadata, visible in `describe()`.
 *
 * Nothing here can stop a cache from starting. A bad key, a bad value, a
 * missing capability or a mount that throws becomes a diagnostic, and the
 * layer runs without that extension. `strict: true` makes error-severity
 * diagnostics fatal, for CI.
 */
import type { EncodedCacheStore } from '../types/core.types.js';
import type { CacheKey } from '../types/index.js';
import type { Diagnostics } from './diagnostics.js';
import type {
  BuiltInLayerExtensions,
  LayerCapabilities,
  LayerExtensions,
  LayerOptions,
  LayerScope,
} from './types.js';

/** What an extension sees about the layer it is mounted on. */
export interface ExtensionContext {
  layer: string;
  kind: string;
  scope: LayerScope;
  capabilities: LayerCapabilities;
}

/** What mounting an extension may change. Explicit layer options always win. */
export interface ExtensionMount {
  /** Defaults for layer options the user did not set. */
  options?: Pick<LayerOptions, 'readOnly' | 'promote' | 'admit' | 'maxTtl' | 'ttl' | 'write'>;
  /** Wrap the layer's store, for example to add encryption or metrics. */
  wrapStore?: (store: EncodedCacheStore<CacheKey, unknown>) => EncodedCacheStore<CacheKey, unknown>;
  /** Plain data to show in `describe()` instead of the raw value. */
  describe?: unknown;
}

type AllExtensions = LayerExtensions & BuiltInLayerExtensions;

/** An extension: a namespaced key, how to check its value, and what it does. */
export interface ExtensionDefinition<T = unknown> {
  /** `vendor.name`, for example `acme.encryption`. */
  key: string;
  /** One line, shown in diagnostics. */
  description?: string;
  /** Return an error message for a bad value, or nothing when it is fine. */
  validate?: (value: unknown) => string | undefined;
  /** Capabilities the layer must have, for example `{ consistency: 'strong' }`. */
  requires?: Partial<LayerCapabilities>;
  /** Layer kinds this extension applies to, for example `['redis']`. Default: all. */
  kinds?: readonly string[];
  /** Apply the extension. Runs once, when the cache is built. */
  mount?: (value: T, context: ExtensionContext) => ExtensionMount | undefined;
}

const KEY_PATTERN = /^(?:x-[\w.-]+|[a-z0-9][\w-]*(?:\.[\w-]+)+)$/i;
const MAX_METADATA_BYTES = 16 * 1024;

const registry = new Map<string, ExtensionDefinition<never>>();

/**
 * Define an extension. Typed by the key's entry in `LayerExtensions` when the
 * key is declared there.
 */
export function defineExtension<K extends keyof AllExtensions>(
  definition: ExtensionDefinition<AllExtensions[K]> & { key: K },
): ExtensionDefinition<AllExtensions[K]>;
export function defineExtension<T>(definition: ExtensionDefinition<T>): ExtensionDefinition<T>;
export function defineExtension<T>(definition: ExtensionDefinition<T>): ExtensionDefinition<T> {
  if (typeof definition?.key !== 'string' || !KEY_PATTERN.test(definition.key)) {
    throw new TypeError(
      `defineExtension: key must be namespaced, like "vendor.name" or "x-name" (got ${String(definition?.key)})`,
    );
  }
  return Object.freeze({ ...definition });
}

/**
 * Register an extension for every cache in this process. Registering the same
 * definition again is a no-op. A different definition under a taken key
 * throws, because two meanings for one key would be a silent bug.
 */
export function registerExtension(definition: ExtensionDefinition<never>): void {
  const existing = registry.get(definition.key);
  if (existing === definition) return;
  if (existing !== undefined) {
    throw new TypeError(`An extension is already registered under "${definition.key}"`);
  }
  registry.set(definition.key, definition);
}

/** Keys of every registered extension, for diagnostics and agents. */
export function registeredExtensions(): string[] {
  return [...registry.keys()].sort();
}

const label = (key: 'lazy.label' | 'lazy.owner') =>
  defineExtension({
    key,
    description: key === 'lazy.label' ? 'Human-readable layer label' : 'Owning team or service',
    validate: (value) =>
      typeof value === 'string' && value.length > 0 && value.length <= 128
        ? undefined
        : 'must be a string of 1 to 128 characters',
  });
registerExtension(label('lazy.label') as ExtensionDefinition<never>);
registerExtension(label('lazy.owner') as ExtensionDefinition<never>);

/** The outcome of resolving one layer's extensions. */
export interface ResolvedExtensions {
  /** JSON-safe values for `describe()`. */
  metadata: Record<string, unknown>;
  /** Option defaults from mounted extensions, in key order. */
  options: ExtensionMount['options'][];
  /** Store wrappers from mounted extensions, in key order. */
  wrappers: NonNullable<ExtensionMount['wrapStore']>[];
}

/** Validate and mount a layer's extensions. Never throws: problems become diagnostics. */
export function resolveExtensions(
  input: unknown,
  context: ExtensionContext,
  path: string,
  diagnostics: Diagnostics,
  local: ReadonlyMap<string, ExtensionDefinition<never>>,
): ResolvedExtensions {
  const resolved: ResolvedExtensions = { metadata: {}, options: [], wrappers: [] };
  if (input === undefined) return resolved;
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    diagnostics.report({
      code: 'EXTENSION_INVALID',
      severity: 'error',
      layer: context.layer,
      path,
      message: 'extensions must be an object of namespaced keys',
      hint: "Use { 'vendor.name': value }.",
    });
    return resolved;
  }

  for (const key of Object.keys(input).sort()) {
    const value = (input as Record<string, unknown>)[key];
    const at = `${path}.${key}`;
    if (!KEY_PATTERN.test(key)) {
      diagnostics.report({
        code: 'EXTENSION_KEY_INVALID',
        severity: 'warning',
        layer: context.layer,
        path: at,
        message: `"${key}" is not a namespaced key, so it was ignored`,
        hint: `Rename it to "x-${key}" or "<vendor>.${key}".`,
      });
      continue;
    }

    const definition = local.get(key) ?? registry.get(key);
    if (definition === undefined) {
      if (!key.startsWith('x-')) {
        diagnostics.report({
          code: 'EXTENSION_UNKNOWN',
          severity: 'info',
          layer: context.layer,
          path: at,
          message: `No extension is registered for "${key}"; it is kept as metadata`,
          hint: 'Register it with registerExtension(), or prefix it with x- to mark it as metadata.',
        });
      }
      keepMetadata(resolved, key, value, context, at, diagnostics);
      continue;
    }

    const problem = safeValidate(definition, value);
    if (problem !== undefined) {
      diagnostics.report({
        code: 'EXTENSION_INVALID',
        severity: 'error',
        layer: context.layer,
        path: at,
        message: `${key} ${problem}, so it was not mounted`,
        hint: definition.description,
      });
      continue;
    }

    const missing = missingCapability(definition, context);
    if (missing !== undefined) {
      diagnostics.report({
        code: 'EXTENSION_UNSUPPORTED',
        severity: 'warning',
        layer: context.layer,
        path: at,
        message: `${key} needs ${missing}, which layer "${context.layer}" does not have`,
        hint: 'Put the extension on a layer that has the capability, or remove it.',
      });
      continue;
    }

    let mounted: ExtensionMount | undefined;
    try {
      mounted = definition.mount?.(value as never, context) ?? undefined;
    } catch (error) {
      diagnostics.report({
        code: 'EXTENSION_MOUNT_FAILED',
        severity: 'error',
        layer: context.layer,
        path: at,
        message: `${key} threw while mounting: ${error instanceof Error ? error.message : String(error)}`,
      });
      continue;
    }
    if (mounted?.options) resolved.options.push(mounted.options);
    if (typeof mounted?.wrapStore === 'function') resolved.wrappers.push(mounted.wrapStore);
    keepMetadata(
      resolved,
      key,
      mounted?.describe !== undefined ? mounted.describe : value,
      context,
      at,
      diagnostics,
    );
  }
  return resolved;
}

function safeValidate(definition: ExtensionDefinition<never>, value: unknown): string | undefined {
  try {
    return definition.validate?.(value) ?? undefined;
  } catch (error) {
    return `failed validation (${error instanceof Error ? error.message : String(error)})`;
  }
}

function missingCapability(
  definition: ExtensionDefinition<never>,
  context: ExtensionContext,
): string | undefined {
  if (definition.kinds !== undefined && !definition.kinds.includes(context.kind)) {
    return `a layer of kind ${definition.kinds.join(' or ')}`;
  }
  for (const [name, wanted] of Object.entries(definition.requires ?? {})) {
    const actual = context.capabilities[name as keyof LayerCapabilities];
    if (actual !== wanted) return `${name}: ${String(wanted)}`;
  }
  return undefined;
}

function keepMetadata(
  resolved: ResolvedExtensions,
  key: string,
  value: unknown,
  context: ExtensionContext,
  path: string,
  diagnostics: Diagnostics,
): void {
  let text: string | undefined;
  try {
    text = isPlainJson(value, 0, new Set()) ? JSON.stringify(value) : undefined;
  } catch {
    text = undefined;
  }
  if (text === undefined || Buffer.byteLength(text) > MAX_METADATA_BYTES) {
    diagnostics.report({
      code: 'EXTENSION_NOT_JSON',
      severity: 'warning',
      layer: context.layer,
      path,
      message: `${key} is not plain JSON of at most 16 KiB, so it is not shown in describe()`,
    });
    return;
  }
  resolved.metadata[key] = JSON.parse(text);
}

function isPlainJson(value: unknown, depth: number, seen: Set<unknown>): boolean {
  if (depth > 8) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object' || seen.has(value)) return false;
  if (!Array.isArray(value)) {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return false;
  }
  // `seen` holds the current path only: a repeated sibling is fine, a cycle is not.
  seen.add(value);
  const ok = (Array.isArray(value) ? value : Object.values(value)).every((item) =>
    isPlainJson(item, depth + 1, seen),
  );
  seen.delete(value);
  return ok;
}
