import type { FastifyInstance } from "fastify";
import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { emptyProfile, PRODUCT_TYPE_RULES_MAX, type Profile } from "@todo-app/shared/profile";

import { profilesCollection } from "../src/db/collections";
import { getDb } from "../src/db/mongo";
import { mapProfile } from "../src/modules/profile/mapper";
import { getProfile } from "../src/modules/profile/service";
import { createUserSession, originHeaders, resetDb, startTestServer, stopTestServer } from "./helpers/server";

let app: FastifyInstance;
let cookies: Record<string, string>;
let userId: ObjectId;

beforeAll(async () => {
  app = await startTestServer();
});

afterAll(async () => {
  await stopTestServer();
});

beforeEach(async () => {
  await resetDb();
  ({ cookies, userId } = await createUserSession(app));
});

function get() {
  return app.inject({ method: "GET", url: "/api/profile", cookies });
}

function patch(payload: Record<string, unknown>) {
  return app.inject({ method: "PATCH", url: "/api/profile", headers: originHeaders, cookies, payload });
}

const pasta = {
  productTypeKey: "pasta",
  require: ["glutenFree"],
  preferTags: [],
  preferBrands: ["Barilla"],
  avoidTags: [],
  avoidBrands: ["Kraft"],
  qualityTier: null,
};

describe("GET /api/profile", () => {
  it("needs a session", async () => {
    expect((await app.inject({ method: "GET", url: "/api/profile" })).statusCode).toBe(401);
  });

  it("gives the defaults to a user with no profile, and writes nothing", async () => {
    const response = await get();

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(emptyProfile());
    expect(await profilesCollection().countDocuments()).toBe(0);
  });
});

