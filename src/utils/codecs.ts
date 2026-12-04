import zlib from 'node:zlib';
import { HC1_GZIP_TAG, HC1_LZ4_TAG, HC1_SNAPPY_TAG, HC1_ZSTD_TAG } from './serializerPolicy.js';

/**
 * Compression codecs and the size tiers that pick between them.
 *
 * Two facts from benchmarking real fixtures drive this whole file.
 *
 * First, compression makes small payloads BIGGER. A 119 byte session token
 * grows under every codec we tested: snappy 122, lz4 125, zstd 128, gzip 140.
 * Below roughly a kilobyte the right codec is none.
 *
 * Second, the old 64 KB floor was far too high. A 14 KB API list stored raw
 * shrinks to 3.5 KB under zstd for 21 microseconds of work. Refusing to
 * compress it was costing four times the storage to save nothing worth having.
 */

export type CodecName = 'none' | 'gzip' | 'zstd' | 'lz4' | 'snappy';

export interface Codec {
  name: CodecName;
  /** 4-byte wire tag, or null for the uncompressed path. */
  tag: string | null;
  compress(input: Buffer): Buffer;
  decompress(input: Buffer, maxOutputBytes?: number): Buffer;
  /**
   * The same work on the libuv thread pool, leaving the event loop free.
   * Undefined when this process cannot run it off the main thread. The
   * output is byte-for-byte what `compress` returns.
   */
  compressAsync?(input: Buffer): Promise<Buffer>;
  decompressAsync?(input: Buffer, maxOutputBytes?: number): Promise<Buffer>;
}

/** One rule in a tier list: everything up to `maxBytes` uses `codec`. */
export interface CompressionTier {
  /** Upper bound in bytes, exclusive. Omit on the last tier to mean "and above". */
  maxBytes?: number;
  codec: CodecName;
}

const zstdCompress = (zlib as Partial<typeof zlib>).zstdCompressSync;
const zstdDecompress = (zlib as Partial<typeof zlib>).zstdDecompressSync;
const zstdCompressAsync = (zlib as Partial<typeof zlib>).zstdCompress;
const zstdDecompressAsync = (zlib as Partial<typeof zlib>).zstdDecompress;

type ZlibCallbackFn = (
  input: Buffer,
  options: zlib.ZlibOptions,
  callback: (error: Error | null, result: Buffer) => void,
) => void;

/** Run a callback-style node:zlib function, which does its work on the libuv thread pool. */
function onThreadPool(
  fn: ZlibCallbackFn,
  input: Buffer,
  options: zlib.ZlibOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    fn(input, options, (error, result) => (error ? reject(error) : resolve(result)));
  });
}

const limitOptions = (maxOutputBytes: number | undefined): zlib.ZlibOptions =>
  maxOutputBytes === undefined ? {} : { maxOutputLength: maxOutputBytes };

/** zstd reached node:zlib in 22.15 and 23.8. This package still supports Node 20. */
export const ZSTD_AVAILABLE =
  typeof zstdCompress === 'function' && typeof zstdDecompress === 'function';

/**
 * lz4 and snappy ship with the package. They are the reason the small and mid
 * tiers can compress at all: at those sizes the difference in stored bytes
 * between them and zstd is small, while their speed advantage is large, and
 * this runs synchronously on the write path.
 */
/**
 * The two native codecs are optional peer dependencies (`lz4-napi`, `snappy`).
 * They are looked up in the background when this module loads; await
 * {@link nativeCodecsReady} before relying on them, or hand them over with
 * {@link registerNativeCodecs} to make them available synchronously.
 *
 * Until a codec is available, writes that would use it fall back to another
 * codec (every choice is valid wire format), and a record already compressed
 * with it reads as a cache miss.
 */
export interface NativeCodec {
  compressSync(input: Buffer): Buffer;
  uncompressSync(input: Buffer): Buffer | string;
  /** Thread-pool variants; both `lz4-napi` and `snappy` provide them. */
  compress?(input: Buffer): Promise<Buffer>;
  uncompress?(input: Buffer): Promise<Buffer | string>;
}

