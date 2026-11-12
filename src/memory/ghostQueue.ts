/**
 * Recently evicted key hashes, in FIFO order, with no values: S3-FIFO's ghost
 * queue.
 *
 * A key that returns while still remembered is taken out, and the oldest
 * hashes are forgotten first once `limit` are remembered. Two typed-array
 * structures keep every operation O(1) and allocation-free:
 *
 * - a ring buffer of (hash, sequence) in insertion order, for the FIFO;
 * - an open-addressing table from hash to the sequence of its live entry,
 *   with linear probing and backward-shift deletion, so there are no
 *   tombstones and lookups never degrade.
 *
 * Taking a hash leaves its ring entry behind as stale; stale entries are
 * skipped when they reach the front. When they outnumber live ones the ring
 * is compacted, so its size stays proportional to what is remembered however
 * often hashes are taken.
 */

const EMPTY = 0;
const USED = 1;
const MIN_CAPACITY = 16;
/** Fibonacci hashing spreads the table index across all bits of the hash. */
const GOLDEN = 0x9e3779b1;

export class GhostQueue {
  // Ring buffer, in insertion order.
  private ringHashes = new Uint32Array(MIN_CAPACITY);
  private ringSequences = new Float64Array(MIN_CAPACITY);
  private ringHead = 0;
  private ringLength = 0;

  // Hash table: hash -> sequence of its live ring entry.
  private tableState = new Uint8Array(MIN_CAPACITY * 2);
  private tableHashes = new Uint32Array(MIN_CAPACITY * 2);
  private tableSequences = new Float64Array(MIN_CAPACITY * 2);
  private tableShift = 32 - Math.log2(MIN_CAPACITY * 2);
  private live = 0;

  private nextSequence = 0;

  /** Hashes remembered now. */
  get size(): number {
    return this.live;
  }

  /** Ring entries held, live or stale: bounded by about twice `size`. */
  get retained(): number {
    return this.ringLength;
  }

  /** Remember `hash`, forgetting the oldest hashes so at most `limit` remain. */
  add(hash: number, limit: number): void {
    const bound = Math.max(1, limit);
    while (this.live >= bound) this.forgetOldest();
    const sequence = this.nextSequence++;
    this.tableSet(hash >>> 0, sequence);
    this.ringPush(hash >>> 0, sequence);
  }

  /** True, and forgotten, when `hash` was recently evicted. */
  take(hash: number): boolean {
    const slot = this.tableFind(hash >>> 0);
    if (slot < 0) return false;
    this.tableDeleteAt(slot);
    return true;
  }

  clear(): void {
    this.ringHead = 0;
    this.ringLength = 0;
    this.tableState.fill(EMPTY);
    this.live = 0;
  }

  /** Forget the oldest live hash, skipping ring entries already taken or replaced. */
  private forgetOldest(): void {
    while (this.ringLength > 0) {
      const index = this.ringHead;
      const hash = this.ringHashes[index] as number;
      const sequence = this.ringSequences[index] as number;
      this.ringHead = (index + 1) & (this.ringHashes.length - 1);
      this.ringLength -= 1;
      const slot = this.tableFind(hash);
      if (slot >= 0 && this.tableSequences[slot] === sequence) {
        this.tableDeleteAt(slot);
        return;
      }
    }
  }

  // ── Ring buffer ───────────────────────────────────────────────────────────

  private ringPush(hash: number, sequence: number): void {
    if (this.ringLength === this.ringHashes.length) {
      // Mostly stale entries: drop them instead of growing.
      if (this.ringLength >= 2 * this.live + MIN_CAPACITY) this.compactRing();
      else this.resizeRing(this.ringHashes.length * 2);
    }
    const index = (this.ringHead + this.ringLength) & (this.ringHashes.length - 1);
    this.ringHashes[index] = hash;
    this.ringSequences[index] = sequence;
    this.ringLength += 1;
  }

