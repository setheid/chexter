import { Writable } from "node:stream";

import type { FastifyInstance } from "fastify";
import { ObjectId } from "mongodb";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { Recipe } from "@todo-app/shared";
import { emptyProfile } from "@todo-app/shared/profile";
import type { RecipeDealsResponse } from "@todo-app/shared/recipe-deals";

import { buildApp, type BuildAppOptions } from "../src/app";
import { llmUsageCollection } from "../src/db/collections";
import { FAKE_PRODUCTS, FAKE_STORES } from "../src/lib/adapters/kroger/fake-catalog";
import { FakeKrogerClient } from "../src/lib/adapters/kroger/fake";
import type { LlmErrorKind } from "../src/lib/adapters/llm";
import { FakeLlmClient, type FakeCall } from "../src/lib/adapters/llm/fake";
import { FAKE_RESPONDERS } from "../src/lib/adapters/llm/fake-responders";
import { createMemoryLlmMeter, utcMonth } from "../src/lib/adapters/llm/usage";
import { PRODUCT_CHECK_SYSTEM_PROMPT } from "../src/modules/kroger/product-check-prompt";
import {
  AMBIGUOUS_CHECK_MAX,
  createProductChecks,
  PRODUCT_CHECK_RETRY_MS,
  type ProductCheckPair,
  productCheckMaxTokens,
  productCheckRequest,
  readVerdicts,
  VERDICT_TTL_MS,
} from "../src/modules/kroger/product-checks";
import { setKrogerLocationId } from "../src/modules/profile/service";
import {
  createUserSession,
  originHeaders,
  resetDb,
  startTestServer,
  stopTestServer,
  type TestUserSession,
} from "./helpers/server";

/**
 * The product check (Phase 6 T10): with LLM_PRODUCT_CHECK on, the model
 * settles the matches code can't decide, for Meal planning's marks and the
 * idea writer's sale list. On the fake Kroger catalog, "Prairie Ranch Pork
 * Shoulder Roast" (on sale, and with no type) is `ambiguous` for "pork
 * shoulder", so only the check can make it mark a recipe; the fake model
 * says it's the item.
 */

const NEW_YORK = FAKE_STORES.find((store) => store.timezone === "America/New_York")!;
const ROAST = "Prairie Ranch Pork Shoulder Roast";
const ROAST_SPEC = FAKE_PRODUCTS.find((product) => product.description === ROAST)!;
const FAKE_PRODUCT_CHECK = FAKE_RESPONDERS.productCheck!;

let ipCounter = 0;
/** The apps a test built, closed after it: each has its own verdicts. */
const built: FastifyInstance[] = [];

beforeAll(async () => {
  // Boots the database; each test builds its own app, so no test's verdicts reach another.
  await startTestServer({ kroger: null, llm: null });
});

afterAll(async () => {
  await stopTestServer();
});

beforeEach(async () => {
  await resetDb();
});

afterEach(async () => {
  await Promise.all(built.splice(0).map((instance) => instance.close()));
});

type Checking = { app: FastifyInstance; llm: FakeLlmClient; kroger: FakeKrogerClient };

/** An app with fake Kroger and the fake model, the product check on unless the options say otherwise. */
async function checking(options: BuildAppOptions = {}): Promise<Checking> {
  const llm = new FakeLlmClient();
  const kroger = new FakeKrogerClient();
  const app = buildApp({ kroger, llm, productCheck: true, ...options });
  built.push(app);
  await app.ready();
  return { app, llm, kroger };
}

function as(app: FastifyInstance, user: TestUserSession) {
  const remoteAddress = `10.40.${Math.floor(++ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`;
  return {
    get: (url: string) => app.inject({ method: "GET", url, cookies: user.cookies, remoteAddress }),
    post: (url: string, payload: Record<string, unknown>) =>
      app.inject({ method: "POST", url, headers: originHeaders, cookies: user.cookies, payload, remoteAddress }),
  };
}

