import type { KeyInspection, StoreInspectOptions } from '../types/index.js';
import { decodeCacheRecord, sizeSavings } from '../utils/serializer.js';
import type { ResolvedDecodeLimits } from '../utils/serializerPolicy.js';

/** Keys reported per page when the caller does not say. */
const DEFAULT_PAGE_SIZE = 100;

/** Largest page a caller may ask for. */
const MAX_PAGE_SIZE = 1000;

/** Largest value previewed by default. */
const DEFAULT_MAX_PREVIEW_BYTES = 256 * 1024;

const ENCODING_BY_TAG: Readonly<Record<string, KeyInspection['encoding']>> = {
  HC1M: 'msgpack',
  HC1J: 'json',
  HC1G: 'msgpack-gzip',
  HC1Z: 'msgpack-zstd',
  HC1L: 'msgpack-lz4',
  HC1S: 'msgpack-snappy',
};

/** Resolved paging and preview settings for one inspection request. */
export interface InspectionPage {
  limit: number;
  offset: number;
  includeValues: boolean;
  maxValueBytes: number;
  match: string | undefined;
}

export function inspectionPage(options: StoreInspectOptions): InspectionPage {
  const requested = options.limit ?? DEFAULT_PAGE_SIZE;
  return {
    limit: Number.isFinite(requested)
      ? Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(requested)))
      : DEFAULT_PAGE_SIZE,
    offset: Math.max(0, Number.parseInt(options.cursor ?? '0', 10) || 0),
    includeValues: options.includeValues !== false,
    maxValueBytes: Math.floor(options.maxValueBytes ?? DEFAULT_MAX_PREVIEW_BYTES),
    match: options.match,
  };
}

/**
 * Describe an entry stored as HC1 bytes. A preview is decoded only when the
 * uncompressed size is known and within the preview limit, so a dashboard
 * request can never expand a large or forged record.
 */
export function describeEncodedEntry(
  key: string,
  buffer: Buffer,
  knownOriginalBytes: number,
  remainingMs: number,
  page: InspectionPage,
  decodeLimits: ResolvedDecodeLimits,
): KeyInspection {
  const encoding = ENCODING_BY_TAG[buffer.toString('ascii', 0, 4)] ?? 'legacy';
  // An uncompressed record decodes from its own bytes, so its size is known.
  if (knownOriginalBytes <= 0 && (encoding === 'msgpack' || encoding === 'json')) {
    knownOriginalBytes = buffer.byteLength;
  }
  const originalBytes = knownOriginalBytes > 0 ? knownOriginalBytes : buffer.byteLength;
  const inspection: KeyInspection = {
    key,
    ttlRemainingMs: Number.isFinite(remainingMs) ? remainingMs : -1,
    serializedBytes: buffer.byteLength,
    deserializedBytes: originalBytes,
    compressionRatio: sizeSavings(buffer.byteLength, originalBytes),
    encoding,
  };
  if (!page.includeValues) return inspection;

  const previewAllowed =
    knownOriginalBytes > 0 &&
    Number.isFinite(page.maxValueBytes) &&
    page.maxValueBytes >= 1 &&
    originalBytes <= page.maxValueBytes;
  if (!previewAllowed) {
    inspection.truncated = true;
    return inspection;
  }
  const decoded = decodeCacheRecord(buffer, {
    ...decodeLimits,
    maxDecodedBytes: Math.min(decodeLimits.maxDecodedBytes, page.maxValueBytes),
  });
  if (decoded.hit) inspection.value = decoded.value;
  else inspection.truncated = true;
  return inspection;
}

/** Describe an entry stored as an object (`reference` mode). Its size is the measured estimate. */
export function describeReferenceEntry(
  key: string,
  value: unknown,
  sizeBytes: number,
  remainingMs: number,
  page: InspectionPage,
): KeyInspection {
  const inspection: KeyInspection = {
    key,
    ttlRemainingMs: Number.isFinite(remainingMs) ? remainingMs : -1,
    serializedBytes: sizeBytes,
    deserializedBytes: sizeBytes,
    compressionRatio: 0,
    encoding: 'reference',
  };
  if (!page.includeValues) return inspection;
  const previewAllowed =
    Number.isFinite(page.maxValueBytes) &&
    page.maxValueBytes >= 1 &&
    sizeBytes <= page.maxValueBytes;
  if (previewAllowed) inspection.value = value;
  else inspection.truncated = true;
  return inspection;
}
