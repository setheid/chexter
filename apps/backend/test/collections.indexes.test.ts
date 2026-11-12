import { ObjectId, type Collection, type Document } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  type ActiveUserDocument,
  type InviteDocument,
  type PendingUserDocument,
  ensureIndexes,
  invitesCollection,
  pendingUsersFilter,
  sessionsCollection,
  userEmailCollation,
  usersCollection,
} from "../src/db/collections";
import { revokeUserSessions } from "../src/modules/users/service";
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

function user(overrides: Partial<ActiveUserDocument> = {}): ActiveUserDocument {
  return {
    email: "me@example.com",
    displayName: "Me",
    passwordHash: "$argon2id$placeholder",
    role: "member",
    status: "active",
    createdAt: new Date(),
    invitedBy: null,
    ...overrides,
  };
}

function pendingUser(overrides: Partial<PendingUserDocument> = {}): PendingUserDocument {
  return {
    ...user(),
    status: "pending",
    inviteId: new ObjectId(),
    pendingSince: new Date(),
    ...overrides,
  };
}

function invite(overrides: Partial<InviteDocument> = {}): InviteDocument {
  const now = new Date();
  return {
    tokenHash: "a".repeat(64),
    createdBy: new ObjectId(),
    createdAt: now,
    expiresAt: new Date(now.getTime() - 1000),
    reservedBy: null,
    reservedUntil: null,
    usedAt: null,
    usedByUserId: null,
    revokedAt: null,
    ...overrides,
  };
}

const DUPLICATE_KEY = 11000;

async function findIndex<T extends Document>(collection: Collection<T>, key: Document) {
  const indexes = await collection.indexes();
  return indexes.find((index) => JSON.stringify(index.key) === JSON.stringify(key));
}

// Name of the index the winning plan uses, or undefined for a collection scan.
function winningIndexName(explain: Document): string | undefined {
  const stack: Document[] = [explain.queryPlanner.winningPlan];
  while (stack.length > 0) {
    const stage = stack.pop()!;
    // EXPRESS_IXSCAN is the fast path newer servers use for unique equality.
    if (typeof stage.stage === "string" && stage.stage.endsWith("IXSCAN")) return stage.indexName;
    for (const child of [stage.inputStage, stage.queryPlan, ...(stage.inputStages ?? [])]) {
      if (child) stack.push(child);
    }
  }
  return undefined;
}

describe("ensureIndexes", () => {
  it("is idempotent", async () => {
    await expect(ensureIndexes()).resolves.toBeUndefined();
  });

  it("creates every auth index with its intended options", async () => {
    expect(await findIndex(sessionsCollection(), { userId: 1 })).toBeDefined();

    expect(await findIndex(usersCollection(), { email: 1 })).toMatchObject({
      name: "email_ci_unique",
      unique: true,
      collation: { locale: "en", strength: 2 },
    });

    expect(await findIndex(usersCollection(), { pendingSince: 1 })).toMatchObject({
      partialFilterExpression: { status: "pending" },
    });

    expect(await findIndex(invitesCollection(), { tokenHash: 1 })).toMatchObject({ unique: true });
    expect(await findIndex(invitesCollection(), { createdBy: 1, createdAt: -1 })).toBeDefined();
  });

  it("rejects a second user with the same email", async () => {
    await usersCollection().insertOne(user());
    await expect(usersCollection().insertOne(user({ displayName: "Other" }))).rejects.toMatchObject({
      code: DUPLICATE_KEY,
    });
  });

  it("rejects a second user whose email differs only in case", async () => {
    await usersCollection().insertOne(user({ email: "Seth@Example.com" }));
    await expect(usersCollection().insertOne(user({ email: "seth@example.com" }))).rejects.toMatchObject({
      code: DUPLICATE_KEY,
    });
  });

  it("serves email lookups from the unique index when they pass the collation", async () => {
    await usersCollection().insertOne(user());
    const explain = await usersCollection()
      .find({ email: "me@example.com" }, { collation: userEmailCollation })
      .explain("queryPlanner");
    expect(winningIndexName(explain)).toBe("email_ci_unique");
  });

  it("serves pending-user recovery queries from the partial index", async () => {
    await usersCollection().insertOne(pendingUser());
    const explain = await usersCollection()
      .find({ ...pendingUsersFilter, pendingSince: { $lt: new Date() } })
      .explain("queryPlanner");
    expect(winningIndexName(explain)).toBe("pendingSince_1");
  });

  it("rejects a second invite with the same token hash", async () => {
    await invitesCollection().insertOne(invite());
    await expect(invitesCollection().insertOne(invite())).rejects.toMatchObject({ code: DUPLICATE_KEY });
  });

  it("serves the per-admin invite list, newest first, from an index", async () => {
    const createdBy = new ObjectId();
    await invitesCollection().insertOne(invite({ createdBy }));
    const explain = await invitesCollection()
      .find({ createdBy })
      .sort({ createdAt: -1 })
      .explain("queryPlanner");
    expect(winningIndexName(explain)).toBe("createdBy_1_createdAt_-1");
  });

  it("puts no TTL on invites, so expired rows stay for the admin list", async () => {
    const indexes = await invitesCollection().indexes();
    expect(indexes.some((index) => index.expireAfterSeconds !== undefined)).toBe(false);
  });
});

describe("revokeUserSessions", () => {
  it("revokes only the user's sessions, not other users' or legacy passcode sessions", async () => {
    const userId = new ObjectId();
    const otherId = new ObjectId();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 60_000);
    await sessionsCollection().insertMany([
      { token: "mine", userId, createdAt: now, expiresAt },
      { token: "legacy", createdAt: now, expiresAt },
      { token: "other", userId: otherId, createdAt: now, expiresAt },
    ]);

    await expect(revokeUserSessions(userId)).resolves.toBe(1);

    const remaining = await sessionsCollection().find().toArray();
    expect(remaining.map((session) => session.token).sort()).toEqual(["legacy", "other"]);
  });
});
