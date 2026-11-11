# Eviction policy matrix

Generated 2026-11-11 by `node --expose-gc benchmarks/policies.mjs` on Apple M5, Node v24.21.0, Darwin 27.0.0. 400,000 requests per trace over a 20,000-key universe, seed `0x5eedc0de`. Raw data: [`policies.json`](policies.json).

Miss ratio: lower is better. Bold marks the best real policy in each row. *Optimal* is Bélády's offline algorithm, which knows the future and bounds what any policy can achieve.

| Workload | Cache size | Optimal | lru | sieve | sieve-k3 | fifo | SIEVE − LRU (points) |
|---|---:|---:|---:|---:|---:|---:|---:|
| zipf-0.6 | 0.10% | 91.74% | 99.44% | 96.29% | **95.91%** | 99.45% | -3.15 |
| zipf-0.6 | 1.00% | 76.90% | 95.32% | **88.21%** | 88.36% | 95.77% | -7.11 |
| zipf-0.6 | 5.00% | 57.56% | 84.47% | **76.39%** | 76.79% | 86.06% | -8.08 |
| zipf-0.6 | 10.00% | 46.19% | 75.35% | **67.79%** | 68.14% | 77.64% | -7.56 |
| zipf-0.6 | 25.00% | 28.59% | 56.02% | **50.81%** | 50.89% | 59.38% | -5.21 |
| zipf-0.8 | 0.10% | 81.55% | 96.17% | 87.14% | **86.44%** | 96.54% | -9.03 |
| zipf-0.8 | 1.00% | 61.47% | 82.64% | **70.86%** | 71.15% | 85.06% | -11.78 |
| zipf-0.8 | 5.00% | 42.29% | 65.52% | **55.66%** | 55.98% | 69.22% | -9.86 |
| zipf-0.8 | 10.00% | 32.70% | 55.23% | **47.26%** | 47.37% | 59.42% | -7.97 |
| zipf-0.8 | 25.00% | 19.48% | 37.96% | **33.23%** | 33.23% | 42.29% | -4.72 |
| zipf-1.0 | 0.10% | 62.39% | 82.36% | 68.77% | **67.92%** | 85.11% | -13.59 |
| zipf-1.0 | 1.00% | 39.36% | 57.45% | 46.12% | **46.10%** | 62.09% | -11.33 |
| zipf-1.0 | 5.00% | 24.17% | 39.23% | **31.90%** | 31.93% | 43.64% | -7.33 |
| zipf-1.0 | 10.00% | 17.94% | 31.03% | **25.68%** | **25.68%** | 35.16% | -5.35 |
| zipf-1.0 | 25.00% | 10.57% | 19.82% | **17.01%** | **17.01%** | 23.26% | -2.81 |
| zipf-1.2 | 0.10% | 41.90% | 60.46% | 48.12% | **46.81%** | 66.23% | -12.34 |
| zipf-1.2 | 1.00% | 20.63% | 32.28% | 24.55% | **24.52%** | 37.14% | -7.73 |
| zipf-1.2 | 5.00% | 11.10% | 18.58% | **14.58%** | 14.63% | 21.93% | -4.00 |
| zipf-1.2 | 10.00% | 8.03% | 13.86% | **11.23%** | **11.23%** | 16.58% | -2.63 |
| zipf-1.2 | 25.00% | 5.01% | 8.52% | **7.36%** | **7.36%** | 10.44% | -1.16 |
| uniform | 0.10% | 96.11% | 99.90% | **99.90%** | 99.90% | 99.90% | -0.00 |
| uniform | 1.00% | 86.63% | 98.97% | 98.99% | 98.98% | **98.97%** | +0.02 |
| uniform | 5.00% | 70.62% | 94.95% | 94.96% | 94.97% | **94.94%** | +0.01 |
| uniform | 10.00% | 59.48% | 89.97% | **89.96%** | 89.98% | 89.99% | -0.01 |
| uniform | 25.00% | 39.62% | 75.21% | 75.17% | **75.15%** | 75.18% | -0.05 |
| zipf+one-hit-wonders | 0.10% | 59.65% | 76.07% | **64.75%** | 64.91% | 79.40% | -11.32 |
| zipf+one-hit-wonders | 1.00% | 44.58% | 59.29% | **50.59%** | **50.59%** | 62.79% | -8.70 |
| zipf+one-hit-wonders | 5.00% | 36.03% | 47.65% | **42.16%** | **42.16%** | 50.99% | -5.50 |
| zipf+one-hit-wonders | 10.00% | 34.40% | 42.87% | **39.04%** | **39.04%** | 46.13% | -3.82 |
| zipf+one-hit-wonders | 25.00% | 34.40% | 37.58% | **36.10%** | **36.10%** | 40.45% | -1.47 |
| zipf+scans | 0.10% | 94.68% | 96.69% | 95.47% | **95.42%** | 97.11% | -1.22 |
| zipf+scans | 1.00% | 92.64% | 95.07% | **93.64%** | **93.64%** | 95.18% | -1.43 |
| zipf+scans | 5.00% | 89.11% | 95.00% | **93.48%** | **93.48%** | 95.00% | -1.52 |
| zipf+scans | 10.00% | 84.69% | 95.00% | **93.48%** | **93.48%** | 95.00% | -1.52 |
| zipf+scans | 25.00% | 71.43% | 93.65% | **92.96%** | **92.96%** | 94.01% | -0.68 |
| loop | 0.10% | 99.91% | **100.00%** | **100.00%** | **100.00%** | **100.00%** | +0.00 |
| loop | 1.00% | 99.02% | **100.00%** | **100.00%** | **100.00%** | **100.00%** | +0.00 |
| loop | 5.00% | 95.12% | **100.00%** | **100.00%** | **100.00%** | **100.00%** | +0.00 |
| loop | 10.00% | 90.25% | **100.00%** | **100.00%** | **100.00%** | **100.00%** | +0.00 |
| loop | 25.00% | 75.62% | **100.00%** | **100.00%** | **100.00%** | **100.00%** | +0.00 |
| shifting-hot-set | 0.10% | 47.64% | 68.10% | 55.79% | **55.16%** | 72.66% | -12.31 |
| shifting-hot-set | 1.00% | 22.83% | 37.88% | **34.24%** | 39.48% | 42.65% | -3.63 |
| shifting-hot-set | 5.00% | 10.84% | **16.15%** | 24.78% | 29.19% | 18.93% | +8.63 |
| shifting-hot-set | 10.00% | 10.31% | **10.31%** | 20.18% | 23.50% | 10.32% | +9.88 |
| shifting-hot-set | 25.00% | 10.31% | **10.31%** | 13.70% | 16.52% | **10.31%** | +3.39 |

