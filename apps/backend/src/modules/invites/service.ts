import type { FastifyBaseLogger } from "fastify";
import { ObjectId, type Document, type WithId } from "mongodb";

import type { InviteStatusResponse, InviteSummary } from "@todo-app/shared";

import { invitesCollection, pendingUsersFilter, usersCollection, type InviteDocument } from "../../db/collections";
import { generateInviteToken, hashToken, isWellFormedInviteToken } from "../../lib/tokens";
import { activateSignup, deletePendingUser } from "../users/service";
import { mapInviteSummary } from "./mapper";

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// How long a signup holds an invite between reserve and finalize.
export const RESERVATION_TTL_MS = 2 * 60 * 1000;
// A pending user with no inviteId is malformed; give it this long before
// treating it as an orphan, so a write in progress is never swept.
export const ORPHAN_GRACE_MS = 10 * 60 * 1000;
export const RECONCILE_INTERVAL_MS = 5 * 60 * 1000;
// A failed fence re-reads the invite and re-decides. Each failure means the
// invite moved to another state, so this only loops under heavy contention;
// past the cap the user is left for the next sweep.
const MAX_FENCE_ATTEMPTS = 5;
// Pending users the sweep reconciles per round trip to the invites collection.
const SWEEP_BATCH_SIZE = 500;

// Every time-based decision about an invite or a pending user (expiry,
// reservation, pending age) and every time written after creation (usedAt,
// revokedAt, reservedUntil) uses the database's clock ($$NOW), never this
// process's: with several instances, a skewed clock must not make one instance
// judge an invite differently from another.

// An invite read together with the database's clock at the moment of the read.
type InviteSnapshot = WithId<InviteDocument> & { dbNow: Date };

/** Read matching invites plus the database's current time, in one round trip. */
function readInviteSnapshots(
  match: Document,
  options: { sort?: Document; limit?: number } = {},
): Promise<InviteSnapshot[]> {
  return invitesCollection()
    .aggregate<InviteSnapshot>([
      { $match: match },
      ...(options.sort ? [{ $sort: options.sort }] : []),
      ...(options.limit !== undefined ? [{ $limit: options.limit }] : []),
      { $addFields: { dbNow: "$$NOW" } },
    ])
    .toArray();
}

// ---------------------------------------------------------------------------
// Create, inspect, list, revoke
// ---------------------------------------------------------------------------

export type CreatedInvite = {
  id: ObjectId;
  /** The raw token. Returned once, never stored: the DB keeps only its hash. */
  token: string;
  expiresAt: Date;
};

export async function createInvite(adminId: ObjectId, options: { ttlMs?: number } = {}): Promise<CreatedInvite> {
  const token = generateInviteToken();
  // An upsert on a fresh _id, i.e. an insert, written as a pipeline update so
  // createdAt and expiresAt come from $$NOW: the lifetime is measured on the
  // same clock that later judges expiry.
  const invite = await invitesCollection().findOneAndUpdate(
    { _id: new ObjectId() },
    [
      {
        $set: {
          tokenHash: { $literal: hashToken(token) },
          createdBy: adminId,
          createdAt: "$$NOW",
          expiresAt: { $add: ["$$NOW", options.ttlMs ?? INVITE_TTL_MS] },
          reservedBy: null,
          reservedUntil: null,
          usedAt: null,
          usedByUserId: null,
          revokedAt: null,
        },
      },
    ],
    { upsert: true, returnDocument: "after" },
  );
  if (!invite) throw new Error("Invite upsert returned no document");
  return { id: invite._id, token, expiresAt: invite.expiresAt };
}

/**
 * Whether a raw token can start a signup, or why not. A malformed token and a
 * well-formed one that never existed both answer "unknown", so the response
 * says nothing about the token format or the invite table. A reservation held
 * by another in-flight signup still reads as valid; reserveInvite decides.
 *
 * This backs a public endpoint, so a malformed token does not short-circuit:
 * it is hashed and looked up like any other (its hash can never match, since
 * only generated tokens are stored), so both cases also take the same time.
 */
