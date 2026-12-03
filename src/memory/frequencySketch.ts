import { keyHash32 } from './keyHash.js';
/** Counters in the sketch. One byte each. A power of two, so an index is a mask. */
export const FREQUENCY_SKETCH_BYTES = 4096;
const INDEX_MASK = FREQUENCY_SKETCH_BYTES - 1;

/** Counters halved per decay step. */
const DECAY_BATCH = 8;

/** Accesses between decay steps. A power of two, so the test is a mask. */
const DECAY_INTERVAL = 8;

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
    // Kept a small integer, so the test below is integer arithmetic.
    const accesses = (this.accesses + 1) | 0;
    this.accesses = accesses;
    if ((accesses & (DECAY_INTERVAL - 1)) === 0) this.decay();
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
      this.decayCursor = (index + 1) & INDEX_MASK;
    }
  }
}

/** The counter a key maps to. Stable for a key; fits in 16 bits. */
export function sketchIndex(key: string | number): number {
  return sketchIndexOfHash(keyHash32(key));
}

/** The counter for a key whose {@link keyHash32} is `hash`, so a key hashed once serves both. */
export function sketchIndexOfHash(hash: number): number {
  // The same counter as `hash % FREQUENCY_SKETCH_BYTES` for any 32-bit hash,
  // without a floating-point remainder for hashes above 2^31.
  return hash & INDEX_MASK;
}
