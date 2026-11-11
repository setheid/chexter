export const FAILED_LOGIN_LIMIT = 5;
export const FAILED_LOGIN_WINDOW_MS = 15 * 60 * 1000;
// Bounds memory when someone sprays failed logins across many addresses.
// Throttled emails are never evicted to stay under it (see makeRoom), so it only
// matters if someone fills every slot with throttled emails, which takes
// MAX_TRACKED_EMAILS * FAILED_LOGIN_LIMIT failures inside one window.
const MAX_TRACKED_EMAILS = 100_000;

/**
 * Login attempts per email, in process memory (one instance per app; fine for
 * a single backend process). A sliding window: after FAILED_LOGIN_LIMIT failed
 * attempts in FAILED_LOGIN_WINDOW_MS, further attempts for that email are
 * refused until the oldest one ages out.
 *
 * An attempt is counted when it starts (begin), before the slow password
 * check, and forgotten only if it succeeds (clear). So concurrent attempts
 * can't all pass the check before any failure is recorded.
 *
 * This is a delay, not a lockout: it always expires on its own, so someone
 * guessing at an address can slow its owner down but never lock them out for
 * good. Unknown emails are counted the same as real ones, so being throttled
 * says nothing about whether an account exists.
 *
 * Callers pass a canonical key (see loginThrottleKey), not raw input.
 */
export class FailedLoginThrottle {
  // key -> attempt times (ms), oldest first. Map order is least recently
  // touched first, which is the order makeRoom considers evicting in.
  private readonly attempts = new Map<string, number[]>();
  // When every slot holds a throttled key, no slot can free up before this
  // time, so new keys are refused without rescanning.
  private fullUntil = 0;

  constructor(
    private readonly limit = FAILED_LOGIN_LIMIT,
    private readonly windowMs = FAILED_LOGIN_WINDOW_MS,
    private readonly maxTracked = MAX_TRACKED_EMAILS,
  ) {}

  /**
   * Start an attempt for `key`. Returns 0 if it may go ahead, and counts it as
   * a failure until clear() is called. Otherwise returns milliseconds until it
   * may try again, and counts nothing.
   */
  begin(key: string, now = Date.now()): number {
    const recent = this.recent(key, now);
    if (recent.length >= this.limit) {
      return recent[recent.length - this.limit]! + this.windowMs - now;
    }
    if (!this.attempts.has(key)) {
      const waitMs = this.makeRoom(now);
      if (waitMs > 0) return waitMs;
    }

    recent.push(now);
    // Only the last `limit` attempts can ever matter.
    if (recent.length > this.limit) recent.splice(0, recent.length - this.limit);
    this.attempts.delete(key);
    this.attempts.set(key, recent);
    return 0;
  }

  /** Forget a key's attempts (after a successful login). */
  clear(key: string): void {
    // A slot just freed up, so a cached "every slot is throttled" no longer holds.
    if (this.attempts.delete(key)) this.fullUntil = 0;
  }

  /**
   * Free a slot for a new key if the table is full, and return 0. Evicts the
   * least recently touched key that is not currently throttled: evicting a
   * throttled one would give an attacker fresh guesses at it. If every key is
   * throttled, frees nothing and returns milliseconds until one stops being
   * throttled; the new key is refused until then.
   */
  private makeRoom(now: number): number {
    if (this.attempts.size < this.maxTracked) return 0;
    if (now < this.fullUntil) return this.fullUntil - now;

    let earliestRelease = Infinity;
    // Throttled keys move to the back as they are passed over, so a later
    // search doesn't rescan them.
    for (let checked = 0; checked < this.attempts.size; checked++) {
      const [key, times] = this.attempts.entries().next().value!;
      this.attempts.delete(key);
      const recent = times.filter((time) => time > now - this.windowMs);
      if (recent.length < this.limit) return 0;
      this.attempts.set(key, recent);
      earliestRelease = Math.min(earliestRelease, recent[recent.length - this.limit]! + this.windowMs);
    }

    this.fullUntil = earliestRelease;
    return earliestRelease - now;
  }

  private recent(key: string, now: number): number[] {
    const times = this.attempts.get(key);
    if (!times) return [];
    const recent = times.filter((time) => time > now - this.windowMs);
    if (recent.length === 0) this.attempts.delete(key);
    return recent;
  }
}

/**
 * The throttle key for a login email. NFKC folds the compatibility variants
 * (full-width letters, ligatures and the like) that userEmailCollation treats
 * as equal, so spelling one address several ways doesn't buy extra guesses.
 * When the email matches an account, key on the account's stored email
 * instead, so every spelling the database accepts shares one key.
 */
export function loginThrottleKey(email: string): string {
  return email.normalize("NFKC").toLowerCase();
}
