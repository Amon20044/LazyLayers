export const DEFAULT_CACHE_TTL_MS = 60 * 60 * 1_000;
export const DEFAULT_L1_MAX_ENTRIES = 1_000;
/** Minimum for the automatic in-flight lifetime, extended to cover wait and loader budgets. */
export const DEFAULT_INFLIGHT_TTL_MS = 5_000;
/** Finite default prevents an unconfigured miss storm retaining promises forever. */
export const DEFAULT_INFLIGHT_MAX_ENTRIES = 1_024;

/**
 * Safety defaults.
 *
 * Every feature below is opt-out rather than opt-in. A cache that only protects
 * you once you have read the whole options reference protects nobody on their
 * first deploy, which is exactly when the protection matters most.
 *
 * The numbers are deliberately conservative: large enough that a healthy system
 * never notices them, small enough that an unhealthy one degrades instead of
 * piling up work.
 */

/** How long a value stays usable as a fallback past its normal expiry. */
export const DEFAULT_STALE_TTL_MS = 30 * 1_000;

/** How long "this key does not exist" is remembered. */
export const DEFAULT_NEGATIVE_TTL_MS = 10 * 1_000;

/** Ceiling on remembered misses, so a scan for absent keys cannot grow the heap. */
export const DEFAULT_NEGATIVE_MAX_ENTRIES = 10_000;

/**
 * Ceiling on a single loader call. Generous on purpose: this exists to stop a
 * loader that will never return, not to enforce a latency budget.
 */
export const DEFAULT_LOADER_HARD_TIMEOUT_MS = 10 * 1_000;

/** Consecutive failures before a circuit breaker opens. */
export const DEFAULT_BREAKER_FAILURE_THRESHOLD = 3;

/** Longest a breaker stays open before probing again. */
export const DEFAULT_BREAKER_COOLDOWN_MS = 30 * 1_000;

/**
 * How long a breaker first stays open. Each failed probe doubles it, up to
 * the cooldown, so a failover of a few seconds is over in about a second
 * while a long outage is still probed only twice a minute.
 */
export const DEFAULT_BREAKER_MIN_COOLDOWN_MS = 1_000;

/** Lifetime of a distributed lock, and how long a caller waits to acquire one. */
export const DEFAULT_LOCK_TTL_MS = 10_000;
export const DEFAULT_LOCK_WAIT_TIMEOUT_MS = 10_050;
export const DEFAULT_LOCK_POLL_MS = 50;

/**
 * With a shared L2 and no event bus, how long a tag token read from L2 is
 * trusted before it is read again.
 */
export const DEFAULT_TAG_CHECK_MS = 1_000;
