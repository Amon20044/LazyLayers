import { isUtf8 } from 'node:buffer';
import { pack, RESERVE_START_SPACE, unpack, Unpackr } from 'msgpackr';
import {
  CACHE_NULL_SENTINEL,
  HC1_FAMILY,
  HC1_GZIP_TAG,
  HC1_JSON_TAG,
  HC1_LZ4_TAG,
  HC1_MSGPACK_TAG,
  HC1_SNAPPY_TAG,
  HC1_ZSTD_TAG,
  MIN_COMPRESSION_SAVINGS,
  PORTABLE_GZIP_MIN_BYTES,
  resolveDecodeLimits,
  type DecodeLimits,
  type ResolvedDecodeLimits,
  type DecodedCacheRecord,
} from './serializerPolicy.js';
import { isSafeJson, isSafeMessagePack } from './decodeValidation.js';
import {
  autoTiers,
  codecByTag,
  DEFAULT_TIERS,
  selectCodec,
  validateTiers,
  type Codec,
  type CompressionTier,
} from './codecs.js';

/**
 * Intelligent hybrid cache serializer (v3).
 *
 * Decision table:
 *   - Payload < 256 B: msgpack only (raw)                     -> HC1M
 *   - 256 B <= Payload < 4 KB: lz4(msgpack) if savings >= 15% -> HC1L
 *   - Payload >= 4 KB: zstd(msgpack) if savings >= 15%        -> HC1Z (or HC1L on Node 20)
 *   - Incompressible payload (savings < 15%): msgpack only    -> HC1M
 *   - CACHE_FORMAT=json or CACHE_DEBUG_SERIALIZATION=true:    -> HC1J  (JSON.stringify)
 *   - null/undefined: packed sentinel string                  -> HC1M
 *
 * Time/space complexity:
 *   - hasPrefix / stripPrefix : O(1) (fixed 4-byte compare)
 *   - msgpack pack/unpack     : O(n)
 *   - lz4 / zstd compress     : O(n) (runtime-aware size-tiered)
 *   - serialize / deserialize : O(n) on payload size
 *   - memory                  : O(stored bytes)
 */

export const NULL_SENTINEL = CACHE_NULL_SENTINEL;

/**
 * Thrown when a value cannot be represented on the wire. Carries the original
 * msgpackr failure so the cause is not lost.
 */
export class CacheSerializationError extends Error {
  readonly valueType: string;

  constructor(
    value: unknown,
    readonly cause: unknown,
  ) {
    const type = value === null ? 'null' : typeof value;
    super(
      `LazyLayers cannot serialize a value of type ${type}. ` +
        'Common causes are circular references, functions and class instances ' +
        'with custom prototypes. The value was not written to L2 or broadcast.',
    );
    this.name = 'CacheSerializationError';
    this.valueType = type;
  }
}

const PREFIX_LEN = 4;
export const HC1M = Buffer.from(HC1_MSGPACK_TAG, 'ascii');
export const HC1G = Buffer.from(HC1_GZIP_TAG, 'ascii');
export const HC1J = Buffer.from(HC1_JSON_TAG, 'ascii');
export const HC1Z = Buffer.from(HC1_ZSTD_TAG, 'ascii');
export const HC1L = Buffer.from(HC1_LZ4_TAG, 'ascii');
export const HC1S = Buffer.from(HC1_SNAPPY_TAG, 'ascii');

/** Shared first three bytes. Used to recognise a tag we do not know yet. */
const PREFIX_FAMILY = Buffer.from(HC1_FAMILY, 'ascii');

/** Compression shorthand accepted by a layer-specific codec policy. */
export type CompressionMode = 'none' | 'gzip' | 'zstd' | 'auto';

/**
 * Per-layer serialization policy. Reads remain format-agnostic; this policy
 * only controls new writes. Keeping it next to the serializer makes it
 * possible for L1 and L2 to choose independently without duplicating codecs.
 */
export interface SerializeOptions {
  /** `json` is intended for interoperable/debug records; `msgpack` is default. */
  format?: 'msgpack' | 'json';
  /** Compression shorthand or an explicit, validated size-tier list. */
  compression?: CompressionMode | CompressionTier[];
}