/** A user with a store chosen, and a recipe of these ingredients. */
async function cook(app: FastifyInstance, ingredients: string[], name = "Pulled Pork") {
  const user = await createUserSession(app);
  await setKrogerLocationId(user.userId, NEW_YORK.locationId);
  const response = await as(app, user).post("/api/recipes", {
    name,
    servings: 4,
    instructions: [],
    ingredients: ingredients.map((ingredient) => ({ name: ingredient, quantity: "2 lbs", storeQuantity: "2 lbs" })),
  });
  expect(response.statusCode, response.body).toBe(201);
  return { user, recipe: response.json<Recipe>() };
}

async function deals(app: FastifyInstance, user: TestUserSession): Promise<RecipeDealsResponse> {
  const response = await as(app, user).get("/api/recipe-deals");
  expect(response.statusCode, response.body).toBe(200);
  return response.json<RecipeDealsResponse>();
}

/** Whether the answer marks the recipe through the roast. */
function markedByRoast(answer: RecipeDealsResponse, recipe: Recipe): boolean {
  const ranked = answer.recipes.find((candidate) => candidate.recipeId === recipe.id);
  return (
    ranked !== undefined &&
    ranked.onSale.some((line) => (answer.deals[line.itemKey] ?? []).some((deal) => deal.description === ROAST))
  );
}

function checkCalls(llm: FakeLlmClient): FakeCall[] {
  return llm.calls.filter((call) => call.kind === "productCheck");
}

/** The pairs a call sent, from its line of JSON. */
function sentPairs(call: FakeCall): Record<string, unknown>[] {
  const text = call.request.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
  return JSON.parse(text.split("\n").find((line) => line.startsWith("["))!) as Record<string, unknown>[];
}

async function spendBudget(userId: ObjectId | null, costMicros = 3_000_000) {
  const now = new Date();
  await llmUsageCollection().insertOne({
    month: utcMonth(now),
    userId,
    calls: {},
    inputTokens: 0,
    outputTokens: 0,
    costMicros,
    createdAt: now,
    updatedAt: now,
  });
}

