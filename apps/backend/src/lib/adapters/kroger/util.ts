/** Small helpers the Kroger clients share. */

/** Wait `ms`, or reject with the signal's reason as soon as it aborts (at once if it already has). */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason as Error);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason as Error);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Resolve with `promise`, or reject when `signal` aborts first. The promise
 * itself carries on, so others waiting on it aren't affected; when no one
 * else is, its later rejection is still handled rather than left to crash
 * the process.
 */
export function untilAborted<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(signal.reason as Error);
  }
  let onAbort = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason as Error);
  });
  signal.addEventListener("abort", onAbort, { once: true });
  return Promise.race([promise, aborted]).finally(() => signal.removeEventListener("abort", onAbort));
}

/** A caller's `limit` as a whole number in 1..max; `fallback` when it isn't a finite number. */
export function clampLimit(limit: number | undefined, fallback: number, max: number): number {
  const value = limit !== undefined && Number.isFinite(limit) ? Math.trunc(limit) : fallback;
  return Math.min(Math.max(1, value), max);
}
