/**
 * A doubly linked list of integer slots, stored in two typed arrays.
 *
 * Every built-in eviction policy orders entries with this list. Storing links as
 * integers in typed arrays means a resident entry costs eight bytes of ordering
 * metadata and no JavaScript object, so a million entries add nothing for the
 * garbage collector to trace.
 *
 * Slot 0 means "none". A link value of 0 therefore ends the list in either
 * direction, and slot 0 itself is never linked.
 *
 * Direction: the head is the most recently linked slot and the tail the oldest.
 * `newer[slot]` points one step toward the head, `older[slot]` one step toward
 * the tail.
 */
export class LinkedSlots {
  newer: Uint32Array;
  older: Uint32Array;
  head = 0;
  tail = 0;
  length = 0;

  /**
   * @param shared Another list whose link arrays this one uses too. Valid when
   *   no slot is ever in both lists at once, as with queues an entry moves
   *   between; the pair then costs eight bytes per slot instead of sixteen.
   *   Call {@link shareLinks} again after the other list grows.
   */
  constructor(capacity: number, shared?: LinkedSlots) {
    this.newer = shared?.newer ?? new Uint32Array(capacity);
    this.older = shared?.older ?? new Uint32Array(capacity);
  }

  /** Grow the link arrays. Existing links are kept. Shrinking is not supported. */
  resize(capacity: number): void {
    if (capacity <= this.newer.length) return;
    this.newer = growUint32(this.newer, capacity);
    this.older = growUint32(this.older, capacity);
  }

  /** Use `other`'s link arrays again, after it has grown them. */
  shareLinks(other: LinkedSlots): void {
    this.newer = other.newer;
    this.older = other.older;
  }

  /** Link a slot that is not currently in the list as the new head. */
  pushHead(slot: number): void {
    const head = this.head;
    this.older[slot] = head;
    this.newer[slot] = 0;
    if (head === 0) this.tail = slot;
    else this.newer[head] = slot;
    this.head = slot;
    this.length += 1;
  }

  /** Remove a linked slot. Its neighbours are joined. */
  unlink(slot: number): void {
    const older = this.older[slot] as number;
    const newer = this.newer[slot] as number;
    if (older === 0) this.tail = newer;
    else this.newer[older] = newer;
    if (newer === 0) this.head = older;
    else this.older[newer] = older;
    this.older[slot] = 0;
    this.newer[slot] = 0;
    this.length -= 1;
  }

  /** Make a linked slot the head. */
  moveToHead(slot: number): void {
    if (slot === this.head) return;
    this.unlink(slot);
    this.pushHead(slot);
  }

  /** The slot one step toward the head, wrapping from the head back to the tail. */
  newerOrWrap(slot: number): number {
    const newer = this.newer[slot] as number;
    return newer === 0 ? this.tail : newer;
  }

  /** Forget every link. Slots are re-linked explicitly on their next insertion. */
  clear(): void {
    this.head = 0;
    this.tail = 0;
    this.length = 0;
  }
}

/** Copy a typed array into a larger one. */
export function growUint32(array: Uint32Array, capacity: number): Uint32Array {
  const grown = new Uint32Array(capacity);
  grown.set(array);
  return grown;
}

/** Copy a typed array into a larger one. */
export function growUint8(array: Uint8Array, capacity: number): Uint8Array {
  const grown = new Uint8Array(capacity);
  grown.set(array);
  return grown;
}

/** Copy a typed array into a larger one. */
export function growFloat64(array: Float64Array, capacity: number): Float64Array {
  const grown = new Float64Array(capacity);
  grown.set(array);
  return grown;
}
