import { inviteSummarySchema, type InviteListStatus, type InviteSummary } from "@todo-app/shared";

import type { InviteDocument } from "../../db/collections";

/**
 * What the admin list shows. Revoked and used are terminal and win over
 * expiry. A reserved-but-unfinished invite is still "pending".
 */
export function inviteListStatus(invite: InviteDocument, now: Date): InviteListStatus {
  if (invite.revokedAt) return "revoked";
  if (invite.usedAt) return "used";
  if (invite.expiresAt <= now) return "expired";
  return "pending";
}

/**
 * One invite as the admin list shows it, or null if the stored row can't be
 * shown within the contract (e.g. a missing or invalid date). The document
 * type is not checked at runtime, so each row is validated on its own: one odd
 * row is left out instead of failing the whole list or breaking the response
 * schema.
 */
export function mapInviteSummary(invite: InviteDocument, usedByName: string | null, now: Date): InviteSummary | null {
  try {
    const parsed = inviteSummarySchema.safeParse({
      id: invite._id!.toHexString(),
      status: inviteListStatus(invite, now),
      createdAt: invite.createdAt.toISOString(),
      expiresAt: invite.expiresAt.toISOString(),
      usedAt: invite.usedAt ? invite.usedAt.toISOString() : null,
      usedByName,
    });
    return parsed.success ? parsed.data : null;
  } catch {
    // toISOString on a non-Date or an invalid Date throws.
    return null;
  }
}
