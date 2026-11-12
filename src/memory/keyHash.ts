const FNV_OFFSET = 2166136261;
const FNV_PRIME = 16777619;
/** Distinguishes numeric keys from equal-looking string keys. */
const NUMBER_SEED = 0x9e3779b9;

/** A 32-bit FNV-1a hash of a cache key. Numbers and strings that print alike hash differently. */
export function keyHash32(key: string | number): number {
  const text = String(key);
  let hash = typeof key === 'number' ? (FNV_OFFSET ^ NUMBER_SEED) >>> 0 : FNV_OFFSET;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), FNV_PRIME);
  return hash >>> 0;
}
