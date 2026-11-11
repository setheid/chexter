import { z } from "zod";

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;
export const DISPLAY_NAME_MAX_LENGTH = 60;
// RFC 5321 caps a forward path at 256 octets including the angle brackets.
export const EMAIL_MAX_LENGTH = 254;

// Emails are the login identifier and are unique per account, so every input
// path normalizes them the same way: " Me@Example.COM " and "me@example.com"
// must name the same user. Login and signup share this one normalization.
//
// Login identifiers are format-agnostic, so a malformed email reaches the
// credential check and gets the same generic failure as a wrong one, and
// legacy accounts with unusual stored emails can still sign in.
export const loginEmailSchema = z.string().trim().toLowerCase().min(1).max(EMAIL_MAX_LENGTH);

// Signup additionally requires a well-formed address.
export const emailSchema = loginEmailSchema.pipe(z.email());

// Length is the only rule (NIST SP 800-63B): no composition requirements. The
// upper bound keeps argon2 work per request bounded.
// Lengths count Unicode code points (so one emoji is one character, not two
// UTF-16 units), and input is NFC-normalized so the same visible password typed
// on different platforms hashes the same. NFC was adopted before any password
// hash was stored; changing normalization later needs a rehash-on-login path.
//
// Before any per-character work, a cheap UTF-16 length cap rejects oversized
// input so a huge body can't buy a huge normalize/scan/hash. It is generous
// (4 units per allowed code point) so decomposed (NFD) input that normalizes
// to <= PASSWORD_MAX_LENGTH code points still fits.
export const PASSWORD_MAX_INPUT_UNITS = PASSWORD_MAX_LENGTH * 4;
const codePointLength = (value: string) => [...value].length;
// With the u flag, \p{Cs} matches only unpaired surrogates. UTF-8 encoding
// replaces each with U+FFFD, so distinct passwords would hash identically.
const hasLoneSurrogate = (value: string) => /\p{Cs}/u.test(value);

// Shared by signup and login so both hash identical bytes.
const boundedPassword = z
  .string()
  .max(PASSWORD_MAX_INPUT_UNITS, { message: `Password must be at most ${PASSWORD_MAX_LENGTH} characters`, abort: true })
  .refine((v) => !hasLoneSurrogate(v), { message: "Password contains invalid characters", abort: true })
  .normalize("NFC")
  .refine((v) => codePointLength(v) <= PASSWORD_MAX_LENGTH, {
    message: `Password must be at most ${PASSWORD_MAX_LENGTH} characters`,
    abort: true,
  });

export const passwordSchema = boundedPassword.refine((v) => codePointLength(v) >= PASSWORD_MIN_LENGTH, {
  message: `Password must be at least ${PASSWORD_MIN_LENGTH} characters`,
});

// Login: no minimum (a short password just fails verification), but same
// normalization and upper bounds as signup.
export const loginPasswordSchema = boundedPassword.refine((v) => v.length >= 1, {
  message: "Password is required",
});

export const displayNameSchema = z.string().trim().min(1).max(DISPLAY_NAME_MAX_LENGTH);

export const userRoleSchema = z.enum(["admin", "member"]);

// "pending" is a signup that has not finalized its invite yet; login and
// session creation reject it.
export const userStatusSchema = z.enum(["pending", "active"]);

export const userSchema = z.object({
  id: z.string().min(1),
  // Response contract: validate only, never rewrite what the server sent, and
  // accept any stored email that login accepts (see loginEmailSchema).
  email: z.string().min(1).max(EMAIL_MAX_LENGTH),
  displayName: z.string(),
  role: userRoleSchema,
});

export type UserRole = z.infer<typeof userRoleSchema>;
export type UserStatus = z.infer<typeof userStatusSchema>;
export type User = z.infer<typeof userSchema>;
