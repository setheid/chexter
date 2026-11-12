import { ObjectId, type WithId } from "mongodb";

import {
  pendingUsersFilter,
  sessionsCollection,
  userEmailCollation,
  usersCollection,
  type ActiveUserDocument,
  type UserDocument,
} from "../../db/collections";
import { isDuplicateKeyError } from "../../lib/mongo-errors";
import { hashPassword } from "../../lib/passwords";

export type ActivateSignupResult = "activated" | "already-active" | "not-found";

/**
 * Runs once for every account that becomes active, whichever way it got there:
 * activateSignup (signup and its recovery) and createAdminUser (T7 bootstrap).
 * Per-user setup goes here so no path skips it. From T10 on, seed the user's
 * sample recipes here.
 */
async function onUserActivated(_userId: ObjectId): Promise<void> {}

/**
 * Finish a signup: flip the pending user to active and drop its recovery
 * fields. The one signup activation path, shared by signup (T5 step 4) and
 * recovery (reconcileSignups), so anything activation does happens on both.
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
    await onUserActivated(userId);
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

/** The account (active or pending) with this email, matched case-insensitively, or null. */
export async function findUserByEmail(email: string): Promise<WithId<UserDocument> | null> {
  return usersCollection().findOne({ email }, { collation: userEmailCollation });
}

/** Whether any admin account exists. */
export async function adminExists(): Promise<boolean> {
  return (await usersCollection().findOne({ role: "admin" }, { projection: { _id: 1 } })) !== null;
}

export type CreateAdminInput = { email: string; displayName: string; password: string };

export type CreateAdminResult =
  | { ok: true; user: WithId<ActiveUserDocument> }
  | { ok: false; reason: "admin-exists" | "email-taken" | "conflict" };

/**
 * Bootstrap an admin outside the invite flow (T7, `pnpm create-admin`).
 * Refuses when any admin already exists unless `force` is set, so running the
 * bootstrap twice can't quietly mint a second admin. Never overwrites an
 * existing account, even with `force`: an email that is taken stays taken.
 *
 * Without `force` it inserts first and checks after, rather than checking then
 * inserting, so two concurrent runs can't both see "no admin" and both insert:
 * a run that finds any other admin after its insert deletes its own account.
 * If both runs back out, neither creates an admin and both return "conflict"
 * (run it again); never two.
 *
 * Inputs must already be normalized by the shared email/displayName/password
 * schemas.
 */
export async function createAdminUser(
  input: CreateAdminInput,
  options: { force?: boolean } = {},
): Promise<CreateAdminResult> {
  if (!options.force && (await adminExists())) {
    return { ok: false, reason: "admin-exists" };
  }

  const user: WithId<ActiveUserDocument> = {
    _id: new ObjectId(),
    email: input.email,
    displayName: input.displayName,
    passwordHash: await hashPassword(input.password),
    role: "admin",
    status: "active",
    createdAt: new Date(),
    invitedBy: null,
  };
  try {
    await usersCollection().insertOne(user);
  } catch (error) {
    // The only unique index besides _id (fresh here) is the case-insensitive email.
    if (isDuplicateKeyError(error)) return { ok: false, reason: "email-taken" };
    throw error;
  }

  if (!options.force) {
    const otherAdmin = await usersCollection().findOne(
      { role: "admin", _id: { $ne: user._id } },
      { projection: { _id: 1 } },
    );
    if (otherAdmin) {
      await usersCollection().deleteOne({ _id: user._id });
      return { ok: false, reason: (await adminExists()) ? "admin-exists" : "conflict" };
    }
  }

  await onUserActivated(user._id);
  return { ok: true, user };
}

/**
 * Sign a user out everywhere (password reset, user removal). Deletes only
 * sessions that carry this userId: legacy passcode sessions (no userId, until
 * T9) belong to no account and are untouched by any one user's reset.
 */
export async function revokeUserSessions(userId: ObjectId): Promise<number> {
  const result = await sessionsCollection().deleteMany({ userId });
  return result.deletedCount;
}

export type ResetPasswordResult =
  | { ok: true; user: WithId<ActiveUserDocument>; sessionsRevoked: number }
  | { ok: false; reason: "not-found" | "pending" };

/**
 * Admin password reset (T7, `pnpm reset-password`): there is no self-service
 * reset in v1. Replaces the hash, then signs the user out everywhere.
 *
 * Order matters, together with createSession's check: the hash changes first,
 * then sessions are deleted. A login that verified the old password before the
 * change either inserted its session before the delete (and loses it to the
 * delete) or after it, in which case createSession sees the new hash and drops
 * the session. Either way no session survives on the old password.
 *
 * A pending user is a signup still in flight or an orphan awaiting recovery;
 * resetting it would race that signup, so it is refused.
 */
export async function resetUserPassword(email: string, password: string): Promise<ResetPasswordResult> {
  const existing = await findUserByEmail(email);
  if (!existing) return { ok: false, reason: "not-found" };
  if (existing.status !== "active") return { ok: false, reason: "pending" };

  const passwordHash = await hashPassword(password);
  const user = (await usersCollection().findOneAndUpdate(
    { _id: existing._id, status: "active" },
    { $set: { passwordHash } },
    { returnDocument: "after" },
  )) as WithId<ActiveUserDocument> | null;
  if (!user) return { ok: false, reason: "not-found" }; // Deleted since the lookup.

  const sessionsRevoked = await revokeUserSessions(user._id);
  return { ok: true, user, sessionsRevoked };
}
