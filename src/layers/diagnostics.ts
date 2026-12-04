/**
 * Non-fatal findings about a cache's configuration and adapters.
 *
 * A diagnostic never stops the cache. It is recorded once, reported through
 * the `diagnostic` callback and readable as JSON from `cache.layers.diagnostics()`,
 * so a person or an agent can fix the configuration later. `strict: true`
 * turns every `error`-severity diagnostic into a {@link CacheConfigError}.
 */
import { CacheConfigError, type ConfigIssue } from './errors.js';

export type DiagnosticSeverity = 'error' | 'warning' | 'info';

export interface Diagnostic {
  /** Stable code. See {@link DIAGNOSTIC_CODES} for what each means and how to fix it. */
  code: DiagnosticCode;
  severity: DiagnosticSeverity;
  /** The layer the finding is about, when there is one. */
  layer?: string;
  /** Dotted path to the setting, for example `layers[1].extensions.acme.region`. */
  path?: string;
  message: string;
  hint?: string;
}

/**
 * Every diagnostic code, with what it means. The catalogue is exported so
 * documentation and agents can explain a code without the source.
 */
export const DIAGNOSTIC_CODES = {
  EXTENSION_UNKNOWN:
    'An extension key that no registered extension handles. It is kept as metadata only.',
  EXTENSION_KEY_INVALID:
    'An extension key that is not namespaced. Use `vendor.name` or `x-name`; the entry is ignored.',
  EXTENSION_INVALID:
    "An extension value that failed the extension's validation. The extension is not mounted.",
  EXTENSION_UNSUPPORTED:
    'The layer lacks a capability the extension requires. The extension is not mounted.',
  EXTENSION_NOT_JSON:
    'A metadata value that is not plain JSON (a function, a cycle, a class instance). It is dropped.',
  EXTENSION_MOUNT_FAILED: 'The extension threw while mounting. The layer runs without it.',
  LAYER_DEFAULT_MEMORY:
    'No memory layer was configured, so the default in-process layer was added.',
  LAYER_NO_COORDINATOR:
    'No layer can hand out leases, so one load per key is guaranteed per process, not per fleet.',
  LAYER_PROMOTE_UNSAFE:
    'A promotable layer sits in front of an eventually consistent one; promoted copies may lag.',
  LAYER_CONTRACT:
    'An adapter returned something its contract forbids. Its answers are treated as misses.',
  LAYER_UNAVAILABLE: 'A layer failed or timed out and was skipped.',
  LAYER_TTL_CAPPED: 'A layer TTL is longer than its maxTtl and was capped.',
  LAYER_OPTION_IGNORED:
    'A setting that does not apply to this layer, for example promote on layer 0. It is ignored.',
  POLICY_FAILED:
    'A custom eviction policy threw or returned a slot that is not resident. The layer now evicts in insertion order.',
} as const;

export type DiagnosticCode = keyof typeof DIAGNOSTIC_CODES;

const MAX_DIAGNOSTICS = 256;

/** Collects diagnostics once each, bounded, and forwards new ones to a listener. */
export class Diagnostics {
  private readonly seen = new Set<string>();
  private readonly list: Diagnostic[] = [];
  private dropped = 0;

  constructor(private listener?: (diagnostic: Diagnostic) => void) {}

  /** Record a finding. Repeats of the same code, layer and path are ignored. */
  report(diagnostic: Diagnostic): void {
    const id = `${diagnostic.code}\u0000${diagnostic.layer ?? ''}\u0000${diagnostic.path ?? ''}`;
    if (this.seen.has(id)) return;
    if (this.list.length >= MAX_DIAGNOSTICS) {
      this.dropped++;
      return;
    }
    this.seen.add(id);
    this.list.push(Object.freeze({ ...diagnostic }));
    try {
      this.listener?.(diagnostic);
    } catch {
      // A listener must not break the cache.
    }
  }

  setListener(listener: ((diagnostic: Diagnostic) => void) | undefined): void {
    this.listener = listener;
  }

  /** Every finding so far, oldest first. Plain data, safe to `JSON.stringify`. */
  all(): readonly Diagnostic[] {
    return this.list.slice();
  }

  /** Findings beyond the 256 kept. */
  get droppedCount(): number {
    return this.dropped;
  }

  /** In strict mode, fail when any error-severity finding exists. */
  assertStrict(): void {
    const errors = this.list.filter((diagnostic) => diagnostic.severity === 'error');
    if (errors.length === 0) return;
    throw new CacheConfigError(
      errors.map(
        (diagnostic): ConfigIssue => ({
          code: diagnostic.code,
          path: diagnostic.path ?? diagnostic.layer ?? '',
          message: diagnostic.message,
          hint: diagnostic.hint,
        }),
      ),
    );
  }
}