export async function getInviteStatus(rawToken: string): Promise<InviteStatusResponse> {
  const [invite] = await readInviteSnapshots({ tokenHash: hashToken(rawToken) });
  if (!invite || !isWellFormedInviteToken(rawToken)) return { valid: false, reason: "unknown" };
  if (invite.revokedAt) return { valid: false, reason: "revoked" };
  if (invite.usedAt) return { valid: false, reason: "used" };
  if (invite.expiresAt <= invite.dbNow) return { valid: false, reason: "expired" };
  return { valid: true };
}

/**
 * Invites are never deleted, so the admin list shows only the newest
 * LIST_INVITES_LIMIT. Any invite still pending is at most INVITE_TTL_MS old, so
 * it falls off the list only if the admin created more than this many in a week.
 */
export const LIST_INVITES_LIMIT = 200;

/**
 * The newest LIST_INVITES_LIMIT invites this admin created, newest first, with
 * the name of whoever used each. Served by the { createdBy, createdAt } index.
 *
 * Neither collection's types are checked at runtime, so a malformed row is
 * contained: a usedByUserId that isn't an ObjectId, or a displayName that isn't
 * a string, shows as no name; a row that still can't be shown (e.g. a bad
 * date) is left out and reported to `log`.
 */
export async function listInvites(
  adminId: ObjectId,
  options: { log?: Pick<FastifyBaseLogger, "warn"> } = {},
): Promise<InviteSummary[]> {
  const invites = await readInviteSnapshots(
    { createdBy: adminId },
    { sort: { createdAt: -1 }, limit: LIST_INVITES_LIMIT },
  );
  const usedById = (invite: { usedByUserId: unknown }) =>
    invite.usedByUserId instanceof ObjectId ? invite.usedByUserId : undefined;

  const userIds = invites.flatMap((invite) => usedById(invite) ?? []);
  const names = new Map<string, string>();
  if (userIds.length > 0) {
    const users = await usersCollection()
      .find({ _id: { $in: userIds } }, { projection: { displayName: 1 } })
      .toArray();
    for (const user of users) {
      if (typeof user.displayName === "string") names.set(user._id.toHexString(), user.displayName);
    }
  }

  const summaries: InviteSummary[] = [];
  for (const { dbNow, ...invite } of invites) {
    const userId = usedById(invite);
    const summary = mapInviteSummary(invite, userId ? (names.get(userId.toHexString()) ?? null) : null, dbNow);
    if (summary) summaries.push(summary);
    else options.log?.warn({ inviteId: String(invite._id) }, "Malformed invite left out of the admin list");
  }
  return summaries;
}

export type RevokeInviteResult = "revoked" | "not_found" | "used";

/**
 * Revoke an unused invite this admin created. Idempotent: revoking a revoked
 * invite reports "revoked" and keeps the original revokedAt. Another admin's
 * invite reads as "not_found", matching listInvites. A signup holding the
 * invite's reservation can no longer finalize, so it rolls itself back.
 */
export async function revokeInvite(id: ObjectId, adminId: ObjectId): Promise<RevokeInviteResult> {
  const result = await invitesCollection().updateOne({ _id: id, createdBy: adminId, usedAt: null, revokedAt: null }, [
    { $set: { revokedAt: "$$NOW" } },
  ]);
  if (result.modifiedCount === 1) return "revoked";

  const invite = await invitesCollection().findOne({ _id: id, createdBy: adminId });
  if (!invite) return "not_found";
  if (invite.usedAt) return "used";
  return "revoked";
}

// ---------------------------------------------------------------------------
// Three-step claim: reserve -> finalize (or release)
//
// There are no transactions, so each step is one atomic single-document
// update and reconcileSignups() repairs any sequence a crash interrupts.
// ---------------------------------------------------------------------------

/**
 * $expr clause: the invite's reservation is free or has lapsed. The one
 * definition of "stale" that reserveInvite and fenceInvite share, so they
 * always agree. null (and a missing field) sorts before any date, so $lt
 * covers a cleared reservation too.
 */
const reservationLapsed = { $lt: ["$reservedUntil", "$$NOW"] };
const notExpired = { $gt: ["$expiresAt", "$$NOW"] };

/**
 * Step 1. Hold the invite for `userId` for RESERVATION_TTL_MS. Returns null if
 * the token is unknown, used, revoked, expired, or held by another signup's
 * live reservation. An expired reservation can be taken over.
 */
