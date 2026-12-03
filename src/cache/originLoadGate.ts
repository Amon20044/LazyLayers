import type { CacheKey, OriginLoadOptions } from '../types/index.js';
import type { MemoryBudget } from './memoryBudget.js';

export const DEFAULT_ORIGIN_MAX_CONCURRENT = 32;
export const DEFAULT_ORIGIN_MAX_QUEUED = 1_024;
export const DEFAULT_ORIGIN_QUEUE_TIMEOUT_MS = 1_000;
const MAX_QUEUED_KEY_BYTES = 2 * 1024 * 1024;

export class OriginLoadOverloadError extends Error {
  readonly code = 'ORIGIN_LOAD_OVERLOADED';
  constructor(readonly key: CacheKey) {
    super('Origin load queue is full or its wait deadline expired');
    this.name = 'OriginLoadOverloadError';
  }
}

export class OriginLoadClosedError extends Error {
  readonly code = 'ORIGIN_LOAD_CLOSED';
  constructor() {
    super('Origin load gate is closed');
    this.name = 'OriginLoadClosedError';
  }
}

interface Waiter<K> {
  key: K;
  bytes: number;
  resolve: (release: () => void) => void;
  reject: (error: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
  signal?: AbortSignal;
  abort?: () => void;
}

/** A finite FIFO gate. Same-key sharing happens in HybridCache before admission. */
export class OriginLoadGate<K extends CacheKey = string> {
  private active = 0;
  private readonly queued = new Set<Waiter<K>>();
  private closed = false;
  private rejected = 0;
  private maxObserved = 0;
  private queuedBytes = 0;
  private readonly options: Required<
    Pick<OriginLoadOptions, 'maxConcurrent' | 'maxQueued' | 'queueTimeoutMs'>
  >;

  constructor(
    options: OriginLoadOptions = {},
    private readonly memoryBudget?: MemoryBudget,
  ) {
    this.options = {
      maxConcurrent: options.maxConcurrent ?? DEFAULT_ORIGIN_MAX_CONCURRENT,
      maxQueued: options.maxQueued ?? DEFAULT_ORIGIN_MAX_QUEUED,
      queueTimeoutMs: options.queueTimeoutMs ?? DEFAULT_ORIGIN_QUEUE_TIMEOUT_MS,
    };
    if (
      ![this.options.maxConcurrent, this.options.maxQueued, this.options.queueTimeoutMs].every(
        Number.isSafeInteger,
      ) ||
      this.options.maxConcurrent <= 0 ||
      this.options.maxQueued < 0 ||
      this.options.queueTimeoutMs < 0 ||
      this.options.queueTimeoutMs > 2 ** 31 - 1
    ) {
      throw new RangeError(
        'originLoad maxConcurrent must be positive; maxQueued and queueTimeoutMs must be non-negative and finite',
      );
    }
  }

  /** True when every origin slot is taken, so `acquire` would queue. */
  get saturated(): boolean {
    return this.active >= this.options.maxConcurrent;
  }

  /**
   * A slot at once when one is free, with no promise to wait on; undefined
   * when every slot is taken and the caller must queue with {@link acquire}.
   */
  tryAcquire(signal?: AbortSignal): (() => void) | undefined {
    if (this.closed) throw new OriginLoadClosedError();
    signal?.throwIfAborted();
    if (this.active >= this.options.maxConcurrent) return undefined;
    this.active += 1;
    if (this.active > this.maxObserved) this.maxObserved = this.active;
    return this.reservation();
  }

  async acquire(key: K, signal?: AbortSignal): Promise<() => void> {
    const slot = this.tryAcquire(signal);
    if (slot !== undefined) return slot;
    if (this.queued.size >= this.options.maxQueued || this.options.maxQueued === 0) {
      this.rejected += 1;
      throw new OriginLoadOverloadError(key);
    }
    const bytes = Buffer.byteLength(String(key)) * 2 + 128;
    if (
      this.queuedBytes + bytes > MAX_QUEUED_KEY_BYTES ||
      (this.memoryBudget && !this.memoryBudget.tryReserve(bytes, 'queue'))
    ) {
      this.rejected += 1;
      throw new OriginLoadOverloadError(key);
    }
    this.queuedBytes += bytes;
    return new Promise((resolve, reject) => {
      const waiter: Waiter<K> = {
        key,
        bytes,
        resolve,
        reject,
        signal,
        timer: setTimeout(() => {
          if (this.queued.delete(waiter)) {
            this.cleanupWaiter(waiter);
            this.rejected += 1;
            reject(new OriginLoadOverloadError(key));
          }
        }, this.options.queueTimeoutMs),
      };
      if (signal) {
        waiter.abort = () => {
          if (!this.queued.delete(waiter)) return;
          this.cleanupWaiter(waiter);
          reject(signal.reason);
        };
        signal.addEventListener('abort', waiter.abort, { once: true });
      }
      this.queued.add(waiter);
    });
  }

  ensureOpen(): void {
    if (this.closed) throw new OriginLoadClosedError();
  }

  stats(): {
    active: number;
    queued: number;
    queuedBytes: number;
    rejected: number;
    maxObserved: number;
    closed: boolean;
  } {
    return {
      active: this.active,
      queued: this.queued.size,
      queuedBytes: this.queuedBytes,
      rejected: this.rejected,
      maxObserved: this.maxObserved,
      closed: this.closed,
    };
  }

  close(): void {
    this.closed = true;
    for (const waiter of this.queued) {
      this.cleanupWaiter(waiter);
      waiter.reject(new OriginLoadClosedError());
    }
    this.queued.clear();
  }

  private reservation(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.release();
    };
  }

  private release(): void {
    if (this.active > 0) this.active -= 1;
    const next = this.queued.values().next().value;
    if (!next) return;
    this.queued.delete(next);
    this.cleanupWaiter(next);
    this.active += 1;
    this.maxObserved = Math.max(this.maxObserved, this.active);
    next.resolve(this.reservation());
  }

  private cleanupWaiter(waiter: Waiter<K>): void {
    this.queuedBytes -= waiter.bytes;
    this.memoryBudget?.release(waiter.bytes, 'queue');
    clearTimeout(waiter.timer);
    if (waiter.signal && waiter.abort) waiter.signal.removeEventListener('abort', waiter.abort);
  }
}
