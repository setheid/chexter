import { randomUUID } from "node:crypto";

import type { FastifyInstance } from "fastify";
import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  FORGOTTEN_TASTES_FULL_MESSAGE,
  FORGOTTEN_TASTES_MAX,
  TASTE_KEY_MAX_LENGTH,
  type LearnedTastesResponse,
} from "@todo-app/shared/learned-tastes";
import { NEVER_SUGGEST_MAX, type IdeaDraft, type MealIdeasResponse } from "@todo-app/shared/meal-ideas";
import type { Profile } from "@todo-app/shared/profile";

import { buildApp } from "../src/app";
import { itemSettingsCollection, mealIdeaBatchesCollection, profilesCollection } from "../src/db/collections";
import { FakeLlmClient } from "../src/lib/adapters/llm/fake";
import { FAKE_RESPONDERS } from "../src/lib/adapters/llm/fake-responders";
import { fakeIdeas } from "../src/lib/adapters/llm/fake-ideas";
import { CONTEXT_MARKER, type IdeaPromptContext } from "../src/modules/meal-ideas/prompts";
import { NEVER_SUGGEST_FULL_MESSAGE } from "../src/modules/meal-ideas/service";
import {
  createUserSession,
  originHeaders,
  resetDb,
  startTestServer,
  stopTestServer,
  type TestUserSession,
} from "./helpers/server";

/**
 * What Chexter has learned (Phase 6 T9): `/api/tastes` over the signals T6
 * stores, Forget and the never-suggest list, and what the idea writer's
 * prompt then says (from the fake model's call log).
 */

const URL = "/api/tastes";
const WEEK_OF = "2026-12-14T00:00:00.000Z";

let app: FastifyInstance;
let llm: FakeLlmClient;
let alice: TestUserSession;
let ipCounter = 0;

beforeAll(async () => {
  llm = new FakeLlmClient();
  app = await startTestServer({ llm, kroger: null });
});

afterAll(async () => {
  await stopTestServer();
});

beforeEach(async () => {
  await resetDb();
  llm.calls.length = 0;
  llm.respond("ideas", (request) => fakeIdeas(request));
  llm.respond("ideasRevision", FAKE_RESPONDERS.ideasRevision!);
  alice = await createUserSession(app);
});

function as(user: TestUserSession, instance: FastifyInstance = app) {
  const { cookies } = user;
  // Each request from its own address, so the API-wide limit never meets these tests.
  const remoteAddress = `10.61.${Math.floor(++ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`;
  return {
    get: (url: string) => instance.inject({ method: "GET", url, cookies, remoteAddress }),
    post: (url: string, payload: Record<string, unknown> = {}) =>
      instance.inject({ method: "POST", url, headers: originHeaders, cookies, payload, remoteAddress }),
    patch: (url: string, payload: Record<string, unknown>) =>
      instance.inject({ method: "PATCH", url, headers: originHeaders, cookies, payload, remoteAddress }),
    delete: (url: string, payload?: Record<string, unknown>) =>
      instance.inject({ method: "DELETE", url, headers: originHeaders, cookies, payload, remoteAddress }),
  };
}

async function read(user = alice): Promise<LearnedTastesResponse> {
  const response = await as(user).get(URL);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<LearnedTastesResponse>();
}

async function forget(kind: string, key: string, user = alice): Promise<LearnedTastesResponse> {
  const response = await as(user).post(`${URL}/forget`, { kind, key });
  expect(response.statusCode, response.body).toBe(200);
  return response.json<LearnedTastesResponse>();
}

const texts = (tastes: readonly { text: string }[]) => tastes.map((taste) => taste.text);
/** Each saved recipe gets a cuisine from the fake tagger, so its cuisine is a taste too; these leave it out. */
const notCuisines = <T extends { kind: string }>(tastes: readonly T[]) =>
  tastes.filter((taste) => taste.kind !== "cuisine");

async function saveRecipe(name: string, ingredients: string[], extra: Record<string, unknown> = {}) {
  const response = await as(alice).post("/api/recipes", {
    name,
    servings: 4,
    instructions: ["Cook"],
    ingredients: ingredients.map((ingredient) => ({ name: ingredient, quantity: "1", storeQuantity: "1 lb" })),
    ...extra,
  });
  expect(response.statusCode, response.body).toBe(201);
  return response.json<{ id: string }>();
}