export async function reserveInvite(rawToken: string, userId: ObjectId): Promise<WithId<InviteDocument> | null> {
  if (!isWellFormedInviteToken(rawToken)) return null;
  return invitesCollection().findOneAndUpdate(
    {
      tokenHash: hashToken(rawToken),
      usedAt: null,
      revokedAt: null,
      $expr: { $and: [notExpired, reservationLapsed] },
    },
    [{ $set: { reservedBy: userId, reservedUntil: { $add: ["$$NOW", RESERVATION_TTL_MS] } } }],
    { returnDocument: "after" },
  );
}

/**
 * Step 2. Spend the invite for `userId`. Requires `userId` to still hold the
 * reservation (expiry of the reservation alone does not matter; losing it to a
 * new reserve, a fence, or a revoke does). Null means the reservation was lost
 * and the caller must delete its pending user.
 */
export async function finalizeInvite(inviteId: ObjectId, userId: ObjectId): Promise<WithId<InviteDocument> | null> {
  return invitesCollection().findOneAndUpdate(
    { _id: inviteId, reservedBy: userId, usedAt: null, revokedAt: null },
    [{ $set: { usedAt: "$$NOW", usedByUserId: userId } }],
    { returnDocument: "after" },
  );
}

/**
 * Give up a reservation without spending the invite (signup failed before
 * finalizing, e.g. duplicate email). No-op unless `userId` holds it.
 */
export async function releaseInvite(inviteId: ObjectId, userId: ObjectId): Promise<boolean> {
  const result = await invitesCollection().updateOne(
    { _id: inviteId, reservedBy: userId, usedAt: null },
    { $set: { reservedBy: null, reservedUntil: null } },
  );
  return result.modifiedCount === 1;
}

/**
 * Take a stale reservation away from `userId` so finalizeInvite can never
 * succeed for it. Only matches an unused invite whose reservation by `userId`
 * has expired.
 */
async function fenceInvite(inviteId: ObjectId, userId: ObjectId): Promise<boolean> {
  const result = await invitesCollection().updateOne(
    { _id: inviteId, reservedBy: userId, usedAt: null, $expr: reservationLapsed },
    { $set: { reservedBy: null, reservedUntil: null } },
  );
  return result.modifiedCount === 1;
}

// ---------------------------------------------------------------------------
// Recovery
// ---------------------------------------------------------------------------

/**
 * What happened to one pending user:
 * - activated: its invite was already spent for it; it is now active.
 * - deleted: its invite can never be spent for it; the user is gone.
 * - in-flight: a signup may still finish it; left alone.
 * - not-pending: it was no longer pending when we looked (or got there first).
 */
export type ReconcileOutcome = "activated" | "deleted" | "in-flight" | "not-pending";

/** Test seams around the fence. Production code passes none. */
export type ReconcileHooks = {
  /** Runs after the invite was read and judged stale, before the fence. */
  beforeFence?: (ctx: { userId: ObjectId; inviteId: ObjectId }) => Promise<void>;
  /** Runs after a successful fence, before the user is deleted. */
  afterFence?: (ctx: { userId: ObjectId; inviteId: ObjectId }) => Promise<void>;
};

// What recovery reads off a pending user, plus the database's clock at the
// read. Everything but _id is optional and pendingSince/createdAt/inviteId are
// unknown here, even though the type requires them: recovery must also clean
// up malformed rows.
type PendingRow = { _id: ObjectId; inviteId?: unknown; pendingSince?: unknown; createdAt?: unknown; dbNow: Date };

/** Pending users among `ids`, each read with the database's clock. */
function readPendingRows(ids: ObjectId[]): Promise<PendingRow[]> {
  return usersCollection()
    .aggregate<PendingRow>([
      { $match: { _id: { $in: ids }, ...pendingUsersFilter } },
      { $project: { _id: 1, inviteId: 1, pendingSince: 1, createdAt: 1, dbNow: "$$NOW" } },
    ])
    .toArray();
}

/**
 * The row's inviteId if it is usable. A malformed row may hold something
 * other than an ObjectId there (e.g. a hex string); that can never match an
 * invite, so it is treated as missing and gets the same grace period.
 */
function inviteIdOf(row: PendingRow): ObjectId | undefined {
  return row.inviteId instanceof ObjectId ? row.inviteId : undefined;
}

