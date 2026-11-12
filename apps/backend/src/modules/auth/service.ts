import type { SignupRequest } from "@todo-app/shared";
import { ObjectId, type WithId } from "mongodb";

import {
  usersCollection,
  type ActiveUserDocument,
  type PendingUserDocument,
  type UserDocument,
} from "../../db/collections";
import { isDuplicateKeyError } from "../../lib/mongo-errors";
import { hashPassword, verifyPassword } from "../../lib/passwords";
import {
  finalizeInvite,
  reconcilePendingUser,
  releaseInvite,
  reserveInvite,
} from "../invites/service";
import { activateSignup, deletePendingUser, findUserByEmail } from "../users/service";

export type SignupFailure = "invite-invalid" | "email-taken" | "email-in-flight";

export type SignupResult =
  | { ok: true; user: WithId<ActiveUserDocument> }
  | { ok: false; reason: SignupFailure };

/**
 * Test seams that simulate a crash (by throwing) or a concurrent action at the
 * points where reconcileSignups must repair a half-done signup. Production
 * code passes none.
 */
export type SignupHooks = {
  /** After the pending user is inserted (step 2), before finalize. */
  afterInsert?: (ctx: { userId: ObjectId; inviteId: ObjectId }) => Promise<void>;
  /** After the invite is spent (step 3), before activation. */
  afterFinalize?: (ctx: { userId: ObjectId; inviteId: ObjectId }) => Promise<void>;
  /** After activation (step 4), before the account is read back. */
  afterActivate?: (ctx: { userId: ObjectId; inviteId: ObjectId }) => Promise<void>;
};

type InsertOutcome = "inserted" | "email-taken" | "email-in-flight";

/**
 * Step 2: insert the pending user. On a duplicate email held by another
 * pending account, reconcile that account (it may be an orphan of a crashed
 * signup) and retry the insert once, all while this signup still holds its
 * reservation. Never releases the invite itself; the caller does that on any
 * outcome other than "inserted".
 */
async function insertPendingUser(doc: PendingUserDocument & { _id: ObjectId }): Promise<InsertOutcome> {
  for (let attempt = 0; ; attempt++) {
    try {
      await usersCollection().insertOne(doc);
      return "inserted";
    } catch (error) {
      // users has one unique index besides _id (a fresh ObjectId): the email.
      if (!isDuplicateKeyError(error)) throw error;
    }

    const existing = await findUserByEmail(doc.email);
    if (existing?.status === "active") return "email-taken";
    if (attempt > 0) return "email-in-flight"; // Still pending (or racing): only time helps.
    if (!existing) continue; // Deleted since the insert failed: retry.

    switch (await reconcilePendingUser(existing._id)) {
      case "deleted":
        continue;
      case "activated":
        return "email-taken";
      case "in-flight":
        return "email-in-flight";
      case "not-pending":
        // Activated or deleted since we read it: retry and re-check once.
        continue;
    }
  }
}

/**
 * Invite-only signup (docs/specs/phase-1-tasks.md, T5). There are no
 * transactions; each step is one atomic write and reconcileSignups() rolls an
 * interrupted signup forward or back, so a crash can never leave a usable
 * account without a spent invite, nor a spent invite without an account.
 *
 * 1. reserve the invite for a pre-generated userId
 * 2. insert the user as pending (login and sessions reject pending users)
 * 3. finalize (spend) the invite; losing the reservation rolls the user back
 * 4. activate the user
 *
 * The invite is not spent on any failure.
 */
export async function signup(input: SignupRequest, hooks: SignupHooks = {}): Promise<SignupResult> {
  const userId = new ObjectId();

  const invite = await reserveInvite(input.inviteToken, userId);
  if (!invite) return { ok: false, reason: "invite-invalid" };
  const ctx = { userId, inviteId: invite._id };

  let inserted: InsertOutcome;
  let passwordHash: string;
  try {
    passwordHash = await hashPassword(input.password);
    const now = new Date();
    inserted = await insertPendingUser({
      _id: userId,
      email: input.email,
      displayName: input.displayName,
      passwordHash,
      role: "member",
      status: "pending",
      createdAt: now,
      invitedBy: invite.createdBy,
      inviteId: invite._id,
      pendingSince: now,
    });
  } catch (error) {
    // Best effort: an unreleased reservation lapses on its own, and if the
    // insert did land, recovery deletes the user once the reservation is gone.
    await releaseInvite(invite._id, userId).catch(() => undefined);
    throw error;
  }
  if (inserted !== "inserted") {
    await releaseInvite(invite._id, userId);
    return { ok: false, reason: inserted };
  }
  await hooks.afterInsert?.(ctx);

  if (!(await finalizeInvite(invite._id, userId))) {
    // Reservation lost (expired and taken over, fenced by recovery, or the
    // invite was revoked): this signup can never finish.
    await deletePendingUser(userId);
    return { ok: false, reason: "invite-invalid" };
  }
  await hooks.afterFinalize?.(ctx);

  // "already-active" means a recovery sweep rolled this signup forward first.
  if ((await activateSignup(userId)) === "not-found") {
    throw new Error("Signup finalized but the user is missing");
  }
  await hooks.afterActivate?.(ctx);
  const user = (await usersCollection().findOne({ _id: userId, status: "active" })) as WithId<ActiveUserDocument> | null;
  if (!user) throw new Error("Signup finalized but the user is not active");
  // Carry the hash this request created, not the stored one: it is the
  // credential the request proved. If an admin reset the password since
  // activation, createSession sees the mismatch and refuses the session
  // instead of minting one that outlives the reset.
  return { ok: true, user: { ...user, passwordHash } };
}

/**
 * `user` (from findUserByEmail) if `password` is right and the account is
 * active, else null. A null user (unknown email) still runs a password verify
 * (against a dummy hash), and pending users verify against their real hash
 * before being refused, so every failure costs the same time and looks the
 * same.
 */
export async function verifyLogin(
  user: WithId<UserDocument> | null,
  password: string,
): Promise<WithId<ActiveUserDocument> | null> {
  const valid = await verifyPassword(user?.passwordHash ?? null, password);
  if (!valid || user?.status !== "active") return null;
  return user as WithId<ActiveUserDocument>;
}
