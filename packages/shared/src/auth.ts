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

/**
 * What the server has turned on, for a signed-in user. `kroger` (Phase 5 T3)
 * is false while KROGER_MODE is off, and the screens hide the store section
 * and every on-sale mark. `llm` (Phase 6 T1) is false while LLM_MODE is off,
 * and the screens hide every model feature. `receiptPhotos` (Phase 6 T5) is
 * false while either LLM_MODE or LLM_RECEIPT_PHOTOS is off, and "Add several"
 * has no Photo tab. `krogerCart` (Phase 7 T2) is true while the Kroger cart
 * sign-in is on: always with the fake, and with the real client only once
 * TOKEN_ENC_KEY and KROGER_REDIRECT_URI are set; while it's false the cart can
 * be built and reviewed but not sent. A session cached before a field existed
 * reads it as off.
 */
export const sessionFeaturesSchema = z.object({
  kroger: z.boolean(),
  llm: z.boolean().default(false),
  receiptPhotos: z.boolean().default(false),
  krogerCart: z.boolean().default(false),
});

// Every session belongs to a user, so `user` is present exactly when
// `authenticated` is true. Also the shape POST /auth/logout returns.
export const meResponseSchema = z.discriminatedUnion("authenticated", [
  z.object({ authenticated: z.literal(false), user: z.null(), expiresAt: z.null() }),
  z.object({
    authenticated: z.literal(true),
    user: userSchema,
    expiresAt: z.iso.datetime(),
    features: sessionFeaturesSchema.default({ kroger: false, llm: false, receiptPhotos: false, krogerCart: false }),
  }),
]);

export type AuthErrorResponse = z.infer<typeof authErrorResponseSchema>;
export type SignupRequest = z.infer<typeof signupRequestSchema>;
export type LoginRequest = z.infer<typeof loginRequestSchema>;
export type MeResponse = z.infer<typeof meResponseSchema>;
export type SessionFeatures = z.infer<typeof sessionFeaturesSchema>;
