import type { ObservabilityCollector } from './collector.js';
import type { HistogramSnapshot } from './histogram.js';
import type { ScrapeGauges } from './inspector.js';

/** Live gauges resolved per scrape: layer sizes, L1 statistics and cache state. */
export type PrometheusGauges = ScrapeGauges;

const PRESSURE_STATES = ['normal', 'pressure', 'critical'] as const;
const PRESSURE_CAUSES = ['budget', 'available', 'psi', 'heap', 'process'] as const;

/**
 * Render the collector's counters + gauges in Prometheus text exposition format
 * (v0.0.4) with zero dependencies.
 *
 * Cardinality note: unlike some cache exporters we deliberately do NOT label by
 * cache key — that explodes series count and melts Prometheus in production. We
 * label by `level`/`kind`/`result` only, which stays bounded forever.
 */
export function renderPrometheus(
  collector: ObservabilityCollector,
  prefix: string,
  gauges: PrometheusGauges = {},
): string {
  const o = collector.overview();
  const c = o.counters;
  const lines: string[] = [];

  const counter = (
    name: string,
    help: string,
    series: Array<{ labels?: Record<string, string>; value: number }>,
  ): void => {
    lines.push(`# HELP ${prefix}_${name} ${help}`);
    lines.push(`# TYPE ${prefix}_${name} counter`);
    for (const s of series) {
      lines.push(`${prefix}_${name}${formatLabels(s.labels)} ${s.value}`);
    }
  };

  const gauge = (name: string, help: string, value: number): void => {
    lines.push(`# HELP ${prefix}_${name} ${help}`);
    lines.push(`# TYPE ${prefix}_${name} gauge`);
    lines.push(`${prefix}_${name} ${value}`);
  };

  counter('hits_total', 'Cache hits by level', [
    { labels: { level: 'l1' }, value: c.hitsL1 },
    { labels: { level: 'l2' }, value: c.hitsL2 },
  ]);
  counter('misses_total', 'Cache misses by level', [
    { labels: { level: 'l1' }, value: c.missesL1 },
    { labels: { level: 'l2' }, value: c.missesL2 },
    { labels: { level: 'negative' }, value: c.missesNegative },
  ]);
  counter('writes_total', 'Set operations', [{ value: c.sets }]);
  counter('deletes_total', 'Delete operations by kind', [
    { labels: { kind: 'key' }, value: c.deletes },
    { labels: { kind: 'pattern' }, value: c.deletePatterns },
    { labels: { kind: 'tags' }, value: c.deleteTags },
  ]);
  counter('loader_total', 'Loader outcomes', [
    { labels: { result: 'success' }, value: c.loaderSuccess },
    { labels: { result: 'error' }, value: c.loaderError },
    { labels: { result: 'timeout' }, value: c.loaderTimeout },
  ]);
  counter('inflight_total', 'Inflight dedupe outcomes', [
    { labels: { kind: 'reuse' }, value: c.inflightReuse },
    { labels: { kind: 'bypass' }, value: c.inflightBypass },
  ]);
  counter('early_refresh_total', 'Background reloads started before expiry (earlyRefresh)', [
    { value: c.earlyRefresh },
  ]);
  counter('stale_hits_total', 'Stale values served (fail-safe)', [{ value: c.staleHit }]);
  counter('negative_cached_total', 'Negative entries stored', [{ value: c.negativeSet }]);
  counter('l2_total', 'L2 resilience events', [
    { labels: { kind: 'error' }, value: c.l2Error },
    { labels: { kind: 'skipped' }, value: c.l2Skipped },
  ]);
  counter('eventbus_total', 'Event-bus outcomes', [
    { labels: { kind: 'publish_error' }, value: c.eventBusPublishError },
    { labels: { kind: 'publish_skipped' }, value: c.eventBusPublishSkipped },
    { labels: { kind: 'received' }, value: c.invalidationReceived },
    { labels: { kind: 'duplicate' }, value: c.invalidationDuplicate },
    { labels: { kind: 'stale' }, value: c.invalidationStale },
  ]);
  counter('set_broadcast_total', 'Cross-instance L1 priming', [
    { labels: { kind: 'sent' }, value: c.setBroadcast },
    { labels: { kind: 'skipped' }, value: c.setBroadcastSkipped },
    { labels: { kind: 'received' }, value: c.setReceived },
  ]);
  counter('events_total', 'Total cache events observed', [{ value: o.totalEvents }]);

  gauge('hit_ratio', 'Hit ratio in [0,1]', round(o.hitRatio));
  gauge('uptime_seconds', 'Collector uptime in seconds', Math.round(o.uptimeMs / 1000));
  gauge('events_buffered', 'Events currently held in the in-memory ring buffer', o.bufferedEvents);

  const staleReasons = Object.entries(collector.staleHitsByReason());
  if (staleReasons.length > 0) {
    counter(
      'stale_served_total',
      'Stale values served, by reason',
      staleReasons.map(([reason, value]) => ({ labels: { reason }, value })),
    );
  }

  histogram(
    lines,
    `${prefix}_loader_duration_seconds`,
    'Loader call duration, successful or not',
    collector.loaderLatency(),
  );

  if (gauges.l1Size !== undefined) {
    gauge('l1_entries', 'Approximate L1 entry count', gauges.l1Size);
  }
  if (gauges.l2Size !== undefined) {
    gauge('l2_entries', 'Approximate L2 entry count', gauges.l2Size);
  }

  const l1 = gauges.l1;
  if (l1) {
    gauge('l1_bytes', 'Bytes charged to the memory budget by L1 entries', l1.retainedBytes);
    counter('l1_admissions_total', 'L1 writes, by outcome', [
      { labels: { result: 'admitted' }, value: l1.admitted },
      { labels: { result: 'rejected' }, value: l1.rejected },
    ]);
    if (l1.policyStats.evictions !== undefined) {
      counter('l1_evictions_total', 'Entries evicted by the L1 eviction policy', [
        { labels: { policy: l1.policy }, value: l1.policyStats.evictions },
      ]);
    }
    if (l1.policyStats.handSteps !== undefined) {
      counter('l1_sieve_hand_steps_total', 'Entries the SIEVE hand passed while evicting', [
        { value: l1.policyStats.handSteps },
      ]);
    }
    gauge('memory_budget_bytes', 'Shared memory budget hard cap', l1.budget.hardCap);
    gauge('memory_target_bytes', 'Current memory target; lowered under pressure', l1.budget.target);
    gauge(
      'memory_accounted_bytes',
      'Bytes reserved across the shared budget',
      l1.budget.accountedBytes,
    );
    lines.push(`# HELP ${prefix}_memory_pressure 1 for the current memory pressure state`);
    lines.push(`# TYPE ${prefix}_memory_pressure gauge`);
    for (const state of PRESSURE_STATES) {
      lines.push(
        `${prefix}_memory_pressure${formatLabels({ state })} ${l1.budget.pressureState === state ? 1 : 0}`,
      );
    }
    const causes = l1.budget.pressureCauses ?? [];
    lines.push(
      `# HELP ${prefix}_memory_pressure_cause 1 for each cause of the current memory pressure`,
    );
    lines.push(`# TYPE ${prefix}_memory_pressure_cause gauge`);
    for (const cause of PRESSURE_CAUSES) {
      lines.push(
        `${prefix}_memory_pressure_cause${formatLabels({ cause })} ${causes.includes(cause) ? 1 : 0}`,
      );
    }
    lines.push(`# HELP ${prefix}_l1_info Configuration of the built-in L1`);
    lines.push(`# TYPE ${prefix}_l1_info gauge`);
    lines.push(
      `${prefix}_l1_info${formatLabels({ policy: l1.policy, value_mode: l1.valueMode ?? 'encoded' })} 1`,
    );
  }

  const runtime = gauges.runtime;
  if (runtime) {
    gauge('inflight_keys', 'Keys with a load in progress', runtime.inflightKeys);
    gauge(
      'inflight_followers',
      "Callers waiting on another caller's load",
      runtime.inflightFollowers,
    );
    counter('inflight_rejected_total', 'Followers rejected by the waiter limit', [
      { value: runtime.rejectedFollowers },
    ]);
    gauge('stale_entries', 'Fail-safe snapshots held', runtime.staleEntries);
    gauge('stale_bytes', 'Bytes held by fail-safe snapshots', runtime.staleBytes);
    gauge('negative_entries', 'Remembered misses held', runtime.negativeEntries);
    gauge(
      'invalidation_trusted',
      '1 when L1 is trusted; 0 while invalidations may have been missed',
      runtime.invalidationTrusted ? 1 : 0,
    );
  }

  return `${lines.join('\n')}\n`;
}

function histogram(lines: string[], name: string, help: string, snapshot: HistogramSnapshot): void {
  lines.push(`# HELP ${name} ${help}`);
  lines.push(`# TYPE ${name} histogram`);
  snapshot.bounds.forEach((bound, index) => {
    lines.push(`${name}_bucket{le="${bound}"} ${snapshot.cumulativeCounts[index]}`);
  });
  lines.push(`${name}_bucket{le="+Inf"} ${snapshot.count}`);
  lines.push(`${name}_sum ${round(snapshot.sum)}`);
  lines.push(`${name}_count ${snapshot.count}`);
}

function formatLabels(labels?: Record<string, string>): string {
  if (!labels) return '';
  const entries = Object.entries(labels);
  if (entries.length === 0) return '';
  return `{${entries.map(([k, v]) => `${k}="${escapeLabel(v)}"`).join(',')}}`;
}

function escapeLabel(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

function round(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}
