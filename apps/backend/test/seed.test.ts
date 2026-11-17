import type { FastifyInstance } from "fastify";
import { Collection, ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { ListMealPlanEntriesResponse, ListRecipesResponse } from "@todo-app/shared";

import { getDb } from "../src/db/mongo";
import { mealPlansCollection, recipesCollection, usersCollection } from "../src/db/collections";
import { seedMealPlanningData } from "../src/db/seed";
import { activateSignup, adminExists, createAdminUser, deletePendingUser } from "../src/modules/users/service";
import { originalCollectionMethod } from "./helpers/collection-methods";
import {
  TEST_PASSWORD,
  cookiesOf,
  createUserSession,
  insertTestUser,
  originHeaders,
  resetDb,
  startTestServer,
  stopTestServer,
} from "./helpers/server";

/**
 * Sample recipes and a sample week are seeded per user as an account is
 * created (T10), not globally at boot. Both paths seed: signup activation and
 * the create-admin bootstrap. Seeding happens before the account is usable, so
 * a failure never leaves an active account half set up.
 */

let app: FastifyInstance;

const SEEDED_RECIPES = 6;
const SEEDED_ENTRIES = 8;

beforeAll(async () => {
  app = await startTestServer();
});

afterAll(async () => {
  await stopTestServer();
});

beforeEach(async () => {
  await resetDb();
});

/**
 * Make every meal-plan insert fail (a document validator nothing passes) for
 * the duration of `run`, so the seed fails after its recipes are written.
 */
async function withMealPlanInsertsFailing(run: () => Promise<void>): Promise<void> {
  await getDb().command({ collMod: "mealPlans", validator: { $expr: false }, validationAction: "error" });
  try {
    await run();
  } finally {
    await getDb().command({ collMod: "mealPlans", validator: {} });
  }
}

async function counts(userId: ObjectId) {
  return {
    recipes: await recipesCollection().countDocuments({ userId }),
    entries: await mealPlansCollection().countDocuments({ userId }),
  };
}

describe("per-user sample data", () => {
  it("is empty at boot: nothing is seeded until a user is activated", async () => {
    expect(await recipesCollection().countDocuments()).toBe(0);
    expect(await mealPlansCollection().countDocuments()).toBe(0);
  });

  it("seeds a signup when it is activated, and only once", async () => {
    const userId = await insertTestUser({ status: "pending" });

    expect(await activateSignup(userId)).toBe("activated");
    expect(await counts(userId)).toEqual({ recipes: SEEDED_RECIPES, entries: SEEDED_ENTRIES });

    expect(await activateSignup(userId)).toBe("already-active");
    await seedMealPlanningData(userId);
    expect(await counts(userId)).toEqual({ recipes: SEEDED_RECIPES, entries: SEEDED_ENTRIES });
  });

  it("seeds the bootstrapped admin, who then sees the recipes through the API", async () => {
    const result = await createAdminUser({ email: "owner@example.com", displayName: "Owner", password: TEST_PASSWORD });
    if (!result.ok) throw new Error(result.reason);
    expect(await counts(result.user._id)).toEqual({ recipes: SEEDED_RECIPES, entries: SEEDED_ENTRIES });

    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: originHeaders,
      remoteAddress: "10.251.0.1",
      payload: { email: "owner@example.com", password: TEST_PASSWORD },
    });
    expect(login.statusCode).toBe(200);
    const recipes = await app.inject({ method: "GET", url: "/api/recipes", cookies: cookiesOf(login) });
    expect(recipes.json<ListRecipesResponse>().recipes).toHaveLength(SEEDED_RECIPES);
  });

  it("gives each user their own copy, and the sample week points only at their own recipes", async () => {
    const first = await insertTestUser({ status: "pending" });
    const second = await insertTestUser({ status: "pending" });
    await activateSignup(first);
    await activateSignup(second);

    for (const userId of [first, second]) {
      expect(await counts(userId)).toEqual({ recipes: SEEDED_RECIPES, entries: SEEDED_ENTRIES });
      const ownRecipeIds = new Set(
        (await recipesCollection().find({ userId }).toArray()).map((recipe) => recipe._id.toHexString()),
      );
      const entries = await mealPlansCollection().find({ userId }).toArray();
      expect(entries.every((entry) => ownRecipeIds.has(entry.recipeId.toHexString()))).toBe(true);
    }
  });

  it("fills in a partial seed on a re-run instead of skipping it", async () => {
    const userId = new ObjectId();
    await withMealPlanInsertsFailing(async () => {
      await expect(seedMealPlanningData(userId)).rejects.toThrow();
    });
    expect(await counts(userId)).toEqual({ recipes: SEEDED_RECIPES, entries: 0 });

    await seedMealPlanningData(userId);
    expect(await counts(userId)).toEqual({ recipes: SEEDED_RECIPES, entries: SEEDED_ENTRIES });
  });

  it("is safe to run concurrently for the same user", async () => {
    const userId = new ObjectId();
    await Promise.all([seedMealPlanningData(userId), seedMealPlanningData(userId), seedMealPlanningData(userId)]);
    expect(await counts(userId)).toEqual({ recipes: SEEDED_RECIPES, entries: SEEDED_ENTRIES });
  });

  it("leaves a signup pending when seeding fails, and a later activation finishes it", async () => {
    const userId = await insertTestUser({ status: "pending" });

    await withMealPlanInsertsFailing(async () => {
      await expect(activateSignup(userId)).rejects.toThrow();
    });
    expect((await usersCollection().findOne({ _id: userId }))?.status).toBe("pending");

    // What the recovery sweep does for a signup whose invite is spent.
    expect(await activateSignup(userId)).toBe("activated");
    expect(await counts(userId)).toEqual({ recipes: SEEDED_RECIPES, entries: SEEDED_ENTRIES });
  });

  it("deleting a pending signup also deletes anything seeded for it", async () => {
    const userId = await insertTestUser({ status: "pending" });
    await withMealPlanInsertsFailing(async () => {
      await expect(activateSignup(userId)).rejects.toThrow();
    });

    expect(await deletePendingUser(userId)).toBe(true);
    expect(await counts(userId)).toEqual({ recipes: 0, entries: 0 });
  });

  it("discards a partial seed for a signup deleted while it was being set up", async () => {
    const userId = await insertTestUser({ status: "pending" });
    const insertMany = originalCollectionMethod("insertMany");
    // The recovery sweep deletes the signup (discarding its setup) just
    // before the seed's recipes land; then the seed fails on the plan.
    const spy = vi.spyOn(Collection.prototype, "insertMany").mockImplementation(async function (
      this: Collection,
      ...args: unknown[]
    ) {
      if (this.collectionName === "recipes") {
        expect(await deletePendingUser(userId)).toBe(true);
      }
      return insertMany.apply(this, args);
    } as never);
    try {
      await withMealPlanInsertsFailing(async () => {
        await expect(activateSignup(userId)).rejects.toThrow();
      });
    } finally {
      spy.mockRestore();
    }

    expect(await counts(userId)).toEqual({ recipes: 0, entries: 0 });
  });

  it("creates no admin when seeding fails, so the bootstrap can be re-run", async () => {
    const input = { email: "owner@example.com", displayName: "Owner", password: TEST_PASSWORD };
    await withMealPlanInsertsFailing(async () => {
      await expect(createAdminUser(input)).rejects.toThrow();
    });
    expect(await adminExists()).toBe(false);
    expect(await recipesCollection().countDocuments()).toBe(0);

    const result = await createAdminUser(input);
    if (!result.ok) throw new Error(result.reason);
    expect(await counts(result.user._id)).toEqual({ recipes: SEEDED_RECIPES, entries: SEEDED_ENTRIES });
  });

  it("leaves no sample data behind when the admin's email is taken", async () => {
    await insertTestUser({ email: "owner@example.com" });
    const result = await createAdminUser({ email: "owner@example.com", displayName: "Owner", password: TEST_PASSWORD });

    expect(result).toEqual({ ok: false, reason: "email-taken" });
    expect(await recipesCollection().countDocuments()).toBe(0);
    expect(await mealPlansCollection().countDocuments()).toBe(0);
  });

  it("is not visible to a user who was never seeded", async () => {
    await activateSignup(await insertTestUser({ status: "pending" }));
    const other = await createUserSession(app);

    const recipes = await app.inject({ method: "GET", url: "/api/recipes", cookies: other.cookies });
    const entries = await app.inject({ method: "GET", url: "/api/meal-plans", cookies: other.cookies });

    expect(recipes.json<ListRecipesResponse>().recipes).toEqual([]);
    expect(entries.json<ListMealPlanEntriesResponse>().entries).toEqual([]);
  });
});