let lz4: NativeCodec | undefined;
let snappy: NativeCodec | undefined;

export const LZ4_AVAILABLE = (): boolean => lz4 !== undefined;
export const SNAPPY_AVAILABLE = (): boolean => snappy !== undefined;

/** Make native codecs available now, from modules the application imported itself. */
export function registerNativeCodecs(codecs: { lz4?: NativeCodec; snappy?: NativeCodec }): void {
  if (codecs.lz4 !== undefined) lz4 = asNativeCodec(codecs.lz4, 'lz4');
  if (codecs.snappy !== undefined) snappy = asNativeCodec(codecs.snappy, 'snappy');
}

/** Resolves when the optional native codecs have been found, or found missing. Never rejects. */
export const nativeCodecsReady: Promise<void> = Promise.all([
  findNativeCodec(() => import('lz4-napi')).then((found) => {
    lz4 ??= found;
  }),
  findNativeCodec(() => import('snappy')).then((found) => {
    snappy ??= found;
  }),
]).then(() => undefined);

async function findNativeCodec(load: () => Promise<unknown>): Promise<NativeCodec | undefined> {
  try {
    const module = (await load()) as Partial<NativeCodec> & { default?: Partial<NativeCodec> };
    const candidate = typeof module.compressSync === 'function' ? module : module.default;
    return candidate &&
      typeof candidate.compressSync === 'function' &&
      typeof candidate.uncompressSync === 'function'
      ? (candidate as NativeCodec)
      : undefined;
  } catch {
    return undefined;
  }
}

function asNativeCodec(codec: NativeCodec, name: string): NativeCodec {
  if (typeof codec?.compressSync !== 'function' || typeof codec.uncompressSync !== 'function') {
    throw new TypeError(`${name} must provide compressSync and uncompressSync`);
  }
  return codec;
}

function requireNative(
  codec: NativeCodec | undefined,
  name: string,
  packageName: string,
): NativeCodec {
  if (codec === undefined) {
    throw new Error(
      `The ${name} codec is not available; install the optional package ${packageName}`,
    );
  }
  return codec;
}

const CODECS: Record<CodecName, Codec> = {
  none: {
    name: 'none',
    tag: null,
    compress: (input) => input,
    decompress: (input) => input,
  },
  gzip: {
    name: 'gzip',
    tag: HC1_GZIP_TAG,
    compress: (input) => zlib.gzipSync(input),
    decompress: (input, maxOutputBytes) =>
      zlib.gunzipSync(
        input,
        maxOutputBytes === undefined ? undefined : { maxOutputLength: maxOutputBytes },
      ),
    compressAsync: (input) => onThreadPool(zlib.gzip as ZlibCallbackFn, input, {}),
    decompressAsync: (input, maxOutputBytes) =>
      onThreadPool(zlib.gunzip as ZlibCallbackFn, input, limitOptions(maxOutputBytes)),
  },
  zstd: {
    name: 'zstd',
    tag: HC1_ZSTD_TAG,
    compress: (input) => Buffer.from(zstdCompress!(input)),
    decompress: (input, maxOutputBytes) =>
      Buffer.from(
        zstdDecompress!(
          input,
          maxOutputBytes === undefined ? undefined : { maxOutputLength: maxOutputBytes },
        ),
      ),
    ...(typeof zstdCompressAsync === 'function' && typeof zstdDecompressAsync === 'function'
      ? {
          // The one-shot sync call records the content size in the frame
          // header; pledging it makes the async output byte-for-byte the same.
          compressAsync: (input: Buffer) =>
            onThreadPool(zstdCompressAsync as unknown as ZlibCallbackFn, input, {
              pledgedSrcSize: input.length,
            } as zlib.ZlibOptions),
          decompressAsync: (input: Buffer, maxOutputBytes?: number) =>
            onThreadPool(
              zstdDecompressAsync as unknown as ZlibCallbackFn,
              input,
              limitOptions(maxOutputBytes),
            ),
        }
      : {}),
  },
  lz4: {
    name: 'lz4',
    tag: HC1_LZ4_TAG,
    compress: (input) => requireNative(lz4, 'lz4', 'lz4-napi').compressSync(input),
    decompress: (input, maxOutputBytes) => {
      checkLz4Limit(input, maxOutputBytes);
      return requireNative(lz4, 'lz4', 'lz4-napi').uncompressSync(input) as Buffer;
    },
    get compressAsync() {
      return nativeCompressAsync(lz4);
    },
    get decompressAsync() {
      return nativeDecompressAsync(lz4, checkLz4Limit);
    },
  },
  snappy: {
    name: 'snappy',
    tag: HC1_SNAPPY_TAG,
    compress: (input) => requireNative(snappy, 'snappy', 'snappy').compressSync(input),
    // snappy types the return as string | Buffer depending on options. We never
    // pass options, so it is always a Buffer.
    decompress: (input, maxOutputBytes) => {
      checkSnappyLimit(input, maxOutputBytes);
      return requireNative(snappy, 'snappy', 'snappy').uncompressSync(input) as Buffer;
    },
    get compressAsync() {
      return nativeCompressAsync(snappy);
    },
    get decompressAsync() {
      return nativeDecompressAsync(snappy, checkSnappyLimit);
    },
  },
};