async function plan(recipeId: string, dayOfWeek = "monday") {
  const response = await as(alice).post("/api/meal-plans", {
    recipeId,
    weekOf: WEEK_OF,
    dayOfWeek,
    slot: "dinner",
    servingsPlanned: 4,
  });
  expect(response.statusCode, response.body).toBe(201);
}

function draft(title: string, lines: string[], cuisine: IdeaDraft["cuisine"] = "american"): IdeaDraft {
  return {
    title,
    description: "A dinner.",
    cuisine,
    kind: "close",
    totalMinutes: 30,
    servings: 4,
    ingredients: lines.map((name) => ({ name, quantity: "1", storeQuantity: "1 lb", bulk: false })),
    steps: ["Cook."],
    anchors: [],
    why: "You might like it",
  };
}

/** A ready batch with these ideas, as the writer saves one; answers its id and the ideas' ids. */
async function insertBatch(userId: ObjectId, drafts: IdeaDraft[]): Promise<{ batchId: string; ideaIds: string[] }> {
  const _id = new ObjectId();
  const createdAt = new Date();
  const ideas = drafts.map((each) => ({
    ...each,
    id: randomUUID(),
    anchors: [],
    checks: [],
    feedback: null,
    savedRecipeId: null,
  }));
  await mealIdeaBatchesCollection().insertOne({
    _id,
    userId,
    status: "ready",
    createdAt,
    expiresAt: new Date(createdAt.getTime() + 7 * 24 * 60 * 60 * 1000),
    promptVersion: "test",
    saleContext: "off",
    explorationItems: [],
    ideas,
    failure: null,
    costMicros: 0,
  });
  return { batchId: _id.toHexString(), ideaIds: ideas.map((idea) => idea.id) };
}

async function feedback(batchId: string, ideaId: string, body: Record<string, unknown>) {
  const response = await as(alice).post(`/api/meal-ideas/${batchId}/ideas/${ideaId}/feedback`, body);
  expect(response.statusCode, response.body).toBe(200);
}

/** Asks for a batch and answers the context its `ideas` call sent. */
async function promptContext(): Promise<IdeaPromptContext> {
  const asked = await as(alice).post("/api/meal-ideas");
  expect(asked.statusCode, asked.body).toBe(202);
  await app.mealIdeas!.idle();
  expect((await as(alice).get("/api/meal-ideas")).json<MealIdeasResponse>().batch?.status).toBe("ready");
  const call = llm.calls.filter((each) => each.kind === "ideas").at(-1)!;
  const text = call.request.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
  const rest = text.slice(text.indexOf(CONTEXT_MARKER) + CONTEXT_MARKER.length).trimStart();
  const end = rest.indexOf("\n\n");
  return JSON.parse(end < 0 ? rest : rest.slice(0, end)) as IdeaPromptContext;
}

