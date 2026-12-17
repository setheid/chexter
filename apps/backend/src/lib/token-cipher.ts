/**
 * Seals the Kroger tokens and sign-in verifiers the server stores (Phase 7
 * T2), with AES-256-GCM under TOKEN_ENC_KEY.
 *
 * - A fresh random 12-byte IV per seal, so sealing one value twice gives two
 *   different ciphertexts.
 * - `aad` (`tokenAad`: the user's id and the field's name) is authenticated
 *   with the ciphertext, so a value copied to another user's record, or to
 *   another field, fails to open.
 * - The output is `v1.<iv>.<tag>.<ciphertext>`, each part base64url. The
 *   version leaves room for a second key during a rotation (Phase 8).
 * - A tampered value, the wrong key or the wrong `aad` throws
 *   `TokenCipherError`, whose message and fields carry nothing of the input,
 *   the key or the plaintext, so it's safe to log.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

import type { ObjectId } from "mongodb";

/** TOKEN_ENC_KEY's length, decoded. */
export const TOKEN_ENC_KEY_BYTES = 32;

const VERSION = "v1";
const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** The fields sealed values are kept in, each its own `aad`. */
export type SealedField = "accessToken" | "refreshToken" | "verifier";

export interface TokenCipher {
  seal(plain: string, aad: string): string;
  /** The plaintext, or a TokenCipherError for anything that isn't a value this key sealed with this `aad`. */
  open(sealed: string, aad: string): string;
}

export class TokenCipherError extends Error {
  constructor() {
    // No cause: Node's own error may name the stage it failed at, and nothing more is needed.
    super("A sealed value could not be opened");
    this.name = "TokenCipherError";
  }
}

export function isTokenCipherError(error: unknown): error is TokenCipherError {
  return error instanceof TokenCipherError;
}

/** The additional data for one user's field: `${userIdHex}:${field}`. */
export function tokenAad(userId: ObjectId, field: SealedField): string {
  return `${userId.toHexString()}:${field}`;
}

/**
 * TOKEN_ENC_KEY as a key: standard base64 (padded or not) of exactly 32
 * bytes, written the one way that encoding writes them. Anything else, such
 * as a hex string, a passphrase or a 16-byte key, is null.
 */
export function parseTokenEncKey(value: string): Buffer | null {
  const trimmed = value.trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) return null;
  const key = Buffer.from(trimmed, "base64");
  if (key.length !== TOKEN_ENC_KEY_BYTES) return null;
  // Buffer.from skips what it can't place; re-encoding catches a value it read loosely, or padded wrong.
  const canonical = key.toString("base64");
  return trimmed === canonical || trimmed === canonical.replace(/=+$/, "") ? key : null;
}

/** Splits `v1.<iv>.<tag>.<ciphertext>` into its decoded parts, or null when it isn't that shape. */
function parts(sealed: unknown): { iv: Buffer; tag: Buffer; ciphertext: Buffer } | null {
  // A stored field that isn't a string (an older or damaged record) opens no better than a tampered one.
  if (typeof sealed !== "string") return null;
  const pieces = sealed.split(".");
  if (pieces.length !== 4 || pieces[0] !== VERSION) return null;
  const [, iv, tag, ciphertext] = pieces.map((piece) => Buffer.from(piece, "base64url"));
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) return null;
  return { iv, tag, ciphertext };
}

export function createTokenCipher(key: Buffer): TokenCipher {
  if (key.length !== TOKEN_ENC_KEY_BYTES) {
    throw new Error(`A token key must be ${TOKEN_ENC_KEY_BYTES} bytes`);
  }
  // A copy, so a caller reusing its buffer can't change the key underneath.
  const secret = Buffer.from(key);
  return {
    seal(plain, aad) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv(ALGORITHM, secret, iv, { authTagLength: TAG_BYTES });
      cipher.setAAD(Buffer.from(aad, "utf8"));
      const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
      const tag = cipher.getAuthTag();
      return [VERSION, iv, tag, ciphertext]
        .map((part) => (typeof part === "string" ? part : part.toString("base64url")))
        .join(".");
    },

    open(sealed, aad) {
      const found = parts(sealed);
      if (!found) throw new TokenCipherError();
      try {
        const decipher = createDecipheriv(ALGORITHM, secret, found.iv, { authTagLength: TAG_BYTES });
        decipher.setAAD(Buffer.from(aad, "utf8"));
        decipher.setAuthTag(found.tag);
        return Buffer.concat([decipher.update(found.ciphertext), decipher.final()]).toString("utf8");
      } catch {
        throw new TokenCipherError();
      }
    },
  };
}