/** Opt-in limits for the legacy decoder; built-in stores use these by default. */
export interface DeserializeOptions extends DecodeLimits {}
export type { DecodedCacheRecord } from './serializerPolicy.js';

/** Active tier list. Reads accept every format regardless of this. */
let tiers: CompressionTier[] = DEFAULT_TIERS;

/**
 * Choose how new writes are compressed.
 *
 * Pass a tier list to size-match the codec to the payload:
 *
 *   configureCompression([
 *     { maxBytes: 1024, codec: 'none' },
 *     { maxBytes: 262144, codec: 'lz4' },
 *     { codec: 'zstd' },
 *   ])
 *
 * Or pass a shorthand: 'gzip' for the conservative default, 'zstd' to use it
 * above the small-payload floor, 'auto' to use the fastest codec installed.
 */
export function configureCompression(mode: CompressionMode | CompressionTier[]): void {
  if (Array.isArray(mode)) {
    validateTiers(mode);
    tiers = mode;
    return;
  }

  if (mode === 'auto') {
    tiers = autoTiers();
    return;
  }

  if (mode === 'none') {
    tiers = [{ codec: 'none' }];
    return;
  }

  tiers = [{ maxBytes: 1024, codec: 'none' }, { codec: mode }];
}

/** The tier list currently in effect, for diagnostics. */
export function getCompressionTiers(): readonly CompressionTier[] {
  return tiers;
}

function resolveTiers(compression: SerializeOptions['compression']): CompressionTier[] {
  if (compression === undefined) return tiers;
  if (Array.isArray(compression)) {
    validateTiers(compression);
    return compression;
  }
  if (compression === 'auto') return autoTiers();
  if (compression === 'none') return [{ codec: 'none' }];
  if (compression !== 'gzip' && compression !== 'zstd') {
    throw new TypeError('compression must be none, auto, gzip, zstd, or a valid tier list');
  }
  return [{ maxBytes: PORTABLE_GZIP_MIN_BYTES, codec: 'none' }, { codec: compression }];
}

function tiersFromEnv(): void {
  const raw = process.env.CACHE_COMPRESSION;

  if (!raw) return;

  if (raw === 'auto' || raw === 'none' || raw === 'zstd' || raw === 'gzip') {
    configureCompression(raw);
    return;
  }

  try {
    configureCompression(JSON.parse(raw) as CompressionTier[]);
  } catch {
    // A malformed value must not stop the process from starting.
  }
}

tiersFromEnv();

const PACKED_SENTINEL = pack(NULL_SENTINEL);
const PACKED_SENTINEL_BUFFER = Buffer.from(PACKED_SENTINEL);
const SENTINEL_BUFFER: Buffer = Buffer.concat([HC1M, PACKED_SENTINEL_BUFFER]);

/**
 * Historical shorthand floor. Layer gzip policy now uses
 * {@link PORTABLE_GZIP_MIN_BYTES} so Node and Workers agree. This export
 * remains for callers that compared against the old 64 KiB constant.
 */
export const GZIP_MIN_BYTES = 64 * 1024;
/** Required minimum savings ratio for compression to be worth it. */
export const GZIP_SAVINGS_THRESHOLD = MIN_COMPRESSION_SAVINGS;

export {
  LZ4_AVAILABLE,
  type NativeCodec,
  nativeCodecsReady,
  registerNativeCodecs,
  SNAPPY_AVAILABLE,
  ZSTD_AVAILABLE,
} from './codecs.js';
export type { CompressionTier, CodecName } from './codecs.js';

export type CacheEncoding =
  | 'msgpack'
  | 'msgpack-gzip'
  | 'msgpack-zstd'
  | 'msgpack-lz4'
  | 'msgpack-snappy'
  | 'json';

export interface SerializedCacheValue {
  buffer: Buffer;
  encoding: CacheEncoding;
  originalBytes: number;
  storedBytes: number;
  /** Saved fraction relative to the raw msgpack (or JSON) size, e.g. 0.75 = 75% saved. */
  compressionRatio: number;
  compressed: boolean;
  /**
   * Set by {@link encodeWithStats} when `buffer` is a view into msgpackr's
   * shared output buffer; copy it before retaining it. Never set by
   * {@link serializeWithStats}.
   */
  viewOfSharedBuffer?: boolean;
}

