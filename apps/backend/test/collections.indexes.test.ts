import { ObjectId, type Collection, type Document } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  type ActiveUserDocument,
  type InviteDocument,
  type PendingUserDocument,
  bucketsCollection,
  type CartRunDocument,
  cartRunsCollection,
  ensureIndexes,
  invitesCollection,
  itemSettingsCollection,
  KROGER_SIGN_IN_MAX_AGE_MS,
  KROGER_SIGN_IN_TTL_SECONDS,
  krogerSignInsCollection,
  krogerTokensCollection,
  KROGER_USAGE_TTL_SECONDS,
  krogerUsageCollection,
  LLM_USAGE_TTL_SECONDS,
  llmUsageCollection,
  MEAL_IDEA_BATCH_TTL_SECONDS,
  mealIdeaBatchesCollection,
  mealPlansCollection,
  pendingEffectsFilter,
  pendingUsersFilter,
  profilesCollection,
  purchaseEventsCollection,
  purchaseItemsCollection,
  recipesCollection,
  sessionsCollection,
  TASK_COMPLETION_TTL_SECONDS,
  taskCompletionsCollection,
  todosCollection,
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

/** The parts of an explain() plan stage this file reads. */
type PlanStage = {
  stage?: unknown;
  indexName?: string;
  inputStage?: PlanStage;
  queryPlan?: PlanStage;
  inputStages?: PlanStage[];
};

