import { debugLog, errorLog, infoLog, isDebugEnabled, warnLog } from './debugLog.js';

/** Structured fields attached to a log line. */
export type LogFields = Record<string, unknown>;

/**
 * One log method. Fields come first and the message second, the order pino,
 * bunyan and similar structured loggers use, so such a logger can be passed in
 * directly.
 */
export type LogMethod = (fields: LogFields, message: string) => void;

/**
 * A logger supplied to one cache. Every method is optional; a missing method
 * means that level is not logged. Debug lines are only produced when `debug`
 * exists, so a logger without it costs nothing on hot paths.
 *
 * @example
 *   import pino from 'pino'
 *   createCache({ logger: pino() })
 */
export interface CacheLogger {
  debug?: LogMethod;
  info?: LogMethod;
  warn?: LogMethod;
  error?: LogMethod;
}

/**
 * Routes one cache's log lines: to its injected {@link CacheLogger} when one was
 * given, otherwise to the package-wide console logger and its `logging` switch.
 */
export class CacheLog {
  constructor(private readonly logger?: CacheLogger) {}

  /** True when a debug line would be written. Check it before building fields on hot paths. */
  get debugEnabled(): boolean {
    return this.logger ? typeof this.logger.debug === 'function' : isDebugEnabled();
  }

  debug(message: string, fields: LogFields = {}): void {
    if (this.logger) this.logger.debug?.(fields, message);
    else debugLog(message, fields);
  }

  info(message: string, fields: LogFields = {}): void {
    if (this.logger) this.logger.info?.(fields, message);
    else infoLog(message, fields);
  }

  warn(message: string, fields: LogFields = {}): void {
    if (this.logger) this.logger.warn?.(fields, message);
    else warnLog(message, fields);
  }

  error(message: string, fields: LogFields = {}): void {
    if (this.logger) this.logger.error?.(fields, message);
    else errorLog(message, fields);
  }
}
