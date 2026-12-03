# Eviction policy matrix

Generated 2026-11-12 by `node --expose-gc benchmarks/policies.mjs` on Apple M5, Node v24.21.0, Darwin 27.0.0. 400,000 requests per trace over a 20,000-key universe, seed `0x5eedc0de`. Raw data: [`policies.json`](policies.json).

Miss ratio: lower is better. Bold marks the best real policy in each row. *Optimal* is Bélády's offline algorithm, which knows the future and bounds what any policy can achieve. `s3fifo` is S3-FIFO with `promoteAfterHits: 1` (the default); `s3fifo-p2` promotes after two hits.

| Workload | Cache size | Optimal | lru | sieve | sieve-k3 | s3fifo | s3fifo-p2 | fifo |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| zipf-0.6 | 0.10% | 91.74% | 99.44% | 96.29% | 95.91% | **95.76%** | 96.07% | 99.45% |
| zipf-0.6 | 1.00% | 76.90% | 95.32% | 88.21% | 88.36% | **87.65%** | 87.79% | 95.77% |
| zipf-0.6 | 5.00% | 57.56% | 84.47% | 76.39% | 76.79% | **75.30%** | 75.44% | 86.06% |
| zipf-0.6 | 10.00% | 46.19% | 75.35% | 67.79% | 68.14% | **66.72%** | 66.82% | 77.64% |
| zipf-0.6 | 25.00% | 28.59% | 56.02% | 50.81% | 50.89% | **50.49%** | 50.52% | 59.38% |
| zipf-0.8 | 0.10% | 81.55% | 96.17% | 87.14% | **86.44%** | 86.54% | 86.62% | 96.54% |
| zipf-0.8 | 1.00% | 61.47% | 82.64% | **70.86%** | 71.15% | 71.10% | 71.13% | 85.06% |
| zipf-0.8 | 5.00% | 42.29% | 65.52% | 55.66% | 55.98% | **55.23%** | 55.32% | 69.22% |
| zipf-0.8 | 10.00% | 32.70% | 55.23% | 47.26% | 47.37% | **46.77%** | 46.83% | 59.42% |
| zipf-0.8 | 25.00% | 19.48% | 37.96% | **33.23%** | 33.23% | 33.37% | 33.35% | 42.29% |
| zipf-1.0 | 0.10% | 62.39% | 82.36% | 68.77% | **67.92%** | 68.18% | 68.20% | 85.11% |
| zipf-1.0 | 1.00% | 39.36% | 57.45% | 46.12% | **46.10%** | 46.79% | 46.78% | 62.09% |
| zipf-1.0 | 5.00% | 24.17% | 39.23% | 31.90% | 31.93% | **31.81%** | 31.88% | 43.64% |
| zipf-1.0 | 10.00% | 17.94% | 31.03% | 25.68% | 25.68% | **25.44%** | 25.54% | 35.16% |
| zipf-1.0 | 25.00% | 10.57% | 19.82% | **17.01%** | **17.01%** | 17.13% | 17.21% | 23.26% |
| zipf-1.2 | 0.10% | 41.90% | 60.46% | 48.12% | **46.81%** | 47.54% | 47.52% | 66.23% |
| zipf-1.2 | 1.00% | 20.63% | 32.28% | 24.55% | **24.52%** | 25.30% | 25.28% | 37.14% |
| zipf-1.2 | 5.00% | 11.10% | 18.58% | **14.58%** | 14.63% | 14.70% | 14.70% | 21.93% |
| zipf-1.2 | 10.00% | 8.03% | 13.86% | 11.23% | 11.23% | **11.12%** | 11.19% | 16.58% |
| zipf-1.2 | 25.00% | 5.01% | 8.52% | **7.36%** | **7.36%** | 7.36% | 7.46% | 10.44% |
| uniform | 0.10% | 96.11% | 99.90% | 99.90% | 99.90% | **99.90%** | 99.90% | 99.90% |
| uniform | 1.00% | 86.63% | 98.97% | 98.99% | 98.98% | 99.00% | 99.01% | **98.97%** |
| uniform | 5.00% | 70.62% | 94.95% | 94.96% | 94.97% | 95.06% | 95.05% | **94.94%** |
| uniform | 10.00% | 59.48% | 89.97% | **89.96%** | 89.98% | 90.08% | 90.05% | 89.99% |
| uniform | 25.00% | 39.62% | 75.21% | 75.17% | 75.15% | 75.14% | **75.10%** | 75.18% |
| zipf+one-hit-wonders | 0.10% | 59.65% | 76.07% | 64.75% | 64.91% | **64.61%** | 64.69% | 79.40% |
| zipf+one-hit-wonders | 1.00% | 44.58% | 59.29% | 50.59% | 50.59% | **49.91%** | 50.59% | 62.79% |
| zipf+one-hit-wonders | 5.00% | 36.03% | 47.65% | 42.16% | 42.16% | **41.13%** | 43.37% | 50.99% |
| zipf+one-hit-wonders | 10.00% | 34.40% | 42.87% | 39.04% | 39.04% | **38.57%** | 40.68% | 46.13% |
| zipf+one-hit-wonders | 25.00% | 34.40% | 37.58% | 36.10% | 36.10% | **36.02%** | 37.23% | 40.45% |
| zipf+scans | 0.10% | 94.68% | 96.69% | 95.47% | 95.42% | **95.39%** | 95.43% | 97.11% |
| zipf+scans | 1.00% | 92.64% | 95.07% | 93.64% | 93.64% | **93.58%** | 94.02% | 95.18% |
| zipf+scans | 5.00% | 89.11% | 95.00% | **93.48%** | **93.48%** | **93.48%** | 93.95% | 95.00% |
| zipf+scans | 10.00% | 84.69% | 95.00% | **93.48%** | **93.48%** | **93.48%** | 93.95% | 95.00% |
| zipf+scans | 25.00% | 71.43% | 93.65% | 92.96% | 92.96% | **92.96%** | 93.32% | 94.01% |
| loop | 0.10% | 99.91% | **100.00%** | **100.00%** | **100.00%** | **100.00%** | **100.00%** | **100.00%** |
| loop | 1.00% | 99.02% | **100.00%** | **100.00%** | **100.00%** | **100.00%** | **100.00%** | **100.00%** |
| loop | 5.00% | 95.12% | **100.00%** | **100.00%** | **100.00%** | **100.00%** | **100.00%** | **100.00%** |
| loop | 10.00% | 90.25% | **100.00%** | **100.00%** | **100.00%** | **100.00%** | **100.00%** | **100.00%** |
| loop | 25.00% | 75.62% | **100.00%** | **100.00%** | **100.00%** | **100.00%** | **100.00%** | **100.00%** |
| shifting-hot-set | 0.10% | 47.64% | 68.10% | 55.79% | **55.16%** | 55.64% | 55.61% | 72.66% |
| shifting-hot-set | 1.00% | 22.83% | 37.88% | 34.24% | 39.48% | **31.96%** | 32.05% | 42.65% |
| shifting-hot-set | 5.00% | 10.84% | **16.15%** | 24.78% | 29.19% | 18.42% | 19.04% | 18.93% |
| shifting-hot-set | 10.00% | 10.31% | **10.31%** | 20.18% | 23.50% | 14.76% | 15.68% | 10.32% |
| shifting-hot-set | 25.00% | 10.31% | **10.31%** | 13.70% | 16.52% | 12.12% | 12.61% | **10.31%** |

