import type { InviteListStatus, InviteSummary } from "@todo-app/shared";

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

// Built from our own typed documents, so the InviteSummary return type checks
// the shape at compile time. No runtime parse: one odd row must not fail the
// whole list.
export function mapInviteSummary(invite: InviteDocument, usedByName: string | null, now: Date): InviteSummary {
  return {
    id: invite._id!.toHexString(),
    status: inviteListStatus(invite, now),
    createdAt: invite.createdAt.toISOString(),
    expiresAt: invite.expiresAt.toISOString(),
    usedAt: invite.usedAt ? invite.usedAt.toISOString() : null,
    usedByName,
  };
}
