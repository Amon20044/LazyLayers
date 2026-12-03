/**
 * Tag invalidation.
 *
 * Every tag has a token: a random id replaced whenever the tag is
 * invalidated. A tagged entry records the token of each of its tags as they
 * were when its value was loaded, and is valid only while every one is still
 * current. Tokens are compared for equality, never ordered, so clocks on
 * different machines do not matter, and concurrent invalidations need no
 * atomic counter: each replaces the token, so nothing recorded before it
 * matches any more.
 *
 * With an L2, tokens are kept there under reserved keys, so every instance
 * agrees on them. A missing token is created rather than read as empty, so a
 * token record that expired or was evicted invalidates the tag's entries
 * instead of reviving entries invalidated before.
 */
import { randomUUID } from 'node:crypto';

/** The tags of one entry and the token each had when its value was loaded. */
export interface TagStamp {
  readonly tags: readonly string[];
  readonly tokens: readonly string[];
}

/** Most tags one entry may carry. */
export const MAX_TAGS_PER_ENTRY = 32;
/** Longest tag, in UTF-16 code units. */
export const MAX_TAG_LENGTH = 256;
/**
 * How long a token record lives in L2: 30 days. It is rewritten by every
 * invalidation. Should one expire while entries carrying it live on, a new
 * token is created and those entries read as misses.
 */
export const TAG_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** Prefix of the reserved keys that hold tag tokens, in L2 and in bus events. */
export const TAG_KEY_PREFIX = '__lazy-layers:tag:';

/** The reserved key holding `tag`'s token. */
export function tagKey(tag: string): string {
  return `${TAG_KEY_PREFIX}${tag}`;
}

/** The tag named by a reserved key, or undefined for any other key. */
export function tagOfKey(key: string): string | undefined {
  return key.startsWith(TAG_KEY_PREFIX) ? key.slice(TAG_KEY_PREFIX.length) : undefined;
}

/**
 * True when `stamp` records every tag in `requested`, so a value stored with
 * it may be served to a read asking for those tags. A read that asks for tags
 * the value was not stored with must load it again: invalidating one of the
 * missing tags could not reach it.
 */
export function stampCovers(stamp: TagStamp | undefined, requested: unknown): boolean {
  if (requested === undefined) return true;
  if (!Array.isArray(requested)) return false;
  if (requested.length === 0) return true;
  if (stamp === undefined) return false;
  for (const tag of requested) if (!stamp.tags.includes(tag)) return false;
  return true;
}

export function newTagToken(): string {
  return randomUUID();
}

/**
 * Check a list of tags and drop repeats. Throws on an invalid tag, or on more
 * than `max` tags (by default the most one entry may carry).
 */
export function validateTags(tags: unknown, max = MAX_TAGS_PER_ENTRY): string[] {
  if (!Array.isArray(tags)) throw new TypeError('tags must be an array of strings');
  const unique = [...new Set(tags)];
  if (unique.length > max) {
    throw new RangeError(`An entry can have at most ${MAX_TAGS_PER_ENTRY} tags`);
  }
  for (const tag of unique) {
    if (typeof tag !== 'string' || tag.length === 0 || tag.length > MAX_TAG_LENGTH) {
      throw new TypeError(
        `Each tag must be a non-empty string of at most ${MAX_TAG_LENGTH} characters`,
      );
    }
  }
  return unique as string[];
}

// ── Tagged L2 records ───────────────────────────────────────────────────────
//
//   'HC1T' | u8 version | u8 count | (u16 tag bytes, tag, u16 token bytes, token) x count | record
//
// The record is an ordinary HC1 record. Releases before tags, and every read
// path here that does not check tags, see an unknown HC1 tag and read a miss,
// so a tagged value is never served without its tags being checked.

const TAGGED_PREFIX = Buffer.from('HC1T', 'ascii');
const TAGGED_VERSION = 1;

export function isTaggedRecord(buffer: Uint8Array): boolean {
  return (
    buffer.byteLength > TAGGED_PREFIX.byteLength &&
    buffer[0] === TAGGED_PREFIX[0] &&
    buffer[1] === TAGGED_PREFIX[1] &&
    buffer[2] === TAGGED_PREFIX[2] &&
    buffer[3] === TAGGED_PREFIX[3]
  );
}

/** Prefix an encoded record with its tag stamp. */
export function wrapTaggedRecord(stamp: TagStamp, record: Uint8Array): Buffer {
  const parts: Buffer[] = [TAGGED_PREFIX, Buffer.from([TAGGED_VERSION, stamp.tags.length])];
  for (let index = 0; index < stamp.tags.length; index++) {
    for (const text of [stamp.tags[index] as string, stamp.tokens[index] as string]) {
      const bytes = Buffer.from(text, 'utf8');
      const length = Buffer.allocUnsafe(2);
      length.writeUInt16BE(bytes.byteLength, 0);
      parts.push(length, bytes);
    }
  }
  parts.push(Buffer.from(record.buffer, record.byteOffset, record.byteLength));
  return Buffer.concat(parts);
}

/** The stamp and the inner record of a tagged record; undefined when it is malformed. */
export function unwrapTaggedRecord(
  buffer: Buffer,
): { stamp: TagStamp; record: Buffer } | undefined {
  if (!isTaggedRecord(buffer) || buffer.byteLength < 6 || buffer[4] !== TAGGED_VERSION) {
    return undefined;
  }
  const count = buffer[5] as number;
  if (count > MAX_TAGS_PER_ENTRY) return undefined;
  const tags: string[] = [];
  const tokens: string[] = [];
  let offset = 6;
  const readText = (): string | undefined => {
    if (offset + 2 > buffer.byteLength) return undefined;
    const length = buffer.readUInt16BE(offset);
    offset += 2;
    if (offset + length > buffer.byteLength) return undefined;
    const text = buffer.toString('utf8', offset, offset + length);
    offset += length;
    return text;
  };
  for (let index = 0; index < count; index++) {
    const tag = readText();
    const token = readText();
    if (tag === undefined || token === undefined || tag.length === 0) return undefined;
    tags.push(tag);
    tokens.push(token);
  }
  if (offset >= buffer.byteLength) return undefined;
  return { stamp: { tags, tokens }, record: buffer.subarray(offset) };
}