describe("GET /api/recipe-deals with the product check", () => {
  it("marks a recipe through a product only the check can place, once the model says it's the item", async () => {
    const { app, llm } = await checking();
    const { user, recipe } = await cook(app, ["pork shoulder"]);

    const answer = await deals(app, user);
    expect(markedByRoast(answer, recipe)).toBe(true);
    expect(answer.deals["pork shoulder"]).toEqual([
      expect.objectContaining({ productId: ROAST_SPEC.upc, description: ROAST, promoPrice: 1.99 }),
    ]);
    const [call] = checkCalls(llm);
    expect(checkCalls(llm)).toHaveLength(1);
    expect(call.model).toBe("claude-haiku-5-5");
    expect(call.request.system).toBe(PRODUCT_CHECK_SYSTEM_PROMPT);
  });

  it("leaves Phase 5's marks, asking nothing, with the switch off or the model off", async () => {
    for (const options of [{ productCheck: false }, { llm: null }] satisfies BuildAppOptions[]) {
      const { app, llm } = await checking(options);
      const { user, recipe } = await cook(app, ["pork shoulder"]);
      expect(markedByRoast(await deals(app, user), recipe)).toBe(false);
      expect(checkCalls(llm)).toEqual([]);
    }
  });

  it("sends the item key and the product's description and categories, and nothing else from Kroger", async () => {
    const { app, llm } = await checking();
    const { user } = await cook(app, ["pork shoulder", "pork"]);
    await deals(app, user);

    const [call] = checkCalls(llm);
    // Items in the most recipes first: each is in one, so by key.
    expect(sentPairs(call)).toEqual([
      { id: 1, ingredient: "pork", product: ROAST, categories: ROAST_SPEC.categories },
      { id: 2, ingredient: "pork shoulder", product: ROAST, categories: ROAST_SPEC.categories },
    ]);
    const sent = JSON.stringify(call.request.content);
    for (const text of [
      ROAST_SPEC.upc,
      NEW_YORK.locationId,
      NEW_YORK.name,
      NEW_YORK.address.zipCode,
      String(ROAST_SPEC.regular),
      "1.99",
      ROAST_SPEC.size,
      "WEIGHT",
    ]) {
      expect(sent).not.toContain(text);
    }
  });

  it("asks nothing about a product that couldn't count: one not on sale", async () => {
    // "Meadowbrook Chicken Breast Tenderloins" is `ambiguous` for "chicken breast", and has no sale.
    const { app, llm } = await checking();
    const { user } = await cook(app, ["chicken breast"]);
    expect((await deals(app, user)).recipes).toHaveLength(1);
    expect(checkCalls(llm)).toEqual([]);
  });

  it("keeps a verdict for the user, so their later load asks nothing, and another user's asks for itself", async () => {
    const { app, llm } = await checking();
    const alice = await cook(app, ["pork shoulder"]);
    const bob = await cook(app, ["pork shoulder"], "Carnitas");

    expect(markedByRoast(await deals(app, alice.user), alice.recipe)).toBe(true);
    expect(markedByRoast(await deals(app, alice.user), alice.recipe)).toBe(true);
    expect(checkCalls(llm)).toHaveLength(1);
    // One user's item keys could sway a call's verdicts, so they never decide another user's marks.
    expect(markedByRoast(await deals(app, bob.user), bob.recipe)).toBe(true);
    expect(checkCalls(llm)).toHaveLength(2);
  });

  it("doesn't count a product the model says isn't the item, and doesn't ask again", async () => {
    const { app, llm } = await checking();
    llm.respond("productCheck", (request) => ({
      verdicts: (FAKE_PRODUCT_CHECK(request) as { verdicts: object[] }).verdicts.map((verdict) => ({
        ...verdict,
        sameItem: false,
      })),
    }));
    const { user, recipe } = await cook(app, ["pork shoulder"]);
    expect(markedByRoast(await deals(app, user), recipe)).toBe(false);
    expect(markedByRoast(await deals(app, user), recipe)).toBe(false);
    expect(checkCalls(llm)).toHaveLength(1);
  });

  it("answers with Phase 5's marks at its time limit, and the call's late verdict serves the next load", async () => {
    const { app, llm } = await checking({ productCheckTimeLimitMs: 50 });
    const { user, recipe } = await cook(app, ["pork shoulder"]);
    const release = llm.holdNext("productCheck");

    expect(markedByRoast(await deals(app, user), recipe)).toBe(false);
    release();
    await vi.waitFor(async () => expect(markedByRoast(await deals(app, user), recipe)).toBe(true));
    expect(checkCalls(llm)).toHaveLength(1);
  });

  it("leaves Phase 5's marks when the call fails, and holds the pair off rather than sending it every load", async () => {
    const kinds: LlmErrorKind[] = ["timeout", "refused", "invalid", "unavailable", "busy"];
    const { app, llm } = await checking();
    for (const [index, kind] of kinds.entries()) {
      const { user, recipe } = await cook(app, ["pork shoulder"]);
      llm.failNext({ kind: "productCheck", as: kind });
      expect(markedByRoast(await deals(app, user), recipe), kind).toBe(false);
      expect(markedByRoast(await deals(app, user), recipe), kind).toBe(false);
      expect(checkCalls(llm), kind).toHaveLength(index + 1);
    }
  });

  it("doesn't fail as busy while the user's late call runs: a new pair is sent once it settles", async () => {
    const { app, llm } = await checking({ productCheckTimeLimitMs: 50 });
    const { user } = await cook(app, ["pork"]);
    const release = llm.holdNext("productCheck");
    await deals(app, user);
    expect(checkCalls(llm)).toHaveLength(1);

    // A recipe saved while the first call runs: its pair waits for that call rather than being refused.
    const response = await as(app, user).post("/api/recipes", {
      name: "Carnitas",
      servings: 4,
      instructions: [],
      ingredients: [{ name: "pork shoulder", quantity: "2 lbs", storeQuantity: "2 lbs" }],
    });
    expect(response.statusCode, response.body).toBe(201);
    const carnitas = response.json<Recipe>();
    expect(markedByRoast(await deals(app, user), carnitas)).toBe(false);
    expect(checkCalls(llm)).toHaveLength(1);

    release();
    await vi.waitFor(async () => expect(markedByRoast(await deals(app, user), carnitas)).toBe(true));
    expect(checkCalls(llm).map((call) => sentPairs(call).map((pair) => pair.ingredient))).toEqual([
      ["pork"],
      ["pork shoulder"],
    ]);
  });

  it("takes an answer with the ingredient's case, accents or spacing changed", async () => {
    const { app, llm } = await checking();
    llm.respond("productCheck", () => ({ verdicts: [{ id: 1, ingredient: " Pork  Shoulder", sameItem: true }] }));
    const { user, recipe } = await cook(app, ["pork shoulder"]);
    expect(markedByRoast(await deals(app, user), recipe)).toBe(true);
  });

  it("drops an answer for a pair it wasn't sent, or with the ingredient miscopied", async () => {
    const { app, llm } = await checking();
    llm.respond("productCheck", () => ({
      verdicts: [
        { id: 1, ingredient: "pork shoulders", sameItem: true },
        { id: 2, ingredient: "pork shoulder", sameItem: true },
      ],
    }));
    const { user, recipe } = await cook(app, ["pork shoulder"]);
    expect(markedByRoast(await deals(app, user), recipe)).toBe(false);
  });

  it("leaves Phase 5's marks without reaching the model when the user's budget or the app's is spent", async () => {
    for (const userId of [undefined, null]) {
      await resetDb();
      const { app, llm } = await checking();
      const { user, recipe } = await cook(app, ["pork shoulder"]);
      await (userId === undefined ? spendBudget(user.userId) : spendBudget(null, 20_000_000));
      expect(markedByRoast(await deals(app, user), recipe)).toBe(false);
      expect(checkCalls(llm)).toEqual([]);
    }
  });

  it("is metered against the user whose load made the call", async () => {
    const { app } = await checking();
    const { user } = await cook(app, ["pork shoulder"]);
    await deals(app, user);
    expect(await llmUsageCollection().findOne({ userId: user.userId })).toMatchObject({
      calls: { productCheck: 1 },
    });
  });

  it("logs counts and the outcome, and no item, product or answer", async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        lines.push(chunk.toString());
        callback();
      },
    });
    const llm = new FakeLlmClient({
      log: {
        info: (fields, message) => lines.push(JSON.stringify({ ...fields, message })),
        warn: (fields, message) => lines.push(JSON.stringify({ ...fields, message })),
      },
    });
    const { app } = await checking({ llm, logger: { level: "trace", stream } });
    const { user } = await cook(app, ["pork shoulder"]);
    await deals(app, user);
    llm.failNext({ kind: "productCheck", as: "refused" });
    const other = await cook(app, ["pork"], "Pork Stew");
    await deals(app, other.user);

    const output = lines.join("\n");
    expect(output).toContain('"kind":"productCheck"');
    expect(output).toMatch(
      /"pairs":1,"cached":0,"heldOff":0,"shared":0,"sent":1,"notSent":0,"queued":false,"answered":1,"dropped":0,"duplicated":0,"confirmed":1/,
    );
    expect(output).toMatch(/"outcome":"refused".*"Product matches checked"/);
    for (const text of ["pork", "Pork", "Prairie", "Roast", "shoulder", "Meat", "sameItem", "ingredient"]) {
      expect(output).not.toContain(text);
    }
  });
});