/** lz4-napi's raw block API starts with lz4_flex's little-endian output size. */
function checkLz4Limit(input: Buffer, maxOutputBytes: number | undefined): void {
  if (
    maxOutputBytes !== undefined &&
    (input.byteLength < 4 || input.readUInt32LE(0) > maxOutputBytes)
  ) {
    throw new RangeError('LZ4 decoded value exceeds limit');
  }
}

function checkSnappyLimit(input: Buffer, maxOutputBytes: number | undefined): void {
  if (maxOutputBytes !== undefined && snappyOutputLength(input) > maxOutputBytes) {
    throw new RangeError('Snappy decoded value exceeds limit');
  }
}

/** A native codec's thread-pool compression, while its package is loaded. */
function nativeCompressAsync(codec: NativeCodec | undefined): Codec['compressAsync'] {
  const compress = codec?.compress;
  return compress === undefined ? undefined : (input) => compress.call(codec, input);
}

/** A native codec's thread-pool decompression, with the same output limit as the sync path. */
function nativeDecompressAsync(
  codec: NativeCodec | undefined,
  checkLimit: (input: Buffer, maxOutputBytes: number | undefined) => void,
): Codec['decompressAsync'] {
  const uncompress = codec?.uncompress;
  if (uncompress === undefined) return undefined;
  return async (input, maxOutputBytes) => {
    checkLimit(input, maxOutputBytes);
    return (await uncompress.call(codec, input)) as Buffer;
  };
}

/** Raw Snappy begins with a bounded uint32 output-length varint. */
function snappyOutputLength(input: Buffer): number {
  let length = 0;
  for (let i = 0; i < 5; i++) {
    const byte = input[i];
    if (byte === undefined) throw new RangeError('Invalid Snappy output length');
    length += (byte & 0x7f) * 2 ** (i * 7);
    if (byte < 0x80) {
      if (length > 0xffffffff) throw new RangeError('Invalid Snappy output length');
      return length;
    }
  }
  throw new RangeError('Invalid Snappy output length');
}

export function codecByName(name: CodecName): Codec {
  return CODECS[name];
}

/** Codecs by wire tag, built once. A record's tag is looked up on every decode. */
const CODEC_BY_TAG: ReadonlyMap<string, Codec> = new Map(
  Object.values(CODECS)
    .filter((codec): codec is Codec & { tag: string } => codec.tag !== null)
    .map((codec) => [codec.tag, codec]),
);