## Summary

Across every row except the loop (where every policy misses 100%):

| Policy | Mean miss ratio | Mean distance from the best policy | Worst distance from the best policy | Worst against LRU | Best against LRU |
|---|---:|---:|---:|---:|---:|
| lru | 61.31% | 5.23 points | 14.44 points | +0.00 points | +0.00 points |
| sieve | 56.96% | 0.88 points | 9.88 points | +9.88 points | -13.59 points |
| sieve-k3 | 57.30% | 1.23 points | 13.20 points | +13.20 points | -14.44 points |
| s3fifo | 56.39% | 0.31 points | 4.45 points | +4.45 points | -14.18 points |
| s3fifo-p2 | 56.67% | 0.60 points | 5.37 points | +5.37 points | -14.16 points |
| fifo | 63.56% | 7.48 points | 19.42 points | +5.77 points | -0.03 points |

CPU per request in nanoseconds: policy bookkeeping alone / the full `MemoryStore` request (lookup, decode on hit, encode and insert on miss). Median of repeats; cache size 10% of distinct keys.

| Workload | Cache entries | lru | sieve | sieve-k3 | s3fifo | s3fifo-p2 | fifo |
|---|---:|---:|---:|---:|---:|---:|---:|
| zipf-0.6 | 2,000 | 86 / 1273 | 73 / 1199 | 69 / 1214 | 198 / 1483 | 200 / 1479 | 84 / 1229 |
| zipf-0.8 | 1,996 | 79 / 1148 | 73 / 1084 | 62 / 1080 | 161 / 1276 | 163 / 1312 | 76 / 1171 |
| zipf-1.0 | 1,912 | 64 / 1005 | 53 / 932 | 49 / 933 | 103 / 1056 | 102 / 1057 | 52 / 1010 |
| zipf-1.2 | 1,471 | 44 / 843 | 41 / 834 | 36 / 813 | 60 / 862 | 62 / 863 | 32 / 860 |
| uniform | 2,000 | 93 / 1329 | 84 / 1346 | 76 / 1352 | 254 / 1730 | 251 / 1753 | 89 / 1330 |
| zipf+one-hit-wonders | 13,760 | 75 / 1209 | 71 / 1159 | 69 / 1191 | 139 / 1341 | 144 / 1339 | 64 / 1188 |
| zipf+scans | 8,838 | 88 / 1350 | 99 / 1317 | 92 / 1299 | 246 / 1625 | 248 / 1633 | 88 / 1335 |
| loop | 1,000 | 86 / 1236 | 90 / 1252 | 80 / 1247 | 202 / 1488 | 198 / 1500 | 76 / 1240 |
| shifting-hot-set | 4,123 | 31 / 837 | 41 / 891 | 44 / 928 | 58 / 931 | 63 / 930 | 24 / 814 |

## Default policy decision

The rule: the default is the policy with the lowest mean miss ratio whose worst case against LRU stays within 5 percentage points.

- **S3-FIFO** (`promoteAfterHits: 1`) has the lowest mean miss ratio, the smallest mean and worst distance from the best policy, and its worst case against LRU is +4.45 points (an abrupt hot-set shift at 10% capacity). It is up to 14.2 points better than LRU on skewed traffic. **It is the default.**
- **SIEVE** is close on skewed traffic and has the cheapest bookkeeping, but loses up to 9.9 points to LRU when the popular set is replaced abruptly, which breaks the rule.
- **LRU** is best only when the popular set is replaced abruptly and the cache can hold the new set; everywhere else it misses most among the real policies except FIFO.
- S3-FIFO's bookkeeping costs about 90 ns more than LRU's per request in these traces, all of it on misses (hashing the key and updating the ghost queue). A hit is a counter increment, as in SIEVE. A miss costs an origin load, so the saved misses outweigh the bookkeeping.

Choose another policy with `levels: { L1: { policy: 'lru' } }` (or `'sieve'`, `'fifo'`). Not measured: production traces; the matrix uses synthetic traces only.
