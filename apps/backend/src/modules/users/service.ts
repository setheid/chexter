import { ObjectId, type WithId } from "mongodb";

import {
  pendingUsersFilter,
  sessionsCollection,
  userEmailCollation,
  usersCollection,
  type ActiveUserDocument,
  type UserDocument,
} from "../../db/collections";
import { deleteMealPlanningData, seedMealPlanningData } from "../../db/seed";
import { isDuplicateKeyError } from "../../lib/mongo-errors";
import { hashPassword } from "../../lib/passwords";

export type ActivateSignupResult = "activated" | "already-active" | "not-found";

/**
 * Per-user setup for every new account, whichever way it is created:
 * activateSignup (signup and its recovery) and createAdminUser (T7 bootstrap).
 * Each new user starts with the sample recipes and week so the meal planner is
 * never seen empty.
 *
 * Runs before the account can be used (while it is still pending, or before
 * the admin row exists), so a failure or crash never leaves a usable account
 * half set up: the account just doesn't become active, and the next attempt
 * runs this again. It is idempotent, so that retry fills in what is missing.
 */
async function prepareNewUser(userId: ObjectId): Promise<void> {
  await seedMealPlanningData(userId);
}

/** Undo prepareNewUser for an account that will never become active. */
async function discardNewUser(userId: ObjectId): Promise<void> {
  await deleteMealPlanningData(userId);
}

/**
 * Discard a user's setup if the user row is gone. For setup that may have
 * landed after deletePendingUser's own discard ran, which nothing else would
 * clean up.
 */
async function discardIfUserDeleted(userId: ObjectId): Promise<void> {
  if (!(await usersCollection().findOne({ _id: userId }, { projection: { _id: 1 } }))) {
    await discardNewUser(userId);
  }
}

/**
 * Finish a signup: set the user up, then flip it from pending to active and
 * drop its recovery fields. The one signup activation path, shared by signup
 * (T5 step 4) and recovery (reconcileSignups), so anything activation does
 * happens on both.
 *
 * Only call once the user's invite is spent for them (`usedByUserId == userId`).
 * Conditioned on the user still being pending, so it is idempotent and never
 * touches an account that is already active. "already-active" means another
 * path (e.g. a recovery sweep that ran between finalize and this call) got
 * there first: the signup still succeeded. If setup throws, the user stays
 * pending and the recovery sweep activates it later.
 */
export async function activateSignup(userId: ObjectId): Promise<ActivateSignupResult> {
  const pending = await usersCollection().findOne({ _id: userId, ...pendingUsersFilter }, { projection: { _id: 1 } });
  if (pending) {
    // Known, accepted race: if a recovery sweep activates this user between
    // the check above and the seed, and the user deletes a sample recipe in
    // that gap, the seed puts it back. Too narrow to be worth guarding.
    try {
      await prepareNewUser(userId);
    } catch (error) {
      // If the user was deleted (deletePendingUser) meanwhile, the part of the
      // setup that did land may postdate its discard. Best effort: the setup
      // error is the one to report.
      await discardIfUserDeleted(userId).catch(() => undefined);
      throw error;
    }
  }

  const result = await usersCollection().updateOne(
    { _id: userId, ...pendingUsersFilter },
    { $set: { status: "active" }, $unset: { inviteId: "", pendingSince: "" } },
  );
  if (result.modifiedCount === 1) {
    return "activated";
  }
  const existing = await usersCollection().findOne({ _id: userId }, { projection: { status: 1 } });
  if (existing?.status === "active") {
    return "already-active";
  }
  if (!existing) {
    // Deleted (deletePendingUser) while we were setting it up.
    await discardNewUser(userId);
  }
  return "not-found";
}

/**
 * Delete a signup that can no longer finalize, with any setup activateSignup
 * started for it. Conditioned on the user still being pending, so a race can
 * never delete an active account. A pending user can't sign in, so it has no
 * sessions and no data beyond that setup.
 */
export async function deletePendingUser(userId: ObjectId): Promise<boolean> {
  const result = await usersCollection().deleteOne({ _id: userId, ...pendingUsersFilter });
  if (result.deletedCount !== 1) {
    return false;
  }
  await discardNewUser(userId);
  return true;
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
 * The account is set up (prepareNewUser) before its row is inserted, so a
 * failure before the insert leaves no admin behind. A failure after it (the
 * other-admin check) backs the insert out, best effort, rather than risk a
 * second admin. Either way the bootstrap can normally just be run again; only
 * if that backing out also fails does a working admin stay behind.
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
  // Checked up front to skip the hash and seed in the common case; the unique
  // index below stays the authority.
  if (await findUserByEmail(input.email)) {
    return { ok: false, reason: "email-taken" };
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
  const discardAndRethrow = async (error: unknown): Promise<never> => {
    await discardNewUser(user._id).catch(() => undefined);
    throw error;
  };
  await prepareNewUser(user._id).catch(discardAndRethrow);
  try {
    await usersCollection().insertOne(user);
  } catch (error) {
    // The only unique index besides _id (fresh here) is the case-insensitive email.
    if (isDuplicateKeyError(error)) {
      await discardNewUser(user._id);
      return { ok: false, reason: "email-taken" };
    }
    return discardAndRethrow(error);
  }

  const removeNewAdmin = async () => {
    await usersCollection().deleteOne({ _id: user._id });
    await discardNewUser(user._id);
  };
  try {
    if (!options.force) {
      const otherAdmin = await usersCollection().findOne(
        { role: "admin", _id: { $ne: user._id } },
        { projection: { _id: 1 } },
      );
      if (otherAdmin) {
        await removeNewAdmin();
        return { ok: false, reason: (await adminExists()) ? "admin-exists" : "conflict" };
      }
    }
  } catch (error) {
    await removeNewAdmin().catch(() => undefined);
    throw error;
  }

  return { ok: true, user };
}

/**
 * Sign a user out everywhere (password reset, user removal).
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
