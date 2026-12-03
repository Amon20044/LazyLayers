# Benchmark results by version

Each directory holds the raw output of the benchmark harnesses for one released version, recorded on
one machine. They are the reference points for later comparisons.

A stored number is only a record. To compare two versions, run both on the same machine in the same
session; never compare a fresh number with a stored one from another day or another machine.

## Comparing the working tree with a release

```sh
npm run build
node scripts/build-baseline.mjs 0.7.0        # rebuilds the release from its git tag into .baseline/

LAZY_AUDIT_MODULE=.baseline/0.7.0/dist/index.js LAZY_AUDIT_OUTPUT=/tmp/before.json node benchmarks/audit.mjs
LAZY_AUDIT_OUTPUT=/tmp/after.json node benchmarks/audit.mjs
node scripts/audit-compare.mjs /tmp/before.json /tmp/after.json
```

Run CPU benchmarks one at a time, with nothing else heavy on the machine.

## 0.7.0

Recorded on an Apple M5 (10 logical CPUs), Node 24.21.0, macOS. Exact environment is in each file's
`metadata` block.

| File | Harness | What it measures |
|---|---|---|
| `micro.json` | `benchmarks/audit.mjs` | Warm L1 reads, `has`, L2-to-L1 promotion, in-flight registration, same-key herds |
| `policies.json` | `benchmarks/audit-policies.mjs` | Hit ratios and CPU for admission on and off across ten synthetic traces |
| `herd.json` | `benchmarks/herd.mjs` | Loader calls for 10,000 concurrent callers on one cold key |
| `release-memory.json` | `benchmarks/release-memory.mjs` | Hot keys, distinct-key surges, oversized values, changing hot sets, L2 failure, memory pressure |
| `*.log`, `*.meta.json` | `scripts/audit-runner.mjs` | Wall time, peak RSS and exit status of the run |

## 8.0.0

| File | Harness | What it measures |
|---|---|---|
| `herd-million.json` | `benchmarks/herd-million.mjs` | 1,000,000 concurrent callers on one cold key, in one process and across 10 processes sharing Redis: loader calls, values served, time |
| `api-stress.json` | `benchmarks/api-stress.mjs` | 1,000,000 HTTP requests with and without LazyLayers: requests per second, latency percentiles, server CPU and memory every 250 ms, database queries, hits by layer |
