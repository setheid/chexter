import { z } from "zod";

export const authClaimRequestSchema = z.object({
  pass: z.string().min(1),
});

export const authSessionResponseSchema = z.object({
  authenticated: z.boolean(),
  expiresAt: z.string().datetime().nullable(),
});

export const authErrorResponseSchema = z.object({
  message: z.string(),
});

export type AuthClaimRequest = z.infer<typeof authClaimRequestSchema>;
export type AuthSessionResponse = z.infer<typeof authSessionResponseSchema>;
export type AuthErrorResponse = z.infer<typeof authErrorResponseSchema>;