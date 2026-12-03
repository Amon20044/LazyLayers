/**
 * The bytes a JavaScript value occupies on the V8 heap, for charging
 * reference-mode L1 entries to the memory budget.
 *
 * A reference-mode entry is the object itself, so its real cost is its heap
 * footprint. JavaScript cannot measure that directly, so this walk computes
 * it from V8's object layout, measured on Node with `--expose-gc` and checked
 * against measured heap use in `test/size-estimate.test.js`:
 *
 * - an object is a three-word header plus one word per property, or, from
 *   128 properties, a hash table of three words per slot;
 * - a string is a 16-byte header plus one byte per character, or two when
 *   any character is outside Latin-1, rounded up to 8;
 * - a small integer lives inside its slot; another number is a separate
 *   16-byte box, except in an array holding only numbers;
 * - an array is a four-word header, a two-word backing store header and one
 *   word per element; a Map or Set is a hash table sized to a power of two;
 * - a Buffer or typed array is its header plus its bytes, which live outside
 *   the heap but in the process all the same.
 *
 * Property names are shared by every object of the same shape and are not
 * charged, except in hash-table objects, whose names are often unique. Short
 * strings that `JSON.parse` shares between values are charged in full, and so
 * is an object reached twice, so the result errs on the high side.
 *
 * The walk is bounded in depth and in the number of values visited, so a very
 * large or cyclic structure is charged at least what was counted before the
 * bound, never an unbounded amount of work.
 */

/** Bytes per tagged slot: 4 when V8 compresses pointers, 8 otherwise. */
const WORD = pointerCompression() ? 4 : 8;

/** JSObject: map, properties and elements. */
const OBJECT_HEADER = 3 * WORD;
/** JSArray: an object header and its length. */
const ARRAY_HEADER = 4 * WORD;
/** FixedArray: map and length, before its elements. */
const BACKING_HEADER = 2 * WORD;
/** Header of a sequential string: map, hash and length. */
const STRING_HEADER = WORD + 8;
/** A number that is not a small integer: map and a double. */
const BOXED_NUMBER = align(WORD + 8);
/** Own properties at which an object becomes a hash table (dictionary mode). */
const DICTIONARY_PROPERTIES = 128;
/** Hash-table header, measured: capacity, element count, deleted count, seed. */
const DICTIONARY_HEADER = 10 * WORD;
/** JSDate: an object header and its cached fields. */
const DATE_BYTES = 12 * WORD;
/** JSTypedArray with its JSArrayBuffer, measured; the data is added separately. */
const VIEW_HEADER = 24 * WORD;
const ARRAY_BUFFER_HEADER = 12 * WORD;

/** Deepest nesting the walk descends into. */
const MAX_DEPTH = 64;
/** Most values the walk visits before it stops counting. */
const MAX_VISITS = 100_000;

/** Characters outside Latin-1 make V8 store a string with two bytes per character. */
const TWO_BYTE = new RegExp(`[${String.fromCharCode(0x100)}-${String.fromCharCode(0xffff)}]`);

let visits = 0;

/** Estimated heap bytes for `value`, at least 1. */
export function estimateHeapBytes(value: unknown): number {
  visits = 0;
  return Math.max(1, Math.ceil(valueBytes(value, 0)));
}

/** Bytes `value` adds beyond the slot that refers to it. */
function valueBytes(value: unknown, depth: number): number {
  visits += 1;
  if (visits > MAX_VISITS) return 0;

  switch (typeof value) {
    case 'string':
      return stringBytes(value as string);
    case 'number':
      return isSmallInteger(value as number) ? 0 : BOXED_NUMBER;
    case 'bigint':
      return align(WORD + 8 + 8 * Math.ceil(bigintBits(value as bigint) / 64));
    case 'object':
      return value === null ? 0 : objectBytes(value, depth);
    default:
      // Booleans, undefined and symbols are shared; functions are not data.
      return 0;
  }
}

function objectBytes(value: object, depth: number): number {
  if (depth >= MAX_DEPTH) return OBJECT_HEADER;
  // Plain objects and arrays are nearly every value: test for them first,
  // before the prototype checks the rarer kinds need.
  if ((value as { constructor?: unknown }).constructor === Object) {
    return plainObjectBytes(value as Record<string, unknown>, depth + 1, true);
  }
  if (Array.isArray(value)) return arrayBytes(value, depth + 1);
  return otherObjectBytes(value, depth + 1);
}

