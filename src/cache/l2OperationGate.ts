export interface L2OperationGateOptions {
  maxConcurrent?: number;
  maxQueued?: number;
  maxQueuedBytes?: number;
  queueTimeoutMs?: number;
  operationTimeoutMs?: number;
}

export const DEFAULT_L2_GATE_MAX_CONCURRENT = 64;
export const DEFAULT_L2_GATE_MAX_QUEUED = 1_024;
export const DEFAULT_L2_GATE_MAX_QUEUED_BYTES = 32 * 1024 * 1024;
export const DEFAULT_L2_GATE_QUEUE_TIMEOUT_MS = 250;
export const DEFAULT_L2_GATE_OPERATION_TIMEOUT_MS = 2_000;

export class L2OperationOverloadError extends Error {
  readonly code = 'L2_OPERATION_OVERLOADED';
  constructor(readonly operation: string) {
    super(`L2 operation queue is full for ${operation}`);
    this.name = 'L2OperationOverloadError';
  }
}
export class L2OperationTimeoutError extends Error {
  readonly code = 'L2_OPERATION_TIMEOUT';
  constructor(
    readonly operation: string,
    readonly timeoutMs: number,
  ) {
    super(`L2 operation timed out after ${timeoutMs}ms: ${operation}`);
    this.name = 'L2OperationTimeoutError';
  }
}
export class L2OperationClosedError extends Error {
  readonly code = 'L2_OPERATION_CLOSED';
  constructor() {
    super('L2 operation gate is closed');
    this.name = 'L2OperationClosedError';
  }
}

