/**
 * Bounds how much compression work a cache sends to the libuv thread pool.
 *
 * Compressing a large value takes hundreds of microseconds to milliseconds.
 * Done inline, every other request on the process waits that long. Sent to
 * the thread pool, the event loop keeps serving while the bytes are
 * compressed, at the cost of a thread hop (tens of microseconds), which is
 * why only payloads above `minBytes` go there.
 *
 * The pool is shared with file system and DNS work and has
 * `UV_THREADPOOL_SIZE` threads (4 by default). At most `maxInFlight` jobs
 * are sent at once; past that, work runs inline, so memory held by waiting
 * jobs is bounded and a saturated pool cannot add unbounded latency.
 */
import type { OffThreadGate } from './serializer.js';

export interface OffThreadOptions {
  /**
   * Smallest MessagePack payload, in bytes, compressed off the main thread.
   * Default 64 KiB. Measured with zstd on an Apple M5, a thread hop adds about
   * 20 us; inline compression blocks the event loop for 54 us at 64 KiB,
   * 200 us at 256 KiB and 870 us at 1 MiB, but only 32 us at 32 KiB.
   */
  minBytes?: number;
  /**
   * Jobs on the thread pool at once before work runs inline again. Default
   * twice the thread pool size.
   */
  maxInFlight?: number;
}

export interface OffThreadStats {
  /** Jobs run on the thread pool. */
  offloaded: number;
  /** Jobs that ran inline because `maxInFlight` jobs were already running. */
  saturated: number;
  /** Jobs on the thread pool now. */
  inFlight: number;
}

export const DEFAULT_OFF_THREAD_MIN_BYTES = 64 * 1024;

function threadPoolSize(): number {
  const configured = Number(process.env.UV_THREADPOOL_SIZE);
  return Number.isSafeInteger(configured) && configured > 0 ? configured : 4;
}

export class OffThreadCompression implements OffThreadGate {
  readonly minBytes: number;
  /** Compressed values expand; a body a quarter of `minBytes` is worth the hop. */
  readonly minCompressedBytes: number;
  readonly maxInFlight: number;
  private inFlight = 0;
  private offloaded = 0;
  private saturated = 0;

  constructor(options: OffThreadOptions = {}) {
    const minBytes = options.minBytes ?? DEFAULT_OFF_THREAD_MIN_BYTES;
    if (!Number.isSafeInteger(minBytes) || minBytes < 1) {
      throw new RangeError('offThread.minBytes must be a whole number of at least 1');
    }
    const maxInFlight = options.maxInFlight ?? threadPoolSize() * 2;
    if (!Number.isSafeInteger(maxInFlight) || maxInFlight < 1) {
      throw new RangeError('offThread.maxInFlight must be a whole number of at least 1');
    }
    this.minBytes = minBytes;
    this.minCompressedBytes = Math.max(1, Math.floor(minBytes / 4));
    this.maxInFlight = maxInFlight;
  }

  tryAcquire(): boolean {
    if (this.inFlight >= this.maxInFlight) {
      this.saturated += 1;
      return false;
    }
    this.inFlight += 1;
    this.offloaded += 1;
    return true;
  }

  release(): void {
    if (this.inFlight > 0) this.inFlight -= 1;
  }

  stats(): OffThreadStats {
    return { offloaded: this.offloaded, saturated: this.saturated, inFlight: this.inFlight };
  }
}
