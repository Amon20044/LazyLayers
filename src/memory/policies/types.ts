/**
 * The contract between the L1 store and an eviction policy.
 *
 * A policy decides which resident entry leaves when the store needs room. It
 * sees only slot numbers: small positive integers that the store assigns to
 * entries and reuses after removal. It never sees keys, values or sizes. That
 * keeps every policy a deterministic, independently testable piece of integer
 * bookkeeping, and it lets a policy keep its metadata in typed arrays.
 *
 * The store calls the hooks in a fixed protocol:
 *
 * - `onInsert(slot)` once when an entry is stored in a free slot;
 * - `onHit(slot)` on every read that returns the entry;
 * - `onRemove(slot)` once when the entry leaves for any reason (eviction,
 *   expiry, deletion, replacement, clear is separate);
 * - `selectVictim()` when the store needs room. The store then removes the
 *   returned slot, which produces the matching `onRemove(slot)` call.
 *
 * Slot numbers are in `[1, capacity)`. Slot 0 is never used and means "none".
 */
export interface EvictionPolicy {
  /** Stable name, reported in metrics and the configuration view. */
  readonly name: string;

  /** Prepare metadata for slot numbers below `capacity`. Called before such slots are used. */
  resize(capacity: number): void;

  /**
   * Set when the policy needs to recognise keys it has seen before, for
   * example to remember recently evicted keys. The store then passes a 32-bit
   * hash of each key to {@link onInsert}. Hashes can collide; a policy must
   * treat them as approximate.
   */
  readonly usesKeyHash?: boolean;

  /**
   * A new entry now occupies `slot`. `keyHash` is a 32-bit hash of its key when
   * {@link usesKeyHash} is set, otherwise 0.
   */
  onInsert(slot: number, keyHash?: number): void;

  /** The entry in `slot` was read. */
  onHit(slot: number): void;

  /** The entry in `slot` left the store. The slot may be reused afterwards. */
  onRemove(slot: number): void;

  /**
   * The slot to evict next, or 0 when nothing is resident.
   *
   * `isExpired` reports whether an entry is already past its TTL. A policy may
   * use it to prefer dead entries; it must not call it for slots that are not
   * resident.
   */
  selectVictim(isExpired: (slot: number) => boolean): number;

  /**
   * Report up to `limit` likely victims, in the order they would probably be
   * evicted, without changing any state. Used by admission control to compare
   * a new entry with what it would displace. `visit` returns false to stop
   * early. The work done must be bounded by a small multiple of `limit`.
   */
  peekVictims(limit: number, visit: (slot: number) => boolean): void;

  /** Forget every entry. The store calls this instead of `onRemove` for each slot. */
  clear(): void;

  /** Policy-specific counters for metrics, for example hand steps per eviction. */
  stats(): Readonly<Record<string, number>>;
}

/**
 * Creates a policy for a store. `capacity` is the initial number of slot numbers
 * the store will use; it grows later through {@link EvictionPolicy.resize}.
 */
export type EvictionPolicyFactory = (capacity: number) => EvictionPolicy;

/** Names of the policies that ship with the package. */
export type BuiltInEvictionPolicyName = 'lru' | 'lfu' | 'sieve' | 's3fifo' | 'fifo';

/**
 * How a store chooses its policy: a registered name, or a factory.
 *
 * `(string & {})` keeps editor completion for the built-in names while still
 * accepting names added through `registerEvictionPolicy`.
 */
export type EvictionPolicyOption =
  | BuiltInEvictionPolicyName
  | (string & {})
  | EvictionPolicyFactory;