interface Waiter<T> {
  operation: string;
  bytes: number;
  call: () => Promise<T>;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** A running call, in a list ordered by deadline (all calls share one timeout). */
interface Running {
  readonly operation: string;
  readonly deadline: number;
  readonly reject: (e: unknown) => void;
  prev: Running | undefined;
  next: Running | undefined;
  linked: boolean;
}

export class L2OperationGate {
  private active = 0;
  private activeBytes = 0;
  private queuedBytes = 0;
  private readonly queue: Waiter<unknown>[] = [];
  private closed = false;
  private rejected = 0;
  private expired = 0;
  private commandTimeouts = 0;
  /** Running calls, oldest first; one shared timer watches the head's deadline. */
  private head: Running | undefined;
  private tail: Running | undefined;
  private deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly options: Required<L2OperationGateOptions>;
  constructor(options: L2OperationGateOptions = {}) {
    this.options = defaultL2OperationGateOptions(options);
    if (
      !Number.isSafeInteger(this.options.maxConcurrent) ||
      this.options.maxConcurrent <= 0 ||
      !Number.isSafeInteger(this.options.maxQueued) ||
      this.options.maxQueued < 0 ||
      !Number.isSafeInteger(this.options.maxQueuedBytes) ||
      this.options.maxQueuedBytes < 0 ||
      !Number.isSafeInteger(this.options.queueTimeoutMs) ||
      this.options.queueTimeoutMs < 0 ||
      !Number.isSafeInteger(this.options.operationTimeoutMs) ||
      this.options.operationTimeoutMs <= 0
    )
      throw new RangeError('Invalid L2 operation gate limits');
  }
  run<T>(operation: string, call: () => Promise<T>, payloadBytes = 0): Promise<T> {
    const bytes = Math.max(0, Number.isFinite(payloadBytes) ? payloadBytes : 0);
    if (this.closed) return Promise.reject(new L2OperationClosedError());
    if (this.active < this.options.maxConcurrent && this.queue.length === 0)
      return this.start(operation, call, bytes);
    if (
      this.queue.length >= this.options.maxQueued ||
      this.queuedBytes + bytes > this.options.maxQueuedBytes
    ) {
      this.rejected += 1;
      return Promise.reject(new L2OperationOverloadError(operation));
    }
    return new Promise<T>((resolve, reject) => {
      const waiter: Waiter<T> = {
        operation,
        bytes,
        call,
        resolve,
        reject,
        timer: setTimeout(() => {
          const i = this.queue.indexOf(waiter as Waiter<unknown>);
          if (i >= 0) {
            this.queue.splice(i, 1);
            this.queuedBytes -= bytes;
            this.expired += 1;
            reject(new L2OperationOverloadError(operation));
          }
        }, this.options.queueTimeoutMs),
      };
      this.queue.push(waiter as Waiter<unknown>);
      this.queuedBytes += bytes;
    });
  }
  stats() {
    return {
      active: this.active,
      queued: this.queue.length,
      queuedBytes: this.queuedBytes,
      activeBytes: this.activeBytes,
      retainedBytes: this.queuedBytes + this.activeBytes,
      rejected: this.rejected,
      expired: this.expired,
      commandTimeouts: this.commandTimeouts,
      closed: this.closed,
    };
  }
  close(): void {
    this.closed = true;
    for (const waiter of this.queue) {
      clearTimeout(waiter.timer);
      waiter.reject(new L2OperationClosedError());
    }
    this.queue.length = 0;
    this.queuedBytes = 0;
  }
  private start<T>(operation: string, call: () => Promise<T>, bytes = 0): Promise<T> {
    this.active += 1;
    this.activeBytes += bytes;
    // One timer for all running calls instead of a timer and a racing promise
    // per call: every call has the same timeout, so deadlines arrive in order.
    return new Promise<T>((resolve, reject) => {
      const running: Running = {
        operation,
        deadline: Date.now() + this.options.operationTimeoutMs,
        reject,
        prev: this.tail,
        next: undefined,
        linked: true,
      };
      if (this.tail) this.tail.next = running;
      else this.head = running;
      this.tail = running;
      if (this.deadlineTimer === undefined) this.armDeadline(running.deadline);
      // The gate retains active work until the underlying operation settles,
      // even when the caller-facing deadline has elapsed.
      const settle = () => {
        this.unlink(running);
        this.active -= 1;
        this.activeBytes -= bytes;
        this.pump();
      };
      Promise.resolve()
        .then(call)
        .then(
          (value) => {
            settle();
            resolve(value);
          },
          (error: unknown) => {
            settle();
            reject(error);
          },
        );
    });
  }
  private unlink(running: Running): void {
    if (!running.linked) return;
    running.linked = false;
    if (running.prev) running.prev.next = running.next;
    else this.head = running.next;
    if (running.next) running.next.prev = running.prev;
    else this.tail = running.prev;
    running.prev = undefined;
    running.next = undefined;
    if (this.head === undefined && this.deadlineTimer !== undefined) {
      clearTimeout(this.deadlineTimer);
      this.deadlineTimer = undefined;
    }
  }
  private armDeadline(deadline: number): void {
    // Ref'd, as the per-call timers before it were: a caller awaiting a hung
    // call must get its timeout rather than see the process exit with the
    // await pending. It exists only while calls run (unlink clears it).
    this.deadlineTimer = setTimeout(() => this.expireDue(), Math.max(0, deadline - Date.now()));
  }
  private expireDue(): void {
    this.deadlineTimer = undefined;
    const now = Date.now();
    let running = this.head;
    while (running !== undefined && running.deadline <= now) {
      const next = running.next;
      this.unlink(running);
      this.commandTimeouts += 1;
      running.reject(
        new L2OperationTimeoutError(running.operation, this.options.operationTimeoutMs),
      );
      running = next;
    }
    if (this.head !== undefined) this.armDeadline(this.head.deadline);
  }
  private pump(): void {
    if (this.closed || this.active >= this.options.maxConcurrent) return;
    const waiter = this.queue.shift();
    if (!waiter) return;
    this.queuedBytes -= waiter.bytes;
    clearTimeout(waiter.timer);
    this.start(waiter.operation, waiter.call, waiter.bytes).then(waiter.resolve, waiter.reject);
  }
}

export function defaultL2OperationGateOptions(
  options: L2OperationGateOptions = {},
): Required<L2OperationGateOptions> {
  return {
    maxConcurrent: options.maxConcurrent ?? DEFAULT_L2_GATE_MAX_CONCURRENT,
    maxQueued: options.maxQueued ?? DEFAULT_L2_GATE_MAX_QUEUED,
    maxQueuedBytes: options.maxQueuedBytes ?? DEFAULT_L2_GATE_MAX_QUEUED_BYTES,
    queueTimeoutMs: options.queueTimeoutMs ?? DEFAULT_L2_GATE_QUEUE_TIMEOUT_MS,
    operationTimeoutMs: options.operationTimeoutMs ?? DEFAULT_L2_GATE_OPERATION_TIMEOUT_MS,
  };
}
