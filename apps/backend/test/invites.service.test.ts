import { ObjectId, type Collection, type Document } from "mongodb";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { getDb } from "../src/db/mongo";
import {
  type ActiveUserDocument,
  type PendingUserDocument,
  invitesCollection,
  usersCollection,
} from "../src/db/collections";
import { generateInviteToken, hashToken } from "../src/lib/tokens";
import {
  INVITE_TTL_MS,
  ORPHAN_GRACE_MS,
  RESERVATION_TTL_MS,
  createInvite,
  finalizeInvite,
  getInviteStatus,
  listInvites,
  reconcilePendingUser,
  reconcileSignups,
  releaseInvite,
  reserveInvite,
  revokeInvite,
  startReconcileSweep,
} from "../src/modules/invites/service";
import { activateSignup, deletePendingUser } from "../src/modules/users/service";
import { resetDb, startTestServer, stopTestServer } from "./helpers/server";

beforeAll(async () => {
  await startTestServer();
});

afterAll(async () => {
  await stopTestServer();
});

beforeEach(async () => {
  await resetDb();
});

const adminId = new ObjectId();
const past = () => new Date(Date.now() - 1000);

async function insertPending(
  userId: ObjectId,
  inviteId: ObjectId,
  overrides: Partial<PendingUserDocument> = {},
): Promise<void> {
  await usersCollection().insertOne({
    _id: userId,
    email: `${userId.toHexString()}@example.com`,
    displayName: "Pending",
    passwordHash: "$argon2id$placeholder",
    role: "member",
    status: "pending",
    createdAt: new Date(),
    invitedBy: adminId,
    inviteId,
    pendingSince: new Date(),
    ...overrides,
  });
}

async function insertActive(overrides: Partial<ActiveUserDocument> = {}): Promise<ObjectId> {
  const result = await usersCollection().insertOne({
    email: `${new ObjectId().toHexString()}@example.com`,
    displayName: "Active",
    passwordHash: "$argon2id$placeholder",
    role: "member",
    status: "active",
    createdAt: new Date(),
    invitedBy: adminId,
    ...overrides,
  });
  return result.insertedId;
}

/** T5 steps 1–2: reserve, then insert the pending user. */
async function startSignup(token: string, email?: string): Promise<{ userId: ObjectId; inviteId: ObjectId }> {
  const userId = new ObjectId();
  const invite = await reserveInvite(token, userId);
  if (!invite) throw new Error("reserve failed");
  await insertPending(userId, invite._id, email ? { email } : {});
  return { userId, inviteId: invite._id };
}

/** T5 steps 3–4: finalize, then activate; a lost reservation rolls the user back. */
async function finishSignup(userId: ObjectId, inviteId: ObjectId): Promise<boolean> {
  if (!(await finalizeInvite(inviteId, userId))) {
    await deletePendingUser(userId);
    return false;
  }
  // "already-active": a sweep rolled this signup forward first; still a success.
  return (await activateSignup(userId)) !== "not-found";
}

async function expireReservation(inviteId: ObjectId): Promise<void> {
  await invitesCollection().updateOne({ _id: inviteId }, { $set: { reservedUntil: past() } });
}

async function invite(id: ObjectId) {
  return invitesCollection().findOne({ _id: id });
}

async function user(id: ObjectId) {
  return usersCollection().findOne({ _id: id });
}

describe("createInvite", () => {
  it("returns the raw token once and stores only its hash", async () => {
    const before = Date.now();
    const created = await createInvite(adminId);

    const stored = await invite(created.id);
    expect(stored).toMatchObject({
      tokenHash: hashToken(created.token),
      createdBy: adminId,
      reservedBy: null,
      reservedUntil: null,
      usedAt: null,
      usedByUserId: null,
      revokedAt: null,
    });
    expect(created.expiresAt.getTime()).toBeGreaterThanOrEqual(before + INVITE_TTL_MS);
    expect(created.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + INVITE_TTL_MS);
    expect(stored!.expiresAt).toEqual(created.expiresAt);
  });

  it("never writes the raw token anywhere in the database", async () => {
    const { token, id } = await createInvite(adminId);
    const userId = new ObjectId();
    await reserveInvite(token, userId);
    await insertPending(userId, id);
    await finalizeInvite(id, userId);

    for (const collection of await getDb().collections()) {
      const docs = await collection.find().toArray();
      expect(JSON.stringify(docs)).not.toContain(token);
    }
  });
});