describe("GET /api/tastes", () => {
  it("is a 404 while the model is off", async () => {
    const off = buildApp({ llm: null, kroger: null });
    await off.ready();
    try {
      expect((await as(alice, off).get(URL)).statusCode).toBe(404);
      expect((await as(alice, off).post(`${URL}/forget`, { kind: "cuisine", key: "thai" })).statusCode).toBe(404);
      expect((await as(alice, off).delete(`${URL}/never-suggest`, { kind: "cuisine", key: "thai" })).statusCode).toBe(
        404,
      );
    } finally {
      await off.close();
    }
  });

  it("needs a session", async () => {
    expect((await app.inject({ method: "GET", url: URL })).statusCode).toBe(401);
  });

  it("has learned nothing from nothing", async () => {
    expect(await read()).toEqual({ likes: [], dislikes: [], neverSuggest: [] });
  });

  it("learns from recipes saved and meals planned, with the recipe's cuisine", async () => {
    const recipe = await saveRecipe("Thigh Tacos", ["chicken thighs", "salsa verde"], { cuisine: "mexican" });
    // One saved recipe isn't a like yet.
    expect((await read()).likes).toEqual([]);

    await plan(recipe.id);

    const { likes } = await read();
    expect(likes).toContainEqual({
      kind: "ingredient",
      key: "chicken thigh",
      label: "chicken thighs",
      text: "You often cook with chicken thighs",
    });
    expect(likes).toContainEqual({
      kind: "cuisine",
      key: "mexican",
      label: "Mexican",
      text: "Mexican dishes come up a lot",
    });
  });

  it("learns from an idea saved as a recipe, on its own", async () => {
    const { batchId, ideaIds } = await insertBatch(alice.userId, [
      draft("Salmon Bowls", ["salmon fillets"], "japanese"),
    ]);
    const saved = await as(alice).post("/api/recipes", {
      name: "Salmon Bowls",
      servings: 4,
      instructions: ["Cook."],
      ingredients: [{ name: "salmon fillets", quantity: "1", storeQuantity: "1 lb" }],
      fromIdea: { batchId, ideaId: ideaIds[0] },
    });
    expect(saved.statusCode, saved.body).toBe(201);

    expect(texts((await read()).likes)).toEqual(
      expect.arrayContaining(["You often cook with salmon fillets", "Japanese dishes come up a lot"]),
    );
  });

  it("learns from More like this", async () => {
    await saveRecipe("Pork Chops", ["pork chops"]);
    const { batchId, ideaIds } = await insertBatch(alice.userId, [draft("Pork Chop Skillet", ["pork chops"])]);
    expect(texts((await read()).likes)).not.toContain("You often cook with pork chops");

    await feedback(batchId, ideaIds[0], { kind: "moreLikeThis" });

    expect(texts((await read()).likes)).toContain("You often cook with pork chops");
  });

  it("learns from Not for me, and shows a never-suggested one only on the never list", async () => {
    const { batchId, ideaIds } = await insertBatch(alice.userId, [
      draft("Fennel Gratin", ["Fennel"], "french"),
      draft("Green Curry", ["eggplant"], "thai"),
    ]);

    await feedback(batchId, ideaIds[0], { kind: "notForMe", reason: "ingredient", trait: "fennel" });
    await feedback(batchId, ideaIds[1], { kind: "notForMe", reason: "cuisine", trait: "thai", never: true });

    expect(await read()).toEqual({
      likes: [],
      dislikes: [{ kind: "ingredient", key: "fennel", label: "fennel", text: "You've passed on fennel" }],
      neverSuggest: [{ kind: "cuisine", key: "thai", label: "Thai", text: "Thai dishes" }],
    });
  });

  it("names an item as the user does in Purchase history, else as a recipe line says it", async () => {
    const recipe = await saveRecipe("Thighs", ["Chicken Thighs"]);
    await plan(recipe.id);
    expect((await read()).likes.find((taste) => taste.key === "chicken thigh")?.label).toBe("chicken thighs");

    const named = await as(alice).patch("/api/items", { itemKey: "chicken thigh", displayName: "Bone-in thighs" });
    expect(named.statusCode, named.body).toBe(200);

    expect((await read()).likes.find((taste) => taste.key === "chicken thigh")?.text).toBe(
      "You often cook with bone-in thighs",
    );
  });

  it("leaves out a protein an ingredient in the same list stands for", async () => {
    const recipe = await saveRecipe("Thighs", ["chicken thighs"]);
    await plan(recipe.id);

    const { likes } = await read();
    expect(texts(notCuisines(likes))).toEqual(["You often cook with chicken thighs"]);
    // Still a taste the idea writer reads.
    expect((await promptContext()).likes).toEqual(expect.arrayContaining(["chicken thigh", "chicken"]));
  });

  it("shows plain chicken once, though it's both an ingredient and a protein", async () => {
    const recipe = await saveRecipe("Roast Chicken", ["chicken"]);
    await plan(recipe.id);

    const { likes } = await read();
    expect(likes.filter((taste) => taste.label === "chicken")).toEqual([
      { kind: "ingredient", key: "chicken", label: "chicken", text: "You often cook with chicken" },
    ]);
  });

  it("shows a protein no ingredient stands for", async () => {
    // Each pork item once (one signal each, no like); pork twice (a like).
    await saveRecipe("Chops", ["pork chops"]);
    await saveRecipe("Tenderloin", ["pork tenderloin"]);

    expect(notCuisines((await read()).likes)).toEqual([
      { kind: "protein", key: "pork", label: "pork", text: "You often cook with pork" },
    ]);
  });

  it("leaves a like on the never list out of the likes too", async () => {
    const recipe = await saveRecipe("Thighs", ["chicken thighs"]);
    await plan(recipe.id);
    await plan(recipe.id, "tuesday");
    const { batchId, ideaIds } = await insertBatch(alice.userId, [draft("Thigh Skillet", ["chicken thighs"])]);
    await feedback(batchId, ideaIds[0], {
      kind: "notForMe",
      reason: "ingredient",
      trait: "chicken thigh",
      never: true,
    });

    const tastes = await read();
    expect(texts(tastes.likes)).not.toContain("You often cook with chicken thighs");
    expect(tastes.neverSuggest.map((entry) => entry.text)).toEqual(["Chicken thighs"]);
  });
});

