import { describe, expect, it } from "vitest";
import {
  authSessionResponseSchema,
  createInviteResponseSchema,
  emailSchema,
  inviteStatusResponseSchema,
  inviteSummarySchema,
  loginRequestSchema,
  meResponseSchema,
  passwordSchema,
  PASSWORD_MAX_INPUT_UNITS,
  signupRequestSchema,
  userSchema,
} from "../src";

const validSignup = {
  inviteToken: "dGhpcy1pcy1hLTMyLWJ5dGUtdG9rZW4tZm9yLXRlc3Rz",
  email: "friend@example.com",
  displayName: "Friend",
  password: "correct horse battery",
};

describe("emailSchema", () => {
  it("trims and lowercases", () => {
    expect(emailSchema.parse("  Friend@Example.COM \n")).toBe("friend@example.com");
  });

  it("validates the normalized value, so padding alone doesn't fail", () => {
    expect(emailSchema.safeParse(" a@b.co ").success).toBe(true);
  });

  it.each(["", "   ", "not-an-email", "a@", "@b.com", "a b@c.com"])("rejects %j", (value) => {
    expect(emailSchema.safeParse(value).success).toBe(false);
  });

  it("rejects addresses longer than 254 characters", () => {
    const local = "a".repeat(64);
    const domain = `${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(63)}.com`;
    const email = `${local}@${domain}`;
    expect(email.length).toBeGreaterThan(254);
    expect(emailSchema.safeParse(email).success).toBe(false);
  });
});

describe("passwordSchema", () => {
  it("rejects 11 characters", () => {
    const result = passwordSchema.safeParse("a".repeat(11));
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe("Password must be at least 12 characters");
  });

  it("accepts exactly 12 and exactly 128 characters", () => {
    expect(passwordSchema.safeParse("a".repeat(12)).success).toBe(true);
    expect(passwordSchema.safeParse("a".repeat(128)).success).toBe(true);
  });

  it("rejects 129 characters", () => {
    expect(passwordSchema.safeParse("a".repeat(129)).success).toBe(false);
  });

  it("counts code points, not UTF-16 units", () => {
    expect(passwordSchema.safeParse("😀".repeat(128)).success).toBe(true);
    expect(passwordSchema.safeParse("😀".repeat(129)).success).toBe(false);
  });

  it("normalizes to NFC", () => {
    expect(passwordSchema.parse("e\u0301".repeat(12))).toBe("\u00e9".repeat(12));
  });

  it("rejects lone surrogates, which UTF-8 would collapse to U+FFFD", () => {
    expect(passwordSchema.safeParse("\uD800".repeat(12)).success).toBe(false);
    expect(passwordSchema.safeParse(`${"a".repeat(12)}\uDBFF`).success).toBe(false);
  });

  it("accepts decomposed input that normalizes to 128 characters", () => {
    expect(passwordSchema.parse("e\u0301".repeat(128))).toBe("\u00e9".repeat(128));
  });

  it("rejects oversized input with a single cheap issue", () => {
    const result = passwordSchema.safeParse("a".repeat(20 * 1024 * 1024));
    expect(result.success).toBe(false);
    expect(result.error?.issues).toHaveLength(1);
    expect(result.error?.issues[0]?.code).toBe("too_big");
    expect(passwordSchema.safeParse("a".repeat(PASSWORD_MAX_INPUT_UNITS + 1)).success).toBe(false);
  });

  it("has no composition rules and does not trim", () => {
    expect(passwordSchema.parse("aaaaaaaaaaaa")).toBe("aaaaaaaaaaaa");
    expect(passwordSchema.parse("  spaces kept  ")).toBe("  spaces kept  ");
  });
});

describe("signupRequestSchema", () => {
  it("accepts a valid request and normalizes the email", () => {
    const parsed = signupRequestSchema.parse({ ...validSignup, email: " Friend@Example.com " });
    expect(parsed.email).toBe("friend@example.com");
  });

  it("trims the display name and rejects a blank one", () => {
    expect(signupRequestSchema.parse({ ...validSignup, displayName: "  Sam  " }).displayName).toBe("Sam");
    expect(signupRequestSchema.safeParse({ ...validSignup, displayName: "   " }).success).toBe(false);
  });

  it("rejects an 11-character password", () => {
    expect(signupRequestSchema.safeParse({ ...validSignup, password: "a".repeat(11) }).success).toBe(false);
  });

  it("requires a non-empty invite token but does not check its format", () => {
    expect(signupRequestSchema.safeParse({ ...validSignup, inviteToken: "" }).success).toBe(false);
    expect(signupRequestSchema.safeParse({ ...validSignup, inviteToken: "garbage!" }).success).toBe(true);
  });

  it("trims the invite token", () => {
    expect(signupRequestSchema.parse({ ...validSignup, inviteToken: " abc\n" }).inviteToken).toBe("abc");
  });

  it.each(["inviteToken", "email", "displayName", "password"])("requires %s", (field) => {
    const rest: Record<string, string> = { ...validSignup };
    delete rest[field];
    expect(signupRequestSchema.safeParse(rest).success).toBe(false);
  });
});

