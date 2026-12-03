/**
 * Freeze a value and everything reachable from it, so an accidental write
 * throws in strict mode (and is ignored otherwise) instead of silently changing
 * a value that other callers share.
 *
 * Typed arrays and Buffers are left as they are: they cannot be frozen while
 * they have elements. Already-frozen objects are not visited again, which also
 * makes cycles safe.
 */
export function deepFreeze(value: unknown): void {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return;
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return;

  Object.freeze(value);

  if (value instanceof Map) {
    for (const [key, entry] of value) {
      deepFreeze(key);
      deepFreeze(entry);
    }
    return;
  }
  if (value instanceof Set) {
    for (const entry of value) deepFreeze(entry);
    return;
  }
  for (const key of Reflect.ownKeys(value)) {
    deepFreeze((value as Record<PropertyKey, unknown>)[key]);
  }
}