describe("PATCH /api/profile", () => {
  it("saves rules and settings, normalized, and gives them back", async () => {
    const response = await patch({
      productTypeRules: [
        {
          productTypeKey: "Pastas",
          require: ["glutenFree", "glutenFree"],
          preferBrands: [" Barilla", "barilla"],
          avoidBrands: ["Kraft"],
        },
        { productTypeKey: "*", preferTags: ["organic"] },
      ],
      defaultQualityTier: "storeBrand",
      servingsDefault: 4,
      weeknightTimeBudgetMinutes: 30,
    });

    expect(response.statusCode, response.body).toBe(200);
    const saved = response.json<Profile>();
    expect(saved).toMatchObject({
      productTypeRules: [pasta, { productTypeKey: "*", preferTags: ["organic"], require: [], qualityTier: null }],
      defaultQualityTier: "storeBrand",
      servingsDefault: 4,
      weeknightTimeBudgetMinutes: 30,
      neverSuggest: [],
      forgottenTastes: [],
    });
    expect(saved).not.toHaveProperty("likes");
    expect(saved.updatedAt).not.toBeNull();
    expect((await get()).json()).toEqual(saved);
  });

  it("keeps the fields a save leaves out, and replaces the rules as a whole list", async () => {
    await patch({ productTypeRules: [pasta, { productTypeKey: "rice", qualityTier: "organic" }], servingsDefault: 2 });

    const response = await patch({ productTypeRules: [{ productTypeKey: "rice", qualityTier: "nameBrand" }] });

    expect(response.json<Profile>()).toMatchObject({
      productTypeRules: [{ productTypeKey: "rice", qualityTier: "nameBrand" }],
      servingsDefault: 2,
    });
    expect(await profilesCollection().countDocuments({ userId })).toBe(1);
  });

  it("makes one profile when two first saves land at once", async () => {
    const responses = await Promise.all([patch({ servingsDefault: 2 }), patch({ weeknightTimeBudgetMinutes: 20 })]);

    expect(responses.map((response) => response.statusCode)).toEqual([200, 200]);
    expect(await profilesCollection().countDocuments({ userId })).toBe(1);
    expect((await get()).json<Profile>()).toMatchObject({ servingsDefault: 2, weeknightTimeBudgetMinutes: 20 });
  });

  it("clears a setting set to null", async () => {
    await patch({ defaultQualityTier: "organic", weeknightTimeBudgetMinutes: 45 });

    const response = await patch({ defaultQualityTier: null });

    expect(response.json<Profile>()).toMatchObject({ defaultQualityTier: null, weeknightTimeBudgetMinutes: 45 });
  });

  it("turns Kroger off and on again, keeping the chosen store", async () => {
    await profilesCollection().insertOne({ userId, krogerLocationId: "00000001", createdAt: new Date() });

    const off = await patch({ krogerOptOut: true });

    expect(off.statusCode, off.body).toBe(200);
    expect(off.json<Profile>()).toMatchObject({ krogerOptOut: true, krogerLocationId: "00000001" });
    expect((await patch({ krogerOptOut: false })).json<Profile>()).toMatchObject({
      krogerOptOut: false,
      krogerLocationId: "00000001",
    });
  });

  it("refuses a krogerOptOut that isn't true or false", async () => {
    const response = await patch({ krogerOptOut: "yes" });

    expect(response.statusCode).toBe(400);
    expect(await profilesCollection().countDocuments()).toBe(0);
  });

  it("refuses an invalid rule with the shared validator's message on its field", async () => {
    const response = await patch({
      productTypeRules: [{ productTypeKey: "pasta", preferBrands: ["Barilla"], avoidBrands: ["barilla"] }],
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      message: "Invalid request",
      issues: [{ path: "productTypeRules.0.avoidBrands", message: "barilla can't be both preferred and avoided" }],
    });
    expect(await profilesCollection().countDocuments()).toBe(0);
  });

  it("says which rule failed", async () => {
    const response = await patch({
      productTypeRules: [pasta, { productTypeKey: "rice", require: ["glutenFree"], avoidTags: ["glutenFree"] }],
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      issues: [{ path: "productTypeRules.1.avoidTags", message: "Gluten-free can't be both wanted and avoided" }],
    });
  });

  it("writes nothing for an empty save", async () => {
    const first = await patch({});

    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual(emptyProfile());
    expect(await profilesCollection().countDocuments()).toBe(0);

    const saved = (await patch({ servingsDefault: 2 })).json<Profile>();
    expect((await patch({})).json()).toEqual(saved);
  });

  it.each([
    ["a second rule for one type", { productTypeRules: [pasta, { ...pasta, productTypeKey: "Pastas" }] }],
    [
      "a quality tier on the all-products rule",
      { productTypeRules: [{ productTypeKey: "*", qualityTier: "organic" }] },
    ],
    ["a rule that does nothing", { productTypeRules: [{ productTypeKey: "pasta" }] }],
    ["a type that names nothing", { productTypeRules: [{ productTypeKey: "3", require: ["vegan"] }] }],
    ["likes", { likes: { ingredients: [{ key: "basil", weight: 1 }], cuisines: [], proteins: [] } }],
    ["dislikes", { dislikes: [] }],
    ["forgotten tastes", { forgottenTastes: [] }],
    ["the never-suggest list", { neverSuggest: [] }],
    ["servings out of range", { servingsDefault: 0 }],
    ["a time budget out of range", { weeknightTimeBudgetMinutes: 500 }],
    ["an unknown tier", { defaultQualityTier: "fancy" }],
  ])("refuses %s", async (_, payload) => {
    expect((await patch(payload)).statusCode).toBe(400);
  });

  it("needs the Origin check like every other write", async () => {
    const response = await app.inject({
      method: "PATCH",
      url: "/api/profile",
      cookies,
      payload: { servingsDefault: 2 },
    });
    expect(response.statusCode).toBe(403);
  });
});

