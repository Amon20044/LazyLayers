/** Units accepted by {@link ms}. */
export type DurationUnit = 'ms' | 's' | 'm' | 'h' | 'd';

/** A readable duration such as `'500ms'`, `'30s'`, `'2.5h'` or `'7d'`. */
export type DurationString = `${number}${DurationUnit}`;

/** Milliseconds, or a readable duration string. */
export type Duration = number | DurationString;

const MS_PER_UNIT: Readonly<Record<DurationUnit, number>> = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

const DURATION = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)$/;

/**
 * Convert a duration to milliseconds.
 *
 * Every option ending in `Ms` takes milliseconds; `ms()` lets configuration
 * say what it means: `ttlMs: ms('2.5h')`. Numbers are returned unchanged.
 * Parsing happens once, where the option is written, never on a request path.
 *
 * @throws RangeError for a negative, non-finite or unparseable duration.
 */
export function ms(duration: Duration): number {
  if (typeof duration === 'number') {
    if (!Number.isFinite(duration) || duration < 0) {
      throw new RangeError(`A duration must be a finite, non-negative number of ms: ${duration}`);
    }
    return duration;
  }
  const match = DURATION.exec(duration);
  if (!match) {
    throw new RangeError(
      `Unrecognised duration "${duration}". Use forms like 500ms, 30s, 5m, 2.5h, 7d.`,
    );
  }
  return Math.round(Number(match[1]) * MS_PER_UNIT[match[2] as DurationUnit]);
}