async function readInvites(ids: ObjectId[]): Promise<Map<string, InviteSnapshot>> {
  const docs = await readInviteSnapshots({ _id: { $in: ids } });
  return new Map(docs.map((doc) => [doc._id.toHexString(), doc]));
}

async function readInvite(id: ObjectId): Promise<InviteSnapshot | null> {
  return (await readInvites([id])).get(id.toHexString()) ?? null;
}

type Decision = "activate" | "delete" | "skip" | "fence";

// The recovery table (docs/specs/phase-1-tasks.md, T4). Decided only from the
// invite's current state, so it is idempotent and safe after any crash.
function decide(invite: InviteSnapshot | null, userId: ObjectId): Decision {
  if (!invite) return "delete";
  if (invite.usedByUserId?.equals(userId)) return "activate";
  if (invite.usedAt || invite.revokedAt) return "delete";
  if (invite.reservedBy?.equals(userId)) {
    // Live means reserveInvite could not take it over (it needs < $$NOW).
    return invite.reservedUntil && invite.reservedUntil >= invite.dbNow ? "skip" : "fence";
  }
  // Cleared (a fence ran) or replaced by a newer signup: finalize can never
  // succeed for this user, because reservedBy only becomes userId once.
  return "delete";
}

/**
 * How long ago a pending row started, from its own timestamps, by the
 * database's clock. A malformed row may lack pendingSince or hold a non-date
 * there, so fall back to createdAt, which every user row has; with neither,
 * treat the row as old.
 */
function pendingAgeMs(user: PendingRow): number {
  for (const value of [user.pendingSince, user.createdAt]) {
    if (value instanceof Date && !Number.isNaN(value.getTime())) return user.dbNow.getTime() - value.getTime();
  }
  return Infinity;
}

async function deleted(userId: ObjectId): Promise<ReconcileOutcome> {
  return (await deletePendingUser(userId)) ? "deleted" : "not-pending";
}

/**
 * Reconcile one pending row. `prefetched` is the invite as the sweep already
 * read it in bulk. A stale snapshot is safe to act on: every state that leads
 * to activate or delete is permanent (usedByUserId, usedAt and revokedAt are
 * never unset, and reservedBy never becomes this user again once lost), a
 * stale dbNow only errs towards "skip", and the fence is atomic and re-reads
 * when it misses.
 */
async function reconcileRow(
  user: PendingRow,
  hooks: ReconcileHooks,
  prefetched?: InviteSnapshot | null,
): Promise<ReconcileOutcome> {
  const userId = user._id;
  const inviteId = inviteIdOf(user);

  if (!inviteId) {
    return pendingAgeMs(user) < ORPHAN_GRACE_MS ? "in-flight" : deleted(userId);
  }

  for (let attempt = 0; attempt < MAX_FENCE_ATTEMPTS; attempt++) {
    const invite = attempt === 0 && prefetched !== undefined ? prefetched : await readInvite(inviteId);
    switch (decide(invite, userId)) {
      case "activate":
        return (await activateSignup(userId)) === "activated" ? "activated" : "not-pending";
      case "delete":
        return deleted(userId);
      case "skip":
        return "in-flight";
      case "fence": {
        await hooks.beforeFence?.({ userId, inviteId });
        if (!(await fenceInvite(inviteId, userId))) {
          // Finalize won, a sweep already fenced, or a new signup reserved.
          // Don't guess: re-read and decide again.
          continue;
        }
        await hooks.afterFence?.({ userId, inviteId });
        return deleted(userId);
      }
    }
  }
  return "in-flight";
}

/**
 * Recover one pending user, e.g. the existing account behind a duplicate-email
 * signup error, so an orphan never blocks a retry. Returns "not-pending" if
 * the user does not exist or is already active.
 */
export async function reconcilePendingUser(userId: ObjectId, hooks: ReconcileHooks = {}): Promise<ReconcileOutcome> {
  const [user] = await readPendingRows([userId]);
  return user ? reconcileRow(user, hooks) : "not-pending";
}

export type ReconcileSummary = Record<"activated" | "deleted" | "inFlight" | "failed", number>;

type SweepLogger = Pick<FastifyBaseLogger, "info" | "warn" | "error">;