/** O(1) — compares only the first PREFIX_LEN bytes. */
export function hasPrefix(buffer: Buffer, prefix: Buffer): boolean {
  if (buffer.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (buffer[i] !== prefix[i]) return false;
  }
  return true;
}

/** O(1) for fixed-length prefix — returns a view over the remaining bytes (no copy). */
export function stripPrefix(buffer: Buffer, prefix: Buffer): Buffer {
  return buffer.subarray(prefix.length);
}

/** Saved fraction relative to original. 100KB -> 25KB returns 0.75. */
export function getCompressionSavings(originalBytes: number, compressedBytes: number): number {
  if (originalBytes <= 0) return 0;
  const saved = 1 - compressedBytes / originalBytes;
  return Math.max(saved, 0);
}

/** Apply gzip only if it saves at least GZIP_SAVINGS_THRESHOLD vs the msgpack baseline. */
export function shouldGzip(packedLength: number, compressedLength: number): boolean {
  if (packedLength < GZIP_MIN_BYTES) return false;
  return getCompressionSavings(packedLength, compressedLength) >= GZIP_SAVINGS_THRESHOLD;
}

/**
 * `CACHE_FORMAT=json` or `CACHE_DEBUG_SERIALIZATION=true` select JSON for every
 * write that does not choose a format. Read once at startup: `process.env` is
 * a native lookup, and reading it on every write cost about 13% of a write.
 */
const DEBUG_JSON_MODE =
  process.env.CACHE_FORMAT === 'json' || process.env.CACHE_DEBUG_SERIALIZATION === 'true';

function isDebugJsonMode(): boolean {
  return DEBUG_JSON_MODE;
}

/** msgpackr option: leave room for the 4-byte HC1 tag in front of the packed body. */
const RESERVE_TAG_SPACE = RESERVE_START_SPACE | PREFIX_LEN;

/** Tag bytes by wire tag, built once instead of per write. */
const TAG_BYTES = new Map<string, Buffer>();
function tagBytes(tag: string): Buffer {
  let bytes = TAG_BYTES.get(tag);
  if (bytes === undefined) {
    bytes = Buffer.from(tag, 'ascii');
    TAG_BYTES.set(tag, bytes);
  }
  return bytes;
}

/**
 * Encoded (uncompressed MessagePack) size of a value, without keeping or
 * copying the encoding. Used to charge reference-mode values to the budget.
 *
 * @throws CacheSerializationError when the value cannot be encoded.
 */
export function measureEncodedBytes(value: unknown): number {
  if (value === null || value === undefined) return PACKED_SENTINEL.length;
  try {
    return pack(value).length;
  } catch (error) {
    throw new CacheSerializationError(value, error);
  }
}

function withPrefix(prefix: Buffer, payload: Buffer | Uint8Array): Buffer {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  return Buffer.concat([prefix, body], prefix.length + body.length);
}

/**
 * Serialize and return rich stats. `serialize` is just a convenience wrapper around `.buffer`.
 */
export function serializeWithStats(
  value: unknown,
  options: SerializeOptions = {},
): SerializedCacheValue {
  const encoded = encodeWithStats(value, options);
  // An uncompressed record is a view into msgpackr's shared output buffer.
  // Callers of the public API get bytes of their own.
  if (encoded.viewOfSharedBuffer) {
    encoded.buffer = Buffer.from(encoded.buffer);
    encoded.viewOfSharedBuffer = false;
  }
  return encoded;
}

/**
 * {@link serializeWithStats} without the final copy. An uncompressed
 * MessagePack record is then a view into msgpackr's shared output buffer
 * (`viewOfSharedBuffer`). Those bytes are never overwritten, but holding the
 * view keeps the larger buffer alive, so a caller that retains the result must
 * copy it. For callers inside this package that copy into owned storage, or
 * only send the bytes.
 */
export function encodeWithStats(
  value: unknown,
  options: SerializeOptions = {},
): SerializedCacheValue {
  const plan = planEncoding(value, options);
  if (plan.done !== undefined) return plan.done;
  return finishEncoding(
    plan,
    plan.codec.tag === null ? undefined : plan.codec.compress(plan.packed),
  );
}

