import { z } from "zod";

// Raw invite tokens are 32 random bytes in base64url (43 chars). The schema only
// trims (tokens come from a URL fragment and may carry pasted whitespace) and
// bounds the length: a malformed token must reach the service and come back as
// "unknown", the same answer as a well-formed token that never existed, so the
// response never reveals anything about the token format or the invite table.
export const inviteTokenSchema = z.string().trim().min(1).max(256);

export const inviteInvalidReasonSchema = z.enum(["used", "expired", "revoked", "unknown"]);

// Sent in the body, never the query string: request URLs are logged. Any string
// is accepted (no length bounds, unlike inviteTokenSchema): invite-status must
// answer every string token with the same 200 "unknown", or the 400 boundary
// itself would reveal the schema's limits. The route's body limit (16 KiB, far
// above any token) caps size.
export const inviteStatusRequestSchema = z.object({
  token: z.string().trim(),
});

export const inviteStatusResponseSchema = z.discriminatedUnion("valid", [
  z.object({ valid: z.literal(true) }),
  z.object({ valid: z.literal(false), reason: inviteInvalidReasonSchema }),
]);

export const createInviteResponseSchema = z.object({
  id: z.string(),
  // `${FRONTEND_ORIGIN}/signup#invite=<token>`: the token is in the fragment so
  // no server ever receives it.
  url: z.url({ protocol: /^https?$/ }),
  expiresAt: z.iso.datetime(),
});

// What the admin sees. A reserved-but-unfinished invite is still "pending".
export const inviteListStatusSchema = z.enum(["pending", "used", "expired", "revoked"]);

export const inviteSummarySchema = z.object({
  id: z.string(),
  status: inviteListStatusSchema,
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  usedAt: z.iso.datetime().nullable(),
  usedByName: z.string().nullable(),
});

export const listInvitesResponseSchema = z.object({
  invites: z.array(inviteSummarySchema),
});

export type InviteInvalidReason = z.infer<typeof inviteInvalidReasonSchema>;
export type InviteStatusRequest = z.infer<typeof inviteStatusRequestSchema>;
export type InviteStatusResponse = z.infer<typeof inviteStatusResponseSchema>;
export type CreateInviteResponse = z.infer<typeof createInviteResponseSchema>;
export type InviteListStatus = z.infer<typeof inviteListStatusSchema>;
export type InviteSummary = z.infer<typeof inviteSummarySchema>;
export type ListInvitesResponse = z.infer<typeof listInvitesResponseSchema>;
