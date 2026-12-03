# Eviction policies through MemoryStore

Generated 2026-11-12 by `node benchmarks/policies-store.mjs` on Apple M5, Node v24.21.0, Darwin 27.0.0 (load average 2.5). 200,000 requests per trace over a 10,000-key universe, seed `0x5eedc0de`, from the same generators as the [policy matrix](policies.md) (`benchmarks/traces.mjs`). Raw data: [`policies-store.json`](policies-store.json).

The policy matrix measures each policy on its own. A store also has admission control: when it is full, a new key is refused if it is worth less per byte, by recent accesses, than the entries it would displace. This replays the traces through the real `MemoryStore`, with admission on (the default) and off, to check that the default policy is still the best choice once admission sits in front of it. Every value is the same size here, so admission compares access counts only.

Miss ratio: lower is better. *Regret* is the gap, in percentage points, to the best configuration in the same row. *Vs LRU* compares with `lru+admission`, the 0.7 default.

## Summary
| Configuration | Mean miss ratio | Mean regret | Worst regret | Worst vs LRU | Best vs LRU |
|---|---:|---:|---:|---:|---:|
| `lru+admission` | 60.53% | 4.19 | 11.10 | +0.00 | +0.00 |
| `lru` | 60.67% | 4.33 | 12.41 | +2.14 | −3.59 |
| `sieve+admission` | 57.46% | 1.12 | 10.41 | +9.04 | −11.10 |
| `sieve` | 57.20% | 0.86 | 10.29 | +8.92 | −10.63 |
| `s3fifo+admission` | 56.74% | 0.40 | 5.83 | +4.46 | −10.68 |
| `s3fifo` | 56.67% | 0.34 | 4.74 | +3.36 | −10.54 |

- **`s3fifo+admission`, the default, had the lowest mean miss ratio of the configurations with admission**, 3.8 points below 0.7's `lru+admission`. Its worst case against it was +4.46 points, on the shifting hot set; SIEVE's was +9.04.
- Admission changed S3-FIFO's mean by 0.07 points. With values of equal size it has little to add, since S3-FIFO's probation queue already filters keys seen once. It stays on because it is size-aware: it stops one large value from pushing out many small, popular ones, which this benchmark does not exercise.
- The ordering matches the policy matrix: S3-FIFO first, SIEVE close behind on skewed traffic but much worse when the popular set changes, LRU last except on the shifting hot set.

## By workload
| Workload | Cache | `lru+admission` | `lru` | `sieve+admission` | `sieve` | `s3fifo+admission` | `s3fifo` |
|---|---:|---:|---:|---:|---:|---:|---:|
| zipf-0.6 | 1.00% | 95.21% | 95.74% | 88.15% | 88.19% | **87.72%** | 87.90% |
| zipf-0.6 | 5.00% | 84.47% | 84.85% | 76.28% | 76.68% | **75.45%** | 75.51% |
| zipf-0.6 | 10.00% | 75.52% | 75.70% | 68.02% | 68.26% | **67.01%** | 67.02% |
| zipf-0.6 | 25.00% | 56.32% | 56.35% | 50.59% | **50.53%** | 50.69% | 50.70% |
| zipf-0.8 | 1.00% | 82.94% | 84.26% | **71.84%** | 72.31% | 72.27% | 72.41% |
| zipf-0.8 | 5.00% | 66.35% | 66.76% | 56.53% | 56.64% | **56.33%** | 56.35% |
| zipf-0.8 | 10.00% | 56.12% | 56.26% | 47.78% | 48.26% | **47.58%** | 47.60% |
| zipf-0.8 | 25.00% | 38.81% | 38.81% | 33.74% | **33.73%** | 34.01% | 34.02% |
| zipf-1.0 | 1.00% | 59.54% | 61.33% | **49.54%** | 49.55% | 49.87% | 49.89% |
| zipf-1.0 | 5.00% | 41.69% | 41.88% | 34.32% | **33.84%** | 33.97% | 33.96% |
| zipf-1.0 | 10.00% | 33.04% | 33.07% | 27.22% | 27.15% | 27.15% | **27.14%** |
| zipf-1.0 | 25.00% | 21.11% | 21.11% | 18.19% | **18.18%** | 18.24% | 18.24% |
| zipf-1.2 | 1.00% | 35.16% | 37.30% | **28.31%** | 28.49% | 29.01% | 29.22% |
| zipf-1.2 | 5.00% | 21.32% | 21.45% | 16.86% | **16.75%** | 16.89% | 16.89% |
| zipf-1.2 | 10.00% | 15.89% | 15.91% | 12.71% | **12.66%** | 12.78% | 12.78% |
| zipf-1.2 | 25.00% | 9.69% | 9.69% | 8.31% | 8.31% | **8.30%** | 8.30% |
| uniform | 1.00% | 99.02% | 99.00% | 99.01% | 99.00% | 99.00% | **98.99%** |
| uniform | 5.00% | 94.97% | 94.96% | 94.93% | **94.93%** | 95.00% | 95.01% |
| uniform | 10.00% | 89.97% | **89.96%** | 89.99% | 90.01% | 90.00% | 89.99% |
| uniform | 25.00% | **75.08%** | 75.10% | 75.24% | 75.22% | 75.11% | 75.10% |
| zipf+one-hit-wonders | 1.00% | 60.40% | 61.07% | 52.04% | 52.18% | **51.20%** | 51.21% |
| zipf+one-hit-wonders | 5.00% | 48.44% | 48.61% | 42.72% | 42.73% | 41.78% | **41.71%** |
| zipf+one-hit-wonders | 10.00% | 43.29% | 43.51% | 39.44% | 39.45% | 38.87% | **38.85%** |
| zipf+one-hit-wonders | 25.00% | 37.72% | 37.84% | 36.30% | 36.22% | 36.26% | **36.12%** |
| zipf+scans | 1.00% | 89.83% | 89.83% | 87.49% | 87.42% | 87.19% | **87.16%** |
| zipf+scans | 5.00% | 89.15% | 89.23% | 86.24% | **85.98%** | 86.21% | **85.98%** |
| zipf+scans | 10.00% | 88.17% | 89.23% | 86.23% | **85.98%** | 86.18% | **85.98%** |
| zipf+scans | 25.00% | 86.29% | 86.48% | 85.02% | 85.11% | **85.00%** | 85.05% |
| loop | 1.00% | **100.00%** | **100.00%** | **100.00%** | **100.00%** | **100.00%** | **100.00%** |
| loop | 5.00% | **100.00%** | **100.00%** | **100.00%** | **100.00%** | **100.00%** | **100.00%** |
| loop | 10.00% | **100.00%** | **100.00%** | **100.00%** | **100.00%** | **100.00%** | **100.00%** |
| loop | 25.00% | **100.00%** | **100.00%** | **100.00%** | **100.00%** | **100.00%** | **100.00%** |
| shifting-hot-set | 1.00% | 40.38% | 40.66% | 41.17% | 35.74% | 34.41% | **34.22%** |
| shifting-hot-set | 5.00% | 17.30% | **17.01%** | 25.41% | 24.99% | 19.45% | 19.33% |
| shifting-hot-set | 10.00% | 11.87% | **10.49%** | 20.91% | 20.79% | 16.32% | 15.23% |
| shifting-hot-set | 25.00% | 14.08% | **10.49%** | 17.96% | 13.91% | 13.28% | 12.42% |