describe("getInviteStatus", () => {
  it("is valid for a fresh invite, and still valid while another signup holds it", async () => {
    const { token } = await createInvite(adminId);
    expect(await getInviteStatus(token)).toEqual({ valid: true });

    await reserveInvite(token, new ObjectId());
    expect(await getInviteStatus(token)).toEqual({ valid: true });
  });

  it("answers unknown for malformed and never-issued tokens alike", async () => {
    await createInvite(adminId);
    for (const token of ["garbage", "", "x".repeat(10_000), generateInviteToken()]) {
      expect(await getInviteStatus(token)).toEqual({ valid: false, reason: "unknown" });
    }
  });

  it("reports used, expired, and revoked", async () => {
    const used = await createInvite(adminId);
    const userId = new ObjectId();
    await reserveInvite(used.token, userId);
    await finalizeInvite(used.id, userId);
    expect(await getInviteStatus(used.token)).toEqual({ valid: false, reason: "used" });

    const expired = await createInvite(adminId, { ttlMs: -1000 });
    expect(await getInviteStatus(expired.token)).toEqual({ valid: false, reason: "expired" });

    const revoked = await createInvite(adminId);
    await revokeInvite(revoked.id, adminId);
    expect(await getInviteStatus(revoked.token)).toEqual({ valid: false, reason: "revoked" });
  });

  it("reports used and revoked even once the invite has also expired", async () => {
    const used = await createInvite(adminId);
    const userId = new ObjectId();
    await reserveInvite(used.token, userId);
    await finalizeInvite(used.id, userId);
    const revoked = await createInvite(adminId);
    await revokeInvite(revoked.id, adminId);
    await invitesCollection().updateMany({}, { $set: { expiresAt: past() } });

    expect(await getInviteStatus(used.token)).toEqual({ valid: false, reason: "used" });
    expect(await getInviteStatus(revoked.token)).toEqual({ valid: false, reason: "revoked" });
  });
});