/**
 * A value packed and waiting for compression: `framed` is the record with
 * four bytes reserved for its tag, `packed` the MessagePack body after them.
 */
interface PendingEncoding {
  done?: undefined;
  framed: Buffer;
  packed: Buffer;
  codec: Codec;
  /** `framed` is a view into msgpackr's shared output buffer. */
  shared: boolean;
}

type EncodingPlan = { done: SerializedCacheValue } | PendingEncoding;

/** Everything before compression: sentinels and JSON finish here; MessagePack is packed. */
function planEncoding(value: unknown, options: SerializeOptions): EncodingPlan {
  if (options.format !== undefined && options.format !== 'json' && options.format !== 'msgpack') {
    throw new TypeError('format must be json or msgpack');
  }
  // null/undefined sentinel — keep it tiny and prefix-tagged so decode is uniform.
  if (value === null || value === undefined) {
    const buffer = SENTINEL_BUFFER;
    const originalBytes = PACKED_SENTINEL.length;
    return {
      done: {
        buffer,
        encoding: 'msgpack',
        originalBytes,
        storedBytes: buffer.length,
        compressionRatio: 0,
        compressed: false,
      },
    };
  }

  /*
   * A caller who genuinely caches the sentinel string would otherwise produce
   * bytes identical to a cached null, and read back null instead of their own
   * value. Route it through the JSON encoding instead.
   *
   * This is deliberately a write-side fix. Adding a fourth prefix would be
   * cleaner but would break rolling deploys, because a server still running the
   * old build would decode the unknown prefix as garbage. HC1J is understood by
   * every version that has ever shipped.
   */
  if (value === NULL_SENTINEL) {
    const jsonBuffer = Buffer.from(JSON.stringify(value), 'utf8');
    return { done: jsonRecord(jsonBuffer) };
  }

  // JSON debug mode — readable values, larger size.
  if (options.format === 'json' || (options.format === undefined && isDebugJsonMode())) {
    const json = JSON.stringify(value);
    const jsonBuffer = Buffer.from(json, 'utf8');
    return { done: jsonRecord(jsonBuffer) };
  }

  // Production path: msgpack, compressed when that pays. The body is packed
  // after four reserved bytes, so the uncompressed record needs no copy to
  // gain its tag.
  let framed: Buffer;
  try {
    framed = pack(value, RESERVE_TAG_SPACE);
  } catch (error) {
    /*
     * Previously this fell back to pack(String(value)), which turned a circular
     * object into the literal string "[object Object]" and stored it as though
     * the write had succeeded. The caller got garbage back with no error, no
     * event, and no way to notice.
     *
     * Failing loudly is the safer trade. L1 holds the real object either way
     * because it never serializes, and both the L2 write and the bus publish
     * are already wrapped in fail-open guards, so an unserializable value
     * degrades to "not shared" instead of "silently wrong everywhere".
     */
    throw new CacheSerializationError(value, error);
  }

  const packed = framed.subarray(PREFIX_LEN);
  return {
    framed,
    packed,
    codec: selectCodec(resolveTiers(options.compression), packed.length),
    shared: true,
  };
}

function jsonRecord(jsonBuffer: Buffer): SerializedCacheValue {
  const buffer = withPrefix(HC1J, jsonBuffer);
  return {
    buffer,
    encoding: 'json',
    originalBytes: jsonBuffer.length,
    storedBytes: buffer.length,
    compressionRatio: 0,
    compressed: false,
  };
}

/**
 * Finish a packed record: compressed when `compressed` saves enough, else
 * stored raw. Compression still has to earn its CPU. A payload that barely
 * shrinks is stored raw so reads never pay to decompress for nothing.
 */
function finishEncoding(
  plan: PendingEncoding,
  compressed: Buffer | undefined,
): SerializedCacheValue {
  const { framed, packed, codec } = plan;
  if (
    compressed !== undefined &&
    codec.tag !== null &&
    getCompressionSavings(packed.length, compressed.length) >= GZIP_SAVINGS_THRESHOLD
  ) {
    const buffer = withPrefix(tagBytes(codec.tag), compressed);
    return {
      buffer,
      encoding: `msgpack-${codec.name}` as CacheEncoding,
      originalBytes: packed.length,
      storedBytes: buffer.length,
      compressionRatio: getCompressionSavings(packed.length, compressed.length),
      compressed: true,
    };
  }
  HC1M.copy(framed, 0);
  return {
    buffer: framed,
    encoding: 'msgpack',
    originalBytes: packed.length,
    storedBytes: framed.length,
    compressionRatio: 0,
    compressed: false,
    ...(plan.shared ? { viewOfSharedBuffer: true } : {}),
  };
}

