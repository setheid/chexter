import { createHash, randomBytes } from "node:crypto";

const INVITE_TOKEN_BYTES = 32;
// 32 bytes in unpadded base64url is exactly 43 characters.
const INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** A fresh invite token: 32 random bytes, base64url. Return it to the admin once; store only `hashToken(token)`. */
export function generateInviteToken(): string {
  return randomBytes(INVITE_TOKEN_BYTES).toString("base64url");
}

/**
 * Whether `token` has the shape `generateInviteToken` produces. Services should treat a token that fails
 * this as "unknown" (the same answer as a well-formed token that never existed). Behind a public
 * endpoint, still do the hash and DB lookup, so a malformed token isn't measurably faster to reject.
 */
export function isWellFormedInviteToken(token: string): boolean {
  return INVITE_TOKEN_PATTERN.test(token);
}

/** SHA-256 hex digest of a raw token, which is what the database stores and looks up by. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}
