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
  /** The tenant, when fair loading is on. */
  tenant?: string;
  bytes: number;
  resolve: (release: () => void) => void;
  reject: (error: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
  signal?: AbortSignal;
  abort?: () => void;
}

/** Per-tenant state. Removed as soon as the tenant has nothing running or waiting. */
interface TenantState<K> {
  active: number;
  queued: Set<Waiter<K>>;
}

/** Key of the tenant shared by keys the tenant function does not place. */
const DEFAULT_TENANT = '';

/**
 * A finite gate in front of the origin. Same-key sharing happens in
 * HybridCache before admission.
 *
 * Without a `tenant` function waiters are served first come, first served.
 * With one, each tenant has its own queue and free slots go round-robin
 * across tenants, skipping any tenant at its `perTenant.maxConcurrent`.
 */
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
  private readonly tenantOf?: (key: CacheKey) => string | undefined;
  private readonly tenantMaxConcurrent: number;
  private readonly tenantMaxQueued: number;
  /** Tenants in round-robin order: the next one served is the first eligible. */
  private readonly tenants = new Map<string, TenantState<K>>();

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
    if (options.tenant !== undefined && typeof options.tenant !== 'function') {
      throw new TypeError('originLoad.tenant must be a function from key to tenant');
    }
    if (options.perTenant !== undefined && options.tenant === undefined) {
      throw new TypeError('originLoad.perTenant needs originLoad.tenant');
    }
    this.tenantOf = options.tenant;
    this.tenantMaxConcurrent = options.perTenant?.maxConcurrent ?? this.options.maxConcurrent;
    this.tenantMaxQueued = options.perTenant?.maxQueued ?? this.options.maxQueued;
    if (
      !Number.isSafeInteger(this.tenantMaxConcurrent) ||
      this.tenantMaxConcurrent <= 0 ||
      !Number.isSafeInteger(this.tenantMaxQueued) ||
      this.tenantMaxQueued < 0
    ) {
      throw new RangeError(
        'originLoad.perTenant maxConcurrent must be positive and maxQueued non-negative',
      );
    }
  }

  /** True when every origin slot is taken, so `acquire` would queue. */
  get saturated(): boolean {
    return this.active >= this.options.maxConcurrent;
  }

  /**
   * A slot at once when one is free, with no promise to wait on; undefined
   * when the caller must queue with {@link acquire}. With fair loading, pass
   * the key: a tenant at its cap, or one with loads already waiting, queues.
   */
  tryAcquire(signal?: AbortSignal, key?: K): (() => void) | undefined {
    if (this.closed) throw new OriginLoadClosedError();
    signal?.throwIfAborted();
    if (this.active >= this.options.maxConcurrent) return undefined;
    if (this.tenantOf === undefined) {
      this.take();
      return this.reservation(undefined);
    }
    // Without a key the tenant is unknown, so only waiting is fair.
    if (key === undefined) return undefined;
    const tenant = this.resolveTenant(key);
    const state = this.tenants.get(tenant);
    if (
      state !== undefined &&
      (state.active >= this.tenantMaxConcurrent || state.queued.size > 0)
    ) {
      return undefined;
    }
    this.take();
    this.tenantState(tenant).active += 1;
    return this.reservation(tenant);
  }

  async acquire(key: K, signal?: AbortSignal): Promise<() => void> {
    const slot = this.tryAcquire(signal, key);
    if (slot !== undefined) return slot;
    const tenant = this.tenantOf === undefined ? undefined : this.resolveTenant(key);
    if (
      this.queued.size >= this.options.maxQueued ||
      this.options.maxQueued === 0 ||
      (tenant !== undefined && (this.tenants.get(tenant)?.queued.size ?? 0) >= this.tenantMaxQueued)
    ) {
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
    const waiting = new Promise<() => void>((resolve, reject) => {
      const waiter: Waiter<K> = {
        key,
        tenant,
        bytes,
        resolve,
        reject,
        signal,
        timer: setTimeout(() => {
          if (this.dequeue(waiter)) {
            this.rejected += 1;
            reject(new OriginLoadOverloadError(key));
          }
        }, this.options.queueTimeoutMs),
      };
      if (signal) {
        waiter.abort = () => {
          if (this.dequeue(waiter)) reject(signal.reason);
        };
        signal.addEventListener('abort', waiter.abort, { once: true });
      }
      this.queued.add(waiter);
      if (tenant !== undefined) this.tenantState(tenant).queued.add(waiter);
    });
    // A tenant may have queued behind its own waiters while slots were free.
    if (tenant !== undefined) this.dispatch();
    return waiting;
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
    tenants: number;
  } {
    return {
      active: this.active,
      queued: this.queued.size,
      queuedBytes: this.queuedBytes,
      rejected: this.rejected,
      maxObserved: this.maxObserved,
      closed: this.closed,
      tenants: this.tenants.size,
    };
  }

  close(): void {
    this.closed = true;
    for (const waiter of this.queued) {
      this.cleanupWaiter(waiter);
      waiter.reject(new OriginLoadClosedError());
    }
    this.queued.clear();
    this.tenants.clear();
  }

  private take(): void {
    this.active += 1;
    if (this.active > this.maxObserved) this.maxObserved = this.active;
  }

  private reservation(tenant: string | undefined): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.release(tenant);
    };
  }

  private release(tenant: string | undefined): void {
    if (this.active > 0) this.active -= 1;
    if (tenant !== undefined) {
      const state = this.tenants.get(tenant);
      if (state !== undefined) {
        state.active -= 1;
        this.forgetIdle(tenant, state);
      }
    }
    this.dispatch();
  }

  /** Hand free slots to waiters: first come first served, or round-robin by tenant. */
  private dispatch(): void {
    while (this.active < this.options.maxConcurrent && this.queued.size > 0) {
      const next =
        this.tenantOf === undefined ? this.queued.values().next().value : this.nextFair();
      if (next === undefined) return;
      this.dequeue(next);
      this.take();
      if (next.tenant !== undefined) this.tenantState(next.tenant).active += 1;
      next.resolve(this.reservation(next.tenant));
    }
  }

  /** The first waiter of the first tenant, in rotation order, that is under its cap. */
  private nextFair(): Waiter<K> | undefined {
    for (const [tenant, state] of this.tenants) {
      if (state.queued.size === 0 || state.active >= this.tenantMaxConcurrent) continue;
      // Move the tenant to the back, so the others go first next time.
      this.tenants.delete(tenant);
      this.tenants.set(tenant, state);
      return state.queued.values().next().value;
    }
    return undefined;
  }

  /** Remove a waiter from every queue. False when it had already left. */
  private dequeue(waiter: Waiter<K>): boolean {
    if (!this.queued.delete(waiter)) return false;
    this.cleanupWaiter(waiter);
    if (waiter.tenant !== undefined) {
      const state = this.tenants.get(waiter.tenant);
      if (state !== undefined) {
        state.queued.delete(waiter);
        this.forgetIdle(waiter.tenant, state);
      }
    }
    return true;
  }

  private resolveTenant(key: K): string {
    try {
      const tenant = (this.tenantOf as (key: CacheKey) => string | undefined)(key);
      return typeof tenant === 'string' ? tenant : DEFAULT_TENANT;
    } catch {
      // A tenant function that throws must not fail the load.
      return DEFAULT_TENANT;
    }
  }

  private tenantState(tenant: string): TenantState<K> {
    let state = this.tenants.get(tenant);
    if (state === undefined) {
      state = { active: 0, queued: new Set() };
      this.tenants.set(tenant, state);
    }
    return state;
  }

  private forgetIdle(tenant: string, state: TenantState<K>): void {
    if (state.active <= 0 && state.queued.size === 0) this.tenants.delete(tenant);
  }

  private cleanupWaiter(waiter: Waiter<K>): void {
    this.queuedBytes -= waiter.bytes;
    this.memoryBudget?.release(waiter.bytes, 'queue');
    clearTimeout(waiter.timer);
    if (waiter.signal && waiter.abort) waiter.signal.removeEventListener('abort', waiter.abort);
  }
}