/** Decides whether one payload may be compressed or decompressed off the main thread. */
export interface OffThreadGate {
  /** Smallest packed payload compressed off the main thread. */
  readonly minBytes: number;
  /** Smallest compressed body decompressed off the main thread. */
  readonly minCompressedBytes: number;
  /** Take a slot; false when every slot is busy, and the work then runs inline. */
  tryAcquire(): boolean;
  release(): void;
}

/**
 * {@link encodeWithStats}, with the compression of a large payload run on
 * the libuv thread pool so the event loop keeps serving other requests.
 * Packing stays on the calling thread: it walks the value's object graph,
 * which no other thread can read. Returns synchronously when the payload is
 * small, is not compressed, its codec cannot run off the main thread, or
 * the gate is full. The bytes are identical either way, and the promise
 * never rejects: a failed off-thread compression stores the value raw.
 */
export function encodeWithStatsOffThread(
  value: unknown,
  options: SerializeOptions,
  gate: OffThreadGate,
): SerializedCacheValue | Promise<SerializedCacheValue> {
  const plan = planEncoding(value, options);
  if (plan.done !== undefined) return plan.done;
  const compressAsync = plan.codec.compressAsync;
  if (
    plan.codec.tag === null ||
    compressAsync === undefined ||
    plan.packed.length < gate.minBytes ||
    !gate.tryAcquire()
  ) {
    return finishEncoding(
      plan,
      plan.codec.tag === null ? undefined : plan.codec.compress(plan.packed),
    );
  }
  // The thread pool reads these bytes while JavaScript keeps packing other
  // values, so they must not stay in msgpackr's shared buffer.
  const framed = Buffer.from(plan.framed);
  const owned: PendingEncoding = {
    framed,
    packed: framed.subarray(PREFIX_LEN),
    codec: plan.codec,
    shared: false,
  };
  return Promise.resolve()
    .then(() => compressAsync(owned.packed))
    .then(
      (compressed) => finishEncoding(owned, compressed),
      () => finishEncoding(owned, undefined),
    )
    .finally(() => gate.release());
}

/**
 * {@link decodeCacheRecord}, with the decompression of a large record run on
 * the libuv thread pool. Validation and unpacking stay on the calling
 * thread. Same results, never rejects.
 */
export function decodeCacheRecordOffThread(
  raw: Uint8Array,
  options: DeserializeOptions | undefined,
  gate: OffThreadGate,
): DecodedCacheRecord | Promise<DecodedCacheRecord> {
  if (!(raw instanceof Uint8Array) || raw.byteLength < PREFIX_LEN + gate.minCompressedBytes) {
    return decodeCacheRecord(raw, options);
  }
  const buffer = Buffer.isBuffer(raw)
    ? raw
    : Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  const codec = codecByTag(buffer.toString('ascii', 0, PREFIX_LEN));
  const decompressAsync = codec?.decompressAsync;
  const limits = resolveDecodeLimits(options);
  if (
    decompressAsync === undefined ||
    buffer.byteLength > limits.maxEncodedBytes ||
    !gate.tryAcquire()
  ) {
    return decodeCacheRecord(raw, options);
  }
  return Promise.resolve()
    .then(() => decompressAsync(buffer.subarray(PREFIX_LEN), limits.maxDecodedBytes))
    .then(
      (expanded) => decodeExpanded(expanded, limits),
      () => DECODE_MISS,
    )
    .finally(() => gate.release());
}

/** The decoded value of a decompressed MessagePack body. */
function decodeExpanded(expanded: Buffer, limits: ResolvedDecodeLimits): DecodedCacheRecord {
  try {
    if (expanded.byteLength > limits.maxDecodedBytes) return DECODE_MISS;
    if (expanded.equals(PACKED_SENTINEL_BUFFER)) return { hit: true, value: null };
    return unpackChecked(expanded, limits);
  } catch {
    return DECODE_MISS;
  }
}