describe("reserveInvite", () => {
  it("lets exactly one of two concurrent reserves win", async () => {
    const { token } = await createInvite(adminId);
    const results = await Promise.all([reserveInvite(token, new ObjectId()), reserveInvite(token, new ObjectId())]);

    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("lets exactly one of many concurrent reserves win", async () => {
    const { token, id } = await createInvite(adminId);
    const userIds = Array.from({ length: 20 }, () => new ObjectId());
    const results = await Promise.all(userIds.map((userId) => reserveInvite(token, userId)));

    const winners = results.filter(Boolean);
    expect(winners).toHaveLength(1);
    expect((await invite(id))!.reservedBy).toEqual(winners[0]!.reservedBy);
  });

  it("holds the reservation for two minutes", async () => {
    const { token } = await createInvite(adminId);
    const before = Date.now();
    const reserved = await reserveInvite(token, new ObjectId());

    expect(reserved!.reservedUntil!.getTime()).toBeGreaterThanOrEqual(before + RESERVATION_TTL_MS);
    expect(reserved!.reservedUntil!.getTime()).toBeLessThanOrEqual(Date.now() + RESERVATION_TTL_MS);
  });

  it("refuses used, expired, revoked, and unknown invites", async () => {
    const used = await createInvite(adminId);
    const first = new ObjectId();
    await reserveInvite(used.token, first);
    await finalizeInvite(used.id, first);
    const expired = await createInvite(adminId, { ttlMs: -1000 });
    const revoked = await createInvite(adminId);
    await revokeInvite(revoked.id, adminId);

    for (const token of [used.token, expired.token, revoked.token, generateInviteToken(), "garbage"]) {
      expect(await reserveInvite(token, new ObjectId())).toBeNull();
    }
  });

  it("refuses an invite held by a live reservation, but takes over an expired one", async () => {
    const { token, id } = await createInvite(adminId);
    await reserveInvite(token, new ObjectId());
    expect(await reserveInvite(token, new ObjectId())).toBeNull();

    await expireReservation(id);
    const second = new ObjectId();
    expect((await reserveInvite(token, second))!.reservedBy).toEqual(second);
  });
});

describe("finalizeInvite and releaseInvite", () => {
  it("spends the invite for the reservation holder", async () => {
    const { token, id } = await createInvite(adminId);
    const userId = new ObjectId();
    await reserveInvite(token, userId);

    const finalized = await finalizeInvite(id, userId);
    expect(finalized).toMatchObject({ usedByUserId: userId });
    expect(finalized!.usedAt).toBeInstanceOf(Date);
    expect(await finalizeInvite(id, userId)).toBeNull();
  });

  it("refuses a user who never held the reservation", async () => {
    const { token, id } = await createInvite(adminId);
    await reserveInvite(token, new ObjectId());

    expect(await finalizeInvite(id, new ObjectId())).toBeNull();
  });

  it("fails after the reservation expires and is re-reserved", async () => {
    const { token, id } = await createInvite(adminId);
    const first = new ObjectId();
    await reserveInvite(token, first);
    await expireReservation(id);
    const second = new ObjectId();
    await reserveInvite(token, second);

    expect(await finalizeInvite(id, first)).toBeNull();
    expect(await finalizeInvite(id, second)).toMatchObject({ usedByUserId: second });
  });

  it("still succeeds after the reservation expires if nobody took it over", async () => {
    const { token, id } = await createInvite(adminId);
    const userId = new ObjectId();
    await reserveInvite(token, userId);
    await expireReservation(id);

    expect(await finalizeInvite(id, userId)).toMatchObject({ usedByUserId: userId });
  });

  it("release frees the invite for another signup without spending it, and only for the holder", async () => {
    const { token, id } = await createInvite(adminId);
    const userId = new ObjectId();
    await reserveInvite(token, userId);

    expect(await releaseInvite(id, new ObjectId())).toBe(false);
    expect(await releaseInvite(id, userId)).toBe(true);
    expect(await invite(id)).toMatchObject({ reservedBy: null, reservedUntil: null, usedAt: null });
    expect(await getInviteStatus(token)).toEqual({ valid: true });
    expect(await reserveInvite(token, new ObjectId())).not.toBeNull();
    expect(await finalizeInvite(id, userId)).toBeNull();
  });
});

describe("revokeInvite and listInvites", () => {
  it("revokes unused invites, idempotently, and refuses used or missing ones", async () => {
    const unused = await createInvite(adminId);
    expect(await revokeInvite(unused.id, adminId)).toBe("revoked");
    const firstRevokedAt = (await invite(unused.id))!.revokedAt;
    expect(await revokeInvite(unused.id, adminId)).toBe("revoked");
    expect((await invite(unused.id))!.revokedAt).toEqual(firstRevokedAt);

    const used = await createInvite(adminId);
    const userId = new ObjectId();
    await reserveInvite(used.token, userId);
    await finalizeInvite(used.id, userId);
    expect(await revokeInvite(used.id, adminId)).toBe("used");
    expect((await invite(used.id))!.revokedAt).toBeNull();

    expect(await revokeInvite(new ObjectId(), adminId)).toBe("not_found");
  });

  it("does not let one admin revoke another admin's invite", async () => {
    const theirs = await createInvite(new ObjectId());
    expect(await revokeInvite(theirs.id, adminId)).toBe("not_found");
    expect((await invite(theirs.id))!.revokedAt).toBeNull();
  });

  it("lists this admin's invites newest first, with status and who used each", async () => {
    const pending = await createInvite(adminId);
    const used = await createInvite(adminId);
    const friendId = new ObjectId();
    await reserveInvite(used.token, friendId);
    await insertPending(friendId, used.id, { displayName: "Friend" });
    await finishSignup(friendId, used.id);
    const expired = await createInvite(adminId, { ttlMs: -1000 });
    const revoked = await createInvite(adminId);
    await revokeInvite(revoked.id, adminId);
    await createInvite(new ObjectId());
    // Distinct createdAt values so the order is deterministic.
    const ids = [pending.id, used.id, expired.id, revoked.id];
    await Promise.all(
      ids.map((id, i) => invitesCollection().updateOne({ _id: id }, { $set: { createdAt: new Date(2026, 0, i + 1) } })),
    );

    const list = await listInvites(adminId);
    expect(list.map((row) => [row.id, row.status, row.usedByName])).toEqual([
      [revoked.id.toHexString(), "revoked", null],
      [expired.id.toHexString(), "expired", null],
      [used.id.toHexString(), "used", "Friend"],
      [pending.id.toHexString(), "pending", null],
    ]);
    expect(list[2].usedAt).not.toBeNull();
    expect(JSON.stringify(list)).not.toContain("tokenHash");
  });
});

describe("reconcileSignups: recovery table", () => {
  it("rolls forward a user whose invite was spent for them", async () => {
    const { token } = await createInvite(adminId);
    const { userId, inviteId } = await startSignup(token);
    await finalizeInvite(inviteId, userId); // crash before activate

    expect(await reconcileSignups()).toEqual({ activated: 1, deleted: 0, inFlight: 0, failed: 0 });
    const activated = await user(userId);
    expect(activated).toMatchObject({ status: "active" });
    expect(activated).not.toHaveProperty("inviteId");
    expect(activated).not.toHaveProperty("pendingSince");
  });

  it("deletes a user whose invite was used by someone else, revoked, or is missing", async () => {
    const usedElsewhere = await createInvite(adminId);
    const a = new ObjectId();
    await insertPending(a, usedElsewhere.id);
    const other = new ObjectId();
    await reserveInvite(usedElsewhere.token, other);
    await finalizeInvite(usedElsewhere.id, other);

    const revoked = await createInvite(adminId);
    const b = await startSignup(revoked.token);
    await revokeInvite(revoked.id, adminId);

    const c = new ObjectId();
    await insertPending(c, new ObjectId());

    expect(await reconcileSignups()).toMatchObject({ deleted: 3 });
    for (const id of [a, b.userId, c]) expect(await user(id)).toBeNull();
  });

  it("leaves a signup with a live reservation alone", async () => {
    const { token } = await createInvite(adminId);
    const { userId, inviteId } = await startSignup(token);

    expect(await reconcileSignups()).toMatchObject({ inFlight: 1, deleted: 0 });
    expect(await user(userId)).toMatchObject({ status: "pending" });
    expect(await finishSignup(userId, inviteId)).toBe(true);
  });

  it("fences a stale reservation, deletes the user, and frees the invite", async () => {
    const { token } = await createInvite(adminId);
    const { userId, inviteId } = await startSignup(token);
    await expireReservation(inviteId);

    expect(await reconcileSignups()).toMatchObject({ deleted: 1 });
    expect(await user(userId)).toBeNull();
    expect(await invite(inviteId)).toMatchObject({ reservedBy: null, reservedUntil: null, usedAt: null });
    expect(await finalizeInvite(inviteId, userId)).toBeNull();
    expect(await getInviteStatus(token)).toEqual({ valid: true });
  });

  it("deletes a user whose reservation was cleared or replaced", async () => {
    const cleared = await createInvite(adminId);
    const a = await startSignup(cleared.token);
    await invitesCollection().updateOne({ _id: a.inviteId }, { $set: { reservedBy: null, reservedUntil: null } });

    const replaced = await createInvite(adminId);
    const b = await startSignup(replaced.token);
    await expireReservation(b.inviteId);
    const c = await startSignup(replaced.token);

    expect(await reconcileSignups()).toMatchObject({ deleted: 2, inFlight: 1 });
    expect(await user(a.userId)).toBeNull();
    expect(await user(b.userId)).toBeNull();
    expect(await user(c.userId)).toMatchObject({ status: "pending" });
  });

  it("deletes a malformed pending user with no invite once it is older than the grace period", async () => {
    const raw = usersCollection() as unknown as Collection<Document>;
    const base = { displayName: "x", passwordHash: "x", role: "member", status: "pending", invitedBy: null };
    const old = await raw.insertOne({
      ...base,
      email: "old@example.com",
      createdAt: new Date(),
      pendingSince: new Date(Date.now() - ORPHAN_GRACE_MS - 1000),
    });
    const recent = await raw.insertOne({
      ...base,
      email: "recent@example.com",
      createdAt: new Date(),
      pendingSince: new Date(),
    });
    // No pendingSince: age comes from createdAt, so a fresh row keeps its grace.
    const oldCreated = await raw.insertOne({
      ...base,
      email: "oldcreated@example.com",
      createdAt: new Date(Date.now() - ORPHAN_GRACE_MS - 1000),
    });
    const freshCreated = await raw.insertOne({ ...base, email: "freshcreated@example.com", createdAt: new Date() });
    // A non-date pendingSince is ignored rather than crashing the sweep.
    const badPendingSince = await raw.insertOne({
      ...base,
      email: "bad@example.com",
      createdAt: new Date(Date.now() - ORPHAN_GRACE_MS - 1000),
      pendingSince: "2020-01-01",
    });
    const noDates = await raw.insertOne({ ...base, email: "nodates@example.com" });

    expect(await reconcileSignups()).toEqual({ activated: 0, deleted: 4, inFlight: 2, failed: 0 });
    for (const gone of [old, oldCreated, badPendingSince, noDates]) {
      expect(await raw.findOne({ _id: gone.insertedId })).toBeNull();
    }
    expect(await raw.findOne({ _id: recent.insertedId })).not.toBeNull();
    expect(await raw.findOne({ _id: freshCreated.insertedId })).not.toBeNull();
  });

  it("gives a pending user whose inviteId is not an ObjectId the same grace period as one with none", async () => {
    const raw = usersCollection() as unknown as Collection<Document>;
    const base = { displayName: "x", passwordHash: "x", role: "member", status: "pending", invitedBy: null };
    const fresh = await raw.insertOne({
      ...base,
      email: "fresh-hex@example.com",
      inviteId: new ObjectId().toHexString(),
      createdAt: new Date(),
      pendingSince: new Date(),
    });
    const old = await raw.insertOne({
      ...base,
      email: "old-hex@example.com",
      inviteId: new ObjectId().toHexString(),
      createdAt: new Date(),
      pendingSince: new Date(Date.now() - ORPHAN_GRACE_MS - 1000),
    });

    expect(await reconcileSignups()).toEqual({ activated: 0, deleted: 1, inFlight: 1, failed: 0 });
    expect(await raw.findOne({ _id: fresh.insertedId })).not.toBeNull();
    expect(await raw.findOne({ _id: old.insertedId })).toBeNull();
  });

  it("never touches active users and is idempotent", async () => {
    const activeId = await insertActive();
    const spent = await createInvite(adminId);
    const a = await startSignup(spent.token);
    await finalizeInvite(a.inviteId, a.userId);
    const stale = await createInvite(adminId);
    const b = await startSignup(stale.token);
    await expireReservation(b.inviteId);

    expect(await reconcileSignups()).toEqual({ activated: 1, deleted: 1, inFlight: 0, failed: 0 });
    expect(await reconcileSignups()).toEqual({ activated: 0, deleted: 0, inFlight: 0, failed: 0 });
    expect(await user(activeId)).toMatchObject({ status: "active" });
  });

  it("reconcilePendingUser reports not-pending for active and missing users", async () => {
    expect(await reconcilePendingUser(await insertActive())).toBe("not-pending");
    expect(await reconcilePendingUser(new ObjectId())).toBe("not-pending");
  });
});

describe("reconcileSignups: interleavings", () => {
  it("(a) finalize lands between the sweep's read and its fence: user ends active, invite spent", async () => {
    const { token } = await createInvite(adminId);
    const { userId, inviteId } = await startSignup(token);
    await expireReservation(inviteId);

    let signupResult: boolean | null = null;
    const summary = await reconcileSignups({
      hooks: {
        beforeFence: async () => {
          // The signup's finalize + activate run while the sweep is paused.
          signupResult = await finishSignup(userId, inviteId);
        },
      },
    });

    expect(signupResult).toBe(true);
    // The fence lost; the re-read saw the spent invite and rolled forward,
    // which the signup had already done.
    expect(summary).toMatchObject({ deleted: 0, failed: 0 });
    expect(await user(userId)).toMatchObject({ status: "active" });
    expect(await invite(inviteId)).toMatchObject({ usedByUserId: userId });
  });

  it("(a') finalize lands mid-sweep but activate hasn't run: the sweep rolls forward", async () => {
    const { token } = await createInvite(adminId);
    const { userId, inviteId } = await startSignup(token);
    await expireReservation(inviteId);

    const summary = await reconcileSignups({
      hooks: { beforeFence: async () => void (await finalizeInvite(inviteId, userId)) },
    });

    expect(summary).toMatchObject({ activated: 1, deleted: 0 });
    expect(await user(userId)).toMatchObject({ status: "active" });
    // The signup's own step 4 then learns it already succeeded, not that it failed.
    expect(await activateSignup(userId)).toBe("already-active");
  });

  it("(b) the fence wins: a later finalize returns null and the signup rolls itself back", async () => {
    const { token } = await createInvite(adminId);
    const { userId, inviteId } = await startSignup(token);
    await expireReservation(inviteId);

    expect(await reconcileSignups()).toMatchObject({ deleted: 1 });
    expect(await finishSignup(userId, inviteId)).toBe(false);
    expect(await user(userId)).toBeNull();
    expect(await invite(inviteId)).toMatchObject({ usedAt: null, usedByUserId: null });
  });

  it("(c) crash right after the fence, before the delete: the next sweep deletes the user", async () => {
    const { token } = await createInvite(adminId);
    const { userId, inviteId } = await startSignup(token);
    await expireReservation(inviteId);

    await expect(
      reconcilePendingUser(userId, {
        afterFence: () => Promise.reject(new Error("crash")),
      }),
    ).rejects.toThrow("crash");
    expect(await user(userId)).toMatchObject({ status: "pending" });
    expect(await invite(inviteId)).toMatchObject({ reservedBy: null });

    expect(await reconcileSignups()).toMatchObject({ deleted: 1 });
    expect(await user(userId)).toBeNull();
  });

  it("a crash for one user is counted and does not stop the sweep", async () => {
    const first = await createInvite(adminId);
    const a = await startSignup(first.token);
    await expireReservation(a.inviteId);
    const second = await createInvite(adminId);
    const b = await startSignup(second.token);
    await expireReservation(b.inviteId);

    const errors: unknown[] = [];
    const summary = await reconcileSignups({
      hooks: {
        afterFence: ({ userId }) => (userId.equals(a.userId) ? Promise.reject(new Error("crash")) : Promise.resolve()),
      },
      log: { error: (obj: unknown) => void errors.push(obj), info: () => {} } as never,
    });

    expect(summary).toMatchObject({ deleted: 1, failed: 1 });
    expect(errors).toHaveLength(1);
    expect(await user(b.userId)).toBeNull();
  });

  it("an aborted signal stops the sweep after the current row", async () => {
    const users: ObjectId[] = [];
    for (let i = 0; i < 3; i++) {
      const { token } = await createInvite(adminId);
      const { userId, inviteId } = await startSignup(token);
      await expireReservation(inviteId);
      users.push(userId);
    }

    const controller = new AbortController();
    const summary = await reconcileSignups({
      signal: controller.signal,
      hooks: { afterFence: () => Promise.resolve(controller.abort()) },
    });

    // The row in progress finishes; the rest are left for the next pass.
    expect(summary).toEqual({ activated: 0, deleted: 1, inFlight: 0, failed: 0 });
    const remaining = await Promise.all(users.map(user));
    expect(remaining.filter((u) => u === null)).toHaveLength(1);
    expect(remaining.filter((u) => u?.status === "pending")).toHaveLength(2);
  });

  it("(d) re-reservation: A's reservation expires, B reserves, A is deleted and B completes", async () => {
    const { token } = await createInvite(adminId);
    const a = await startSignup(token);
    await expireReservation(a.inviteId);
    const b = await startSignup(token);

    expect(await reconcileSignups()).toMatchObject({ deleted: 1, inFlight: 1 });
    expect(await user(a.userId)).toBeNull();
    expect(await finishSignup(a.userId, a.inviteId)).toBe(false);
    expect(await finishSignup(b.userId, b.inviteId)).toBe(true);
    expect(await user(b.userId)).toMatchObject({ status: "active" });
    expect(await invite(b.inviteId)).toMatchObject({ usedByUserId: b.userId });
  });

  it("(e) revoke during a signup: finalize fails, the signup rolls back, the invite stays unspent", async () => {
    const { token } = await createInvite(adminId);
    const { userId, inviteId } = await startSignup(token);
    expect(await revokeInvite(inviteId, adminId)).toBe("revoked");

    expect(await finishSignup(userId, inviteId)).toBe(false);
    expect(await user(userId)).toBeNull();
    expect(await invite(inviteId)).toMatchObject({ usedAt: null, usedByUserId: null });
    expect(await getInviteStatus(token)).toEqual({ valid: false, reason: "revoked" });
  });

  it("(e') revoke during a signup that then crashes: the sweep deletes the user", async () => {
    const { token } = await createInvite(adminId);
    const { userId, inviteId } = await startSignup(token);
    await revokeInvite(inviteId, adminId);

    expect(await reconcileSignups()).toMatchObject({ deleted: 1 });
    expect(await user(userId)).toBeNull();
  });

  it("(f) a retry with the same email after an orphan succeeds without waiting for a sweep", async () => {
    const email = "friend@example.com";
    const { token } = await createInvite(adminId);
    // First attempt dies after inserting its pending user.
    const orphan = await startSignup(token, email);
    await expireReservation(orphan.inviteId);

    // Retry, as T5 will do it: reserve, hit the duplicate email, reconcile the
    // existing pending account inline, retry the insert once.
    const retryId = new ObjectId();
    const reserved = await reserveInvite(token, retryId);
    expect(reserved).not.toBeNull();
    await expect(insertPending(retryId, reserved!._id, { email })).rejects.toMatchObject({ code: 11000 });

    const existing = await usersCollection().findOne({ email });
    expect(existing!.status).toBe("pending");
    expect(await reconcilePendingUser(existing!._id)).toBe("deleted");

    await insertPending(retryId, reserved!._id, { email });
    expect(await finishSignup(retryId, reserved!._id)).toBe(true);
    expect(await usersCollection().countDocuments({ email })).toBe(1);
    expect(await user(retryId)).toMatchObject({ status: "active" });
  });

  it("(f') a duplicate email whose other signup is still in flight reports in-flight", async () => {
    const email = "friend@example.com";
    const first = await createInvite(adminId);
    const live = await startSignup(first.token, email);

    expect(await reconcilePendingUser(live.userId)).toBe("in-flight");
    expect(await user(live.userId)).toMatchObject({ status: "pending" });
  });
});

describe("clock skew between instances", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("judges reservations by the database's clock, not this process's", async () => {
    const { token } = await createInvite(adminId);
    const { userId, inviteId } = await startSignup(token);
    // This process's clock now runs 3 minutes ahead: past the reservation's
    // expiry by its own reckoning, but not by the database's.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 3 * 60 * 1000 });

    expect(await reserveInvite(token, new ObjectId())).toBeNull();
    expect(await reconcileSignups()).toEqual({ activated: 0, deleted: 0, inFlight: 1, failed: 0 });

    vi.useRealTimers();
    expect(await finishSignup(userId, inviteId)).toBe(true);
  });

  it("stamps a new invite's lifetime with the database's clock, even if this process is off at creation", async () => {
    const realNow = Date.now();
    // This process's clock runs an hour behind while the invite is created.
    vi.useFakeTimers({ toFake: ["Date"], now: realNow - 60 * 60 * 1000 });
    const created = await createInvite(adminId);
    vi.useRealTimers();

    const stored = (await invite(created.id))!;
    expect(stored.expiresAt.getTime() - stored.createdAt.getTime()).toBe(INVITE_TTL_MS);
    expect(stored.expiresAt).toEqual(created.expiresAt);
    // Database time, not the skewed process time.
    expect(Math.abs(stored.createdAt.getTime() - realNow)).toBeLessThan(10_000);
  });

  it("judges invite expiry by the database's clock, whichever way this process is off", async () => {
    // Expires in a minute, but this process's clock runs 3 minutes ahead.
    const live = await createInvite(adminId, { ttlMs: 60 * 1000 });
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 3 * 60 * 1000 });
    expect(await getInviteStatus(live.token)).toEqual({ valid: true });
    expect(await listInvites(adminId)).toMatchObject([{ status: "pending" }]);
    expect(await reserveInvite(live.token, new ObjectId())).not.toBeNull();
    vi.useRealTimers();

    // Expired a second ago, but this process's clock runs 3 minutes behind.
    const lapsed = await createInvite(adminId);
    await invitesCollection().updateOne({ _id: lapsed.id }, { $set: { expiresAt: past() } });
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() - 3 * 60 * 1000 });
    expect(await getInviteStatus(lapsed.token)).toEqual({ valid: false, reason: "expired" });
    expect(await reserveInvite(lapsed.token, new ObjectId())).toBeNull();
  });
});