describe("the sale checks with the product check", () => {
  it("lists an item only the check can place on the idea writer's sale list", async () => {
    for (const productCheck of [false, true]) {
      const { app } = await checking({ productCheck });
      const { user } = await cook(app, ["pork shoulder"]);
      const items = await app.saleChecks.saleItemsFor(user.userId, { exploration: false });
      expect(items.yours.includes("pork shoulder"), String(productCheck)).toBe(productCheck);
    }
  });

  it("leaves the idea writer's reserve in the user's budget, checking nothing when it can't", async () => {
    const { app, llm } = await checking();
    const { user } = await cook(app, ["pork shoulder"]);
    // $3 a month each: a reserve of all of it leaves nothing for the check.
    const items = await app.saleChecks.saleItemsFor(user.userId, { exploration: false, reserveMicros: 3_000_000 });
    expect(items.yours).not.toContain("pork shoulder");
    expect(checkCalls(llm)).toEqual([]);
    // Nothing is held off: a load with no reserve checks the pair.
    const marked = await app.saleChecks.saleItemsFor(user.userId, { exploration: false });
    expect(marked.yours).toContain("pork shoulder");
  });

  it("settles every group's pairs in one call, the first group's first", async () => {
    const { app, llm, kroger } = await checking();
    const { user } = await cook(app, ["pork shoulder"]);
    const [roast] = await kroger.searchProducts({ term: "pork shoulder", locationId: NEW_YORK.locationId });
    const [shoulder, pork] = await app.saleChecks.dealsFor(
      user.userId,
      [
        { terms: ["pork shoulder"], products: [roast] },
        { terms: ["pork", "pork shoulder"], products: [roast] },
      ],
      {
        purchaseItems: [],
        settings: [],
        profile: emptyProfile(),
        now: () => new Date(),
        timezone: NEW_YORK.timezone!,
        log: app.log,
      },
    );
    expect([...shoulder.keys()]).toEqual(["pork shoulder"]);
    expect([...pork.keys()]).toEqual(["pork", "pork shoulder"]);
    expect(checkCalls(llm).map((call) => sentPairs(call).map((pair) => pair.ingredient))).toEqual([
      ["pork shoulder", "pork"],
    ]);
  });
});