/** Always returns a Buffer suitable for `redis.set(key, buffer, 'EX', ttl)`. */
export function serialize(value: unknown, options: SerializeOptions = {}): Buffer {
  return serializeWithStats(value, options).buffer;
}

export interface BufferInspection {
  /** Wire encoding detected from the 4-byte prefix (or `legacy` when absent). */
  encoding: CacheEncoding | 'legacy';
  /** Total bytes stored on the wire (including prefix). */
  storedBytes: number;
  /** Fully decoded value, ready to render in a dashboard. */
  value: unknown;
}

/**
 * Read-only introspection of an already-stored buffer. Detects the encoding from
 * the prefix and decodes the value WITHOUT re-serializing — used by the
 * observability inspector. O(n) on payload (decode only), O(1) for the encoding
 * tag. Never throws: a corrupt buffer decodes to `null` like {@link deserialize}.
 */
export function inspectBuffer(raw: Buffer | Uint8Array): BufferInspection {
  const buffer = Buffer.isBuffer(raw)
    ? raw
    : Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);

  let encoding: CacheEncoding | 'legacy' = 'legacy';

  if (buffer.length >= PREFIX_LEN) {
    // Ask the registry rather than testing tags by hand, so a codec added later
    // cannot be reported as legacy just because this function was not updated.
    const tag = buffer.subarray(0, PREFIX_LEN).toString('ascii');
    const codec = codecByTag(tag);

    if (codec && codec.tag !== null) {
      encoding = `msgpack-${codec.name}` as CacheEncoding;
    } else if (hasPrefix(buffer, HC1M)) {
      encoding = 'msgpack';
    } else if (hasPrefix(buffer, HC1J)) {
      encoding = 'json';
    }
  }

  return {
    encoding,
    storedBytes: buffer.length,
    value: deserialize(buffer),
  };
}

/**
 * Cheap estimate of a decoded value's in-memory footprint (UTF-8 byte length of
 * its JSON form). Used by the dashboard to show serialized-vs-deserialized size.
 * O(n); never throws (unsupported values estimate to 0).
 */
export function estimateValueBytes(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value === 'string') return Buffer.byteLength(value, 'utf8');
  if (typeof value === 'number' || typeof value === 'boolean') return String(value).length;

  try {
    return Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');
  } catch {
    return 0;
  }
}

/** Saved fraction of wire size vs decoded size, clamped to [0, 1). */
export function sizeSavings(serializedBytes: number, deserializedBytes: number): number {
  if (deserializedBytes <= 0) return 0;
  const saved = 1 - serializedBytes / deserializedBytes;
  return Math.max(saved, 0);
}

function unwrapSentinel<T>(value: T): T | null {
  return value === NULL_SENTINEL ? null : value;
}

const DECODE_MISS: DecodedCacheRecord = Object.freeze({ hit: false });
// Binary views must not expose a retained cache buffer to caller mutation.
// Public one-argument deserialize continues using the legacy unpacker below.
const strictUnpackr = new Unpackr({ useRecords: false, structuredClone: false, copyBuffers: true });
const validUtf8Range = (input: Uint8Array, start: number, end: number): boolean =>
  isUtf8(input.subarray(start, end));

function unpackChecked(
  payload: Buffer,
  limits: ResolvedDecodeLimits,
  legacySentinel = false,
): DecodedCacheRecord {
  if (!isSafeMessagePack(payload, limits, validUtf8Range)) return DECODE_MISS;
  const value = strictUnpackr.unpack(payload);
  return { hit: true, value: legacySentinel ? unwrapSentinel(value) : value };
}

/**
 * Bounded internal record decoding. Corruption/unknown formats are a miss, while
 * a valid null is a hit. Limits and structural lengths are checked before a
 * native decoder or msgpackr can allocate from untrusted metadata.
 */