// Name of the index the winning plan uses, or undefined for a collection scan.
function winningIndexName(explain: Document): string | undefined {
  const { queryPlanner } = explain as { queryPlanner: { winningPlan: PlanStage } };
  const stack: PlanStage[] = [queryPlanner.winningPlan];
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
    const explain = await invitesCollection().find({ createdBy }).sort({ createdAt: -1 }).explain("queryPlanner");
    expect(winningIndexName(explain)).toBe("createdBy_1_createdAt_-1");
  });

  it("starts every domain-data index with userId", async () => {
    const domainCollections = [
      bucketsCollection(),
      todosCollection(),
      recipesCollection(),
      mealPlansCollection(),
      profilesCollection(),
      purchaseEventsCollection(),
      purchaseItemsCollection(),
      itemSettingsCollection(),
      taskCompletionsCollection(),
      cartRunsCollection(),
    ];
    for (const collection of domainCollections) {
      const indexes = await collection.indexes();
      const userScoped = indexes.filter((index) => Object.keys(index.key)[0] === "userId");
      expect(userScoped.length, collection.collectionName).toBeGreaterThan(0);
    }
    expect(await findIndex(bucketsCollection(), { userId: 1, sortOrder: 1 })).toBeDefined();
    expect(await findIndex(todosCollection(), { userId: 1, priorityOrder: 1 })).toBeDefined();
    expect(await findIndex(todosCollection(), { userId: 1, isFlagged: 1, priorityOrder: 1 })).toBeDefined();
    expect(await findIndex(todosCollection(), { userId: 1, status: 1, dueDate: 1 })).toBeDefined();
    expect(await findIndex(recipesCollection(), { userId: 1, createdAt: -1 })).toBeDefined();
    expect(await findIndex(mealPlansCollection(), { userId: 1, weekOf: 1, dayOfWeek: 1, slot: 1 })).toBeDefined();
    expect(await findIndex(mealPlansCollection(), { userId: 1, recipeId: 1, weekOf: 1 })).toBeDefined();
  });

  it("makes bucket names unique per user, case-insensitively, but not across users", async () => {
    const index = await findIndex(bucketsCollection(), { userId: 1, name: 1 });
    expect(index).toMatchObject({
      name: "userId_name_ci_unique",
      unique: true,
      collation: { locale: "en", strength: 2 },
    });

    const userId = new ObjectId();
    const now = new Date();
    const bucket = (owner: ObjectId, name: string) => ({
      userId: owner,
      name,
      type: "general" as const,
      color: "#000000",
      sortOrder: 0,
      archivedAt: null,
      system: null,
      createdAt: now,
      updatedAt: now,
    });
    await bucketsCollection().insertOne(bucket(userId, "Groceries"));
    await expect(bucketsCollection().insertOne(bucket(userId, "groceries"))).rejects.toMatchObject({
      code: DUPLICATE_KEY,
    });
    await expect(bucketsCollection().insertOne(bucket(new ObjectId(), "groceries"))).resolves.toBeDefined();
  });

  it("serves a user's todo list from the userId index", async () => {
    const userId = new ObjectId();
    const now = new Date();
    await todosCollection().insertOne({
      userId,
      title: "Todo",
      notes: null,
      bucketId: null,
      status: "active",
      isFlagged: false,
      source: "manual",
      dueDate: null,
      priorityOrder: 0,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    });
    const explain = await todosCollection().find({ userId }).sort({ priorityOrder: 1 }).explain("queryPlanner");
    expect(winningIndexName(explain)).toBe("userId_1_priorityOrder_1");
  });

  it("serves the completion effects sweep from a partial index of the todos with effects pending", async () => {
    expect(await findIndex(todosCollection(), { effectsPendingSince: 1 })).toMatchObject({
      partialFilterExpression: { effectsPendingSince: { $type: "date" } },
    });
    const now = new Date();
    await todosCollection().insertOne({
      userId: new ObjectId(),
      title: "Todo",
      notes: null,
      bucketId: null,
      status: "completed",
      isFlagged: false,
      source: "manual",
      dueDate: null,
      priorityOrder: 0,
      completedAt: now,
      effectsPendingSince: now,
      createdAt: now,
      updatedAt: now,
    });
    // The query runPendingEffects sends.
    const explain = await todosCollection()
      .find({ effectsPendingSince: { ...pendingEffectsFilter.effectsPendingSince, $lt: new Date() } })
      .explain("queryPlanner");
    expect(winningIndexName(explain)).toBe("effectsPendingSince_1");
  });

  it("keeps one profile per user", async () => {
    expect(await findIndex(profilesCollection(), { userId: 1 })).toMatchObject({ unique: true });
    const userId = new ObjectId();
    const now = new Date();
    await profilesCollection().insertOne({ userId, createdAt: now, updatedAt: now });
    await expect(profilesCollection().insertOne({ userId, createdAt: now, updatedAt: now })).rejects.toMatchObject({
      code: DUPLICATE_KEY,
    });
  });

  it("keeps one purchase event per occurrence, per user", async () => {
    expect(await findIndex(purchaseEventsCollection(), { userId: 1, occurrenceKey: 1 })).toMatchObject({
      unique: true,
    });
    expect(await findIndex(purchaseEventsCollection(), { userId: 1, itemKey: 1, at: 1 })).toBeDefined();
    expect(await findIndex(purchaseEventsCollection(), { userId: 1, "signals.ref": 1 })).toBeDefined();
    expect(await findIndex(purchaseEventsCollection(), { userId: 1, baseItemKey: 1 })).toBeDefined();
    const event = (userId: ObjectId) => ({
      userId,
      occurrenceKey: "week:2026-11-23:milk",
      itemKey: "milk",
      baseItemKey: "milk",
      rawText: "Milk",
      upc: null,
      brand: null,
      description: null,
      quantity: null,
      signals: [{ source: "taskCompleted" as const, ref: "task", at: new Date() }],
      strongestSource: "taskCompleted" as const,
      at: new Date(),
      rev: 1,
      updatedAt: new Date(),
      projectedAt: null,
    });
    const userId = new ObjectId();
    await purchaseEventsCollection().insertOne(event(userId));
    await purchaseEventsCollection().insertOne(event(new ObjectId()));
    await expect(purchaseEventsCollection().insertOne(event(userId))).rejects.toMatchObject({ code: DUPLICATE_KEY });

    // The projection sweep's query, across all users.
    const explain = await purchaseEventsCollection()
      .find({ projectedAt: null, updatedAt: { $lt: new Date() } })
      .explain("queryPlanner");
    expect(winningIndexName(explain)).toBe("projectedAt_1");
    // Withdrawing a signal finds its event by what sent it.
    const byRef = await purchaseEventsCollection().find({ userId, "signals.ref": "task" }).explain("queryPlanner");
    expect(winningIndexName(byRef)).toBe("userId_1_signals.ref_1");
  });

  it("keeps one purchase item and one item setting per user per item", async () => {
    const userId = new ObjectId();
    const now = new Date();
    const item = { userId, itemKey: "milk", totalPurchases: 0, seq: 1, computedAt: now };
    await purchaseItemsCollection().insertOne({ ...item });
    await expect(purchaseItemsCollection().insertOne({ ...item })).rejects.toMatchObject({ code: DUPLICATE_KEY });

    const setting = { userId, itemKey: "milk", createdAt: now, updatedAt: now };
    await itemSettingsCollection().insertOne({ ...setting });
    await expect(itemSettingsCollection().insertOne({ ...setting })).rejects.toMatchObject({ code: DUPLICATE_KEY });
    await itemSettingsCollection().insertOne({ ...setting, userId: new ObjectId() });
  });

  it("keeps one completion per task, finds a title's recent ones, and lets them go after 180 days", async () => {
    expect(await findIndex(taskCompletionsCollection(), { userId: 1, todoId: 1 })).toMatchObject({ unique: true });
    expect(await findIndex(taskCompletionsCollection(), { userId: 1, titleKey: 1, completedAt: 1 })).toBeDefined();
    expect(await findIndex(taskCompletionsCollection(), { completedAt: 1 })).toMatchObject({
      expireAfterSeconds: TASK_COMPLETION_TTL_SECONDS,
    });
    expect(TASK_COMPLETION_TTL_SECONDS).toBe(180 * 24 * 60 * 60);

    const userId = new ObjectId();
    const row = {
      userId,
      todoId: new ObjectId(),
      titleKey: "water plants",
      day: "2026-11-25",
      completedAt: new Date(),
    };
    await taskCompletionsCollection().insertOne({ ...row });
    await expect(taskCompletionsCollection().insertOne({ ...row })).rejects.toMatchObject({ code: DUPLICATE_KEY });
  });

  it("keeps one Kroger usage row per day per endpoint, and lets them go after 35 days", async () => {
    expect(await findIndex(krogerUsageCollection(), { day: 1, endpoint: 1 })).toMatchObject({ unique: true });
    expect(await findIndex(krogerUsageCollection(), { createdAt: 1 })).toMatchObject({
      expireAfterSeconds: KROGER_USAGE_TTL_SECONDS,
    });
    expect(KROGER_USAGE_TTL_SECONDS).toBe(35 * 24 * 60 * 60);
    const row = { day: "2026-12-02", endpoint: "products" as const, count: 1, createdAt: new Date() };
    await krogerUsageCollection().insertOne({ ...row });
    await expect(krogerUsageCollection().insertOne({ ...row })).rejects.toMatchObject({ code: DUPLICATE_KEY });
  });

  it("keeps one Kroger sign-in per user", async () => {
    expect(await findIndex(krogerTokensCollection(), { userId: 1 })).toMatchObject({ unique: true });
    const userId = new ObjectId();
    const now = new Date();
    const row = {
      userId,
      accessTokenEnc: "v1.a.b.c",
      refreshTokenEnc: "v1.d.e.f",
      accessTokenExpiresAt: now,
      status: "linked" as const,
      linkedAt: now,
      refreshedAt: null,
      updatedAt: now,
    };
    await krogerTokensCollection().insertOne({ ...row });
    await expect(krogerTokensCollection().insertOne({ ...row })).rejects.toMatchObject({ code: DUPLICATE_KEY });
    await krogerTokensCollection().insertOne({ ...row, userId: new ObjectId() });
    const explain = await krogerTokensCollection().find({ userId }).explain("queryPlanner");
    expect(winningIndexName(explain)).toBe("userId_1");
  });

  it("keeps one pending Kroger sign-in per user and per state, and lets them go after 15 minutes", async () => {
    expect(await findIndex(krogerSignInsCollection(), { userId: 1 })).toMatchObject({ unique: true });
    expect(await findIndex(krogerSignInsCollection(), { stateHash: 1 })).toMatchObject({ unique: true });
    expect(await findIndex(krogerSignInsCollection(), { createdAt: 1 })).toMatchObject({
      expireAfterSeconds: KROGER_SIGN_IN_TTL_SECONDS,
    });
    // The TTL monitor runs about once a minute, so the index outlasts the age the callback checks.
    expect(KROGER_SIGN_IN_TTL_SECONDS).toBe(15 * 60);
    expect(KROGER_SIGN_IN_MAX_AGE_MS).toBe(10 * 60 * 1000);
    const row = {
      userId: new ObjectId(),
      stateHash: "a".repeat(64),
      verifierEnc: "v1.a.b.c",
      returnTo: "cart" as const,
      createdAt: new Date(),
    };
    await krogerSignInsCollection().insertOne({ ...row });
    await expect(krogerSignInsCollection().insertOne({ ...row, stateHash: "b".repeat(64) })).rejects.toMatchObject({
      code: DUPLICATE_KEY,
    });
    await expect(krogerSignInsCollection().insertOne({ ...row, userId: new ObjectId() })).rejects.toMatchObject({
      code: DUPLICATE_KEY,
    });
  });

  it("keeps one model usage row per month per user and one for the app, and lets them go after 400 days", async () => {
    expect(await findIndex(llmUsageCollection(), { month: 1, userId: 1 })).toMatchObject({ unique: true });
    expect(await findIndex(llmUsageCollection(), { createdAt: 1 })).toMatchObject({
      expireAfterSeconds: LLM_USAGE_TTL_SECONDS,
    });
    expect(LLM_USAGE_TTL_SECONDS).toBe(400 * 24 * 60 * 60);
    const at = new Date();
    const row = {
      month: "2026-12",
      calls: {},
      inputTokens: 0,
      outputTokens: 0,
      costMicros: 0,
      createdAt: at,
      updatedAt: at,
    };
    const userId = new ObjectId();
    await llmUsageCollection().insertOne({ ...row, userId });
    await expect(llmUsageCollection().insertOne({ ...row, userId })).rejects.toMatchObject({ code: DUPLICATE_KEY });
    // The app's total is one row a month too.
    await llmUsageCollection().insertOne({ ...row, userId: null });
    await expect(llmUsageCollection().insertOne({ ...row, userId: null })).rejects.toMatchObject({
      code: DUPLICATE_KEY,
    });
  });

  it("finds a user's newest meal idea batches, and lets batches go after a year", async () => {
    expect(await findIndex(mealIdeaBatchesCollection(), { userId: 1, createdAt: -1 })).toBeDefined();
    expect(await findIndex(mealIdeaBatchesCollection(), { createdAt: 1 })).toMatchObject({
      expireAfterSeconds: MEAL_IDEA_BATCH_TTL_SECONDS,
    });
    expect(MEAL_IDEA_BATCH_TTL_SECONDS).toBe(365 * 24 * 60 * 60);
  });

  it("keeps one open cart run per user, finds recent sends and pending effects, and lets runs go at expiresAt", async () => {
    expect(await findIndex(cartRunsCollection(), { userId: 1, createdAt: -1 })).toBeDefined();
    expect(await findIndex(cartRunsCollection(), { userId: 1, sendStartedAt: -1 })).toBeDefined();
    expect(await findIndex(cartRunsCollection(), { userId: 1 })).toMatchObject({
      unique: true,
      partialFilterExpression: { open: true },
    });
    expect(await findIndex(cartRunsCollection(), { effectsPendingSince: 1 })).toMatchObject({
      partialFilterExpression: { effectsPendingSince: { $type: "date" } },
    });
    expect(await findIndex(cartRunsCollection(), { expiresAt: 1 })).toMatchObject({ expireAfterSeconds: 0 });

    const userId = new ObjectId();
    const now = new Date();
    const run = (open: boolean): CartRunDocument => ({
      _id: new ObjectId(),
      userId,
      ...(open ? { open: true as const } : {}),
      status: open ? "needsApproval" : "sentToCart",
      buildId: new ObjectId(),
      heartbeatAt: now,
      weekIso: "2026-12-14",
      locationId: "00000001",
      includeOtherStores: false,
      leftOut: 0,
      lines: [],
      sourceHash: null,
      builtAt: now,
      pricesAsOf: now,
      failure: null,
      createdAt: now,
      updatedAt: now,
      // A day ahead: the TTL monitor, every 60 seconds, would take an expired run mid-test.
      expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
    });
    await cartRunsCollection().insertOne(run(true));
    await expect(cartRunsCollection().insertOne(run(true))).rejects.toMatchObject({ code: 11000 });
    // Sent runs aren't open, so a user keeps any number of them beside the open one.
    await cartRunsCollection().insertMany([run(false), run(false)]);
    await cartRunsCollection().insertOne({ ...run(true), userId: new ObjectId() });
    expect(await cartRunsCollection().countDocuments({ userId })).toBe(3);
  });

  it("puts no TTL on invites, so expired rows stay for the admin list", async () => {
    const indexes = await invitesCollection().indexes();
    expect(indexes.some((index) => index.expireAfterSeconds !== undefined)).toBe(false);
  });
});

describe("revokeUserSessions", () => {
  it("revokes only the user's sessions, not other users'", async () => {
    const userId = new ObjectId();
    const otherId = new ObjectId();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 60_000);
    await sessionsCollection().insertMany([
      { token: "mine", userId, createdAt: now, expiresAt },
      { token: "other", userId: otherId, createdAt: now, expiresAt },
    ]);

    await expect(revokeUserSessions(userId)).resolves.toBe(1);

    const remaining = await sessionsCollection().find().toArray();
    expect(remaining.map((session) => session.token).sort()).toEqual(["other"]);
  });
});