describe("startReconcileSweep", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function recordingLog() {
    const calls = { info: [] as unknown[][], warn: [] as unknown[][], error: [] as unknown[][] };
    const log = {
      info: (...args: unknown[]) => void calls.info.push(args),
      warn: (...args: unknown[]) => void calls.warn.push(args),
      error: (...args: unknown[]) => void calls.error.push(args),
    };
    return { calls, log: log as never };
  }

  it("runs a pass right away", async () => {
    const { token } = await createInvite(adminId);
    const { userId, inviteId } = await startSignup(token);
    await finalizeInvite(inviteId, userId); // crash before activate

    const { calls, log } = recordingLog();
    const stop = startReconcileSweep(log);
    await vi.waitFor(() => expect(calls.info).toHaveLength(1));
    await stop();

    expect(calls.info).toEqual([
      [{ summary: { activated: 1, deleted: 0, inFlight: 0, failed: 0 } }, "Signup reconcile at startup"],
    ]);
    expect(await user(userId)).toMatchObject({ status: "active" });
  });

  it("warns on a skipped tick, and stop ends the pass in progress early", async () => {
    const { token } = await createInvite(adminId);
    const { userId, inviteId } = await startSignup(token);
    await finalizeInvite(inviteId, userId);

    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { calls, log } = recordingLog();
    const stop = startReconcileSweep(log, 1000);
    // The startup pass is still waiting on the database, so this tick skips.
    vi.advanceTimersByTime(1000);
    expect(calls.warn).toEqual([
      [
        { runningForMs: expect.any(Number) as number },
        "Signup reconcile sweep skipped: the previous pass is still running",
      ],
    ]);

    await stop();
    expect(calls.info).toEqual([
      [
        { summary: { activated: 0, deleted: 0, inFlight: 0, failed: 0 } },
        "Signup reconcile at startup stopped for shutdown",
      ],
    ]);
    // Left for the next process's startup pass.
    expect(await user(userId)).toMatchObject({ status: "pending" });
  });
});
