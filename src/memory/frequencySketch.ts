/** Counters in the sketch. One byte each. */
export const FREQUENCY_SKETCH_BYTES = 4096;

/** Counters halved per decay step. */
const DECAY_BATCH = 8;

/** Accesses between decay steps. */
const DECAY_INTERVAL = 8;

/** FNV-1a offset bases. Numbers and strings use different ones so `1` and `'1'` differ. */
const FNV_OFFSET_STRING = 2166136261;
const FNV_OFFSET_NUMBER = 2166136260;
const FNV_PRIME = 16777619;

/**
 * Approximate recent access counts for admission control.
 *
 * A fixed array of saturating one-byte counters indexed by a key hash. Every
 * access raises its counter; a rolling decay halves a few counters every few
 * accesses, so old popularity fades. Hash collisions only blur the estimate:
 * the store's own index remains the authority for which keys are resident.
 *
 * This is a single hashed counter table, not a count-min sketch, and it is not
 * TinyLFU. It costs 4 KiB per store regardless of the number of keys.
 */
export class FrequencySketch {
  private readonly counters = new Uint8Array(FREQUENCY_SKETCH_BYTES);
  private decayCursor = 0;
  private accesses = 0;

  /** Count one access to `key`. */
  record(key: string | number): void {
    this.recordIndex(sketchIndex(key));
  }

  /**
   * Count one access to the key at `index` (from {@link sketchIndex}). Lets a
   * store hash a resident key once and count its hits without hashing again.
   */
  recordIndex(index: number): void {
    this.accesses += 1;
    if (this.accesses % DECAY_INTERVAL === 0) this.decay();
    const count = this.counters[index] as number;
    if (count < 255) this.counters[index] = count + 1;
  }

  /** Estimated recent accesses to `key`, at least 1. */
  estimate(key: string | number): number {
    return this.estimateIndex(sketchIndex(key));
  }

  /** Estimated recent accesses to the key at `index` (from {@link sketchIndex}), at least 1. */
  estimateIndex(index: number): number {
    return Math.max(1, this.counters[index] as number);
  }

  private decay(): void {
    for (let i = 0; i < DECAY_BATCH; i++) {
      const index = this.decayCursor;
      this.counters[index] = (this.counters[index] as number) >>> 1;
      this.decayCursor = (index + 1) % FREQUENCY_SKETCH_BYTES;
    }
  }
}

/** The counter a key maps to. Stable for a key; fits in 16 bits. */
export function sketchIndex(key: string | number): number {
  const text = String(key);
  let hash = typeof key === 'number' ? FNV_OFFSET_NUMBER : FNV_OFFSET_STRING;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), FNV_PRIME);
  return (hash >>> 0) % FREQUENCY_SKETCH_BYTES;
}