describe("POST /api/tastes/forget", () => {
  it("hides a taste, keeps it on the profile, and later signals bring it back", async () => {
    const recipe = await saveRecipe("Thighs", ["chicken thighs"]);
    await plan(recipe.id);
    expect(texts((await read()).likes)).toContain("You often cook with chicken thighs");

    const after = await forget("ingredient", "chicken thigh");

    // Its protein, which it stood for, goes with it rather than showing in its place.
    expect(notCuisines(after.likes)).toEqual([]);
    const profile = (await as(alice).get("/api/profile")).json<Profile>();
    expect(profile.forgottenTastes.map(({ kind, key }) => `${kind}:${key}`)).toEqual([
      "ingredient:chicken thigh",
      "protein:chicken",
    ]);
    expect(new Set(profile.forgottenTastes.map((taste) => taste.at)).size).toBe(1);
    expect(profile.updatedAt).toBeNull();

    await plan(recipe.id, "tuesday");
    expect(texts((await read()).likes)).not.toContain("You often cook with chicken thighs");
    await plan(recipe.id, "wednesday");
    expect(texts((await read()).likes)).toContain("You often cook with chicken thighs");
  });

  it("forgets a dislike too", async () => {
    const { batchId, ideaIds } = await insertBatch(alice.userId, [draft("Fennel Gratin", ["fennel"])]);
    await feedback(batchId, ideaIds[0], { kind: "notForMe", reason: "ingredient", trait: "fennel" });

    expect((await forget("ingredient", "fennel")).dislikes).toEqual([]);
  });

  it("forgets plain chicken as an ingredient and as a protein at once", async () => {
    const recipe = await saveRecipe("Roast Chicken", ["chicken"]);
    await plan(recipe.id);

    const after = await forget("ingredient", "chicken");

    expect(after.likes.filter((taste) => taste.label === "chicken")).toEqual([]);
    const { forgottenTastes } = (await as(alice).get("/api/profile")).json<Profile>();
    expect(forgottenTastes.map(({ kind, key }) => `${kind}:${key}`).sort()).toEqual([
      "ingredient:chicken",
      "protein:chicken",
    ]);
  });

  it("leaves a forgotten taste out of the next batch's prompt", async () => {
    const recipe = await saveRecipe("Thigh Tacos", ["chicken thighs"], { cuisine: "mexican" });
    await plan(recipe.id);
    expect((await promptContext()).likes).toEqual(expect.arrayContaining(["chicken thigh", "Mexican dishes"]));

    await forget("cuisine", "mexican");

    const context = await promptContext();
    expect(context.likes).toContain("chicken thigh");
    expect(context.likes).not.toContain("Mexican dishes");
  });

  it("moves a taste forgotten again to the newest end, with the new time", async () => {
    await forget("cuisine", "thai");
    await forget("cuisine", "greek");
    const first = (await as(alice).get("/api/profile")).json<Profile>().forgottenTastes;

    await forget("cuisine", "thai");

    const again = (await as(alice).get("/api/profile")).json<Profile>().forgottenTastes;
    expect(again.map((taste) => taste.key)).toEqual(["greek", "thai"]);
    expect(Date.parse(again[1].at)).toBeGreaterThanOrEqual(Date.parse(first[0].at));
  });

  it(`refuses a new one past ${FORGOTTEN_TASTES_MAX}, but takes one already there`, async () => {
    const at = new Date("2026-12-01T00:00:00.000Z");
    await profilesCollection().insertOne({
      userId: alice.userId,
      forgottenTastes: Array.from({ length: FORGOTTEN_TASTES_MAX }, (_, index) => ({
        kind: "ingredient" as const,
        key: `item ${index}`,
        at,
      })),
      createdAt: at,
    });

    const refused = await as(alice).post(`${URL}/forget`, { kind: "cuisine", key: "thai" });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ message: FORGOTTEN_TASTES_FULL_MESSAGE });

    await forget("ingredient", "item 0");
    const kept = (await as(alice).get("/api/profile")).json<Profile>().forgottenTastes;
    expect(kept).toHaveLength(FORGOTTEN_TASTES_MAX);
    expect(kept.at(-1)?.key).toBe("item 0");
  });

  it("forgets only a protein no ingredient stands for", async () => {
    await saveRecipe("Chops", ["pork chops"]);
    await saveRecipe("Tenderloin", ["pork tenderloin"]);

    expect(notCuisines((await forget("protein", "pork")).likes)).toEqual([]);
    expect((await as(alice).get("/api/profile")).json<Profile>().forgottenTastes.map((taste) => taste.key)).toEqual([
      "pork",
    ]);
  });

  it("refuses chicken's two entries with room for only one", async () => {
    const recipe = await saveRecipe("Roast Chicken", ["chicken"]);
    await plan(recipe.id);
    const at = new Date("2026-12-01T00:00:00.000Z");
    await profilesCollection().insertOne({
      userId: alice.userId,
      forgottenTastes: Array.from({ length: FORGOTTEN_TASTES_MAX - 1 }, (_, index) => ({
        kind: "ingredient" as const,
        key: `item ${index}`,
        at,
      })),
      createdAt: at,
    });

    expect((await as(alice).post(`${URL}/forget`, { kind: "ingredient", key: "chicken" })).statusCode).toBe(409);
    expect((await as(alice).post(`${URL}/forget`, { kind: "ingredient", key: "salmon" })).statusCode).toBe(200);
  });

  it("replaces a stored value that isn't a list", async () => {
    await profilesCollection().insertOne({
      userId: alice.userId,
      forgottenTastes: "not a list" as never,
      createdAt: new Date(),
    });

    await forget("cuisine", "thai");

    expect((await as(alice).get("/api/profile")).json<Profile>().forgottenTastes.map((taste) => taste.key)).toEqual([
      "thai",
    ]);
  });

  it("forgets an ingredient whose item key is longer than an idea's trait", async () => {
    // A recipe line merged into an item named by a long task title.
    const long = `chicken thigh ${"x".repeat(300)}`;
    const now = new Date();
    await itemSettingsCollection().insertMany([
      { userId: alice.userId, itemKey: "chicken thigh", mergeInto: long, createdAt: now, updatedAt: now },
      { userId: alice.userId, itemKey: long, productTypeKey: "chicken", createdAt: now, updatedAt: now },
    ]);
    const recipe = await saveRecipe("Thighs", ["chicken thighs"]);
    await plan(recipe.id);
    const like = notCuisines((await read()).likes);
    expect(like.map((taste) => taste.key)).toEqual([long]);

    expect(notCuisines((await forget("ingredient", long)).likes)).toEqual([]);
    expect((await as(alice).get("/api/profile")).json<Profile>().forgottenTastes.map((taste) => taste.key)).toEqual([
      long,
      "chicken",
    ]);
  });

  it("answers each of several forgets of one taste at once as forgotten", async () => {
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => as(alice).post(`${URL}/forget`, { kind: "cuisine", key: "thai" })),
    );

    expect(responses.map((response) => response.statusCode)).toEqual([200, 200, 200, 200, 200]);
    expect((await as(alice).get("/api/profile")).json<Profile>().forgottenTastes.map((taste) => taste.key)).toEqual([
      "thai",
    ]);
  });

  it("leaves a protein that another ingredient still stands for, and forgets it with the last", async () => {
    await plan((await saveRecipe("Thighs", ["chicken thighs"])).id);
    await plan((await saveRecipe("Breasts", ["chicken breasts"])).id, "tuesday");
    const keys = async () =>
      (await as(alice).get("/api/profile")).json<Profile>().forgottenTastes.map(({ kind, key }) => `${kind}:${key}`);

    const after = await forget("ingredient", "chicken thigh");

    // Chicken breasts still stand for chicken, so it stays out of sight and in the prompt.
    expect(texts(notCuisines(after.likes))).toEqual(["You often cook with chicken breasts"]);
    expect(await keys()).toEqual(["ingredient:chicken thigh"]);
    expect((await promptContext()).likes).toEqual(expect.arrayContaining(["chicken breast", "chicken"]));

    expect(notCuisines((await forget("ingredient", "chicken breast")).likes)).toEqual([]);
    expect(await keys()).toEqual(["ingredient:chicken thigh", "ingredient:chicken breast", "protein:chicken"]);
  });

  it("stores a key starting with $ as it is", async () => {
    await forget("ingredient", "$where");
    expect((await as(alice).get("/api/profile")).json<Profile>().forgottenTastes[0]).toMatchObject({
      kind: "ingredient",
      key: "$where",
    });
  });

  it.each([
    ["an unknown kind", { kind: "flavour", key: "smoky" }],
    ["no key", { kind: "cuisine" }],
    ["an empty key", { kind: "cuisine", key: "" }],
    ["a field more", { kind: "cuisine", key: "thai", at: "2026-12-01T00:00:00.000Z" }],
    ["a key too long for any item", { kind: "ingredient", key: "x".repeat(TASTE_KEY_MAX_LENGTH + 1) }],
  ])("refuses %s", async (_, body) => {
    expect((await as(alice).post(`${URL}/forget`, body)).statusCode).toBe(400);
    expect(await profilesCollection().countDocuments()).toBe(0);
  });

  it("needs the Origin check like every other write", async () => {
    const response = await app.inject({
      method: "POST",
      url: `${URL}/forget`,
      cookies: alice.cookies,
      payload: { kind: "cuisine", key: "thai" },
    });
    expect(response.statusCode).toBe(403);
  });
});