describe("a stored profile with old or malformed values", () => {
  it("leaves out a rule that fails the schema, or repeats a type, and defaults a bad setting", async () => {
    const now = new Date();
    await getDb()
      .collection("profiles")
      .insertOne({
        userId,
        productTypeRules: [
          pasta,
          {
            productTypeKey: "rice",
            require: ["keto"],
            preferTags: [],
            preferBrands: [],
            avoidTags: [],
            avoidBrands: [],
            qualityTier: null,
          },
          { ...pasta, preferBrands: [] },
          "not a rule",
        ],
        servingsDefault: 0,
        weeknightTimeBudgetMinutes: 30,
        createdAt: now,
        updatedAt: now,
      });
    const skipped: string[] = [];

    const profile = await getProfile(userId, ({ kind }) => skipped.push(kind));

    expect(profile).toMatchObject({
      productTypeRules: [pasta],
      servingsDefault: null,
      weeknightTimeBudgetMinutes: 30,
      defaultQualityTier: null,
    });
    expect(skipped.sort()).toEqual(["profile rule 1", "profile rule 2", "profile rule 3", "profile servingsDefault"]);
    expect((await get()).statusCode).toBe(200);
  });

  it("ignores the likes and dislikes Phase 4 stored (none was ever written)", async () => {
    await getDb()
      .collection("profiles")
      .insertOne({
        userId,
        likes: { ingredients: [{ key: "basil", weight: 1 }], cuisines: [], proteins: [] },
        dislikes: [{ key: "fennel", weight: -1 }],
        createdAt: new Date(),
      });
    const skipped: string[] = [];

    const profile = await getProfile(userId, ({ kind }) => skipped.push(kind));

    expect(profile).toEqual(emptyProfile());
    expect(skipped).toEqual([]);
    expect((await get()).body).not.toContain("basil");
  });

  it("reads each forgotten taste on its own, reporting and leaving out a bad one", () => {
    const at = new Date("2026-12-01T00:00:00.000Z");
    const skipped: string[] = [];

    const profile = mapProfile(
      {
        _id: new ObjectId(),
        userId,
        forgottenTastes: [
          // Undo's own fields aren't sent.
          { kind: "ingredient", key: "chicken thigh", at, previousAt: at, withProteins: ["chicken"] },
          { kind: "flavour", key: "smoky", at },
          { kind: "cuisine", key: "thai", at: new Date(NaN) },
          { kind: "protein", key: "pork", at: "2026-12-01" },
          "not a taste",
          null,
          // A full ISO string isn't a Date: the write's cap wouldn't count it, so it isn't read either.
          { kind: "cuisine", key: "greek", at: at.toISOString() },
        ] as never,
        createdAt: new Date(),
      },
      ({ kind }) => skipped.push(kind),
    );

    expect(profile.forgottenTastes).toEqual([{ kind: "ingredient", key: "chicken thigh", at: at.toISOString() }]);
    expect(skipped).toEqual([
      "profile forgottenTaste 1",
      "profile forgottenTaste 2",
      "profile forgottenTaste 3",
      "profile forgottenTaste 4",
      "profile forgottenTaste 5",
      "profile forgottenTaste 6",
    ]);
    expect(
      mapProfile({ _id: new ObjectId(), userId, forgottenTastes: {} as never, createdAt: new Date() }, ({ kind }) =>
        skipped.push(kind),
      ).forgottenTastes,
    ).toEqual([]);
    expect(skipped.at(-1)).toBe("profile forgottenTastes");
  });

  it("reads a missing krogerOptOut as false, and reports and defaults one that isn't a boolean", async () => {
    await getDb().collection("profiles").insertOne({ userId, krogerOptOut: "no", createdAt: new Date() });
    const skipped: string[] = [];

    expect((await getProfile(userId, ({ kind }) => skipped.push(kind))).krogerOptOut).toBe(false);
    expect(skipped).toEqual(["profile krogerOptOut"]);
    expect(mapProfile({ _id: new ObjectId(), userId, createdAt: new Date() }, () => {}).krogerOptOut).toBe(false);
  });

  it("keeps the first 100 rules of more than a profile holds", async () => {
    const rules = Array.from({ length: PRODUCT_TYPE_RULES_MAX + 2 }, (_, index) => ({
      ...pasta,
      productTypeKey: `type ${index}`,
    }));
    await getDb()
      .collection("profiles")
      .insertOne({ userId, productTypeRules: rules, createdAt: new Date(), updatedAt: new Date() });
    const skipped: string[] = [];

    const profile = await getProfile(userId, ({ kind }) => skipped.push(kind));

    expect(profile.productTypeRules).toEqual(rules.slice(0, PRODUCT_TYPE_RULES_MAX));
    expect(skipped).toEqual([`profile rule ${PRODUCT_TYPE_RULES_MAX}`, `profile rule ${PRODUCT_TYPE_RULES_MAX + 1}`]);
    expect((await get()).statusCode).toBe(200);
  });

  it("reports rules that aren't a list", async () => {
    const now = new Date();
    await getDb()
      .collection("profiles")
      .insertOne({ userId, productTypeRules: {}, servingsDefault: 3, createdAt: now, updatedAt: now });
    const skipped: string[] = [];

    const profile = await getProfile(userId, ({ kind }) => skipped.push(kind));

    expect(profile).toEqual({ ...emptyProfile(), servingsDefault: 3, updatedAt: now.toISOString() });
    expect(skipped).toEqual(["profile productTypeRules"]);
    expect((await get()).statusCode).toBe(200);
  });

  it("reports an updatedAt that isn't a valid date, and gives null", () => {
    // Mongo stores an invalid Date as the epoch, so this one is mapped directly.
    const skipped: string[] = [];

    const profile = mapProfile(
      { _id: new ObjectId(), userId, createdAt: new Date(), updatedAt: new Date(NaN) },
      ({ kind }) => skipped.push(kind),
    );

    expect(profile).toEqual(emptyProfile());
    expect(skipped).toEqual(["profile updatedAt"]);
  });
});