CPU per request in nanoseconds: policy bookkeeping alone / the full `MemoryStore` request (lookup, decode on hit, encode and insert on miss). Median of repeats; cache size 10% of distinct keys.

| Workload | Cache entries | lru | sieve | sieve-k3 | fifo |
|---|---:|---:|---:|---:|---:|
| zipf-0.6 | 2,000 | 85 / 2586 | 74 / 2552 | 68 / 2542 | 91 / 2532 |
| zipf-0.8 | 1,996 | 77 / 2540 | 64 / 2503 | 60 / 2481 | 81 / 2475 |
| zipf-1.0 | 1,912 | 61 / 2493 | 50 / 2440 | 47 / 2440 | 53 / 2473 |
| zipf-1.2 | 1,471 | 43 / 2406 | 37 / 2385 | 35 / 2390 | 31 / 2395 |
| uniform | 2,000 | 100 / 2479 | 78 / 2495 | 75 / 2476 | 90 / 2459 |
| zipf+one-hit-wonders | 13,760 | 74 / 2728 | 71 / 2693 | 68 / 2724 | 65 / 2705 |
| zipf+scans | 8,838 | 87 / 2479 | 97 / 2456 | 92 / 2476 | 92 / 2454 |
| loop | 1,000 | 86 / 2355 | 84 / 2373 | 79 / 2363 | 75 / 2362 |
| shifting-hot-set | 4,123 | 28 / 2452 | 41 / 2471 | 46 / 2482 | 23 / 2441 |

## Default policy decision

The rule, fixed in the plan before this run: SIEVE becomes the default only if it is at least as good
as LRU on every skewed workload, cheaper per request, and no workload regresses by more than 5
percentage points of miss ratio.

- Skewed workloads (Zipf 0.6–1.2, with and without one-time keys and scans): SIEVE is at least as
  good as LRU in all 30 rows, by up to 13.6 points.
- Policy bookkeeping: SIEVE is 10–20% cheaper than LRU on skewed traces. Through the full store the
  difference is within noise, because encoding and decoding dominate a request.
- Shifting hot set (popular keys replaced abruptly every 10% of the trace): SIEVE is worse by up to
  9.9 points. This breaks the 5-point rule.

**LRU remains the default.** Choose SIEVE with `levels: { L1: { policy: 'sieve' } }` when key
popularity is skewed and changes gradually, which describes most web and API read caches. Keep LRU
when the popular set changes abruptly (for example, hourly batches that replace the working set).
`sieve-k3` (`sievePolicy({ maxVisits: 3 })`) is slightly better than `sieve` at the smallest cache
sizes and worse on shifting popularity.

Not measured: production traces. The matrix uses synthetic traces only.