describe("POST /api/tastes/unforget", () => {
  it("undoes a forget, with the proteins forgotten with it, and leaves older ones", async () => {
    const recipe = await saveRecipe("Thighs", ["chicken thighs"]);
    await plan(recipe.id);
    await forget("cuisine", "thai");
    await forget("ingredient", "chicken thigh");

    const response = await as(alice).post(`${URL}/unforget`, { kind: "ingredient", key: "chicken thigh" });

    expect(response.statusCode, response.body).toBe(200);
    expect(texts(notCuisines(response.json<LearnedTastesResponse>().likes))).toEqual([
      "You often cook with chicken thighs",
    ]);
    expect((await as(alice).get("/api/profile")).json<Profile>().forgottenTastes.map((taste) => taste.key)).toEqual([
      "thai",
    ]);
  });

  it("puts back the earlier forget of a taste forgotten again", async () => {
    await forget("cuisine", "thai");
    const [first] = (await as(alice).get("/api/profile")).json<Profile>().forgottenTastes;
    await forget("cuisine", "greek");
    await forget("cuisine", "thai");

    await as(alice).post(`${URL}/unforget`, { kind: "cuisine", key: "thai" });

    const kept = (await as(alice).get("/api/profile")).json<Profile>().forgottenTastes;
    expect(kept.map((taste) => taste.key)).toEqual(["greek", "thai"]);
    expect(kept[1].at).toBe(first.at);

    // A second Undo has nothing older to put back.
    await as(alice).post(`${URL}/unforget`, { kind: "cuisine", key: "thai" });
    expect((await as(alice).get("/api/profile")).json<Profile>().forgottenTastes.map((taste) => taste.key)).toEqual([
      "greek",
    ]);
  });

  it("puts back a protein's earlier forget too", async () => {
    const recipe = await saveRecipe("Roast Chicken", ["chicken"]);
    await plan(recipe.id);
    await forget("protein", "chicken");
    const [first] = (await as(alice).get("/api/profile")).json<Profile>().forgottenTastes;
    await plan(recipe.id, "tuesday");
    await plan(recipe.id, "wednesday");
    await forget("ingredient", "chicken");

    await as(alice).post(`${URL}/unforget`, { kind: "ingredient", key: "chicken" });

    expect((await as(alice).get("/api/profile")).json<Profile>().forgottenTastes).toEqual([
      { kind: "protein", key: "chicken", at: first.at },
    ]);
  });

  it("leaves a taste forgotten at the same moment but not with it", async () => {
    const at = new Date("2026-12-01T00:00:00.000Z");
    await profilesCollection().insertOne({
      userId: alice.userId,
      forgottenTastes: [
        { kind: "cuisine", key: "thai", at },
        { kind: "protein", key: "chicken", at },
        { kind: "ingredient", key: "fennel", at },
      ],
      createdAt: at,
    });

    await as(alice).post(`${URL}/unforget`, { kind: "ingredient", key: "fennel" });

    expect((await as(alice).get("/api/profile")).json<Profile>().forgottenTastes.map((taste) => taste.key)).toEqual([
      "thai",
      "chicken",
    ]);
  });

  it("changes nothing for a taste that isn't forgotten, and makes no profile", async () => {
    const response = await as(alice).post(`${URL}/unforget`, { kind: "cuisine", key: "thai" });
    expect(response.statusCode, response.body).toBe(200);
    expect(await profilesCollection().countDocuments()).toBe(0);
  });

  it.each([
    ["an unknown kind", { kind: "flavour", key: "smoky" }],
    ["no key", { kind: "cuisine" }],
  ])("refuses %s", async (_, body) => {
    expect((await as(alice).post(`${URL}/unforget`, body)).statusCode).toBe(400);
  });
});

