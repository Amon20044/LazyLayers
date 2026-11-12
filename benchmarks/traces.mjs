/**
 * Synthetic request traces shared by the policy benchmarks. Every trace is an
 * Int32Array of key ids generated from a fixed seed, so runs are repeatable
 * and every script replays the same requests.
 */

export function random(seed) {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
}

export function zipfSampler(keys, alpha, next) {
  const cdf = new Float64Array(keys);
  let total = 0;
  for (let rank = 0; rank < keys; rank++) {
    total += 1 / (rank + 1) ** alpha;
    cdf[rank] = total;
  }
  return () => {
    const target = next() * total;
    let low = 0;
    let high = keys - 1;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (cdf[middle] < target) low = middle + 1;
      else high = middle;
    }
    return low;
  };
}

export function distinctKeys(trace) {
  return new Set(trace).size;
}

/**
 * The workloads of the policy matrix: name to a function that generates the
 * trace. `requests` is the trace length, `keys` the size of the key universe.
 */
export function workloads({ requests, keys, seed }) {
  const counter = (map) => {
    let i = 0;
    return () => map(i++);
  };
  const fromSampler = (sample) => {
    const trace = new Int32Array(requests);
    for (let i = 0; i < requests; i++) trace[i] = sample();
    return trace;
  };
  return {
    'zipf-0.6': () => fromSampler(zipfSampler(keys, 0.6, random(seed))),
    'zipf-0.8': () => fromSampler(zipfSampler(keys, 0.8, random(seed))),
    'zipf-1.0': () => fromSampler(zipfSampler(keys, 1.0, random(seed))),
    'zipf-1.2': () => fromSampler(zipfSampler(keys, 1.2, random(seed))),
    uniform: () => {
      const next = random(seed);
      return fromSampler(() => Math.floor(next() * keys));
    },
    // A popular working set with a steady stream of keys seen exactly once.
    'zipf+one-hit-wonders': () => {
      const next = random(seed);
      const hot = zipfSampler(keys, 1.0, next);
      let fresh = keys;
      return fromSampler(() => (next() < 0.3 ? fresh++ : hot()));
    },
    // Long sequential scans interleaved with a popular working set.
    'zipf+scans': () => {
      const next = random(seed);
      const hot = zipfSampler(keys, 1.0, next);
      let scan = 0;
      let scanning = 0;
      return fromSampler(() => {
        if (scanning === 0 && next() < 0.001) scanning = keys / 2;
        if (scanning > 0) {
          scanning -= 1;
          return keys + (scan++ % (keys * 4));
        }
        return hot();
      });
    },
    // A loop slightly larger than most cache sizes: the classic LRU failure.
    loop: () => fromSampler(counter((i) => i % Math.floor(keys / 2))),
    // Popular keys change every 10% of the trace.
    'shifting-hot-set': () => {
      const next = random(seed);
      const hot = zipfSampler(keys / 4, 1.0, next);
      return fromSampler(counter((i) => Math.floor(i / (requests / 10)) * (keys / 4) + hot()));
    },
  };
}
