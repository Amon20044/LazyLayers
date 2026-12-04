/**
 * Per-key mutation counters for work in flight, hashed into a fixed table.
 *
 * Work on a key (a load, a read from L2, a write) notes its key's counter
 * when it starts; a write or delete of that key bumps the counter, so the
 * work can tell its result has been superseded before it stores or serves
 * it. A table indexed by a hash of the key replaces a map entry per key: no
 * allocation, no map operation and no memory charged per operation, and
 * nothing to release when the work ends.
 *
 * Two keys can share a counter. That can only make work see a change that
 * did not happen to its own key, and the cache then declines to store that
 * one result, as it would after a real write. It never makes work miss a
 * change to its own key.
 */

/** Counters in the table: 16 KiB. */
/** How many counters keys share. */
export const KEY_REVISION_BUCKETS = 4096;
const BUCKETS = KEY_REVISION_BUCKETS;
const MASK = BUCKETS - 1;
/** Characters hashed from each end of a long key; the length is hashed too. */
const SAMPLE = 32;

export class KeyRevisions {
  private readonly counters = new Uint32Array(BUCKETS);

  /** The counter `key` maps to. */
  bucketOf(key: string | number): number {
    const text = typeof key === 'string' ? key : `#${key}`;
    const length = text.length;
    let hash = 0x811c9dc5 ^ length;
    if (length <= 2 * SAMPLE) {
      for (let index = 0; index < length; index++) {
        hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
      }
    } else {
      // A long key is hashed by its ends and length, so the cost stays bounded.
      for (let index = 0; index < SAMPLE; index++) {
        hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
        hash = Math.imul(hash ^ text.charCodeAt(length - 1 - index), 0x01000193);
      }
    }
    return (hash ^ (hash >>> 16)) & MASK;
  }

  /** The current value of a counter. */
  read(bucket: number): number {
    return this.counters[bucket] as number;
  }

  /** Record a mutation of a key in `bucket`; returns the new value. */
  bump(bucket: number): number {
    this.counters[bucket] = ((this.counters[bucket] as number) + 1) >>> 0;
    return this.counters[bucket] as number;
  }
}
