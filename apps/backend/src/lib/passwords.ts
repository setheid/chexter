import { randomUUID } from "node:crypto";

import argon2 from "argon2";

// One options object for real and dummy hashes, so tuning the cost can't make unknown-email logins
// measurably faster or slower than wrong-password logins. argon2id is the library default; it's stated
// here so the algorithm doesn't silently change with a library upgrade.
const HASH_OPTIONS = { type: argon2.argon2id } as const;

// A real argon2id hash of a random throwaway password, computed once with the same parameters as real
// hashes. Login verifies against it when the email is unknown, so an unknown email costs the same time
// as a wrong password and response timing doesn't reveal which emails have accounts.
let dummyHash: Promise<string> | undefined;

function getDummyHash(): Promise<string> {
  dummyHash ??= argon2.hash(randomUUID(), HASH_OPTIONS).catch((error: unknown) => {
    // Don't cache a failure: the next call retries instead of failing forever.
    dummyHash = undefined;
    throw error;
  });
  return dummyHash;
}

export function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, HASH_OPTIONS);
}

/**
 * Verifies `password` against `hash`. Pass `null` for an unknown user: the check still runs against a
 * dummy hash (and always returns false) so the caller takes the same time either way. Never throws.
 */
export async function verifyPassword(hash: string | null, password: string): Promise<boolean> {
  try {
    if (hash === null) {
      await argon2.verify(await getDummyHash(), password);
      return false;
    }
    return await argon2.verify(hash, password);
  } catch {
    // Malformed stored hash, or the dummy hash couldn't be computed: a failed login, not a 500, and the
    // same answer for known and unknown emails.
    return false;
  }
}

/**
 * Computes the dummy hash ahead of time so the first unknown-email login isn't slower than later ones.
 * Call at server startup.
 */
export async function warmPasswordHasher(): Promise<void> {
  await getDummyHash();
}
