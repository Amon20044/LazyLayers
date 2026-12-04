/**
 * Errors of the layer system. Each has a literal `code`, so callers and agents
 * can branch on it without parsing messages.
 *
 * An adapter may throw any error. The layer runtime classifies it: these
 * classes say precisely what happened, and anything else counts as
 * {@link AdapterUnavailableError}.
 */

/** Why a layer operation could not run. */
export type UnavailableReason =
  | 'failed' // the adapter threw or rejected
  | 'timeout' // the operation passed the layer deadline
  | 'overload' // the layer's concurrency queue was full
  | 'circuit-open' // the layer's breaker is open after repeated failures
  | 'closed'; // the layer or the cache was closed

/** Transient: the layer could not answer now. The cache skips it and reads the next layer. */
export class AdapterUnavailableError extends Error {
  readonly code = 'LAYER_UNAVAILABLE';

  constructor(
    readonly layer: string,
    readonly operation: string,
    readonly reason: UnavailableReason,
    options?: { cause?: unknown },
  ) {
    super(`Layer "${layer}" could not run ${operation}: ${reason}`, options);
    this.name = 'AdapterUnavailableError';
  }
}

/** Permanent for this input, for example a value larger than the backend accepts. Never retried. */
export class AdapterRejectedError extends Error {
  readonly code = 'LAYER_REJECTED';

  constructor(
    readonly layer: string,
    readonly operation: string,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(`Layer "${layer}" rejected ${operation}: ${message}`, options);
    this.name = 'AdapterRejectedError';
  }
}

/** The adapter broke its own contract, for example returned a string where bytes were due. */
export class AdapterContractError extends Error {
  readonly code = 'LAYER_CONTRACT';

  constructor(
    readonly layer: string,
    readonly operation: string,
    message: string,
  ) {
    super(`Layer "${layer}" broke its contract in ${operation}: ${message}`);
    this.name = 'AdapterContractError';
  }
}

/** One problem found while building a cache from its configuration. */
export interface ConfigIssue {
  /** Stable code, listed in `DIAGNOSTIC_CODES`. */
  code: string;
  /** Dotted path to the setting, for example `layers[1].ttl`. */
  path: string;
  message: string;
  /** What to change. */
  hint?: string;
}

/**
 * The configuration cannot work, so the cache was not built. Lists every
 * problem at once instead of stopping at the first.
 */
export class CacheConfigError extends Error {
  readonly code = 'CACHE_CONFIG';

  constructor(readonly issues: readonly ConfigIssue[]) {
    super(
      `Invalid cache configuration:\n${issues
        .map((issue) => `  [${issue.code}] ${issue.path}: ${issue.message}`)
        .join('\n')}`,
    );
    this.name = 'CacheConfigError';
  }
}
