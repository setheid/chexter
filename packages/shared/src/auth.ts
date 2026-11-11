import { z } from "zod";
import { inviteTokenSchema } from "./invites";
import {
  displayNameSchema,
  emailSchema,
  loginEmailSchema,
  loginPasswordSchema,
  passwordSchema,
  userSchema,
} from "./users";

// Legacy passcode flow. Removed in Phase 1 T9 once nothing calls /auth/claim.
export const authClaimRequestSchema = z.object({
  pass: z.string().min(1),
});

// Legacy session shape, still returned by the passcode routes until T5 switches
// GET /auth/session to meResponseSchema.
export const authSessionResponseSchema = z.discriminatedUnion("authenticated", [
  z.object({ authenticated: z.literal(false), expiresAt: z.null() }),
  z.object({ authenticated: z.literal(true), expiresAt: z.iso.datetime() }),
]);

export const authErrorResponseSchema = z.object({
  message: z.string(),
});

export const signupRequestSchema = z.object({
  inviteToken: inviteTokenSchema,
  email: emailSchema,
  displayName: displayNameSchema,
  password: passwordSchema,
});

// Login applies no format or minimum-length rules: anything that is not a valid
// credential pair gets the same generic 401. Only size bounds apply, so a huge
// body can't buy a huge hash.
export const loginRequestSchema = z.object({
  email: loginEmailSchema,
  password: loginPasswordSchema,
});

// `user` can be null while `authenticated` is true only for legacy passcode
// sessions, which carry no user; those stop being accepted in T8.
export const meResponseSchema = z.discriminatedUnion("authenticated", [
  z.object({ authenticated: z.literal(false), user: z.null(), expiresAt: z.null() }),
  z.object({ authenticated: z.literal(true), user: userSchema.nullable(), expiresAt: z.iso.datetime() }),
]);

export type AuthClaimRequest = z.infer<typeof authClaimRequestSchema>;
export type AuthSessionResponse = z.infer<typeof authSessionResponseSchema>;
export type AuthErrorResponse = z.infer<typeof authErrorResponseSchema>;
export type SignupRequest = z.infer<typeof signupRequestSchema>;
export type LoginRequest = z.infer<typeof loginRequestSchema>;
export type MeResponse = z.infer<typeof meResponseSchema>;
