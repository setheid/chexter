import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { generateInviteToken, hashToken, isWellFormedInviteToken } from "../src/lib/tokens";

describe("tokens", () => {
  it("generates 32 random bytes as base64url", () => {
    const token = generateInviteToken();

    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(token, "base64url")).toHaveLength(32);
  });

  it("generates a different token each time", () => {
    const tokens = new Set(Array.from({ length: 100 }, generateInviteToken));

    expect(tokens.size).toBe(100);
  });

  it("hashes to SHA-256 hex, deterministically", () => {
    const token = generateInviteToken();

    expect(hashToken(token)).toBe(createHash("sha256").update(token).digest("hex"));
    expect(hashToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(token)).toBe(hashToken(token));
    expect(hashToken(token)).not.toBe(hashToken(generateInviteToken()));
  });

  it("recognizes well-formed invite tokens and rejects anything else", () => {
    expect(isWellFormedInviteToken(generateInviteToken())).toBe(true);
    expect(isWellFormedInviteToken("")).toBe(false);
    expect(isWellFormedInviteToken("a".repeat(42))).toBe(false);
    expect(isWellFormedInviteToken("a".repeat(44))).toBe(false);
    expect(isWellFormedInviteToken(`${"a".repeat(42)}=`)).toBe(false);
    expect(isWellFormedInviteToken(`${"a".repeat(42)}+`)).toBe(false);
    expect(isWellFormedInviteToken("x".repeat(1_000_000))).toBe(false);
  });
});
