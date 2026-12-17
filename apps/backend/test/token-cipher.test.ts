import { randomBytes } from "node:crypto";

import { ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";

import {
  createTokenCipher,
  isTokenCipherError,
  parseTokenEncKey,
  tokenAad,
  TokenCipherError,
} from "../src/lib/token-cipher";

// Keys are made here, never written down: nothing in this file is a real key.
const key = () => randomBytes(32);
const PLAIN = "fake-refresh-token-for-the-cipher-test";
const USER = new ObjectId();
const AAD = tokenAad(USER, "refreshToken");

/** What opening threw, or "opened" with no throw. */
function openError(open: () => string): unknown {
  try {
    open();
    return "opened";
  } catch (error) {
    return error;
  }
}

describe("token cipher", () => {
  it("seals to v1.<iv>.<tag>.<ciphertext> in base64url, and opens it again", () => {
    const cipher = createTokenCipher(key());
    const sealed = cipher.seal(PLAIN, AAD);
    const [version, iv, tag, ciphertext, ...rest] = sealed.split(".");
    expect(version).toBe("v1");
    expect(rest).toEqual([]);
    for (const part of [iv, tag, ciphertext]) expect(part).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(Buffer.from(iv, "base64url")).toHaveLength(12);
    expect(Buffer.from(tag, "base64url")).toHaveLength(16);
    expect(sealed).not.toContain(PLAIN);
    expect(cipher.open(sealed, AAD)).toBe(PLAIN);
  });

  it("round-trips an empty string and text outside ASCII", () => {
    const cipher = createTokenCipher(key());
    for (const plain of ["", "tökén ✓ 🍞"]) expect(cipher.open(cipher.seal(plain, AAD), AAD)).toBe(plain);
  });

  it("uses a fresh IV for every seal", () => {
    const cipher = createTokenCipher(key());
    const seals = Array.from({ length: 20 }, () => cipher.seal(PLAIN, AAD));
    expect(new Set(seals.map((sealed) => sealed.split(".")[1])).size).toBe(20);
    expect(new Set(seals).size).toBe(20);
  });

  it("refuses a tampered IV, tag or ciphertext, a dropped part, and another version", () => {
    const cipher = createTokenCipher(key());
    const sealed = cipher.seal(PLAIN, AAD);
    const parts = sealed.split(".");
    const flip = (part: string) => {
      const bytes = Buffer.from(part, "base64url");
      bytes[0] ^= 1;
      return bytes.toString("base64url");
    };
    const tampered = [
      [parts[0], flip(parts[1]), parts[2], parts[3]].join("."),
      [parts[0], parts[1], flip(parts[2]), parts[3]].join("."),
      [parts[0], parts[1], parts[2], flip(parts[3])].join("."),
      parts.slice(0, 3).join("."),
      ["v2", ...parts.slice(1)].join("."),
      `${sealed}.extra`,
      "",
      "not sealed at all",
    ];
    for (const value of tampered) {
      expect(openError(() => cipher.open(value, AAD))).toBeInstanceOf(TokenCipherError);
    }
    // A stored field that isn't a string at all (a damaged record).
    expect(openError(() => cipher.open(undefined as unknown as string, AAD))).toBeInstanceOf(TokenCipherError);
  });

  it("refuses the wrong key", () => {
    const sealed = createTokenCipher(key()).seal(PLAIN, AAD);
    expect(openError(() => createTokenCipher(key()).open(sealed, AAD))).toBeInstanceOf(TokenCipherError);
  });

  it("refuses another user's or another field's additional data, so a value can't be moved", () => {
    const cipher = createTokenCipher(key());
    const sealed = cipher.seal(PLAIN, AAD);
    for (const aad of [tokenAad(new ObjectId(), "refreshToken"), tokenAad(USER, "accessToken"), ""]) {
      expect(openError(() => cipher.open(sealed, aad))).toBeInstanceOf(TokenCipherError);
    }
    expect(AAD).toBe(`${USER.toHexString()}:refreshToken`);
  });

  it("throws an error that carries nothing of the input, the key or the plaintext", () => {
    const secret = key();
    const sealed = createTokenCipher(secret).seal(PLAIN, AAD);
    const error = openError(() => createTokenCipher(key()).open(sealed, AAD));
    expect(isTokenCipherError(error)).toBe(true);
    const shown = JSON.stringify({ error, message: (error as Error).message, stack: (error as Error).stack });
    for (const value of [sealed, ...sealed.split("."), PLAIN, AAD, secret.toString("base64")]) {
      expect(shown).not.toContain(value);
    }
    expect((error as Error).cause).toBeUndefined();
  });

  it("refuses a key that isn't 32 bytes, and keeps its own copy of the one it's given", () => {
    expect(() => createTokenCipher(randomBytes(16))).toThrow(/32 bytes/);
    const secret = key();
    const cipher = createTokenCipher(secret);
    const sealed = cipher.seal(PLAIN, AAD);
    secret.fill(0);
    expect(cipher.open(sealed, AAD)).toBe(PLAIN);
  });
});

describe("TOKEN_ENC_KEY", () => {
  it("is base64 of exactly 32 bytes, padded or not", () => {
    const secret = key();
    const padded = secret.toString("base64");
    expect(padded).toHaveLength(44);
    expect(parseTokenEncKey(padded)?.equals(secret)).toBe(true);
    expect(parseTokenEncKey(padded.replace(/=+$/, ""))?.equals(secret)).toBe(true);
    expect(parseTokenEncKey(` ${padded}\n`)?.equals(secret)).toBe(true);
  });

  it("refuses anything else", () => {
    const refused = [
      "",
      randomBytes(16).toString("base64"),
      randomBytes(33).toString("base64"),
      randomBytes(32).toString("hex"),
      randomBytes(32)
        .toString("base64url")
        .replace(/[A-Za-z0-9]/, "-"),
      "a passphrase that is long enough to be forty-four",
      `${randomBytes(32).toString("base64")}=`,
      `${randomBytes(32).toString("base64").slice(0, 20)}!${randomBytes(32).toString("base64").slice(21)}`,
    ];
    for (const value of refused) expect(parseTokenEncKey(value), value).toBeNull();
  });
});