describe("createProductChecks", () => {
  const log = { info: vi.fn() } as unknown as Parameters<ReturnType<typeof createProductChecks>["verdicts"]>[2];
  const pair = (index: number): ProductCheckPair => ({
    itemKey: `example item ${index}`,
    productId: String(index).padStart(13, "0"),
    description: `Example Farms Item ${index} Roast`,
    categories: ["Example Meat"],
  });
  const fakeModel = () => new FakeLlmClient({ meter: createMemoryLlmMeter() });
  const ingredients = (call: FakeCall) => sentPairs(call).map((sent) => sent.ingredient);

  it(`sends at most ${AMBIGUOUS_CHECK_MAX} pairs, in the order given, and the rest go first next time`, async () => {
    const llm = fakeModel();
    const checks = createProductChecks({ llm });
    const pairs = Array.from({ length: AMBIGUOUS_CHECK_MAX + 10 }, (_, index) => pair(index));
    const userId = new ObjectId();

    const first = await checks.verdicts(userId, pairs, log);
    expect(ingredients(checkCalls(llm)[0])).toEqual(pairs.slice(0, AMBIGUOUS_CHECK_MAX).map((p) => p.itemKey));
    expect(first(pairs[0].itemKey, pairs[0].productId)).toBe(true);
    expect(first(pairs[AMBIGUOUS_CHECK_MAX].itemKey, pairs[AMBIGUOUS_CHECK_MAX].productId)).toBe(false);

    const second = await checks.verdicts(userId, pairs, log);
    expect(ingredients(checkCalls(llm)[1])).toEqual(pairs.slice(AMBIGUOUS_CHECK_MAX).map((p) => p.itemKey));
    expect(pairs.every((p) => second(p.itemKey, p.productId))).toBe(true);
  });

  it("waits a caller's own time limit when it gives one, past the service's (Phase 7 T4's cart builds)", async () => {
    const llm = fakeModel();
    const checks = createProductChecks({ llm, timeLimitMs: 10 });
    const userId = new ObjectId();
    const first = llm.holdNext("productCheck");
    // A page load's limit: the held call settles after it, so the pair is uncounted this time.
    expect((await checks.verdicts(userId, [pair(1)], log))(pair(1).itemKey, pair(1).productId)).toBe(false);
    first();
    // Its late verdict serves the next load, once the call settles.
    await vi.waitFor(async () =>
      expect((await checks.verdicts(userId, [pair(1)], log))(pair(1).itemKey, pair(1).productId)).toBe(true),
    );

    const second = llm.holdNext("productCheck");
    setTimeout(second, 50);
    const waited = await checks.verdicts(userId, [pair(2)], log, { timeLimitMs: 5000 });
    expect(waited(pair(2).itemKey, pair(2).productId)).toBe(true);
    expect(checkCalls(llm)).toHaveLength(2);
  });

  it("waits for a pair the user's earlier load is asking about, and sends the rest when that call settles", async () => {
    const llm = fakeModel();
    const checks = createProductChecks({ llm });
    const userId = new ObjectId();
    const release = llm.holdNext("productCheck");
    const first = checks.verdicts(userId, [pair(1), pair(2)], log);
    await vi.waitFor(() => expect(checkCalls(llm)).toHaveLength(1));
    const second = checks.verdicts(userId, [pair(2), pair(3)], log);
    const third = checks.verdicts(userId, [pair(4)], log);
    release();

    const [one, two, three] = await Promise.all([first, second, third]);
    // The second and third loads' new pairs share one call, behind the first.
    expect(checkCalls(llm).map(ingredients)).toEqual([
      [pair(1).itemKey, pair(2).itemKey],
      [pair(3).itemKey, pair(4).itemKey],
    ]);
    expect(one(pair(2).itemKey, pair(2).productId)).toBe(true);
    expect(two(pair(2).itemKey, pair(2).productId)).toBe(true);
    expect(two(pair(3).itemKey, pair(3).productId)).toBe(true);
    expect(three(pair(4).itemKey, pair(4).productId)).toBe(true);
  });

  it("sends another user's pair for them, rather than waiting on a call that carries someone else's words", async () => {
    const llm = fakeModel();
    const checks = createProductChecks({ llm });
    const release = llm.holdNext("productCheck");
    const first = checks.verdicts(new ObjectId(), [pair(1)], log);
    const second = checks.verdicts(new ObjectId(), [pair(1)], log);
    await vi.waitFor(() => expect(checkCalls(llm)).toHaveLength(2));
    release();
    await Promise.all([first, second]);
  });

  it(`holds off pairs a call failed to settle, or the model left unanswered, for ${PRODUCT_CHECK_RETRY_MS / 60_000} minutes`, async () => {
    const llm = fakeModel();
    let now = Date.parse("2026-12-16T12:00:00.000Z");
    const checks = createProductChecks({ llm, now: () => now });
    const userId = new ObjectId();
    llm.failNext({ kind: "productCheck", as: "invalid" });
    await checks.verdicts(userId, [pair(1)], log);
    llm.respond("productCheck", (request) => ({
      verdicts: (FAKE_PRODUCT_CHECK(request) as { verdicts: { id: number }[] }).verdicts.filter((v) => v.id === 1),
    }));
    const answered = await checks.verdicts(userId, [pair(2), pair(3)], log);
    expect(answered(pair(2).itemKey, pair(2).productId)).toBe(true);
    expect(checkCalls(llm).map(ingredients)).toEqual([[pair(1).itemKey], [pair(2).itemKey, pair(3).itemKey]]);

    now += PRODUCT_CHECK_RETRY_MS - 1;
    await checks.verdicts(userId, [pair(1), pair(2), pair(3)], log);
    expect(checkCalls(llm)).toHaveLength(2);
    now += 1;
    llm.respond("productCheck", FAKE_PRODUCT_CHECK);
    const retried = await checks.verdicts(userId, [pair(1), pair(2), pair(3)], log);
    expect(checkCalls(llm).at(-1) && ingredients(checkCalls(llm).at(-1)!)).toEqual([pair(1).itemKey, pair(3).itemKey]);
    expect([pair(1), pair(2), pair(3)].every((p) => retried(p.itemKey, p.productId))).toBe(true);
  });

  it(`sends the pairs past ${AMBIGUOUS_CHECK_MAX} next load even when the first call failed`, async () => {
    const llm = fakeModel();
    const checks = createProductChecks({ llm });
    const pairs = Array.from({ length: AMBIGUOUS_CHECK_MAX + 10 }, (_, index) => pair(index));
    const userId = new ObjectId();
    llm.failNext({ kind: "productCheck", as: "invalid" });
    await checks.verdicts(userId, pairs, log);
    await checks.verdicts(userId, pairs, log);
    expect(ingredients(checkCalls(llm)[1])).toEqual(pairs.slice(AMBIGUOUS_CHECK_MAX).map((p) => p.itemKey));
  });

  it("sends nothing when the budget can't cover the call and the reserve", async () => {
    const llm = fakeModel();
    const checks = createProductChecks({ llm });
    const userId = new ObjectId();
    const verdicts = await checks.verdicts(userId, [pair(1)], log, { reserveMicros: 3_000_000 });
    expect(verdicts(pair(1).itemKey, pair(1).productId)).toBe(false);
    expect(checkCalls(llm)).toEqual([]);
    await checks.verdicts(userId, [pair(1)], log, { reserveMicros: 1_000 });
    expect(checkCalls(llm)).toHaveLength(1);
  });

  it("sizes the answer's room from the pairs sent, so long item keys aren't cut off", () => {
    const short = Array.from({ length: AMBIGUOUS_CHECK_MAX }, (_, index) => pair(index));
    const long = short.map((p) => ({ ...p, itemKey: "x".repeat(400) }));
    expect(productCheckRequest(short).maxTokens).toBe(productCheckMaxTokens(short));
    expect(productCheckMaxTokens(short)).toBeGreaterThan(1_500);
    expect(productCheckMaxTokens(short)).toBeLessThan(3_000);
    expect(productCheckMaxTokens(long)).toBeGreaterThan(AMBIGUOUS_CHECK_MAX * 400);
  });

  it("keeps a verdict as long as the search result it's about, and then asks again", async () => {
    const llm = fakeModel();
    let now = Date.parse("2026-12-16T12:00:00.000Z");
    const checks = createProductChecks({ llm, now: () => now });
    const userId = new ObjectId();
    await checks.verdicts(userId, [pair(1)], log);
    now += VERDICT_TTL_MS - 1;
    await checks.verdicts(userId, [pair(1)], log);
    expect(checkCalls(llm)).toHaveLength(1);
    now += 1;
    await checks.verdicts(userId, [pair(1)], log);
    expect(checkCalls(llm)).toHaveLength(2);
  });

  it("is refused by a spent budget like any other call", async () => {
    const meter = createMemoryLlmMeter();
    const llm = new FakeLlmClient({ meter, budgets: { userMonthlyMicros: 1, totalMonthlyMicros: 20_000_000 } });
    const checks = createProductChecks({ llm });
    const verdicts = await checks.verdicts(new ObjectId(), [pair(1)], log);
    expect(verdicts(pair(1).itemKey, pair(1).productId)).toBe(false);
    expect(checkCalls(llm)).toEqual([]);
  });
});

