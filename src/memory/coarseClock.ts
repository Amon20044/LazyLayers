/**
 * A monotonic millisecond clock that is cheap to read on hot paths.
 *
 * `performance.now()` and `Date.now()` each cost around 40–50 ns in Node.js,
 * which is a large share of an in-memory cache hit. TTLs are milliseconds, so
 * this clock reads `performance.now()` once and serves that value until a 1 ms
 * timer clears it.
 *
 * A timer cannot run while JavaScript is busy, so a long synchronous loop
 * would otherwise keep reading one old value. The clock therefore also takes a
 * fresh reading after {@link MAX_READS_PER_SAMPLE} reads, which bounds how far
 * behind it can fall to the time those reads take (well under a millisecond).
 *
 * The value is on the `performance.now()` scale: monotonic, and unaffected by
 * changes to the system clock. Compare it only with other readings of this
 * clock.
 */

/** How long one reading is reused, in milliseconds. */
export const COARSE_CLOCK_RESOLUTION_MS = 1;

/** Reads served from one reading before the real clock is read again. */
const MAX_READS_PER_SAMPLE = 1024;

let reading = 0;
let readsSinceSample = 0;
let readingValid = false;

function expireReading(): void {
  readingValid = false;
}

/** Current time in milliseconds on the `performance.now()` scale, accurate to about 1 ms. */
export function coarseNow(): number {
  if (readingValid) {
    readsSinceSample += 1;
    if (readsSinceSample < MAX_READS_PER_SAMPLE) return reading;
    reading = performance.now();
    readsSinceSample = 0;
    return reading;
  }

  reading = performance.now();
  readsSinceSample = 0;
  readingValid = true;
  const timer = setTimeout(expireReading, COARSE_CLOCK_RESOLUTION_MS);
  (timer as { unref?: () => void }).unref?.();
  return reading;
}
