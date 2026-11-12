# 8.0.0 against 0.7.0

Same machine, same session, same harness (`benchmarks/competitors/scenario.mjs`), each run in a
fresh process. 0.7.0 was rebuilt from its tag with `node scripts/build-baseline.mjs 0.7.0` and
selected with `LAZY_LAYERS_MODULE`. Apple M5, Node 24.21, load average about 2.5. Median of three
runs; encoded L1 in both, because 0.7.0 has no reference mode.

| Scenario | 0.7.0 | 8.0.0 encoded | 8.0.0 reference |
| --- | ---: | ---: | ---: |
| Read-through warm hit (`getOrSet`, 10,000 keys) | 6,490 ns | 1,610 ns | 180 ns |
| 10,000 concurrent callers on one cold key (20 ms loader) | 72.9 ms | 30.8 ms | 30.2 ms |
| Read-through over Zipf traffic, 10% capacity | 9,077 ns | 4,003 ns | 2,011 ns (SIEVE) |

The reference-mode column comes from the competitor run in [`competitors.md`](competitors.md).
Reproduce the first two columns with:

```sh
node scripts/build-baseline.mjs 0.7.0
cd benchmarks/competitors
LAZY_LAYERS_MODULE=$PWD/../../.baseline/0.7.0/dist/index.js NODE_ENV=production \
  node --expose-gc scenario.mjs async:hit lazy-encoded
NODE_ENV=production node --expose-gc scenario.mjs async:hit lazy-encoded
```