describe("POST /api/tastes/never-suggest", () => {
  it("puts an entry back on the list (Undo), once", async () => {
    await as(alice).post(`${URL}/never-suggest`, { kind: "cuisine", key: "greek" });
    const response = await as(alice).post(`${URL}/never-suggest`, { kind: "ingredient", key: "cilantro" });
    await as(alice).post(`${URL}/never-suggest`, { kind: "ingredient", key: "cilantro" });

    expect(response.statusCode, response.body).toBe(200);
    expect(response.json<LearnedTastesResponse>().neverSuggest.map((entry) => entry.text)).toEqual([
      "Greek dishes",
      "Cilantro",
    ]);
    expect((await as(alice).get("/api/profile")).json<Profile>().neverSuggest).toEqual([
      { kind: "cuisine", key: "greek" },
      { kind: "ingredient", key: "cilantro" },
    ]);
  });

  it(`refuses one past ${NEVER_SUGGEST_MAX}`, async () => {
    await profilesCollection().insertOne({
      userId: alice.userId,
      neverSuggest: Array.from({ length: NEVER_SUGGEST_MAX }, (_, index) => ({
        kind: "ingredient" as const,
        key: `item ${index}`,
      })),
      createdAt: new Date(),
    });

    const refused = await as(alice).post(`${URL}/never-suggest`, { kind: "cuisine", key: "thai" });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ message: NEVER_SUGGEST_FULL_MESSAGE });
  });

  it.each([
    ["a protein", { kind: "protein", key: "chicken" }],
    ["no key", { kind: "cuisine" }],
  ])("refuses %s", async (_, body) => {
    expect((await as(alice).post(`${URL}/never-suggest`, body)).statusCode).toBe(400);
  });
});

