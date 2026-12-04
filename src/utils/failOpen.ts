/**
 * Helpers for calling code the cache does not own (loggers, telemetry,
 * event handlers, adapters) so that nothing it does can escape: a throw or a
 * rejection is handed to `onError`, and a hang is cut off by a deadline.
 */

/** Whether a value is a promise or another thenable. */
export function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

/**
 * Call `call` and contain its outcome. A synchronous throw and an async
 * rejection both go to `onError`; `onSuccess` runs when it completes. Never
 * throws and never leaves a rejection unhandled.
 */
export function callSafely(
  call: () => unknown,
  onError: (error: unknown) => void,
  onSuccess?: () => void,
): void {
  let result: unknown;
  try {
    result = call();
  } catch (error) {
    report(onError, error);
    return;
  }
  if (isThenable(result)) {
    result.then(
      () => onSuccess?.(),
      (error: unknown) => report(onError, error),
    );
  } else {
    onSuccess?.();
  }
}

/**
 * Run `call` and wait for it at most `deadlineMs`. Resolves `'done'`,
 * `'failed'` (the error went to `onError`) or `'timeout'`. Never rejects. The
 * timer keeps the process alive for at most `deadlineMs`, so a caller awaiting
 * a hung adapter (for example in `close()`) always gets its answer instead of
 * the process exiting with the await still pending.
 */
export async function settleWithin(
  call: () => unknown,
  deadlineMs: number,
  onError: (error: unknown) => void,
): Promise<'done' | 'failed' | 'timeout'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(resolve, deadlineMs, 'timeout');
  });
  const attempt = Promise.resolve()
    .then(call)
    .then(
      () => 'done' as const,
      (error: unknown) => {
        report(onError, error);
        return 'failed' as const;
      },
    );
  try {
    return await Promise.race([attempt, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** An error reporter that throws must not turn containment into a failure. */
function report(onError: (error: unknown) => void, error: unknown): void {
  try {
    onError(error);
  } catch {
    // Nothing left to report to.
  }
}