export function codecByTag(tag: string): Codec | undefined {
  return CODEC_BY_TAG.get(tag);
}

/** True when this process can actually run the codec right now. */
export function codecAvailable(name: CodecName): boolean {
  if (name === 'zstd') return ZSTD_AVAILABLE;
  if (name === 'lz4') return LZ4_AVAILABLE();
  if (name === 'snappy') return SNAPPY_AVAILABLE();
  return true;
}

/**
 * Default tiers, chosen from measurements in benchmarks/ rather than by feel.
 *
 * Under 256 bytes: nothing. A 48 byte record grows under every codec, and even
 * where compression works down here it saves a few dozen bytes, which is not
 * worth a syscall on a value read on every request.
 *
 * 256 bytes to 4 KB: lz4. It wins on both axes at this end. Against zstd on a
 * 342 byte record it stored 54 bytes to zstd's 61, because zstd's frame header
 * costs more than it recovers at this size, and it did that roughly five times
 * faster.
 *
 * 4 KB and above: zstd. The crossover is sharp. Measured as bytes zstd saves
 * over lz4 per extra microsecond spent, the trade climbs from 9 B/us at 512
 * bytes to 88 B/us at 4 KB and 767 B/us at 256 KB. Past 4 KB the ratio is worth
 * the CPU on any storage you pay for.
 *
 * On Node 20, where node:zlib has no zstd, the top tier falls back to lz4
 * rather than gzip. gzip took 1,007us on a 100 KB payload against zstd's 151,
 * which is too much to spend synchronously on a write path.
 */
export const DEFAULT_TIERS: CompressionTier[] = [
  { maxBytes: 256, codec: 'none' },
  { maxBytes: 4 * 1024, codec: 'lz4' },
  { codec: ZSTD_AVAILABLE ? 'zstd' : 'lz4' },
];

/** Unavailable codecs resolve at selection time, so auto and the default agree. */
export function autoTiers(): CompressionTier[] {
  return DEFAULT_TIERS;
}

/**
 * Fast codecs to try, in order, when a tier names one this process cannot run.
 * gzip is left out on purpose: it is too slow to run synchronously on a write
 * path unless it was chosen explicitly.
 */
const FALLBACK_CODECS: readonly CodecName[] = ['lz4', 'snappy', 'zstd'];

/**
 * Pick the codec for a payload. When a tier names something this process
 * cannot run, use the first available fast codec, or store uncompressed, so a
 * config written for one machine never throws on another.
 */
export function selectCodec(tiers: CompressionTier[], byteLength: number): Codec {
  for (const tier of tiers) {
    if (tier.maxBytes === undefined || byteLength < tier.maxBytes) {
      if (codecAvailable(tier.codec)) return CODECS[tier.codec];
      const fallback = FALLBACK_CODECS.find(codecAvailable);
      return fallback === undefined ? CODECS.none : CODECS[fallback];
    }
  }

  return CODECS.none;
}

/** Reject a malformed tier list at configuration time rather than at write time. */
export function validateTiers(tiers: CompressionTier[]): void {
  if (!Array.isArray(tiers) || tiers.length === 0) {
    throw new Error('Compression tiers must be a non-empty array.');
  }

  let previous = 0;

  tiers.forEach((tier, i) => {
    if (!(tier.codec in CODECS)) {
      throw new Error(
        `Unknown compression codec "${tier.codec}". ` +
          `Expected one of: ${Object.keys(CODECS).join(', ')}.`,
      );
    }

    if (tier.maxBytes === undefined) {
      if (i !== tiers.length - 1) {
        throw new Error('Only the last compression tier may omit maxBytes.');
      }
      return;
    }

    if (!Number.isFinite(tier.maxBytes) || tier.maxBytes <= previous) {
      throw new Error(
        `Compression tier ${i} has maxBytes ${tier.maxBytes}, which must be greater ` +
          `than the previous tier's ${previous}.`,
      );
    }

    previous = tier.maxBytes;
  });
}
