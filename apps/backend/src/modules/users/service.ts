import type { ObjectId } from "mongodb";

import { pendingUsersFilter, usersCollection } from "../../db/collections";

export type ActivateSignupResult = "activated" | "already-active" | "not-found";

/**
 * Finish a signup: flip the pending user to active and drop its recovery
 * fields. The one activation path, shared by signup (T5 step 4) and recovery
 * (reconcileSignups), so anything activation does happens on both.
 *
 * Only call once the user's invite is spent for them (`usedByUserId == userId`).
 * Conditioned on the user still being pending, so it is idempotent and never
 * touches an account that is already active. "already-active" means another
 * path (e.g. a recovery sweep that ran between finalize and this call) got
 * there first: the signup still succeeded.
 */
export async function activateSignup(userId: ObjectId): Promise<ActivateSignupResult> {
  const result = await usersCollection().updateOne(
    { _id: userId, ...pendingUsersFilter },
    { $set: { status: "active" }, $unset: { inviteId: "", pendingSince: "" } },
  );
  if (result.modifiedCount === 1) {
    // From T8 on, seed the new user's sample recipes here.
    return "activated";
  }
  const existing = await usersCollection().findOne({ _id: userId }, { projection: { status: 1 } });
  return existing?.status === "active" ? "already-active" : "not-found";
}

/**
 * Delete a signup that can no longer finalize. Conditioned on the user still
 * being pending, so a race can never delete an active account. A pending user
 * has no sessions or data, so deleting it has no other side effects.
 */
export async function deletePendingUser(userId: ObjectId): Promise<boolean> {
  const result = await usersCollection().deleteOne({ _id: userId, ...pendingUsersFilter });
  return result.deletedCount === 1;
}
