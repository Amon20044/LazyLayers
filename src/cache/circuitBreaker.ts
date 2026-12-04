import {
  DEFAULT_BREAKER_COOLDOWN_MS,
  DEFAULT_BREAKER_FAILURE_THRESHOLD,
  DEFAULT_BREAKER_MIN_COOLDOWN_MS,
} from './defaults.js';

export type CircuitBreakerState = 'closed' | 'open' | 'half-open';

export interface CircuitBreakerOptions {
  enabled?: boolean;
  failureThreshold?: number;
  /** Longest the breaker stays open before letting a probe through. Default 30 s. */
  cooldownMs?: number;
  /**
   * How long it first stays open; each failed probe doubles it, up to
   * `cooldownMs`. Default 1 s.
   */
  minCooldownMs?: number;
}

export class CircuitBreaker {
  private state: CircuitBreakerState = 'closed';
  private failures = 0;
  private openedAt = 0;
  private epoch = 0;
  private probeInFlight = false;
  /** How long the breaker stays open this time. */
  private cooldownMs = 0;

  constructor(private readonly options: CircuitBreakerOptions = {}) {}

  get currentState(): CircuitBreakerState {
    return this.state;
  }

  get currentEpoch(): number {
    return this.epoch;
  }

  canCall(): boolean {
    if (this.options.enabled === false) {
      return true;
    }

    if (this.state === 'closed') {
      return true;
    }

    if (this.state === 'open' && Date.now() - this.openedAt >= this.cooldownMs) {
      this.state = 'half-open';
      this.epoch += 1;
      this.probeInFlight = false;
    }
    if (this.state === 'half-open') {
      if (this.probeInFlight) return false;
      this.probeInFlight = true;
      return true;
    }
    return false;
  }

  /**
   * The dependency reported that it is reachable again, as a Redis client
   * does when it reconnects: let the next call through as a probe now rather
   * than after the rest of the cooldown.
   */
  probeNow(): void {
    if (this.state === 'open') this.openedAt = Date.now() - this.cooldownMs;
  }

  recordSuccess(epoch?: number): void {
    if (this.options.enabled === false) {
      return;
    }

    if (epoch !== undefined && epoch !== this.epoch) return;
    this.state = 'closed';
    this.probeInFlight = false;
    this.failures = 0;
    this.openedAt = 0;
  }

  recordFailure(epoch?: number): CircuitBreakerState {
    if (this.options.enabled === false) {
      return this.state;
    }

    if (epoch !== undefined && epoch !== this.epoch) return this.state;
    if (this.state === 'half-open') {
      // The probe failed: stay open twice as long, up to the cooldown.
      this.open(Math.min(this.cooldownMs * 2, this.getCooldownMs()));
      return this.state;
    }

    this.failures += 1;

    if (this.failures >= this.getFailureThreshold()) {
      this.open(Math.min(this.getMinCooldownMs(), this.getCooldownMs()));
    }

    return this.state;
  }

  private open(cooldownMs: number): void {
    this.cooldownMs = cooldownMs;
    this.state = 'open';
    this.openedAt = Date.now();
    this.epoch += 1;
    this.probeInFlight = false;
  }

  private getFailureThreshold(): number {
    return this.options.failureThreshold ?? DEFAULT_BREAKER_FAILURE_THRESHOLD;
  }

  private getCooldownMs(): number {
    return this.options.cooldownMs ?? DEFAULT_BREAKER_COOLDOWN_MS;
  }

  private getMinCooldownMs(): number {
    return this.options.minCooldownMs ?? DEFAULT_BREAKER_MIN_COOLDOWN_MS;
  }
}
