/**
 * Upper bounds in seconds for latency histograms, Prometheus style. Spans a
 * sub-millisecond L1 hit to a ten-second loader timeout.
 */
export const LATENCY_BUCKETS_SECONDS: readonly number[] = [
  0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10,
];

/** A read-only view of a histogram, cumulative like the Prometheus exposition format. */
export interface HistogramSnapshot {
  /** Upper bound of each bucket in seconds; a final +Inf bucket is implied. */
  bounds: readonly number[];
  /** Observations at or below each bound, then the total (the +Inf bucket). */
  cumulativeCounts: number[];
  /** Sum of all observations in seconds. */
  sum: number;
  count: number;
}

/**
 * A fixed-bucket histogram. Recording is a bounded scan over at most 14 bounds
 * and two numeric updates; it allocates nothing.
 */
export class Histogram {
  private readonly counts: Float64Array;
  private sum = 0;
  private count = 0;

  constructor(private readonly bounds: readonly number[] = LATENCY_BUCKETS_SECONDS) {
    this.counts = new Float64Array(bounds.length + 1);
  }

  /** Record one observation in seconds. Negative or non-finite values are ignored. */
  observe(seconds: number): void {
    if (!Number.isFinite(seconds) || seconds < 0) return;
    let bucket = 0;
    while (bucket < this.bounds.length && seconds > (this.bounds[bucket] as number)) bucket += 1;
    this.counts[bucket] = (this.counts[bucket] as number) + 1;
    this.sum += seconds;
    this.count += 1;
  }

  /** Record one observation in milliseconds. */
  observeMs(milliseconds: number): void {
    this.observe(milliseconds / 1000);
  }

  snapshot(): HistogramSnapshot {
    const cumulativeCounts: number[] = [];
    let running = 0;
    for (const count of this.counts) {
      running += count;
      cumulativeCounts.push(running);
    }
    return { bounds: this.bounds, cumulativeCounts, sum: this.sum, count: this.count };
  }

  /** Approximate quantile in seconds from bucket bounds; undefined when empty. */
  quantile(q: number): number | undefined {
    if (this.count === 0) return undefined;
    const target = Math.max(1, Math.ceil(this.count * q));
    let running = 0;
    for (let bucket = 0; bucket < this.counts.length; bucket++) {
      running += this.counts[bucket] as number;
      if (running >= target) return this.bounds[bucket] ?? Number.POSITIVE_INFINITY;
    }
    return Number.POSITIVE_INFINITY;
  }

  reset(): void {
    this.counts.fill(0);
    this.sum = 0;
    this.count = 0;
  }
}
