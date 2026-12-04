/**
 * Runs the Redis calls issued in one tick as a few script calls.
 *
 * Calls are queued and flushed together on `process.nextTick`, after the
 * promise jobs of the current burst have run, so a `getMany` or a busy server
 * hands many keys to one script instead of one script per key. Each chunk is
 * bounded by keys and bytes; a chunk of one runs the single-key script, so a
 * lone call behaves exactly as before. Chunks are sent in the order their
 * calls were made, on one connection, so Redis runs them in that order.
 */

/** Limits for {@link ScriptBatch}. */
export interface ScriptBatchLimits {
  /** Calls per script. */
  readonly maxKeys: number;
  /** Payload bytes per script; a larger call runs on its own. */
  readonly maxBytes: number;
}

/** Redis runs one script at a time; 64 keys keep a script well under a millisecond. */
export const DEFAULT_SCRIPT_BATCH_MAX_KEYS = 64;
export const DEFAULT_SCRIPT_BATCH_MAX_BYTES = 1024 * 1024;

interface Queued<T, R> {
  readonly item: T;
  readonly bytes: number;
  readonly resolve: (result: R) => void;
  readonly reject: (error: unknown) => void;
}

export class ScriptBatch<T, R> {
  private queue: Queued<T, R>[] = [];
  private scheduled = false;

  /**
   * @param runOne Runs one call with the single-key script.
   * @param runMany Runs several calls with one script; returns one result per call, in order.
   * @param before Flushed first when both are due in the same tick (writes before reads).
   */
  constructor(
    private readonly limits: ScriptBatchLimits,
    private readonly runOne: (item: T) => Promise<R>,
    private readonly runMany: (items: readonly T[]) => Promise<R[]>,
    private readonly before?: { flush(): void },
  ) {}

  run(item: T, bytes = 0): Promise<R> {
    return new Promise<R>((resolve, reject) => {
      this.queue.push({ item, bytes, resolve, reject });
      if (this.scheduled) return;
      this.scheduled = true;
      process.nextTick(() => {
        this.before?.flush();
        this.flush();
      });
    });
  }

  /** Send everything queued now. */
  flush(): void {
    this.scheduled = false;
    const queue = this.queue;
    if (queue.length === 0) return;
    this.queue = [];
    let start = 0;
    let bytes = 0;
    for (let index = 0; index < queue.length; index++) {
      const size = (queue[index] as Queued<T, R>).bytes;
      const full =
        index - start === this.limits.maxKeys ||
        (index > start && bytes + size > this.limits.maxBytes);
      if (full) {
        this.send(queue.slice(start, index));
        start = index;
        bytes = 0;
      }
      bytes += size;
    }
    this.send(queue.slice(start));
  }

  private send(chunk: Queued<T, R>[]): void {
    if (chunk.length === 1) {
      const only = chunk[0] as Queued<T, R>;
      this.runOne(only.item).then(only.resolve, only.reject);
      return;
    }
    this.runMany(chunk.map((queued) => queued.item)).then(
      (results) => {
        for (let index = 0; index < chunk.length; index++) {
          (chunk[index] as Queued<T, R>).resolve(results[index] as R);
        }
      },
      (error: unknown) => {
        for (const queued of chunk) queued.reject(error);
      },
    );
  }
}