describe("readVerdicts", () => {
  const pairs = [{ itemKey: "pork" }, { itemKey: "pork shoulder" }, { itemKey: "beef" }];

  it("takes each pair's answer with its own ingredient, and leaves one not answered unsettled", () => {
    expect(
      readVerdicts(pairs, {
        verdicts: [
          { id: 2, ingredient: "pork shoulder", sameItem: true },
          { id: 1, ingredient: "pork", sameItem: false },
        ],
      }),
    ).toEqual({ verdicts: [false, true, undefined], answered: 2, dropped: 0, duplicated: 0 });
  });

  it("compares the ingredient with its accents, case and spacing aside", () => {
    expect(
      readVerdicts([{ itemKey: "jalapeño" }, { itemKey: "chicken breast" }], {
        verdicts: [
          { id: 1, ingredient: "jalapeno", sameItem: true },
          { id: 2, ingredient: " Chicken  Breast ", sameItem: true },
        ],
      }),
    ).toEqual({ verdicts: [true, true], answered: 2, dropped: 0, duplicated: 0 });
  });

  it("counts a second answer for a pair, and settles nothing when the two disagree", () => {
    expect(
      readVerdicts(pairs, {
        verdicts: [
          { id: 1, ingredient: "pork", sameItem: true },
          { id: 1, ingredient: "pork", sameItem: true },
          { id: 2, ingredient: "pork shoulder", sameItem: false },
          { id: 2, ingredient: "pork shoulder", sameItem: true },
        ],
      }),
    ).toEqual({ verdicts: [true, undefined, undefined], answered: 1, dropped: 0, duplicated: 2 });
  });

  it("drops an answer for a number not sent, or with another ingredient", () => {
    expect(
      readVerdicts(pairs, {
        verdicts: [
          { id: 0, ingredient: "pork", sameItem: true },
          { id: 4, ingredient: "beef", sameItem: true },
          { id: 1.5, ingredient: "pork", sameItem: true },
          { id: 3, ingredient: "pork", sameItem: true },
        ],
      }),
    ).toEqual({ verdicts: [undefined, undefined, undefined], answered: 0, dropped: 4, duplicated: 0 });
  });
});
