import argon2 from "argon2";
import { afterEach, describe, expect, it, vi } from "vitest";

import { hashPassword, verifyPassword, warmPasswordHasher } from "../src/lib/passwords";

describe("passwords", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("hashes with argon2id and verifies the same password", async () => {
    const hash = await hashPassword("correct horse battery staple");

    expect(hash.startsWith("$argon2id$")).toBe(true);
    expect(hash).not.toContain("correct horse");
    await expect(verifyPassword(hash, "correct horse battery staple")).resolves.toBe(true);
  });

  it("salts each hash", async () => {
    const [a, b] = await Promise.all([hashPassword("same"), hashPassword("same")]);

    expect(a).not.toBe(b);
  });

  it("rejects a wrong password", async () => {
    const hash = await hashPassword("right password");

    await expect(verifyPassword(hash, "wrong password")).resolves.toBe(false);
  });

  it("returns false for a malformed stored hash instead of throwing", async () => {
    await expect(verifyPassword("not-a-hash", "anything")).resolves.toBe(false);
  });

  it("still runs a real argon2 verify when the user is unknown, and returns false", async () => {
    await warmPasswordHasher();
    const verify = vi.spyOn(argon2, "verify");

    await expect(verifyPassword(null, "whatever")).resolves.toBe(false);

    expect(verify).toHaveBeenCalledTimes(1);
    const [dummy, attempted] = verify.mock.calls[0]!;
    expect(dummy.startsWith("$argon2id$")).toBe(true);
    expect(attempted).toBe("whatever");
  });

  it("returns false for an unknown user even if the dummy hash can't be computed, then recovers", async () => {
    vi.resetModules();
    const fresh = await import("../src/lib/passwords");
    vi.spyOn(argon2, "hash").mockRejectedValueOnce(new Error("allocation failed"));

    await expect(fresh.verifyPassword(null, "whatever")).resolves.toBe(false);

    // The failure wasn't cached: the next call computes the dummy hash and verifies against it.
    const verify = vi.spyOn(argon2, "verify");
    await expect(fresh.verifyPassword(null, "whatever")).resolves.toBe(false);
    expect(verify).toHaveBeenCalledTimes(1);
    await expect(fresh.warmPasswordHasher()).resolves.toBeUndefined();
  });
});
