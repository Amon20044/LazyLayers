/**
 * The tag tokens one cache knows, and how long it may trust each.
 *
 * Without a shared L2, or with a trusted event bus that announces every
 * invalidation, a known token stays current until this cache hears
 * otherwise. With a shared L2 and no such bus, another instance can replace a
 * token at any time without telling anyone, so a token read from L2 is
 * trusted for `checkMs` only and then read again. A token used in the second
 * half of that window is read again in the background, batched with every
 * other token due, so tags in steady use are rechecked without a read ever
 * waiting for it.
 *
 * The map is bounded. Forgetting a token is always safe: it is read again
 * when next needed, and a token that cannot be found is replaced, which turns
 * the entries recorded under it into misses.
 */

/** Most tokens one cache remembers; the least recently read are forgotten first. */
export const MAX_KNOWN_TAG_TOKENS = 50_000;

export interface TagTokensOptions {
  /**
   * How long a known token may be trusted, in milliseconds, or undefined when
   * it stays current until this cache is told otherwise. Read on every lookup.
   */
  checkMs(): number | undefined;
  /** Read the current tokens of `tags`; undefined when they could not be read. */
  read(tags: readonly string[]): Promise<string[] | undefined>;
  maxEntries?: number;
}

interface KnownToken {
  readonly token: string;
  readonly readAt: number;
}

export class TagTokens {
  /**
   * Bumped whenever a token changes here, so a read that was in flight
   * during the change, and may have returned the old token, is not
   * remembered as current.
   */
  version = 0;
  private readonly known = new Map<string, KnownToken>();
  private readonly due = new Set<string>();
  private readonly reading = new Set<string>();
  private timer: ReturnType<typeof setImmediate> | undefined;
  private closed = false;

  constructor(private readonly options: TagTokensOptions) {}

  /** Tokens remembered, current or not. */
  get size(): number {
    return this.known.size;
  }

  /** The token of `tag` while it can be trusted; undefined when it must be read first. */
  current(tag: string): string | undefined {
    const entry = this.known.get(tag);
    if (entry === undefined) return undefined;
    const checkMs = this.options.checkMs();
    if (checkMs === undefined) return entry.token;
    // The real clock, not the cached one: a reading taken after a busy stretch
    // can be old, and would make a token look older or newer than it is.
    const age = performance.now() - entry.readAt;
    if (age >= checkMs) return undefined;
    if (age >= checkMs / 2) this.recheck(tag);
    return entry.token;
  }

  /**
   * The last token known for `tag`, however old. Used only when the shared
   * tier cannot be read: nothing newer can be learned then.
   */
  lastKnown(tag: string): string | undefined {
    return this.known.get(tag)?.token;
  }

  /** Remember `token` as the current token of `tag`, read or created just now. */
  remember(tag: string, token: string): void {
    // Re-inserting moves the tag to the end; the oldest entry is forgotten first.
    this.known.delete(tag);
    this.known.set(tag, { token, readAt: performance.now() });
    if (this.known.size > (this.options.maxEntries ?? MAX_KNOWN_TAG_TOKENS)) {
      const oldest = this.known.keys().next().value;
      if (oldest !== undefined) this.known.delete(oldest);
    }
  }

  /**
   * `tag` was invalidated: its token is now `token`, or, when the new token
   * lives elsewhere, unknown until read.
   */
  replace(tag: string, token?: string): void {
    this.version += 1;
    if (token === undefined) this.known.delete(tag);
    else this.remember(tag, token);
  }

  /** Forget every token, for when invalidations may have been missed. */
  forget(): void {
    this.version += 1;
    this.known.clear();
  }

  close(): void {
    this.closed = true;
    if (this.timer !== undefined) clearImmediate(this.timer);
    this.timer = undefined;
    this.due.clear();
    this.known.clear();
  }

  /** Read `tag` again on a later turn of the event loop, with every other tag due. */
  private recheck(tag: string): void {
    if (this.closed || this.due.has(tag) || this.reading.has(tag)) return;
    this.due.add(tag);
    if (this.timer !== undefined) return;
    this.timer = setImmediate(() => {
      this.timer = undefined;
      void this.flush();
    });
  }

  private async flush(): Promise<void> {
    const tags = [...this.due];
    this.due.clear();
    for (const tag of tags) this.reading.add(tag);
    const version = this.version;
    let tokens: string[] | undefined;
    try {
      tokens = await this.options.read(tags);
    } catch {
      tokens = undefined;
    } finally {
      for (const tag of tags) this.reading.delete(tag);
    }
    // Unreadable: keep the known tokens; they are read again once they expire.
    // Changed meanwhile: this read may predate the change.
    if (this.closed || tokens === undefined || version !== this.version) return;
    let changed = false;
    for (let index = 0; index < tags.length; index++) {
      const tag = tags[index] as string;
      const token = tokens[index] as string;
      const before = this.known.get(tag);
      if (before !== undefined && before.token !== token) changed = true;
      this.remember(tag, token);
    }
    if (changed) this.version += 1;
  }
}
