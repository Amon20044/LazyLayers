import type { Coordination } from './types.js';

export interface RateLimitOptions {
  /** Requests allowed per window. */
  limit: number;
  /** Window length in milliseconds. */
  windowMs: number;
  /** How much this request counts (default 1). */
  cost?: number;
}

export interface RateLimitResult {
  allowed: boolean;
  /** Requests counted in the current window, including this one. */
  count: number;
  limit: number;
  remaining: number;
  /** Epoch ms when the window ends. */
  resetAt: number;
}

/**
 * Fixed-window rate limiting on any coordination backend: one atomic increment per request. The
 * first request of a window starts it; the counter expires with the window. Shared by every
 * instance, so the limit holds across processes, Workers and serverless instances.
 */
export async function consumeRateLimit(
  coordination: Pick<Coordination, 'incr'>,
  key: string,
  options: RateLimitOptions,
): Promise<RateLimitResult> {
  const { limit, windowMs, cost = 1 } = options;
  if (!Number.isSafeInteger(limit) || limit < 0)
    throw new RangeError('limit must be a non-negative safe integer');
  if (!Number.isFinite(windowMs) || windowMs <= 0)
    throw new RangeError('windowMs must be a positive number');
  const { value, expiresAt } = await coordination.incr(key, { by: cost, ttlMs: windowMs });
  return {
    allowed: value <= limit,
    count: value,
    limit,
    remaining: Math.max(0, limit - value),
    resetAt: expiresAt ?? Date.now() + windowMs,
  };
}
