import { debugLog, errorLog, infoLog, isDebugEnabled, warnLog } from './debugLog.js';

/** Structured fields attached to a log line. */
export type LogFields = Record<string, unknown>;

/**
 * One log method. Fields come first and the message second, the order pino,
 * bunyan and similar structured loggers use, so such a logger can be passed in
 * directly.
 */
export type LogMethod = (fields: LogFields, message: string) => unknown;

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVELS: readonly LogLevel[] = ['debug', 'info', 'warn', 'error'];
const RANK: Readonly<Record<LogLevel, number>> = { debug: 0, info: 1, warn: 2, error: 3 };
const FLUSH_DEADLINE_MS = 1_000;

/**
 * A logger supplied to one cache: pino, bunyan, winston through a small
 * adapter, or your own object. Every method is optional; a missing method
 * means that level is not logged. Debug lines are only built when some
 * logger has `debug`, so a logger without it costs nothing on hot paths.
 *
 * A logger can never hurt the cache: a method that throws or returns a
 * rejected promise is ignored, and the first failure is reported once to the
 * console.
 *
 * @example
 *   import pino from 'pino'
 *   createCache({ logger: pino() })
 *
 * @example Two destinations, one of them filtered
 *   createCache({ logger: [pino(), defineLogger({ name: 'audit', minLevel: 'warn', warn: send, error: send })] })
 */
export interface CacheLogger {
  debug?: LogMethod;
  info?: LogMethod;
  warn?: LogMethod;
  error?: LogMethod;
  /** Shown when the logger fails. Default `logger`. */
  name?: string;
  /** Lowest level sent to this logger. Lines below it are dropped before their fields are built. */
  minLevel?: LogLevel;
  /** Fields added to every line, for example `{ service: 'api' }`. A line's own fields win. */
  context?: LogFields;
  /** Called once when the cache closes, bounded by a 1 s deadline. pino's `flush` fits. */
  flush?: () => unknown;
}

/**
 * Check a logger's shape at the call site and return it unchanged, so its
 * methods keep their `this`. Throws `TypeError` for a malformed logger, so a
 * typo fails at startup instead of silently dropping lines.
 */
export function defineLogger<T extends CacheLogger>(logger: T): T {
  if (typeof logger !== 'object' || logger === null) {
    throw new TypeError('defineLogger: a logger must be an object');
  }
  const label = typeof logger.name === 'string' && logger.name !== '' ? logger.name : 'logger';
  let methods = 0;
  for (const level of LEVELS) {
    const method = logger[level];
    if (method === undefined) continue;
    if (typeof method !== 'function') {
      throw new TypeError(`defineLogger(${label}): ${level} must be a function`);
    }
    methods += 1;
  }
  if (methods === 0) {
    throw new TypeError(`defineLogger(${label}): give at least one of debug, info, warn or error`);
  }
  if (logger.minLevel !== undefined && !(logger.minLevel in RANK)) {
    throw new TypeError(`defineLogger(${label}): minLevel must be debug, info, warn or error`);
  }
  if (
    logger.context !== undefined &&
    (typeof logger.context !== 'object' || logger.context === null)
  ) {
    throw new TypeError(`defineLogger(${label}): context must be an object of fields`);
  }
  if (logger.flush !== undefined && typeof logger.flush !== 'function') {
    throw new TypeError(`defineLogger(${label}): flush must be a function`);
  }
  return logger;
}

/** One injected logger, with what is needed to call it cheaply and safely. */
interface Sink {
  readonly logger: CacheLogger;
  readonly name: string;
  readonly minRank: number;
  readonly context: LogFields | undefined;
  failed: boolean;
}

function toSink(logger: CacheLogger): Sink {
  const minLevel = logger.minLevel;
  const context = logger.context;
  return {
    logger,
    name: typeof logger.name === 'string' && logger.name !== '' ? logger.name : 'logger',
    minRank: minLevel !== undefined && minLevel in RANK ? RANK[minLevel] : 0,
    context: context !== null && typeof context === 'object' ? context : undefined,
    failed: false,
  };
}