  /** Keep only ring entries still live, in order. */
  private compactRing(): void {
    const mask = this.ringHashes.length - 1;
    let kept = 0;
    for (let offset = 0; offset < this.ringLength; offset++) {
      const index = (this.ringHead + offset) & mask;
      const hash = this.ringHashes[index] as number;
      const sequence = this.ringSequences[index] as number;
      const slot = this.tableFind(hash);
      if (slot < 0 || this.tableSequences[slot] !== sequence) continue;
      // Writing at `kept` from the old head never overtakes the read position.
      const target = (this.ringHead + kept) & mask;
      this.ringHashes[target] = hash;
      this.ringSequences[target] = sequence;
      kept += 1;
    }
    this.ringLength = kept;
  }

  private resizeRing(capacity: number): void {
    const hashes = new Uint32Array(capacity);
    const sequences = new Float64Array(capacity);
    const mask = this.ringHashes.length - 1;
    for (let offset = 0; offset < this.ringLength; offset++) {
      const index = (this.ringHead + offset) & mask;
      hashes[offset] = this.ringHashes[index] as number;
      sequences[offset] = this.ringSequences[index] as number;
    }
    this.ringHashes = hashes;
    this.ringSequences = sequences;
    this.ringHead = 0;
  }

  // ── Hash table ────────────────────────────────────────────────────────────

  private home(hash: number): number {
    return Math.imul(hash, GOLDEN) >>> this.tableShift;
  }

  /** Slot holding `hash`, or -1. */
  private tableFind(hash: number): number {
    const mask = this.tableState.length - 1;
    for (let slot = this.home(hash); ; slot = (slot + 1) & mask) {
      if (this.tableState[slot] === EMPTY) return -1;
      if (this.tableHashes[slot] === hash) return slot;
    }
  }

  private tableSet(hash: number, sequence: number): void {
    // At most half full, so probes stay short and an empty slot always exists.
    if ((this.live + 1) * 2 > this.tableState.length) this.resizeTable(this.tableState.length * 2);
    const mask = this.tableState.length - 1;
    for (let slot = this.home(hash); ; slot = (slot + 1) & mask) {
      if (this.tableState[slot] === EMPTY) {
        this.tableState[slot] = USED;
        this.tableHashes[slot] = hash;
        this.tableSequences[slot] = sequence;
        this.live += 1;
        return;
      }
      if (this.tableHashes[slot] === hash) {
        this.tableSequences[slot] = sequence;
        return;
      }
    }
  }

  /**
   * Remove the entry at `slot` and shift later entries of its probe run back,
   * so every remaining entry stays reachable from its home slot.
   */
  private tableDeleteAt(slot: number): void {
    const mask = this.tableState.length - 1;
    let hole = slot;
    for (let next = (hole + 1) & mask; this.tableState[next] === USED; next = (next + 1) & mask) {
      const home = this.home(this.tableHashes[next] as number);
      // Move `next` into the hole unless its home lies cyclically in (hole, next].
      const stays = hole <= next ? hole < home && home <= next : hole < home || home <= next;
      if (stays) continue;
      this.tableHashes[hole] = this.tableHashes[next] as number;
      this.tableSequences[hole] = this.tableSequences[next] as number;
      hole = next;
    }
    this.tableState[hole] = EMPTY;
    this.live -= 1;
  }

  private resizeTable(capacity: number): void {
    const state = this.tableState;
    const hashes = this.tableHashes;
    const sequences = this.tableSequences;
    this.tableState = new Uint8Array(capacity);
    this.tableHashes = new Uint32Array(capacity);
    this.tableSequences = new Float64Array(capacity);
    this.tableShift = 32 - Math.log2(capacity);
    this.live = 0;
    for (let slot = 0; slot < state.length; slot++) {
      if (state[slot] === USED) {
        this.tableSet(hashes[slot] as number, sequences[slot] as number);
      }
    }
  }
}
