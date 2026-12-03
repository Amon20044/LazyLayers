import { growFloat64, growUint32 } from './linkedSlots.js';

/** Slots allocated before the first growth. Small so an empty store costs almost nothing. */
const INITIAL_SLOT_CAPACITY = 16;

/**
 * Storage for resident entries, addressed by small integer slots.
 *
 * One `Map` resolves a key to its slot; everything else about the entry lives
 * in arrays indexed by that slot. Numbers (expiry, accounted bytes) are kept in
 * typed arrays, so a resident entry has no wrapper object of its own.
 *
 * The table knows nothing about ordering; eviction policies do that, using the
 * same slot numbers. Slot 0 is reserved as "none". Freed slots are reused
 * before the table grows, and the arrays grow by doubling up to the configured
 * entry limit, so an empty or small store does not reserve its maximum size.
 */
export class SlotTable<K, V> {
  /** Key to slot. Insertion order of this map is the store's iteration order. */
  readonly index = new Map<K, number>();
  readonly keys: (K | undefined)[] = [undefined];
  readonly values: (V | undefined)[] = [undefined];
  /** Monotonic expiry time in ms (`performance.now()` scale), or Infinity. */
  expiresAt: Float64Array;
  /**
   * Bytes charged to the memory budget for this entry (at most 4 GiB). A free
   * slot has no charge, so its field links to the next free slot instead: the
   * free list costs no array of its own.
   */
  bytes: Uint32Array;

  /** The first free slot, or 0. */
  private freeHead = 0;
  /** The next slot number that has never been used. */
  private nextUnused = 1;
  private slotCapacity: number;
  private readonly maxSlots: number;

  /**
   * @param maxEntries Most entries resident at once.
   * @param onGrow Called with the new slot capacity before slots above the old one are used.
   */
  constructor(
    maxEntries: number,
    private readonly onGrow: (capacity: number) => void,
  ) {
    this.maxSlots = maxEntries + 1;
    this.slotCapacity = Math.min(INITIAL_SLOT_CAPACITY, this.maxSlots);
    this.expiresAt = new Float64Array(this.slotCapacity);
    this.bytes = new Uint32Array(this.slotCapacity);
  }

  get size(): number {
    return this.index.size;
  }

  get capacity(): number {
    return this.slotCapacity;
  }

  /** The slot holding `key`, or 0. Does not consider expiry. */
  slotOf(key: K): number {
    return this.index.get(key) ?? 0;
  }

  /**
   * Store a new key. The caller guarantees the key is absent and that fewer
   * than `maxEntries` entries are resident.
   */
  insert(key: K, value: V, expiresAt: number, bytes: number): number {
    const slot = this.takeSlot();
    this.index.set(key, slot);
    this.keys[slot] = key;
    this.values[slot] = value;
    this.expiresAt[slot] = expiresAt;
    this.bytes[slot] = bytes;
    return slot;
  }

  /** Free a slot. Returns the bytes it was charged so the caller can release them. */
  remove(slot: number): number {
    const key = this.keys[slot] as K;
    const bytes = this.bytes[slot] as number;
    this.index.delete(key);
    this.keys[slot] = undefined;
    this.values[slot] = undefined;
    this.bytes[slot] = this.freeHead;
    this.freeHead = slot;
    return bytes;
  }

  /** True when the slot holds an entry. */
  isOccupied(slot: number): boolean {
    return this.keys[slot] !== undefined;
  }

  /** Highest slot number ever used, plus one. Bounds a sweep over all slots. */
  get slotLimit(): number {
    return this.nextUnused;
  }

  /** Drop every entry. Arrays keep their size so a refill does not grow them again. */
  clear(): void {
    this.index.clear();
    this.keys.length = 1;
    this.values.length = 1;
    this.expiresAt.fill(0);
    this.bytes.fill(0);
    this.freeHead = 0;
    this.nextUnused = 1;
  }

  private takeSlot(): number {
    const free = this.freeHead;
    if (free !== 0) {
      this.freeHead = this.bytes[free] as number;
      return free;
    }
    if (this.nextUnused >= this.slotCapacity) this.grow();
    const slot = this.nextUnused;
    this.nextUnused += 1;
    return slot;
  }

  private grow(): void {
    const capacity = Math.min(this.slotCapacity * 2, this.maxSlots);
    if (capacity <= this.slotCapacity) {
      throw new RangeError('SlotTable is full; the caller must evict before inserting');
    }
    this.onGrow(capacity);
    this.expiresAt = growFloat64(this.expiresAt, capacity);
    this.bytes = growUint32(this.bytes, capacity);
    this.slotCapacity = capacity;
  }
}