/**
 * Routes one cache's log lines: to its injected loggers when any were given,
 * otherwise to the package-wide console logger and its `logging` switch.
 */
export class CacheLog {
  private readonly sinks: readonly Sink[] | undefined;
  /** Per level: whether any logger takes it. Read on hot paths. */
  private readonly wants: readonly [boolean, boolean, boolean, boolean];

  constructor(logger?: CacheLogger | readonly CacheLogger[]) {
    const list =
      logger === undefined ? [] : Array.isArray(logger) ? logger : [logger as CacheLogger];
    const usable = list.filter(
      (item): item is CacheLogger => typeof item === 'object' && item !== null,
    );
    this.sinks = usable.length === 0 ? undefined : usable.map(toSink);
    const wants = (level: LogLevel) =>
      this.sinks?.some(
        (sink) => typeof sink.logger[level] === 'function' && RANK[level] >= sink.minRank,
      ) ?? false;
    this.wants = [wants('debug'), wants('info'), wants('warn'), wants('error')];
  }

  /** True when a debug line would be written. Check it before building fields on hot paths. */
  get debugEnabled(): boolean {
    return this.sinks ? this.wants[0] : isDebugEnabled();
  }

  debug(message: string, fields: LogFields = {}): void {
    if (this.sinks) {
      if (this.wants[0]) this.send('debug', message, fields);
    } else debugLog(message, fields);
  }

  info(message: string, fields: LogFields = {}): void {
    if (this.sinks) {
      if (this.wants[1]) this.send('info', message, fields);
    } else infoLog(message, fields);
  }

  warn(message: string, fields: LogFields = {}): void {
    if (this.sinks) {
      if (this.wants[2]) this.send('warn', message, fields);
    } else warnLog(message, fields);
  }

  error(message: string, fields: LogFields = {}): void {
    if (this.sinks) {
      if (this.wants[3]) this.send('error', message, fields);
    } else errorLog(message, fields);
  }

  /** Flush every logger that can, each bounded by a deadline. Never rejects. */
  async flush(): Promise<void> {
    if (!this.sinks) return;
    await Promise.allSettled(this.sinks.map((sink) => flushSink(sink)));
  }

  private send(level: LogLevel, message: string, fields: LogFields): void {
    const rank = RANK[level];
    for (const sink of this.sinks as readonly Sink[]) {
      if (rank < sink.minRank) continue;
      const line = sink.context === undefined ? fields : { ...sink.context, ...fields };
      call(sink, level, message, line);
    }
  }
}

/**
 * Call one logger. A logger that throws or rejects is ignored: a log line must
 * never turn a cache operation, or its error handling, into a failure.
 */
function call(sink: Sink, level: LogLevel, message: string, fields: LogFields): void {
  try {
    const logger = sink.logger;
    const method = logger[level];
    if (typeof method !== 'function') return;
    const result = method.call(logger, fields, message);
    if (
      result !== null &&
      typeof result === 'object' &&
      typeof (result as Promise<void>).then === 'function'
    ) {
      (result as Promise<void>).then(undefined, (error: unknown) => failed(sink, error));
    }
  } catch (error) {
    failed(sink, error);
  }
}

function failed(sink: Sink, error: unknown): void {
  if (sink.failed) return;
  sink.failed = true;
  try {
    warnLog(`cache logger "${sink.name}" failed; its failing lines are dropped`, {
      error: error instanceof Error ? error.message : String(error),
    });
  } catch {
    // Nothing left to report to.
  }
}

async function flushSink(sink: Sink): Promise<void> {
  const flush = sink.logger.flush;
  if (typeof flush !== 'function') return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve().then(() => flush.call(sink.logger)),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, FLUSH_DEADLINE_MS);
        timer.unref?.();
      }),
    ]);
  } catch (error) {
    failed(sink, error);
  } finally {
    clearTimeout(timer);
  }
}