describe("DELETE /api/tastes/never-suggest", () => {
  it("takes one off the list: the dislike shows again, and the next batch's prompt no longer has it", async () => {
    const { batchId, ideaIds } = await insertBatch(alice.userId, [draft("Fennel Gratin", ["fennel"])]);
    await feedback(batchId, ideaIds[0], { kind: "notForMe", reason: "ingredient", trait: "fennel", never: true });
    expect((await read()).neverSuggest).toEqual([
      { kind: "ingredient", key: "fennel", label: "fennel", text: "Fennel" },
    ]);
    expect((await promptContext()).neverSuggest).toContain("fennel");

    const response = await as(alice).delete(`${URL}/never-suggest`, { kind: "ingredient", key: "fennel" });

    expect(response.statusCode, response.body).toBe(200);
    expect(response.json<LearnedTastesResponse>()).toEqual({
      likes: [],
      dislikes: [{ kind: "ingredient", key: "fennel", label: "fennel", text: "You've passed on fennel" }],
      neverSuggest: [],
    });
    expect((await as(alice).get("/api/profile")).json<Profile>().neverSuggest).toEqual([]);
    expect((await promptContext()).neverSuggest).not.toContain("fennel");
  });

  it("changes nothing for an entry that isn't there, and makes no profile", async () => {
    const response = await as(alice).delete(`${URL}/never-suggest`, { kind: "cuisine", key: "thai" });
    expect(response.statusCode, response.body).toBe(200);
    expect(await profilesCollection().countDocuments()).toBe(0);

    await profilesCollection().insertOne({
      userId: alice.userId,
      neverSuggest: "not a list" as never,
      createdAt: new Date(),
    });
    expect((await as(alice).delete(`${URL}/never-suggest`, { kind: "cuisine", key: "thai" })).statusCode).toBe(200);
  });

  it.each([
    ["a protein", { kind: "protein", key: "chicken" }],
    ["no key", { kind: "cuisine" }],
    ["no body", undefined],
  ])("refuses %s", async (_, body) => {
    expect((await as(alice).delete(`${URL}/never-suggest`, body)).statusCode).toBe(400);
  });
});