function otherObjectBytes(value: object, next: number): number {
  if (ArrayBuffer.isView(value)) return VIEW_HEADER + value.byteLength;
  if (value instanceof ArrayBuffer) return ARRAY_BUFFER_HEADER + value.byteLength;
  if (value instanceof Date) return DATE_BYTES;
  if (value instanceof Map) {
    let bytes = hashTableBytes(value.size, 3);
    for (const [key, entry] of value) {
      bytes += valueBytes(key, next) + valueBytes(entry, next);
      if (visits > MAX_VISITS) break;
    }
    return bytes;
  }
  if (value instanceof Set) {
    let bytes = hashTableBytes(value.size, 2);
    for (const entry of value) {
      bytes += valueBytes(entry, next);
      if (visits > MAX_VISITS) break;
    }
    return bytes;
  }
  // A class instance: its own fields, like a plain object.
  return plainObjectBytes(value as Record<string, unknown>, next, false);
}

/**
 * @param plain True for an object whose prototype is Object.prototype. Its
 *   prototype has no enumerable properties unless someone added one, and then
 *   counting it only overestimates, so `for...in` needs no own-property check.
 */
function plainObjectBytes(value: Record<string, unknown>, next: number, plain: boolean): number {
  let properties = 0;
  let contents = 0;
  for (const key in value) {
    if (!plain && !Object.hasOwn(value, key)) continue;
    properties += 1;
    contents += valueBytes(value[key], next);
    if (visits > MAX_VISITS) break;
  }
  if (properties < DICTIONARY_PROPERTIES) return OBJECT_HEADER + WORD * properties + contents;
  // A hash table: key, value and details per slot, at most two thirds full,
  // and its names, each a string padded to 8 bytes (4 on average). Rare
  // enough that the names are counted in a second pass, only here.
  let nameCharacters = 0;
  for (const key in value) if (Object.hasOwn(value, key)) nameCharacters += key.length;
  return (
    OBJECT_HEADER +
    DICTIONARY_HEADER +
    3 * WORD * powerOfTwoAtLeast(Math.ceil(properties * 1.5)) +
    properties * (STRING_HEADER + 4) +
    nameCharacters +
    contents
  );
}

function arrayBytes(value: readonly unknown[], depth: number): number {
  let contents = 0;
  let boxedNumbers = 0;
  let onlyNumbers = true;
  for (let index = 0; index < value.length; index++) {
    const element = value[index];
    if (typeof element === 'number') {
      if (!isSmallInteger(element)) boxedNumbers += 1;
    } else {
      onlyNumbers = false;
      contents += valueBytes(element, depth);
    }
    if (visits > MAX_VISITS) break;
  }
  // An array holding only numbers stores doubles unboxed, eight bytes each.
  const elementBytes = onlyNumbers && boxedNumbers > 0 ? 8 : WORD;
  return (
    ARRAY_HEADER +
    (value.length === 0 ? 0 : BACKING_HEADER + elementBytes * value.length) +
    (onlyNumbers ? 0 : boxedNumbers * BOXED_NUMBER) +
    contents
  );
}

/** A Map or Set: its object, the table header, buckets, and `words` per entry slot. */
function hashTableBytes(size: number, words: number): number {
  const capacity = Math.max(4, powerOfTwoAtLeast(size));
  return ARRAY_HEADER + 3 * WORD + (capacity / 2) * WORD + capacity * words * WORD;
}

/**
 * Up to this length a string takes the same padded size whether V8 stores it
 * with one byte per character or two, so it needs no check.
 */
const SHORT_STRING = 4;

function stringBytes(value: string): number {
  const length = value.length;
  // Single characters come from a table V8 shares.
  if (length <= 1) return 0;
  if (length <= SHORT_STRING || isTwoByte(value)) return align(STRING_HEADER + 2 * length);
  return align(STRING_HEADER + length);
}

/**
 * True when V8 stores `value` with two bytes per character. The regular
 * expression is compiled for each string representation: against a one-byte
 * string, a class of characters above 0xFF can never match, so it returns
 * without scanning, whatever the length.
 */
function isTwoByte(value: string): boolean {
  return TWO_BYTE.test(value);
}

/** True for integers V8 keeps inside the slot: 31-bit with compressed pointers, 32-bit otherwise. */
function isSmallInteger(value: number): boolean {
  return (value | 0) === value && (WORD === 8 || (value >= -(2 ** 30) && value < 2 ** 30));
}

function bigintBits(value: bigint): number {
  let magnitude = value < 0n ? -value : value;
  let bits = 0;
  while (magnitude > 0n && bits < 1 << 20) {
    magnitude >>= 64n;
    bits += 64;
  }
  return Math.max(64, bits);
}

function powerOfTwoAtLeast(value: number): number {
  let power = 1;
  while (power < value) power *= 2;
  return power;
}

function align(bytes: number): number {
  return (bytes + 7) & ~7;
}

function pointerCompression(): boolean {
  const flag = (
    globalThis as {
      process?: { config?: { variables?: Record<string, unknown> } };
    }
  ).process?.config?.variables?.v8_enable_pointer_compression;
  return flag === 1 || flag === true || flag === 'true';
}
