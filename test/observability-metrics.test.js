/** Loader latency histogram, scrape-time gauges and store descriptions. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

const {
  createCache,
  describeStore,
  Histogram,
  MemoryStore,
  ObservabilityCollector,
  renderPrometheus,
} = await import('../dist/index.js');

function request(handler, path) {
  return new Promise((resolve) => {
    let body = '';
    const res = {
      statusCode: 0,
      headers: {},
      setHeader() {},
      writeHead(code, headers) {
        this.statusCode = code;
        Object.assign(this.headers, headers ?? {});
      },
      write(chunk) {
        body += chunk;
        return true;
      },
      end(chunk) {
        if (chunk) body += chunk;
        resolve({ status: this.statusCode, body });
      },
      on() {},
    };
    handler({ url: path, method: 'GET', headers: {}, on() {} }, res);
  });
}

test('the histogram buckets observations cumulatively and estimates quantiles', () => {
  const histogram = new Histogram([0.01, 0.1, 1]);
  for (const ms of [1, 5, 50, 50, 500, 5000]) histogram.observeMs(ms);
  const snapshot = histogram.snapshot();
  assert.deepEqual(snapshot.cumulativeCounts, [2, 4, 5, 6]);
  assert.equal(snapshot.count, 6);
  assert.equal(histogram.quantile(0.5), 0.1);
  assert.equal(histogram.quantile(1), Number.POSITIVE_INFINITY);
  histogram.observe(Number.NaN);
  assert.equal(histogram.snapshot().count, 6, 'invalid observations are ignored');
});

test('the collector records loader latency and stale values by reason', () => {
  const collector = new ObservabilityCollector(10);
  collector.handle({ type: 'loader:success', key: 'a', durationMs: 3 });
  collector.handle({ type: 'loader:error', key: 'b', durationMs: 40, error: new Error('x') });
  collector.handle({ type: 'stale:hit', key: 'c', reason: 'revalidate' });
  collector.handle({ type: 'stale:hit', key: 'd', reason: 'loader-error' });
  collector.handle({ type: 'stale:hit', key: 'e', reason: 'revalidate' });
  assert.equal(collector.loaderLatency().count, 2);
  assert.deepEqual(collector.staleHitsByReason(), { revalidate: 2, 'loader-error': 1 });

  const text = renderPrometheus(collector, 'lazycache', {});
  assert.match(text, /# TYPE lazycache_loader_duration_seconds histogram/);
  assert.match(text, /lazycache_loader_duration_seconds_bucket\{le="\+Inf"\} 2/);
  assert.match(text, /lazycache_stale_served_total\{reason="revalidate"\} 2/);

  collector.reset();
  assert.equal(collector.loaderLatency().count, 0);
  assert.deepEqual(collector.staleHitsByReason(), {});
});

test('a scrape reports L1, memory budget and in-flight gauges without key labels', async () => {
  const cache = createCache({
    logging: { enabled: false },
    levels: { L1: { policy: 'sieve' } },
    observability: {
      enabled: true,
      server: false,
      quiet: true,
      auth: { disabled: true },
      prometheus: true,
    },
  });
  try {
    await cache.getOrSet('user:secret-42', async () => ({ id: 42 }));
    await cache.get('user:secret-42');
    const handler = cache.getObservabilityHandler();
    const { status, body } = await request(handler, '/__lazylayers/metrics');
    assert.equal(status, 200);
    for (const metric of [
      'lazycache_l1_bytes',
      'lazycache_l1_admissions_total{result="admitted"} 1',
      'lazycache_l1_evictions_total{policy="sieve"} 0',
      'lazycache_memory_pressure{state="normal"} 1',
      'lazycache_l1_info{policy="sieve",value_mode="encoded"} 1',
      'lazycache_inflight_keys 0',
      'lazycache_invalidation_trusted 1',
      'lazycache_loader_duration_seconds_count 1',
    ]) {
      assert.ok(body.includes(metric), `missing ${metric}`);
    }
    assert.ok(!body.includes('secret-42'), 'keys never become metric labels');

    const gauges = JSON.parse((await request(handler, '/__lazylayers/api/gauges')).body);
    assert.equal(gauges.l1.policy, 'sieve');
    assert.equal(gauges.runtime.invalidationTrusted, true);
    assert.equal(gauges.loaderLatency.count, 1);
  } finally {
    await cache.close();
  }
});

test('stores describe themselves, and custom stores fall back to their class name', () => {
  const store = new MemoryStore({ levels: { L1: { policy: 'fifo', valueMode: 'reference' } } });
  try {
    assert.deepEqual(describeStore(store), {
      kind: 'memory',
      label: 'In-process memory (fifo, reference)',
      details: { policy: 'fifo', valueMode: 'reference', maxEntries: 1000, admission: true },
    });
  } finally {
    store.close();
  }
  class MyStore {}
  assert.deepEqual(describeStore(new MyStore()), { kind: 'custom', label: 'MyStore' });
  assert.equal(describeStore(undefined), undefined);
});
