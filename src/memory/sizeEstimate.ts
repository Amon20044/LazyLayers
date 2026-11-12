/**
 * A fast estimate of the bytes a JavaScript value occupies, for charging
 * reference-mode L1 entries to the memory budget.
 *
 * A reference-mode entry is the object itself, so its real cost is its heap
 * footprint, which no encoding measures exactly. This walk approximates that
 * footprint without allocating: string lengths, eight bytes per number, the
 * byte length of binary data, and a fixed overhead per object, array element
 * and property. It is several times cheaper than encoding the value.
 *
 * The walk is bounded in depth and in the number of values visited, so a very
 * large or cyclic structure is charged at least what was counted before the
 * bound, never an unbounded amount of work.
 */

/** Approximate V8 header for an object, array, map or set. */
const OBJECT_BYTES = 16;
/** Approximate cost of one property slot or array element, beyond its value. */
const SLOT_BYTES = 8;
/** Approximate header of a string; its characters are added separately. */
const STRING_HEADER_BYTES = 12;
const NUMBER_BYTES = 8;
const SMALL_PRIMITIVE_BYTES = 4;
/** Approximate header of a Buffer or typed array; its bytes are added separately. */
const BINARY_HEADER_BYTES = 64;

/** Deepest nesting the walk descends into. */
const MAX_DEPTH = 64;
/** Most values the walk visits before it stops counting. */
const MAX_VISITS = 100_000;

let visits = 0;

/** Estimated bytes for `value`, at least 1. */
export function estimateHeapBytes(value: unknown): number {
  visits = 0;
  return Math.max(1, Math.ceil(estimate(value, 0)));
}

function estimate(value: unknown, depth: number): number {
  visits += 1;
  if (visits > MAX_VISITS) return 0;

  switch (typeof value) {
    case 'string':
      return STRING_HEADER_BYTES + (value as string).length;
    case 'number':
      return NUMBER_BYTES;
    case 'bigint':
      return OBJECT_BYTES;
    case 'boolean':
      return SMALL_PRIMITIVE_BYTES;
    case 'object':
      return value === null ? SMALL_PRIMITIVE_BYTES : estimateObject(value, depth);
    default:
      // undefined, symbols and functions carry no data worth charging.
      return 0;
  }
}

function estimateObject(value: object, depth: number): number {
  if (ArrayBuffer.isView(value)) return BINARY_HEADER_BYTES + value.byteLength;
  if (value instanceof ArrayBuffer) return BINARY_HEADER_BYTES + value.byteLength;
  if (value instanceof Date) return OBJECT_BYTES + NUMBER_BYTES;
  if (depth >= MAX_DEPTH) return OBJECT_BYTES;

  const next = depth + 1;
  let bytes = OBJECT_BYTES;
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      bytes += SLOT_BYTES + estimate(value[index], next);
      if (visits > MAX_VISITS) break;
    }
    return bytes;
  }
  if (value instanceof Map) {
    for (const [key, entry] of value) {
      bytes += SLOT_BYTES * 2 + estimate(key, next) + estimate(entry, next);
      if (visits > MAX_VISITS) break;
    }
    return bytes;
  }
  if (value instanceof Set) {
    for (const entry of value) {
      bytes += SLOT_BYTES + estimate(entry, next);
      if (visits > MAX_VISITS) break;
    }
    return bytes;
  }
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue;
    bytes += SLOT_BYTES + key.length + estimate((value as Record<string, unknown>)[key], next);
    if (visits > MAX_VISITS) break;
  }
  return bytes;
}