export function decodeCacheRecord(
  raw: Uint8Array,
  options: DeserializeOptions = {},
): DecodedCacheRecord {
  const limits = resolveDecodeLimits(options);
  if (!(raw instanceof Uint8Array) || raw.byteLength > limits.maxEncodedBytes) return DECODE_MISS;
  const buffer = Buffer.isBuffer(raw)
    ? raw
    : Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  try {
    if (buffer.byteLength >= PREFIX_LEN) {
      const tag = buffer.toString('ascii', 0, PREFIX_LEN);
      const body = buffer.subarray(PREFIX_LEN);
      const codec = codecByTag(tag);
      if (codec && codec.tag !== null) {
        return decodeExpanded(codec.decompress(body, limits.maxDecodedBytes), limits);
      }
      if (tag === HC1_MSGPACK_TAG) {
        if (body.byteLength > limits.maxDecodedBytes) return DECODE_MISS;
        if (buffer.equals(SENTINEL_BUFFER)) return { hit: true, value: null };
        return unpackChecked(body, limits);
      }
      if (tag === HC1_JSON_TAG) {
        return isSafeJson(body, limits) && isUtf8(body)
          ? { hit: true, value: JSON.parse(body.toString('utf8')) }
          : DECODE_MISS;
      }
    }
    if (hasPrefix(buffer, PREFIX_FAMILY)) return DECODE_MISS;
    // Earlier releases accepted raw MessagePack and JSON. Keep those records
    // readable while applying the same allocation/depth limits.
    try {
      const result = unpackChecked(buffer, limits, true);
      if (result.hit) return result;
    } catch {
      /* a JSON record may still be valid */
    }
    return isSafeJson(buffer, limits) && isUtf8(buffer)
      ? { hit: true, value: unwrapSentinel(JSON.parse(buffer.toString('utf8'))) }
      : DECODE_MISS;
  } catch {
    return DECODE_MISS;
  }
}

/** Returned by {@link decodeTrustedRecord} when a record cannot be decoded. */
export const UNDECODABLE: unique symbol = Symbol('lazy-layers.undecodable');

/** Reused range for {@link decodeTrustedRecord}; decoding is synchronous and not re-entrant. */
const TRUSTED_BODY_RANGE = { start: PREFIX_LEN, end: 0 };

const TAG_BYTE_H = 0x48;
const TAG_BYTE_C = 0x43;
const TAG_BYTE_1 = 0x31;
const TAG_BYTE_MSGPACK = 0x4d; // 'M'
const TAG_BYTE_JSON = 0x4a; // 'J'

/**
 * Decode an HC1 record whose bytes are already known to be well formed: bytes
 * this package encoded itself, or bytes that passed {@link decodeCacheRecord}
 * once. The structural validation pass is skipped; everything else matches
 * {@link decodeCacheRecord}, including copying binary fields so the caller
 * cannot modify the stored bytes.
 *
 * Decodes straight from `buffer` without creating a view, so msgpackr can
 * reuse the DataView it caches on the buffer across reads.
 *
 * `length` decodes only the record's first bytes, so a record can be read from
 * a larger, reused buffer: binary fields are copied, so nothing returned
 * refers to that buffer afterwards.
 *
 * Never use this on bytes from the network, another process or a caller.
 * Returns {@link UNDECODABLE} when the record cannot be decoded.
 */
export function decodeTrustedRecord(
  buffer: Buffer,
  maxDecodedBytes: number,
  length: number = buffer.length,
): unknown | typeof UNDECODABLE {
  try {
    if (
      length < PREFIX_LEN ||
      buffer[0] !== TAG_BYTE_H ||
      buffer[1] !== TAG_BYTE_C ||
      buffer[2] !== TAG_BYTE_1
    ) {
      return UNDECODABLE;
    }
    const kind = buffer[3];
    if (kind === TAG_BYTE_MSGPACK) {
      if (
        length === SENTINEL_BUFFER.length &&
        buffer.compare(SENTINEL_BUFFER, 0, SENTINEL_BUFFER.length, 0, length) === 0
      ) {
        return null;
      }
      TRUSTED_BODY_RANGE.end = length;
      return strictUnpackr.unpack(buffer, TRUSTED_BODY_RANGE);
    }
    if (kind === TAG_BYTE_JSON) {
      return JSON.parse(buffer.toString('utf8', PREFIX_LEN, length));
    }
    const codec = codecByTag(buffer.toString('ascii', 0, PREFIX_LEN));
    if (!codec || codec.tag === null) return UNDECODABLE;
    const expanded = codec.decompress(buffer.subarray(PREFIX_LEN, length), maxDecodedBytes);
    if (expanded.byteLength > maxDecodedBytes) return UNDECODABLE;
    if (expanded.equals(PACKED_SENTINEL_BUFFER)) return null;
    return strictUnpackr.unpack(expanded);
  } catch {
    return UNDECODABLE;
  }
}