describe("loginRequestSchema", () => {
  it("normalizes the email the same way signup does", () => {
    const parsed = loginRequestSchema.parse({ email: " Friend@Example.com", password: "x" });
    expect(parsed.email).toBe(signupRequestSchema.parse(validSignup).email);
  });

  it("does not enforce the signup minimum, so short passwords fail verification instead", () => {
    expect(loginRequestSchema.safeParse({ email: "a@b.co", password: "short" }).success).toBe(true);
  });

  it("lets a malformed email through so it gets the generic credential failure", () => {
    expect(loginRequestSchema.safeParse({ email: "bob", password: "x" }).success).toBe(true);
    expect(loginRequestSchema.safeParse({ email: "  ", password: "x" }).success).toBe(false);
  });

  it("rejects an empty or over-long password", () => {
    expect(loginRequestSchema.safeParse({ email: "a@b.co", password: "" }).success).toBe(false);
    expect(loginRequestSchema.safeParse({ email: "a@b.co", password: "a".repeat(129) }).success).toBe(false);
  });
});

describe("inviteStatusResponseSchema", () => {
  it("accepts valid with no reason", () => {
    expect(inviteStatusResponseSchema.parse({ valid: true })).toEqual({ valid: true });
  });

  it.each(["used", "expired", "revoked", "unknown"])("accepts invalid with reason %s", (reason) => {
    expect(inviteStatusResponseSchema.safeParse({ valid: false, reason }).success).toBe(true);
  });

  it("requires a known reason when invalid", () => {
    expect(inviteStatusResponseSchema.safeParse({ valid: false }).success).toBe(false);
    expect(inviteStatusResponseSchema.safeParse({ valid: false, reason: "stolen" }).success).toBe(false);
  });
});

describe("invite admin shapes", () => {
  it("accepts a fragment invite URL", () => {
    const result = createInviteResponseSchema.safeParse({
      id: "6730f0c2a1b2c3d4e5f60718",
      url: "http://localhost:5173/signup#invite=abc",
      expiresAt: "2026-11-17T00:00:00.000Z",
    });
    expect(result.success).toBe(true);
  });

  it("rejects non-http(s) invite URLs", () => {
    const base = { id: "x", expiresAt: "2026-11-17T00:00:00.000Z" };
    expect(createInviteResponseSchema.safeParse({ ...base, url: "javascript:alert(1)#invite=x" }).success).toBe(false);
    expect(createInviteResponseSchema.safeParse({ ...base, url: "ftp://example.com/signup" }).success).toBe(false);
  });

  it("accepts an unused invite row with nulls", () => {
    const result = inviteSummarySchema.safeParse({
      id: "6730f0c2a1b2c3d4e5f60718",
      status: "pending",
      createdAt: "2026-11-10T00:00:00.000Z",
      expiresAt: "2026-11-17T00:00:00.000Z",
      usedAt: null,
      usedByName: null,
    });
    expect(result.success).toBe(true);
  });
});

describe("userSchema", () => {
  const user = { id: "u1", displayName: "A", role: "member" };

  it("does not rewrite the email the server sent", () => {
    expect(userSchema.parse({ ...user, email: "Bob@X.co" }).email).toBe("Bob@X.co");
  });

  it("accepts any stored email that login accepts", () => {
    expect(userSchema.safeParse({ ...user, email: "bob" }).success).toBe(true);
    expect(
      meResponseSchema.safeParse({
        authenticated: true,
        user: { ...user, email: "bob" },
        expiresAt: "2026-11-24T00:00:00.000Z",
      }).success,
    ).toBe(true);
  });
});

describe("authSessionResponseSchema", () => {
  it("accepts consistent states", () => {
    expect(authSessionResponseSchema.safeParse({ authenticated: false, expiresAt: null }).success).toBe(true);
    expect(
      authSessionResponseSchema.safeParse({ authenticated: true, expiresAt: "2026-11-24T00:00:00.000Z" }).success,
    ).toBe(true);
  });

  it("rejects contradictory states", () => {
    expect(
      authSessionResponseSchema.safeParse({ authenticated: false, expiresAt: "2026-11-24T00:00:00.000Z" }).success,
    ).toBe(false);
    expect(authSessionResponseSchema.safeParse({ authenticated: true, expiresAt: null }).success).toBe(false);
  });
});

describe("meResponseSchema", () => {
  it("accepts a signed-in user", () => {
    const result = meResponseSchema.safeParse({
      authenticated: true,
      user: { id: "u1", email: "a@b.co", displayName: "A", role: "admin" },
      expiresAt: "2026-11-24T00:00:00.000Z",
    });
    expect(result.success).toBe(true);
  });

  it("accepts a signed-out response and rejects unknown roles", () => {
    expect(meResponseSchema.safeParse({ authenticated: false, user: null, expiresAt: null }).success).toBe(true);
    expect(
      meResponseSchema.safeParse({
        authenticated: true,
        user: { id: "u1", email: "a@b.co", displayName: "A", role: "owner" },
        expiresAt: "2026-11-24T00:00:00.000Z",
      }).success,
    ).toBe(false);
  });

  it("rejects contradictory states", () => {
    const user = { id: "u1", email: "a@b.co", displayName: "A", role: "admin" };
    expect(meResponseSchema.safeParse({ authenticated: false, user, expiresAt: null }).success).toBe(false);
    expect(meResponseSchema.safeParse({ authenticated: true, user, expiresAt: null }).success).toBe(false);
    expect(meResponseSchema.safeParse({ authenticated: true, user: null, expiresAt: null }).success).toBe(false);
  });

  it("accepts a legacy passcode session (no user)", () => {
    expect(
      meResponseSchema.safeParse({ authenticated: true, user: null, expiresAt: "2026-11-24T00:00:00.000Z" }).success,
    ).toBe(true);
  });
});