type SweepOptions = {
  hooks?: ReconcileHooks;
  log?: Pick<SweepLogger, "error">;
  /** Stops the pass between rows. What was done so far is kept and counted. */
  signal?: AbortSignal;
};

async function reconcileBatch(ids: ObjectId[], summary: ReconcileSummary, options: SweepOptions): Promise<void> {
  // Re-read the rows now, not when the pass started: earlier batches may have
  // taken a while, and a row may have been activated or deleted since.
  const rows = await readPendingRows(ids);
  const inviteIds = rows.flatMap((row) => inviteIdOf(row) ?? []);
  const invites = inviteIds.length > 0 ? await readInvites(inviteIds) : new Map<string, InviteSnapshot>();

  for (const row of rows) {
    if (options.signal?.aborted) return;
    try {
      const inviteId = inviteIdOf(row);
      const prefetched = inviteId ? (invites.get(inviteId.toHexString()) ?? null) : undefined;
      const outcome = await reconcileRow(row, options.hooks ?? {}, prefetched);
      if (outcome === "activated") summary.activated++;
      else if (outcome === "deleted") summary.deleted++;
      else if (outcome === "in-flight") summary.inFlight++;
    } catch (error) {
      summary.failed++;
      options.log?.error({ err: error, userId: String(row._id) }, "Signup reconcile failed for user");
    }
  }
}

/**
 * Recover every pending user: roll forward signups whose invite is spent,
 * delete those whose invite can no longer be spent for them. One user's error
 * is logged and counted, and does not stop the sweep. An aborted `signal`
 * stops it between rows and returns what was done so far.
 *
 * The IDs are read up front (oldest first, from the partial index) and each
 * batch is fetched fresh, so no server cursor stays open while rows are
 * processed: a slow pass cannot hit the idle cursor timeout.
 */
export async function reconcileSignups(options: SweepOptions = {}): Promise<ReconcileSummary> {
  const summary: ReconcileSummary = { activated: 0, deleted: 0, inFlight: 0, failed: 0 };
  const ids = (
    await usersCollection()
      .find(pendingUsersFilter, { projection: { _id: 1 } })
      .sort({ pendingSince: 1 })
      .toArray()
  ).map((user) => user._id);

  for (let i = 0; i < ids.length && !options.signal?.aborted; i += SWEEP_BATCH_SIZE) {
    await reconcileBatch(ids.slice(i, i + SWEEP_BATCH_SIZE), summary, options);
  }
  return summary;
}

/**
 * Run reconcileSignups once right away (the startup pass, which repairs
 * signups a previous process died in the middle of), then every `intervalMs`.
 * Runs in the background: a slow or failing pass is logged and never holds up
 * or stops the server. Skips a tick while the previous pass is still going,
 * and logs a warning each time, so a hung pass is visible.
 *
 * Returns a stop function that cancels future passes, tells the pass in
 * progress to stop after its current row, and resolves once it has, so
 * shutdown can await it before closing the database. The timer does not keep
 * the process alive.
 */
export function startReconcileSweep(log: SweepLogger, intervalMs = RECONCILE_INTERVAL_MS): () => Promise<void> {
  const controller = new AbortController();
  let inProgress: { done: Promise<void>; startedAt: number } | null = null;

  const run = (label: string, alwaysLog: boolean) => {
    if (controller.signal.aborted) return;
    if (inProgress) {
      log.warn(
        { runningForMs: Date.now() - inProgress.startedAt },
        `${label} skipped: the previous pass is still running`,
      );
      return;
    }
    const done = reconcileSignups({ log, signal: controller.signal })
      .then((summary) => {
        if (controller.signal.aborted) {
          log.info({ summary }, `${label} stopped for shutdown`);
        } else if (alwaysLog || summary.activated + summary.deleted + summary.failed > 0) {
          log.info({ summary }, label);
        }
      })
      .catch((error: unknown) => log.error({ err: error }, `${label} failed`))
      .finally(() => {
        inProgress = null;
      });
    inProgress = { done, startedAt: Date.now() };
  };

  run("Signup reconcile at startup", true);
  const timer = setInterval(() => run("Signup reconcile sweep", false), intervalMs);
  timer.unref();

  return async () => {
    clearInterval(timer);
    controller.abort();
    await inProgress?.done;
  };
}