/**
 * Decode a value pulled from Redis (or anywhere). Supports:
 *   - HC1M / HC1G / HC1J prefixed buffers (current format)
 *   - Legacy raw msgpack buffers (older clients)
 *   - Legacy JSON strings / JSON-as-buffer
 *   - Plain strings (returned as-is if not JSON)
 *   - null/undefined -> null
 */
export function deserialize(raw: unknown, options?: DeserializeOptions): unknown {
  // The public one-argument API remains legacy-compatible. Explicit limits opt
  // callers into the same bounded wire handling as built-in stores.
  if (options !== undefined) {
    const limits = resolveDecodeLimits(options);
    if (raw instanceof Uint8Array) {
      const result = decodeCacheRecord(raw, limits);
      return result.hit ? result.value : null;
    }
    if (typeof raw === 'string') {
      const byteLength = Buffer.byteLength(raw, 'utf8');
      if (byteLength > limits.maxEncodedBytes || byteLength > limits.maxDecodedBytes) return null;
      const bytes = Buffer.from(raw, 'utf8');
      if (raw === NULL_SENTINEL) return null;
      if (!isSafeJson(bytes, limits)) return null;
      try {
        return unwrapSentinel(JSON.parse(raw));
      } catch {
        return raw;
      }
    }
  }
  if (raw === null || raw === undefined) return null;

  if (raw instanceof Uint8Array && !Buffer.isBuffer(raw)) {
    raw = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  }

  if (Buffer.isBuffer(raw)) {
    const buffer = raw;

    if (buffer.length >= PREFIX_LEN) {
      /*
       * One lookup covers every compressed format, present and future. A tag
       * this build knows but cannot run (an optional native codec that is not
       * installed) decodes to null, so the caller reloads rather than crashes.
       */
      const tag = buffer.subarray(0, PREFIX_LEN).toString('ascii');
      const codec = codecByTag(tag);

      if (codec && codec.tag !== null) {
        try {
          return unpack(codec.decompress(stripPrefix(buffer, Buffer.from(tag, 'ascii'))));
        } catch {
          return null;
        }
      }

      if (hasPrefix(buffer, HC1M)) {
        // Compare the whole buffer rather than the decoded value. Unwrapping
        // after decode meant a caller who legitimately cached the sentinel
        // string got null back instead of their own value.
        if (buffer.equals(SENTINEL_BUFFER)) {
          return null;
        }

        try {
          return unpack(stripPrefix(buffer, HC1M));
        } catch {
          return null;
        }
      }

      if (hasPrefix(buffer, HC1J)) {
        // No sentinel unwrapping here. Reaching this branch with the sentinel
        // string means a caller stored it on purpose.
        try {
          return JSON.parse(stripPrefix(buffer, HC1J).toString('utf8'));
        } catch {
          return null;
        }
      }
    }

    /*
     * A tag in our own family that we do not recognise belongs to a format from
     * a newer release. Falling through to the legacy decoder would let msgpack
     * read the tag bytes as data and return a plausible wrong value, so treat
     * it as a miss instead. This is what makes adding a fifth encoding safe.
     */
    if (buffer.length >= PREFIX_FAMILY.length && hasPrefix(buffer, PREFIX_FAMILY)) {
      return null;
    }

    // Legacy: raw msgpack with no prefix.
    try {
      const unpacked = unpack(buffer);
      return unwrapSentinel(unpacked);
    } catch {
      // Legacy: JSON serialized as bytes.
      try {
        const parsed = JSON.parse(buffer.toString('utf8'));
        return unwrapSentinel(parsed);
      } catch {
        return null;
      }
    }
  }

  if (typeof raw === 'string') {
    if (raw === NULL_SENTINEL) return null;
    try {
      const parsed = JSON.parse(raw);
      return unwrapSentinel(parsed);
    } catch {
      return raw;
    }
  }

  return raw;
}
