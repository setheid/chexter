import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";

import type { FastifyBaseLogger, FastifyInstance } from "fastify";
import { Collection, ObjectId } from "mongodb";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { GROCERIES_BUCKET, groceryItemKey, groceryOccurrenceKey, taskOccurrenceKey } from "@todo-app/shared";
import { CART_RUN_LINES_MAX, type CartLine, type CartRun } from "@todo-app/shared/cart-runs";
import type { KrogerStore } from "@todo-app/shared/kroger";
import type { ProductTypeRule } from "@todo-app/shared/profile";
import { KROGER_TURNED_OFF_MESSAGE } from "@todo-app/shared/recipe-deals";

import { buildApp } from "../src/app";
import {
  bucketsCollection,
  cartRunsCollection,
  itemSettingsCollection,
  profilesCollection,
  todosCollection,
  type CartRunDocument,
  type CartRunLineDocument,
  type TodoShopping,
} from "../src/db/collections";
import { KrogerError, type KrogerErrorKind } from "../src/lib/adapters/kroger";
import { withKrogerCache } from "../src/lib/adapters/kroger/cache";
import { FakeKrogerClient } from "../src/lib/adapters/kroger/fake";
import { abortableSleep } from "../src/lib/adapters/kroger/util";
import { FAKE_PRODUCTS } from "../src/lib/adapters/kroger/fake-catalog";
import { FakeLlmClient } from "../src/lib/adapters/llm/fake";
import { FAKE_RESPONDERS } from "../src/lib/adapters/llm/fake-responders";
import { USER_LIMITS } from "../src/lib/user-limits";
import { CART_BUILDS_HOURLY_LIMIT, CART_SEARCHES_HOURLY_LIMIT } from "../src/modules/cart-runs/routes";
import { createCartRuns, SAVED_DELETED_MESSAGE, SAVED_REBUILDING_MESSAGE } from "../src/modules/cart-runs/service";
import { rateProduct } from "../src/modules/items/ratings";
import type { ProductChecks } from "../src/modules/kroger/product-checks";
import { getProfile, setKrogerLocationId } from "../src/modules/profile/service";
import {
  createUserSession,
  originHeaders,
  resetDb,
  startTestServer,
  stopTestServer,
  type TestUserSession,
} from "./helpers/server";

/**
 * Cart runs (Phase 7 T4) on the fake Kroger catalog: building a run from the
 * Groceries list, its refusals, rebuilds and their failures, what's worked
 * out on read, and every review action.
 */

/** Runs once a rating is saved, before its line is written: how a test lands a change in between. */
const hooks = vi.hoisted(() => ({ afterRate: null as (() => Promise<void>) | null }));

vi.mock("../src/modules/items/ratings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/modules/items/ratings")>();
  return {
    ...actual,
    rateProduct: async (...args: Parameters<typeof actual.rateProduct>) => {
      const rated = await actual.rateProduct(...args);
      await hooks.afterRate?.();
      return rated;
    },
  };
});

const URL = "/api/cart-runs";
const STORE = "00000001";
const NO_PICKUP_STORE = "00000002";
const NO_TIMEZONE_STORE = "00000003";
/** A Wednesday: the week shown starts Monday 2026-12-14. */
const WEDNESDAY = new Date("2026-12-16T15:00:00.000Z");
const WEEK_OF = "2026-12-16";
const WEEK_ISO = "2026-12-14";
const DAY_MS = 24 * 60 * 60 * 1000;

function fake(description: string, size?: string) {
  const spec = FAKE_PRODUCTS.find(
    (product) => product.description === description && (size === undefined || product.size === size),
  );
  if (!spec) throw new Error(`No fake product "${description}"`);
  return spec;
}

const GALLON = fake("Kroger® 2% Reduced Fat Milk", "1 gal");
const HALF_GALLON = fake("Kroger® 2% Reduced Fat Milk", "1/2 gal");
const ORGANIC_MILK = fake("Simple Truth Organic® Whole Milk");
const KROGER_EGGS = fake("Kroger® Grade A Large Eggs");
const ORGANIC_EGGS = fake("Simple Truth Organic® Cage Free Large Brown Eggs");
const BUTTER = fake("Meadowbrook Salted Butter");
const GOLDEN_OIL = fake("Golden Field Extra Virgin Olive Oil");
const KROGER_OIL = fake("Kroger® Olive Oil");
const PORK_SHOULDER = fake("Prairie Ranch Pork Shoulder Roast");

/**
 * The fake, with faults and a delay for searches alone: a build's store check
 * calls `getStore` first, which `failNext` would fail instead.
 */
class SearchFaultsKroger extends FakeKrogerClient {
  /** Each coming search's fault, in order; null lets one pass. */
  private readonly searchFaults: (KrogerError | null)[] = [];
  searchDelayMs = 0;

  /** The next search fails, or the one after `passing` more succeed. */
  failNextSearch(kind: KrogerErrorKind, passing = 0) {
    this.searchFaults.push(...Array.from({ length: passing }, () => null), new KrogerError(kind));
  }

  reset() {
    this.searchFaults.length = 0;
    this.searchDelayMs = 0;
    this.delayMs = 0;
    this.calls.length = 0;
  }

  override async searchProducts(query: { term: string; locationId: string; limit?: number }, signal?: AbortSignal) {
    const fault = this.searchFaults.shift();
    if (fault) {
      this.calls.push({ method: "searchProducts", term: query.term, locationId: query.locationId });
      throw fault;
    }
    if (this.searchDelayMs > 0) await abortableSleep(this.searchDelayMs, signal);
    return super.searchProducts(query, signal);
  }
}

let app: FastifyInstance;
let kroger: SearchFaultsKroger;
let clock: Date;
let alice: TestUserSession;
let bob: TestUserSession;
let ipCounter = 0;

beforeAll(async () => {
  kroger = new SearchFaultsKroger({ now: () => clock });
  // One clock for the runs and the searches behind them (`pricesAsOf`).
  app = await startTestServer({ kroger, llm: null, cartRuns: { now: () => clock }, recipeDeals: { now: () => clock } });
});

afterAll(async () => {
  await stopTestServer();
});

beforeEach(async () => {
  await app.cartRuns!.idle();
  await resetDb();
  clock = WEDNESDAY;
  kroger.reset();
  alice = await createUserSession(app);
  bob = await createUserSession(app);
  await setKrogerLocationId(alice.userId, STORE);
  await setKrogerLocationId(bob.userId, STORE);
});

function as(user: TestUserSession, instance: FastifyInstance = app) {
  const { cookies } = user;
  // Each request from its own address, so the API-wide limit never meets these tests.
  const remoteAddress = `10.71.${Math.floor(++ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`;
  return {
    get: (url: string) => instance.inject({ method: "GET", url, cookies, remoteAddress }),
    post: (url: string, payload?: unknown) =>
      instance.inject({
        method: "POST",
        url,
        headers: { ...originHeaders, ...(typeof payload === "string" ? { "content-type": "application/json" } : {}) },
        cookies,
        payload: payload as Record<string, unknown> | string | undefined,
        remoteAddress,
      }),
    patch: (url: string, payload: Record<string, unknown>) =>
      instance.inject({ method: "PATCH", url, headers: originHeaders, cookies, payload, remoteAddress }),
    delete: (url: string) => instance.inject({ method: "DELETE", url, headers: originHeaders, cookies, remoteAddress }),
  };
}

async function groceriesBucket(user: TestUserSession): Promise<ObjectId> {
  const found = await bucketsCollection().findOne({ userId: user.userId, system: GROCERIES_BUCKET.system });
  if (found) return found._id;
  const now = new Date();
  const { insertedId } = await bucketsCollection().insertOne({
    userId: user.userId,
    name: GROCERIES_BUCKET.name,
    type: GROCERIES_BUCKET.type,
    color: GROCERIES_BUCKET.color,
    sortOrder: 0,
    archivedAt: null,
    system: GROCERIES_BUCKET.system,
    createdAt: now,
    updatedAt: now,
  });
  return insertedId;
}

let priority = 0;

type TaskOptions = {
  notes?: string;
  /** A generated line's amount: `{ numeric, unit }`. */
  amount?: { numeric: number; unit: string };
  status?: "active" | "completed";
  bucketId?: ObjectId | null;
  cartOccurrenceKey?: string;
};

async function addTask(user: TestUserSession, title: string, options: TaskOptions = {}): Promise<ObjectId> {
  const bucketId = options.bucketId !== undefined ? options.bucketId : await groceriesBucket(user);
  const now = new Date();
  let shopping: TodoShopping | undefined;
  if (options.amount) {
    const itemKey = groceryItemKey(title);
    shopping = {
      itemKey,
      weekIso: WEEK_ISO,
      occurrenceKey: groceryOccurrenceKey(WEEK_ISO, itemKey),
      quantity: { ...options.amount, packaged: false },
      quantityText: `${options.amount.numeric} ${options.amount.unit}`.trim(),
      fromRecipeIds: [],
    };
  }
  const { insertedId } = await todosCollection().insertOne({
    userId: user.userId,
    title,
    notes: options.notes ?? null,
    bucketId,
    status: options.status ?? "active",
    dueDate: null,
    priorityOrder: priority++,
    completedAt: options.status === "completed" ? now : null,
    ...(shopping ? { shopping, source: "mealPlan" as const } : { source: "manual" as const }),
    ...(options.cartOccurrenceKey ? { cartOccurrenceKey: options.cartOccurrenceKey } : {}),
    createdAt: now,
    updatedAt: now,
  });
  return insertedId;
}

async function approve(
  user: TestUserSession,
  itemKey: string,
  product: { upc: string; brand: string | null; description: string },
  upc = product.upc,
) {
  const saved = await rateProduct(user.userId, itemKey, {
    upc,
    brand: product.brand,
    description: product.description,
    rating: "up",
  });
  expect(saved).not.toBe("limit-reached");
}

async function setRules(user: TestUserSession, rules: ProductTypeRule[]) {
  await profilesCollection().updateOne(
    { userId: user.userId },
    { $set: { productTypeRules: rules }, $setOnInsert: { createdAt: new Date() } },
    { upsert: true },
  );
}

function rule(productTypeKey: string, overrides: Partial<ProductTypeRule> = {}): ProductTypeRule {
  return {
    productTypeKey,
    require: [],
    preferTags: [],
    preferBrands: [],
    avoidTags: [],
    avoidBrands: [],
    qualityTier: null,
    ...overrides,
  };
}

/** Starts a build, waits for it, and answers the run as `GET /:id` does. */
async function build(
  user: TestUserSession,
  body: Record<string, unknown> = { weekOf: WEEK_OF },
  instance = app,
): Promise<CartRun> {
  const started = await as(user, instance).post(URL, body);
  expect(started.statusCode, started.body).toBe(202);
  const { run } = started.json<{ run: CartRun }>();
  expect(run.status).toBe("building");
  await instance.cartRuns!.idle();
  return read(user, run.id, instance);
}

async function read(user: TestUserSession, id: string, instance = app): Promise<CartRun> {
  const response = await as(user, instance).get(`${URL}/${id}`);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<{ run: CartRun }>().run;
}

function lineFor(run: CartRun, title: string): CartLine {
  const line = run.lines.find((each) => each.title === title);
  if (!line) throw new Error(`No line "${title}"`);
  return line;
}

async function patchLine(user: TestUserSession, run: CartRun, line: CartLine, body: Record<string, unknown>) {
  return as(user).patch(`${URL}/${run.id}/lines/${line.id}`, body);
}

async function stored(run: CartRun): Promise<CartRunDocument> {
  return (await cartRunsCollection().findOne({ _id: new ObjectId(run.id) }))!;
}

const searchCalls = () => kroger.calls.filter((call) => call.method === "searchProducts");

/**
 * Starts a build at `store` through the service, which checks nothing about
 * the store (the route does): how a test builds at a second store, as after
 * the user changes theirs, though the fake has one with pickup.
 */
async function startAt(
  user: TestUserSession,
  store: KrogerStore,
  body: { weekOf?: string; includeOtherStores?: boolean } = {},
) {
  const profile = await getProfile(user.userId, () => {});
  const started = await app.cartRuns!.start(
    user.userId,
    { weekOf: body.weekOf ?? WEEK_OF, includeOtherStores: body.includeOtherStores ?? false, profile, store },
    app.log,
  );
  if (started === "nothing") throw new Error("Nothing to build");
  return started.run;
}

/** The fake's second store, which the route refuses (no pickup), as the store a user changed to. */
async function otherStore(): Promise<KrogerStore> {
  return (await kroger.getStore(NO_PICKUP_STORE))!;
}

/** A body that fails to parse: a refusal that answers with its own status never read it. */
const UNREADABLE_BODY = "{not json";

describe("building a run", () => {
  it("builds the Groceries list into a run whose lines follow the picking rules", async () => {
    await approve(alice, "egg", ORGANIC_EGGS);
    await approve(alice, "milk", GALLON);
    await approve(alice, "butter", BUTTER);
    await addTask(alice, "Eggs", { amount: { numeric: 12, unit: "" } });
    await addTask(alice, "Milk", { amount: { numeric: 1, unit: "gal" } });
    await addTask(alice, "Olive oil", { amount: { numeric: 16, unit: "fl oz" } });
    await addTask(alice, "Butter", { amount: { numeric: 1, unit: "lb" } });

    const run = await build(alice);
    expect(run).toMatchObject({
      status: "needsApproval",
      weekIso: WEEK_ISO,
      includeOtherStores: false,
      leftOut: 0,
      stale: false,
      pricesStale: false,
      failure: null,
      sentBefore: null,
      store: { locationId: STORE },
    });
    expect(run.lines.map((line) => line.title)).toEqual(["Eggs", "Milk", "Olive oil", "Butter"]);

    // An approved product, picked, and a cheaper unapproved one offered, never picked.
    expect(lineFor(run, "Eggs")).toMatchObject({
      status: "matched",
      pick: "approved",
      selectedUpc: ORGANIC_EGGS.upc,
      offer: { upc: KROGER_EGGS.upc },
      packageCount: 1,
      chosenBy: "default",
      taskActive: true,
    });
    // The gallon approved: two half gallons on sale beat it, as another size of the same product.
    expect(lineFor(run, "Milk")).toMatchObject({ pick: "approved", selectedUpc: HALF_GALLON.upc, packageCount: 2 });
    // Nothing approved: new for you, the cheapest per unit.
    expect(lineFor(run, "Olive oil")).toMatchObject({ pick: "newForYou", selectedUpc: KROGER_OIL.upc, offer: null });
    expect(lineFor(run, "Butter")).toMatchObject({ pick: "approved", selectedUpc: BUTTER.upc });
    expect(run.estimatedTotal).toBeGreaterThan(0);
    expect(
      searchCalls()
        .map((call) => call.term)
        .sort(),
    ).toEqual(["butter", "egg", "milk", "olive oil"]);
  });

  it("asks to confirm a brand bought before, from a bulk add with no code", async () => {
    const added = await as(alice).post("/api/purchases/bulk", {
      requestId: randomUUID(),
      entries: [{ name: "Olive oil", brand: "Golden Field" }],
    });
    expect(added.statusCode, added.body).toBe(201);
    await addTask(alice, "Olive oil");
    const run = await build(alice);
    expect(lineFor(run, "Olive oil")).toMatchObject({ pick: "confirmBrand", selectedUpc: GOLDEN_OIL.upc });
  });

  it("gives each line that needs a look its reason", async () => {
    await setRules(alice, [
      rule("cheese", { require: ["organic"] }),
      rule("tofu", { avoidBrands: ["Golden Field", "Simple Truth Organic"] }),
    ]);
    await addTask(alice, "TP");
    await addTask(alice, "Coffee");
    await addTask(alice, "Pink salmon");
    await addTask(alice, "Cheddar cheese", { amount: { numeric: 8, unit: "oz" } });
    await addTask(alice, "Tofu", { amount: { numeric: 14, unit: "oz" } });
    await addTask(alice, "Butter");
    await addTask(alice, "Eggs", { amount: { numeric: 2, unit: "lb" } });
    await addTask(alice, "Rice", { amount: { numeric: 1, unit: "oz" } });
    await addTask(alice, "Milk", { amount: { numeric: 30, unit: "gal" } });

    const run = await build(alice);
    const reasons = Object.fromEntries(run.lines.map((line) => [line.title, [line.status, line.reviewReason]]));
    expect(reasons).toEqual({
      TP: ["needsReview", "noMatch"],
      Coffee: ["needsReview", "noMatch"],
      "Pink salmon": ["needsReview", "unavailable"],
      "Cheddar cheese": ["needsReview", "ruleUnmet"],
      Tofu: ["needsReview", "onlyAvoided"],
      Butter: ["needsReview", "noAmount"],
      Eggs: ["needsReview", "ambiguousUnits"],
      Rice: ["needsReview", "largeSurplus"],
      Milk: ["needsReview", "capped"],
    });
    // "TP" names no term Kroger takes: it's never searched.
    expect(searchCalls().some((call) => call.term === "tp")).toBe(false);
  });

  it("leaves out items bought elsewhere, unless asked to include them", async () => {
    await addTask(alice, "Milk");
    await addTask(alice, "Butter");
    const saved = await as(alice).patch("/api/items", { itemKey: "butter", store: "Costco" });
    expect(saved.statusCode, saved.body).toBe(200);

    const atKroger = await build(alice);
    expect(atKroger.lines.map((line) => line.title)).toEqual(["Milk"]);
    const everything = await build(alice, { weekOf: WEEK_OF, includeOtherStores: true });
    expect(everything.id).toBe(atKroger.id);
    expect(everything.includeOtherStores).toBe(true);
    expect(everything.lines.map((line) => line.title)).toEqual(["Milk", "Butter"]);
  });

  it(`takes at most ${CART_RUN_LINES_MAX} lines, by the list's order, and counts the rest`, async () => {
    const bucketId = await groceriesBucket(alice);
    const now = new Date();
    await todosCollection().insertMany(
      Array.from({ length: CART_RUN_LINES_MAX + 3 }, (_, index) => ({
        userId: alice.userId,
        title: `TP ${index}`,
        notes: null,
        bucketId,
        status: "active" as const,
        dueDate: null,
        priorityOrder: index,
        completedAt: null,
        createdAt: now,
        updatedAt: now,
      })),
    );
    const run = await build(alice);
    expect(run.lines).toHaveLength(CART_RUN_LINES_MAX);
    expect(run.leftOut).toBe(3);
    expect(run.lines[0].title).toBe("TP 0");
    expect(run.lines.at(-1)!.title).toBe(`TP ${CART_RUN_LINES_MAX - 1}`);
  });

  it("carries the user's choices over to a rebuild, matched by task", async () => {
    await addTask(alice, "Olive oil", { amount: { numeric: 16, unit: "fl oz" } });
    await addTask(alice, "Milk", { amount: { numeric: 1, unit: "gal" } });
    await addTask(alice, "Butter", { amount: { numeric: 1, unit: "lb" } });
    await addTask(alice, "Eggs", { amount: { numeric: 12, unit: "" } });
    const first = await build(alice);
    const oil = lineFor(first, "Olive oil");
    const other = oil.candidates.find((candidate) => candidate.upc !== oil.selectedUpc)!;
    expect((await patchLine(alice, first, oil, { choose: { upc: other.upc } })).statusCode).toBe(200);
    expect((await patchLine(alice, first, lineFor(first, "Milk"), { packageCount: 3 })).statusCode).toBe(200);
    expect((await patchLine(alice, first, lineFor(first, "Butter"), { skip: "haveIt" })).statusCode).toBe(200);
    expect((await patchLine(alice, first, lineFor(first, "Eggs"), { keepUsual: true })).statusCode).toBe(200);

    const rebuilt = await build(alice);
    expect(rebuilt.id).toBe(first.id);
    expect(lineFor(rebuilt, "Olive oil")).toMatchObject({ selectedUpc: other.upc, chosenBy: "swap", reviewed: true });
    expect(lineFor(rebuilt, "Milk")).toMatchObject({ packageCount: 3, countSetByUser: true, reviewed: true });
    expect(lineFor(rebuilt, "Butter")).toMatchObject({ status: "skipped", skipReason: "haveIt" });
    expect(lineFor(rebuilt, "Eggs")).toMatchObject({ reviewed: true });
  });

  it("carries a skip and a review only to the same purchase, not to a new week's on the same task", async () => {
    const oilTask = await addTask(alice, "Olive oil", { amount: { numeric: 16, unit: "fl oz" } });
    const butterTask = await addTask(alice, "Butter", { amount: { numeric: 1, unit: "lb" } });
    const eggsTask = await addTask(alice, "Eggs", { amount: { numeric: 12, unit: "" } });
    const first = await build(alice);
    const oil = lineFor(first, "Olive oil");
    const other = oil.candidates.find((candidate) => candidate.upc !== oil.selectedUpc)!;
    expect((await patchLine(alice, first, oil, { choose: { upc: other.upc } })).statusCode).toBe(200);
    expect((await patchLine(alice, first, lineFor(first, "Butter"), { skip: "haveIt" })).statusCode).toBe(200);
    expect((await patchLine(alice, first, lineFor(first, "Eggs"), { keepUsual: true })).statusCode).toBe(200);

    // Generating next week's list rewrites the same tasks with that week's purchase.
    const nextWeek = "2026-12-21";
    for (const [task, itemKey] of [
      [oilTask, "olive oil"],
      [butterTask, "butter"],
      [eggsTask, "eggs"],
    ] as const) {
      await todosCollection().updateOne(
        { _id: task },
        {
          $set: {
            "shopping.weekIso": nextWeek,
            "shopping.occurrenceKey": groceryOccurrenceKey(nextWeek, itemKey),
            updatedAt: new Date(),
          },
        },
      );
    }
    const rebuilt = await build(alice);
    // The product they chose is still their choice; last week's "have it" and look aren't this week's.
    expect(lineFor(rebuilt, "Olive oil")).toMatchObject({ selectedUpc: other.upc, chosenBy: "swap" });
    expect(lineFor(rebuilt, "Butter")).toMatchObject({ skipReason: null });
    expect(lineFor(rebuilt, "Butter").status).not.toBe("skipped");
    expect(lineFor(rebuilt, "Eggs")).toMatchObject({ reviewed: false });
  });

  it("searches a line the user searched again with their own words when it rebuilds", async () => {
    await addTask(alice, "TP");
    const first = await build(alice);
    const line = lineFor(first, "TP");
    const searched = await as(alice).post(`${URL}/${first.id}/lines/${line.id}/search`, { term: "olive oil" });
    expect(searched.statusCode, searched.body).toBe(200);
    expect((await patchLine(alice, first, line, { choose: { upc: KROGER_OIL.upc } })).statusCode).toBe(200);

    const rebuilt = await build(alice);
    expect(lineFor(rebuilt, "TP")).toMatchObject({
      searchTerm: "olive oil",
      selectedUpc: KROGER_OIL.upc,
      chosenBy: "search",
    });
  });

  it("carries nothing over to a task renamed to another item", async () => {
    const task = await addTask(alice, "TP");
    const first = await build(alice);
    const line = lineFor(first, "TP");
    const searched = await as(alice).post(`${URL}/${first.id}/lines/${line.id}/search`, { term: "olive oil" });
    expect(searched.statusCode, searched.body).toBe(200);
    expect((await patchLine(alice, first, line, { choose: { upc: KROGER_OIL.upc } })).statusCode).toBe(200);

    await todosCollection().updateOne({ _id: task }, { $set: { title: "Butter", updatedAt: new Date() } });
    kroger.reset();
    const butter = lineFor(await build(alice), "Butter");
    expect(butter).toMatchObject({ searchTerm: null, chosenBy: "default" });
    expect(butter.selectedUpc).not.toBe(KROGER_OIL.upc);
    expect(searchCalls().map((call) => call.method === "searchProducts" && call.term)).toEqual(["butter"]);
  });

  it("leaves a count behind once the task's amount changes, and doesn't call the line reviewed", async () => {
    const task = await addTask(alice, "Butter");
    const first = await build(alice);
    const line = lineFor(first, "Butter");
    expect(line.reviewReason).toBe("noAmount");
    expect((await patchLine(alice, first, line, { packageCount: 2 })).statusCode).toBe(200);

    // Two packages for 5 lb would be short, which no review reason flags.
    await todosCollection().updateOne({ _id: task }, { $set: { notes: "5 lb", updatedAt: new Date() } });
    const rebuilt = lineFor(await build(alice), "Butter");
    expect(rebuilt).toMatchObject({ countSetByUser: false, reviewed: false });
    expect(rebuilt.packageCount).toBeGreaterThanOrEqual(5);
  });

  it("saves a list of lines that name no searchable item without calling Kroger", async () => {
    await addTask(alice, "TP");
    const run = await build(alice);
    expect(run).toMatchObject({ status: "needsApproval", failure: null, pricesAsOf: null });
    expect(lineFor(run, "TP")).toMatchObject({ reviewReason: "noMatch", candidates: [] });
    expect(kroger.calls.filter((call) => call.method !== "getStore")).toEqual([]);
  });

  it("uses the occurrence key a send recorded on the task, else the generated line's, else the task's", async () => {
    const sent = await addTask(alice, "Milk", { amount: { numeric: 1, unit: "gal" }, cartOccurrenceKey: "cart:sent" });
    const generated = await addTask(alice, "Butter", { amount: { numeric: 1, unit: "lb" } });
    const manual = await addTask(alice, "Eggs");
    const run = await build(alice);
    const lines = new Map((await stored(run)).lines.map((line) => [line.todoId.toHexString(), line]));
    expect(lines.get(sent.toHexString())!.occurrenceKey).toBe("cart:sent");
    expect(lines.get(generated.toHexString())).toMatchObject({
      occurrenceKey: groceryOccurrenceKey(WEEK_ISO, "butter"),
      baseItemKey: "butter",
      purchaseQuantity: { numeric: 1, unit: "lb" },
    });
    expect(lines.get(manual.toHexString())).toMatchObject({
      occurrenceKey: taskOccurrenceKey(manual.toHexString()),
      purchaseQuantity: null,
    });
  });

  it("sets expiresAt 180 days after the build", async () => {
    await addTask(alice, "Milk");
    const run = await build(alice);
    expect((await stored(run)).expiresAt).toEqual(new Date(clock.getTime() + 180 * DAY_MS));
  });
});

describe("refusals", () => {
  it("is a 409 for a user who turned Kroger off, before reading the body", async () => {
    await addTask(alice, "Milk");
    await profilesCollection().updateOne({ userId: alice.userId }, { $set: { krogerOptOut: true } });
    const refused = await as(alice).post(URL, UNREADABLE_BODY);
    expect(refused.statusCode).toBe(409);
    expect(refused.json<{ message: string }>().message).toBe(KROGER_TURNED_OFF_MESSAGE);
    expect(refused.headers["cache-control"]).toBe("no-store");
  });

  it("is a 409 with no store, before reading the body", async () => {
    await setKrogerLocationId(alice.userId, null);
    const refused = await as(alice).post(URL, UNREADABLE_BODY);
    expect(refused.statusCode).toBe(409);
    expect(refused.json<{ message: string }>().message).toMatch(/Choose your Kroger store/);
  });

  it.each([
    ["a store with no pickup", NO_PICKUP_STORE, /doesn't offer pickup/],
    ["a store Kroger no longer lists", "00000099", /no longer lists your store/],
    ["a store with no time zone", NO_TIMEZONE_STORE, /doesn't list your store's time zone/],
  ])("is a 409 for %s, before reading the body", async (_name, store, message) => {
    await setKrogerLocationId(alice.userId, store);
    const refused = await as(alice).post(URL, UNREADABLE_BODY);
    expect(refused.statusCode).toBe(409);
    expect(refused.json<{ message: string }>().message).toMatch(message);
    expect(await cartRunsCollection().countDocuments()).toBe(0);
  });

  it("is a 503 when Kroger can't say what the store is", async () => {
    kroger.failNext({ kind: "unavailable" });
    expect((await as(alice).post(URL, UNREADABLE_BODY)).statusCode).toBe(503);
  });

  it("is a 409 with nothing on the Groceries list bought at Kroger", async () => {
    const none = await as(alice).post(URL, { weekOf: WEEK_OF });
    expect(none.statusCode).toBe(409);
    expect(none.json<{ message: string }>().message).toBe("Nothing on your Groceries list is bought at Kroger");
    await addTask(alice, "Butter");
    await as(alice).patch("/api/items", { itemKey: "butter", store: "Costco" });
    expect((await as(alice).post(URL, { weekOf: WEEK_OF })).statusCode).toBe(409);
    // A task in another list, or completed, isn't on the Groceries list.
    await addTask(alice, "Milk", { bucketId: null });
    await addTask(alice, "Eggs", { status: "completed" });
    expect((await as(alice).post(URL, { weekOf: WEEK_OF })).statusCode).toBe(409);
    expect(await cartRunsCollection().countDocuments()).toBe(0);
  });

  it("is a 400 for a body that isn't a build request", async () => {
    await addTask(alice, "Milk");
    expect((await as(alice).post(URL, { weekOf: "Wednesday" })).statusCode).toBe(400);
    expect((await as(alice).post(URL, { weekOf: WEEK_OF, extra: true })).statusCode).toBe(400);
  });

  it(`refuses a user's builds past ${CART_BUILDS_HOURLY_LIMIT} an hour, before reading the body, and no one else's`, async () => {
    const builder = await createUserSession(app);
    await setKrogerLocationId(builder.userId, STORE);
    await addTask(builder, "TP");
    for (let index = 0; index < CART_BUILDS_HOURLY_LIMIT; index++) {
      expect((await as(builder).post(URL, { weekOf: WEEK_OF })).statusCode).toBe(202);
      await app.cartRuns!.idle();
    }
    const refused = await as(builder).post(URL, UNREADABLE_BODY);
    expect(refused.statusCode).toBe(429);
    expect(refused.json<{ message: string }>().message).toMatch(
      /^A Kroger cart can be built 10 times an hour\. Try again in \d+ minutes?\.$/,
    );
    expect(Number(refused.headers["retry-after"])).toBeGreaterThan(0);
    await addTask(alice, "TP");
    expect((await as(alice).post(URL, { weekOf: WEEK_OF })).statusCode).toBe(202);
  });
});

describe("builds that overlap, stall or fail", () => {
  it("answers a build already running with the same choice as it stands, so a double press starts one", async () => {
    await addTask(alice, "Milk");
    kroger.searchDelayMs = 200;
    const first = await as(alice).post(URL, { weekOf: WEEK_OF });
    const second = await as(alice).post(URL, { weekOf: WEEK_OF });
    expect(second.statusCode).toBe(202);
    expect(second.json<{ run: CartRun }>().run.id).toBe(first.json<{ run: CartRun }>().run.id);
    await app.cartRuns!.idle();
    expect(searchCalls()).toHaveLength(1);
    expect(await cartRunsCollection().countDocuments()).toBe(1);
  });

  it("starts a new build on the same run when the other choice is pressed mid-build, and the new build's save wins", async () => {
    await addTask(alice, "Milk");
    await addTask(alice, "Butter");
    await as(alice).patch("/api/items", { itemKey: "butter", store: "Costco" });
    kroger.searchDelayMs = 200;
    const first = (await as(alice).post(URL, { weekOf: WEEK_OF })).json<{ run: CartRun }>().run;
    const firstBuild = (await stored(first)).buildId;
    const second = await as(alice).post(URL, { weekOf: WEEK_OF, includeOtherStores: true });
    expect(second.statusCode).toBe(202);
    expect(second.json<{ run: CartRun }>().run.id).toBe(first.id);
    expect((await stored(first)).buildId.equals(firstBuild)).toBe(false);
    await app.cartRuns!.idle();
    const run = await read(alice, first.id);
    expect(run).toMatchObject({ status: "needsApproval", includeOtherStores: true, failure: null });
    expect(run.lines.map((line) => line.title)).toEqual(["Milk", "Butter"]);
  });

  it("starts a new build when the store changed mid-build, and the new build's save wins", async () => {
    await addTask(alice, "Milk");
    kroger.searchDelayMs = 200;
    const first = (await as(alice).post(URL, { weekOf: WEEK_OF })).json<{ run: CartRun }>().run;
    const firstBuild = (await stored(first)).buildId;
    const other = await otherStore();
    const second = await startAt(alice, other);
    expect(second.id).toBe(first.id);
    expect(second.store?.locationId).toBe(other.locationId);
    expect((await stored(first)).buildId.equals(firstBuild)).toBe(false);
    await app.cartRuns!.idle();
    const run = await read(alice, first.id);
    expect(run).toMatchObject({ status: "needsApproval", failure: null });
    expect(run.store?.locationId).toBe(other.locationId);
    expect(searchCalls().some((call) => call.method === "searchProducts" && call.locationId === other.locationId)).toBe(
      true,
    );
  });

  it("sends Kroger nothing for a build started while the server closes", async () => {
    await addTask(alice, "Milk");
    const closingKroger = new FakeKrogerClient({ now: () => clock });
    const closing = buildApp({ kroger: closingKroger, llm: null, cartRuns: { now: () => clock } });
    await closing.ready();
    try {
      closing.cartRuns!.close();
      const started = await as(alice, closing).post(URL, { weekOf: WEEK_OF });
      expect(started.statusCode, started.body).toBe(202);
      await closing.cartRuns!.idle();
      expect(closingKroger.calls.filter((call) => call.method !== "getStore")).toEqual([]);
      const { id } = started.json<{ run: CartRun }>().run;
      expect(await read(alice, id, closing)).toMatchObject({ status: "failed", failure: "interrupted" });
    } finally {
      await closing.close();
    }
  });

  it("doesn't read a slow build as interrupted while it beats its heartbeat, even from another process", async () => {
    await addTask(alice, "Milk");
    const slowKroger = new FakeKrogerClient({ now: () => clock });
    slowKroger.delayMs = 400;
    const builder = buildApp({
      kroger: slowKroger,
      llm: null,
      cartRuns: { now: () => new Date(), heartbeatMs: 20, stuckMs: 150 },
    });
    const reader = buildApp({
      kroger: new FakeKrogerClient(),
      llm: null,
      cartRuns: { now: () => new Date(), stuckMs: 150 },
    });
    await Promise.all([builder.ready(), reader.ready()]);
    try {
      const started = await as(alice, builder).post(URL, { weekOf: WEEK_OF });
      expect(started.statusCode, started.body).toBe(202);
      const { id } = started.json<{ run: CartRun }>().run;
      await new Promise((resolve) => setTimeout(resolve, 300));
      // Older than stuckMs since it started, but beating: still building.
      expect((await read(alice, id, reader)).status).toBe("building");
      await builder.cartRuns!.idle();
      expect((await read(alice, id, reader)).status).toBe("needsApproval");
    } finally {
      await builder.close();
      await reader.close();
    }
  });

  it("repairs a build a restart left stuck to failed, and builds anew on the next press", async () => {
    await addTask(alice, "Milk");
    const stuck = await insertRun(alice, { status: "building", heartbeatAt: new Date(clock.getTime() - 3 * 60_000) });
    const repaired = await read(alice, stuck._id.toHexString());
    expect(repaired).toMatchObject({ status: "failed", failure: "interrupted" });
    expect((await stored(repaired)).open).toBeUndefined();
    expect((await stored(repaired)).expiresAt).toEqual(new Date(clock.getTime() + 7 * DAY_MS));

    // Stuck again, unread: the next press repairs it, deletes it as failed, and builds anew.
    await insertRun(alice, { status: "building", heartbeatAt: new Date(clock.getTime() - 3 * 60_000) });
    const run = await build(alice);
    expect(run.status).toBe("needsApproval");
    expect(await cartRunsCollection().countDocuments({ userId: alice.userId })).toBe(1);
  });

  it("deletes the user's failed runs when a new build starts, and no one else's", async () => {
    await addTask(alice, "Milk");
    await insertRun(alice, { status: "failed", open: false, failure: "unavailable" });
    await insertRun(alice, { status: "failed", open: false, failure: "unavailable" });
    const bobs = await insertRun(bob, { status: "failed", open: false, failure: "unavailable" });
    const run = await build(alice);
    expect(
      (await cartRunsCollection().find({ userId: alice.userId }).toArray()).map((each) => each._id.toHexString()),
    ).toEqual([run.id]);
    expect(await cartRunsCollection().countDocuments({ _id: bobs._id })).toBe(1);
  });

  it("keeps a rebuild's previous lines and choices when every search fails, with the failure shown", async () => {
    await addTask(alice, "Milk", { amount: { numeric: 1, unit: "gal" } });
    const first = await build(alice);
    expect((await patchLine(alice, first, lineFor(first, "Milk"), { skip: "haveIt" })).statusCode).toBe(200);
    const before = await stored(first);

    clock = new Date(WEDNESDAY.getTime() + 60_000);
    kroger.failNextSearch("unavailable");
    const rebuilt = await build(alice);
    expect(rebuilt).toMatchObject({ status: "needsApproval", failure: "unavailable" });
    expect(lineFor(rebuilt, "Milk")).toMatchObject({ skipReason: "haveIt", status: "skipped" });
    const after = await stored(rebuilt);
    expect(after.open).toBe(true);
    expect(after.expiresAt).toEqual(before.expiresAt);
    expect(after.lines).toEqual(before.lines);
    // The review works again.
    expect((await patchLine(alice, rebuilt, lineFor(rebuilt, "Milk"), { unskip: true })).statusCode).toBe(200);
  });

  it("puts back the week, store and include choice a failed rebuild's kept lines were built with", async () => {
    await addTask(alice, "Milk", { amount: { numeric: 1, unit: "gal" } });
    const first = await build(alice);
    kroger.failNextSearch("unavailable");
    await startAt(alice, await otherStore(), { weekOf: "2026-12-23", includeOtherStores: true });
    await app.cartRuns!.idle();
    const rebuilt = await read(alice, first.id);
    expect(rebuilt).toMatchObject({
      status: "needsApproval",
      failure: "unavailable",
      weekIso: WEEK_ISO,
      includeOtherStores: false,
    });
    expect(rebuilt.store?.locationId).toBe(STORE);
    expect(rebuilt.lines).toEqual(first.lines);
    const after = await stored(rebuilt);
    expect(after.locationId).toBe(STORE);
    expect(after.linesBuiltWith).toBeUndefined();
  });

  it("repairs an interrupted rebuild to its previous lines, open, with its expiresAt kept", async () => {
    await addTask(alice, "Milk");
    const first = await build(alice);
    const before = await stored(first);
    // Interrupted at another store, with other stores' items included.
    await cartRunsCollection().updateOne(
      { _id: before._id },
      {
        $set: {
          status: "building",
          buildId: new ObjectId(),
          heartbeatAt: new Date(clock.getTime() - 3 * 60_000),
          locationId: NO_PICKUP_STORE,
          includeOtherStores: true,
          linesBuiltWith: { weekIso: WEEK_ISO, locationId: STORE, includeOtherStores: false },
        },
      },
    );
    const repaired = await read(alice, first.id);
    expect(repaired).toMatchObject({ status: "needsApproval", failure: "interrupted", includeOtherStores: false });
    expect(repaired.store?.locationId).toBe(STORE);
    expect(repaired.lines).toEqual(first.lines);
    const after = await stored(first);
    expect(after.open).toBe(true);
    expect(after.expiresAt).toEqual(before.expiresAt);
    expect(after.linesBuiltWith).toBeUndefined();
  });

  it("fails a first build whose searches all fail, for 7 days, with no lines", async () => {
    await addTask(alice, "Milk");
    kroger.failNextSearch("rateLimited");
    const run = await build(alice);
    expect(run).toMatchObject({ status: "failed", failure: "rateLimited", lines: [] });
    const saved = await stored(run);
    expect(saved.open).toBeUndefined();
    expect(saved.expiresAt).toEqual(new Date(clock.getTime() + 7 * DAY_MS));
    // A new build starts a new run, and deletes the failed one.
    const next = await build(alice);
    expect(next.id).not.toBe(run.id);
    expect(await cartRunsCollection().countDocuments({ userId: alice.userId })).toBe(1);
  });

  it("marks a line notSearched when its term failed and another finished", async () => {
    await addTask(alice, "Milk");
    await addTask(alice, "Butter");
    kroger.failNextSearch("unavailable");
    const run = await build(alice);
    expect(run.status).toBe("needsApproval");
    expect(lineFor(run, "Milk")).toMatchObject({ status: "needsReview", reviewReason: "notSearched", candidates: [] });
    expect(lineFor(run, "Butter").reviewReason).toBe("noAmount");
  });

  it("fails a first build when a spent budget stops every search", async () => {
    await addTask(alice, "Milk");
    kroger.failNextSearch("budget");
    expect(await build(alice)).toMatchObject({ status: "failed", failure: "budget" });
  });

  it("leaves the lines a spent budget kept from being searched notSearched", async () => {
    for (const title of ["Milk", "Butter", "Eggs", "Rice", "Bread", "Lemons"]) await addTask(alice, title);
    kroger.searchDelayMs = 10;
    // Four searches at a time: the fifth spends the budget, and the run starts no more. It answers at once, with
    // the searches finished by then: those still in flight only fill the cache.
    kroger.failNextSearch("budget", 4);
    const run = await build(alice);
    expect(run.status).toBe("needsApproval");
    const notSearched = run.lines.filter((line) => line.reviewReason === "notSearched").map((line) => line.title);
    expect(notSearched).toEqual(expect.arrayContaining(["Bread", "Lemons"]));
    expect(notSearched).not.toContain("Milk");
    expect(lineFor(run, "Milk").candidates.length).toBeGreaterThan(0);
  });
});

describe("approved lookups", () => {
  /** A Kroger 13-digit code as a receipt's 12-digit UPC-A prints it: its last 11 digits and a check digit. */
  function upcA(kroger13: string): string {
    const body = kroger13.slice(-11);
    const sum = [...body].reduce((total, digit, index) => total + Number(digit) * (index % 2 === 0 ? 3 : 1), 0);
    return `${body}${(10 - (sum % 10)) % 10}`;
  }

  it("looks up a product rated under a receipt's code form that the search missed, and picks it", async () => {
    await approve(alice, "coffee", KROGER_OIL, upcA(KROGER_OIL.upc));
    await approve(alice, "paper towel", BUTTER, String(Number(BUTTER.upc)));
    await addTask(alice, "Coffee");
    await addTask(alice, "Paper towels");
    const run = await build(alice);
    expect(lineFor(run, "Coffee")).toMatchObject({ pick: "approved", selectedUpc: KROGER_OIL.upc });
    expect(lineFor(run, "Paper towels")).toMatchObject({ pick: "approved", selectedUpc: BUTTER.upc });
    const lookups = kroger.calls.filter((call) => call.method === "getProduct");
    expect(lookups.map((call) => call.method === "getProduct" && call.idOrUpc).sort()).toEqual(
      [KROGER_OIL.upc, BUTTER.upc].sort(),
    );
  });

  it("doesn't look up an approved product the search found, nor a tried or rejected one", async () => {
    await approve(alice, "milk", GALLON);
    await rateProduct(alice.userId, "coffee", {
      upc: KROGER_OIL.upc,
      brand: "Kroger",
      description: KROGER_OIL.description,
      rating: "down",
    });
    await addTask(alice, "Milk");
    await addTask(alice, "Coffee");
    await build(alice);
    expect(kroger.calls.filter((call) => call.method === "getProduct")).toEqual([]);
  });

  it("looks up nothing for a line searched in the user's own words, which picks only from their search", async () => {
    await approve(alice, "coffee", KROGER_OIL);
    await addTask(alice, "Coffee");
    const first = await build(alice);
    const coffee = lineFor(first, "Coffee");
    expect(coffee).toMatchObject({ pick: "approved", selectedUpc: KROGER_OIL.upc });
    const searched = await as(alice).post(`${URL}/${first.id}/lines/${coffee.id}/search`, { term: "salted butter" });
    expect(searched.json<{ line: CartLine }>().line).toMatchObject({ selectedUpc: null, reviewReason: "chooseOne" });

    kroger.reset();
    const rebuilt = await build(alice);
    expect(lineFor(rebuilt, "Coffee")).toMatchObject({
      searchTerm: "salted butter",
      selectedUpc: null,
      reviewReason: "chooseOne",
    });
    expect(kroger.calls.filter((call) => call.method === "getProduct")).toEqual([]);
  });

  it("dates the prices by the oldest product a lookup took from the cache", async () => {
    const cachedKroger = withKrogerCache(new FakeKrogerClient({ now: () => clock }), { now: () => clock.getTime() });
    const cached = buildApp({
      kroger: cachedKroger,
      llm: null,
      cartRuns: { now: () => clock },
      recipeDeals: { now: () => clock },
    });
    await cached.ready();
    try {
      await approve(alice, "coffee", KROGER_OIL);
      await addTask(alice, "Coffee");
      // Looked up 55 minutes before the build, and kept: the build's searches are fresh.
      const lookedUpAt = clock;
      await cachedKroger.getProduct(KROGER_OIL.upc, STORE);
      clock = new Date(lookedUpAt.getTime() + 55 * 60_000);
      const run = await build(alice, { weekOf: WEEK_OF }, cached);
      expect(lineFor(run, "Coffee").selectedUpc).toBe(KROGER_OIL.upc);
      expect(run).toMatchObject({ pricesAsOf: lookedUpAt.toISOString(), pricesStale: false });
      clock = new Date(lookedUpAt.getTime() + 61 * 60_000);
      expect((await read(alice, run.id, cached)).pricesStale).toBe(true);
    } finally {
      await cached.close();
    }
  });

  it("tries at most 3 lookups a line", async () => {
    for (const product of FAKE_PRODUCTS.slice(0, 5)) {
      await approve(alice, "coffee", { upc: product.upc, brand: product.brand, description: product.description });
    }
    await addTask(alice, "Coffee");
    await build(alice);
    expect(kroger.calls.filter((call) => call.method === "getProduct")).toHaveLength(3);
  });
});

describe("the product check", () => {
  it("settles an ambiguous product with the model's yes", async () => {
    const llm = new FakeLlmClient();
    llm.respond("productCheck", FAKE_RESPONDERS.productCheck!);
    const checked = buildApp({ kroger, llm, productCheck: true, cartRuns: { now: () => clock } });
    await checked.ready();
    try {
      await addTask(alice, "Pork shoulder", { amount: { numeric: 2, unit: "lb" } });
      const withCheck = await build(alice, { weekOf: WEEK_OF }, checked);
      expect(lineFor(withCheck, "Pork shoulder")).toMatchObject({ selectedUpc: PORK_SHOULDER.upc, pick: "newForYou" });
      expect(llm.calls.filter((call) => call.kind === "productCheck")).toHaveLength(1);
    } finally {
      await checked.close();
    }
    // Without the check, an ambiguous product never counts.
    const without = await build(alice);
    expect(lineFor(without, "Pork shoulder").reviewReason).toBe("noMatch");
  });

  it("logs a product check that throws as a failed build, not a stopped one", async () => {
    const messages: string[] = [];
    const record = (_fields: unknown, message?: string) => {
      if (message) messages.push(message);
    };
    const log = {
      level: "info",
      info: record,
      warn: record,
      error: record,
      debug: record,
      trace: record,
      fatal: record,
      silent: () => {},
      child: () => log,
    } as unknown as FastifyBaseLogger;
    // A bug, or the database failing under the check's usage write: not the model, whose failures it answers.
    const productChecks = {
      verdicts: () => Promise.reject(new Error("A bug in the check")),
    } as unknown as ProductChecks;
    const cartRuns = createCartRuns({ kroger, saleChecks: app.saleChecks, productChecks, log, now: () => clock });
    await addTask(alice, "Pork shoulder", { amount: { numeric: 2, unit: "lb" } });
    const profile = await getProfile(alice.userId, () => {});
    const store = (await kroger.getStore(STORE))!;
    const started = await cartRuns.start(
      alice.userId,
      { weekOf: WEEK_OF, includeOtherStores: false, profile, store },
      log,
    );
    if (started === "nothing") throw new Error("Nothing to build");
    await cartRuns.idle();
    expect(await read(alice, started.run.id)).toMatchObject({ status: "failed", failure: "interrupted" });
    expect(messages).toContain("A cart build failed");
    // A stopped build logs its outcome as "interrupted" in this line; a failed one doesn't write it.
    expect(messages).not.toContain("Cart run built");
  });
});

/** A run inserted as a test needs it. */
async function insertRun(
  user: TestUserSession,
  overrides: Omit<Partial<CartRunDocument>, "open"> & { open?: boolean } = {},
): Promise<CartRunDocument> {
  const { open = true, ...rest } = overrides;
  const at = clock;
  const run: CartRunDocument = {
    _id: new ObjectId(),
    userId: user.userId,
    ...(open ? { open: true as const } : {}),
    status: "needsApproval",
    buildId: new ObjectId(),
    heartbeatAt: at,
    weekIso: WEEK_ISO,
    locationId: STORE,
    includeOtherStores: false,
    leftOut: 0,
    lines: [],
    sourceHash: null,
    builtAt: at,
    pricesAsOf: at,
    failure: null,
    createdAt: at,
    updatedAt: at,
    expiresAt: new Date(at.getTime() + 180 * DAY_MS),
    ...rest,
  };
  await cartRunsCollection().insertOne(run);
  return run;
}

function sentLine(occurrenceKey: string, sendResult: string | null, queuedAt: Date | null): CartRunLineDocument {
  return {
    id: new ObjectId().toHexString(),
    todoId: new ObjectId(),
    title: "Milk",
    itemKey: "milk",
    baseItemKey: "milk",
    occurrenceKey,
    purchaseQuantity: null,
    queuedAt,
    need: null,
    needText: null,
    status: "matched",
    reviewReason: null,
    reviewed: false,
    skipReason: null,
    pick: "approved",
    chosenBy: "default",
    selectedUpc: GALLON.upc,
    offer: null,
    rate: null,
    packageCount: 1,
    countSetByUser: false,
    surplusNote: null,
    searchTerm: null,
    candidates: [],
    selected: null,
    sendResult,
    rejectCode: null,
  };
}

describe("reading a run", () => {
  it("opens the cart view on the open run, else a recent send, else a failed first build", async () => {
    expect((await as(alice).get(`${URL}/current`)).json()).toEqual({ run: null });

    const days = (n: number) => new Date(clock.getTime() - n * DAY_MS);
    const failed = await insertRun(alice, {
      open: false,
      status: "failed",
      failure: "unavailable",
      createdAt: days(1),
    });
    expect((await as(alice).get(`${URL}/current`)).json<{ run: CartRun }>().run.id).toBe(failed._id.toHexString());

    // Sent before the build that failed, and it may still have items to check, send or mark done.
    const sent = await insertRun(alice, {
      open: false,
      status: "sentToCart",
      createdAt: days(5),
      sendStartedAt: days(5),
      sentAt: days(5),
    });
    expect((await as(alice).get(`${URL}/current`)).json<{ run: CartRun }>().run.id).toBe(sent._id.toHexString());

    await cartRunsCollection().deleteOne({ _id: failed._id });
    const sending = await insertRun(alice, {
      open: false,
      status: "sending",
      createdAt: days(1),
      sendStartedAt: days(1),
    });
    const current = (await as(alice).get(`${URL}/current`)).json<{ run: CartRun }>().run;
    expect(current).toMatchObject({ id: sending._id.toHexString(), status: "sending", sentAt: null });

    await cartRunsCollection().deleteOne({ _id: sending._id });
    // A send a restart interrupted: no sentAt.
    const stopped = await insertRun(alice, {
      open: false,
      status: "sendStopped",
      failure: "interrupted",
      createdAt: days(1),
      sendStartedAt: days(1),
    });
    expect((await as(alice).get(`${URL}/current`)).json<{ run: CartRun }>().run.id).toBe(stopped._id.toHexString());

    const open = await insertRun(alice, { createdAt: days(2) });
    expect((await as(alice).get(`${URL}/current`)).json<{ run: CartRun }>().run.id).toBe(open._id.toHexString());
    expect((await as(bob).get(`${URL}/current`)).json()).toEqual({ run: null });
  });

  it("doesn't open on a send older than 7 days, or let it hide a build that failed since", async () => {
    const old = new Date(clock.getTime() - 8 * DAY_MS);
    await insertRun(alice, { open: false, status: "sentToCart", createdAt: old, sendStartedAt: old, sentAt: old });
    expect((await as(alice).get(`${URL}/current`)).json()).toEqual({ run: null });
    const failed = await insertRun(alice, { open: false, status: "failed", failure: "unavailable" });
    expect((await as(alice).get(`${URL}/current`)).json<{ run: CartRun }>().run.id).toBe(failed._id.toHexString());
  });

  it("opens on the recent send when the open build was left stuck, and is repaired to failed", async () => {
    const sentAt = new Date(clock.getTime() - DAY_MS);
    const sent = await insertRun(alice, {
      open: false,
      status: "sentToCart",
      createdAt: sentAt,
      sendStartedAt: sentAt,
      sentAt,
    });
    const stuck = await insertRun(alice, { status: "building", heartbeatAt: new Date(clock.getTime() - DAY_MS) });
    expect((await as(alice).get(`${URL}/current`)).json<{ run: CartRun }>().run.id).toBe(sent._id.toHexString());
    expect(await read(alice, stuck._id.toHexString())).toMatchObject({ status: "failed", failure: "interrupted" });
  });

  it("is a 404 for a run that isn't the user's, or doesn't exist", async () => {
    const bobs = await insertRun(bob);
    expect((await as(alice).get(`${URL}/${bobs._id.toHexString()}`)).statusCode).toBe(404);
    expect((await as(alice).get(`${URL}/${new ObjectId().toHexString()}`)).statusCode).toBe(404);
    expect((await as(alice).get(`${URL}/nope`)).statusCode).toBe(400);
  });

  it("is stale once a task is added or completed, and marks a completed task's line done", async () => {
    const milk = await addTask(alice, "Milk");
    const run = await build(alice);
    expect(run.stale).toBe(false);
    await addTask(alice, "Butter");
    expect((await read(alice, run.id)).stale).toBe(true);

    const again = await build(alice);
    expect(again.stale).toBe(false);
    await todosCollection().updateOne(
      { _id: milk },
      { $set: { status: "completed", completedAt: new Date(), updatedAt: new Date() } },
    );
    const after = await read(alice, again.id);
    expect(after.stale).toBe(true);
    expect(lineFor(after, "Milk").taskActive).toBe(false);
    expect(after.estimatedTotal).toBe(0);
  });

  it("is stale once an item's store changes", async () => {
    await addTask(alice, "Milk");
    await addTask(alice, "Butter");
    const run = await build(alice);
    await as(alice).patch("/api/items", { itemKey: "butter", store: "Costco" });
    expect((await read(alice, run.id)).stale).toBe(true);
  });

  it("calls its prices stale after an hour", async () => {
    await addTask(alice, "Milk");
    const run = await build(alice);
    clock = new Date(WEDNESDAY.getTime() + 61 * 60_000);
    expect((await read(alice, run.id)).pricesStale).toBe(true);
  });

  it("counts lines sent before by another run: added, unknown, pending and queued, not skipped, rejected or unsent", async () => {
    const keys = ["a", "b", "c", "d", "e", "f", "g"].map((key) => taskOccurrenceKey(key));
    for (const [index, key] of keys.entries()) await addTask(alice, `TP ${index}`, { cartOccurrenceKey: key });
    const hoursAgo = (n: number) => new Date(clock.getTime() - n * 60 * 60_000);
    // A run still sending, and one a restart stopped: neither has a sentAt.
    await insertRun(alice, {
      open: false,
      status: "sending",
      sendStartedAt: hoursAgo(1),
      lines: [
        sentLine(keys[0], "added", hoursAgo(1)),
        sentLine(keys[1], "unknown", hoursAgo(2)),
        sentLine(keys[4], null, null),
      ],
    });
    await insertRun(alice, {
      open: false,
      status: "sendStopped",
      failure: "interrupted",
      sendStartedAt: hoursAgo(3),
      lines: [
        sentLine(keys[2], "pending", hoursAgo(3)),
        sentLine(keys[3], "queued", hoursAgo(3)),
        sentLine(keys[5], "rejected", hoursAgo(3)),
      ],
    });
    // Sent 20 days ago: outside the window.
    await insertRun(alice, {
      open: false,
      status: "sentToCart",
      sendStartedAt: new Date(clock.getTime() - 20 * DAY_MS),
      lines: [sentLine(keys[6], "added", new Date(clock.getTime() - 20 * DAY_MS))],
    });
    // Another user's send never counts.
    await insertRun(bob, {
      open: false,
      status: "sentToCart",
      sendStartedAt: hoursAgo(1),
      lines: [sentLine(keys[4], "added", hoursAgo(1))],
    });
    const run = await build(alice);
    expect(run.sentBefore).toEqual({ count: 4, lastSentAt: hoursAgo(1).toISOString() });
  });
});

describe("review actions", () => {
  async function milkRun() {
    await approve(alice, "egg", ORGANIC_EGGS);
    await addTask(alice, "Eggs", { amount: { numeric: 12, unit: "" } });
    await addTask(alice, "Milk", { amount: { numeric: 1, unit: "gal" } });
    await addTask(alice, "Butter");
    return build(alice);
  }

  it("takes the offer, keeps the usual, and swaps", async () => {
    const run = await milkRun();
    const eggs = lineFor(run, "Eggs");
    expect(eggs.offer?.upc).toBe(KROGER_EGGS.upc);
    const taken = await patchLine(alice, run, eggs, { choose: { upc: KROGER_EGGS.upc } });
    expect(taken.statusCode, taken.body).toBe(200);
    const body = taken.json<{ line: CartLine; estimatedTotal: number }>();
    expect(body.line).toMatchObject({ selectedUpc: KROGER_EGGS.upc, chosenBy: "offer", offer: null, reviewed: true });
    expect(body.estimatedTotal).toBe((await read(alice, run.id)).estimatedTotal);

    const usual = await patchLine(alice, run, eggs, { keepUsual: true });
    expect(usual.json<{ line: CartLine }>().line).toMatchObject({
      selectedUpc: ORGANIC_EGGS.upc,
      chosenBy: "default",
      reviewed: true,
    });

    const milk = lineFor(run, "Milk");
    const other = milk.candidates.find((candidate) => candidate.upc !== milk.selectedUpc)!;
    const swapped = await patchLine(alice, run, milk, { choose: { upc: other.upc } });
    expect(swapped.json<{ line: CartLine }>().line).toMatchObject({ selectedUpc: other.upc, chosenBy: "swap" });
  });

  it("skips and unskips, sets a count, and confirms", async () => {
    const run = await milkRun();
    const milk = lineFor(run, "Milk");
    expect((await patchLine(alice, run, milk, { skip: "haveIt" })).json<{ line: CartLine }>().line).toMatchObject({
      status: "skipped",
      skipReason: "haveIt",
    });
    expect((await patchLine(alice, run, milk, { unskip: true })).json<{ line: CartLine }>().line.skipReason).toBeNull();
    expect((await patchLine(alice, run, milk, { packageCount: 4 })).json<{ line: CartLine }>().line).toMatchObject({
      packageCount: 4,
      countSetByUser: true,
      reviewed: true,
    });
    const butter = lineFor(run, "Butter");
    expect(butter.reviewReason).toBe("noAmount");
    expect((await patchLine(alice, run, butter, { confirm: true })).json<{ line: CartLine }>().line.reviewed).toBe(
      true,
    );
  });

  it("refuses what isn't an action, a product that isn't a candidate, and a count or confirmation with no product", async () => {
    await addTask(alice, "TP");
    const run = await milkRun();
    const milk = lineFor(run, "Milk");
    expect((await patchLine(alice, run, milk, { packageCount: 25 })).statusCode).toBe(400);
    expect((await patchLine(alice, run, milk, { skip: "haveIt", unskip: true })).statusCode).toBe(400);
    expect((await patchLine(alice, run, milk, { choose: { upc: KROGER_OIL.upc } })).statusCode).toBe(400);
    const tp = lineFor(run, "TP");
    expect((await patchLine(alice, run, tp, { confirm: true })).statusCode).toBe(400);
    expect((await patchLine(alice, run, tp, { packageCount: 2 })).statusCode).toBe(400);
    expect((await patchLine(alice, run, { ...milk, id: "nope" }, { confirm: true })).statusCode).toBe(404);
    expect(
      (await as(alice).patch(`${URL}/${new ObjectId().toHexString()}/lines/${milk.id}`, { confirm: true })).statusCode,
    ).toBe(404);
  });

  it.each([
    ["out of stock", { unavailableReason: "outOfStock", stockLevel: "TEMPORARILY_OUT_OF_STOCK" }],
    ["unpriced", { unavailableReason: "unpriced", price: null }],
    ["with no pickup", { unavailableReason: "noPickup" }],
  ])("refuses choosing a product %s", async (_name, change) => {
    const run = await milkRun();
    const milk = lineFor(run, "Milk");
    const other = milk.candidates.find((candidate) => candidate.upc !== milk.selectedUpc)!;
    const doc = await stored(run);
    const lines = doc.lines.map((line) =>
      line.id === milk.id
        ? {
            ...line,
            candidates: line.candidates.map((candidate) =>
              candidate.upc === other.upc ? { ...candidate, ...change, eligible: false } : candidate,
            ),
          }
        : line,
    );
    await cartRunsCollection().updateOne({ _id: doc._id }, { $set: { lines } });
    const refused = await patchLine(alice, run, milk, { choose: { upc: other.upc } });
    expect(refused.statusCode).toBe(400);
    expect(refused.json<{ message: string }>().message).toMatch(/can't be added/);
  });

  it("lets the user choose a product missing a label their preferences require", async () => {
    await setRules(alice, [rule("milk", { require: ["organic"] })]);
    await addTask(alice, "Milk", { amount: { numeric: 1, unit: "gal" } });
    const run = await build(alice);
    const milk = lineFor(run, "Milk");
    expect(milk.selectedUpc).toBe(ORGANIC_MILK.upc);
    const unmet = milk.candidates.find((candidate) => candidate.unavailableReason === "ruleUnmet")!;
    const chosen = await patchLine(alice, run, milk, { choose: { upc: unmet.upc } });
    expect(chosen.statusCode, chosen.body).toBe(200);
    expect(chosen.json<{ line: CartLine }>().line).toMatchObject({ selectedUpc: unmet.upc, chosenBy: "swap" });
  });

  it("lets the user pick a product they turned down, this time, through a rebuild, until a thumbs down on it", async () => {
    const run = await milkRun();
    const eggs = lineFor(run, "Eggs");
    const rated = await patchLine(alice, run, eggs, { rate: { upc: ORGANIC_EGGS.upc, rating: "down" } });
    expect(rated.json<{ line: CartLine }>().line.selectedUpc).toBe(KROGER_EGGS.upc);
    const picked = await patchLine(alice, run, eggs, { choose: { upc: ORGANIC_EGGS.upc } });
    expect(picked.statusCode, picked.body).toBe(200);
    expect(picked.json<{ line: CartLine }>().line).toMatchObject({
      selectedUpc: ORGANIC_EGGS.upc,
      chosenBy: "swap",
      reviewed: true,
    });
    // Picked this time: the rating stays, so no build picks it on its own.
    const setting = await itemSettingsCollection().findOne({ userId: alice.userId, itemKey: "egg" });
    expect(setting?.products).toEqual([expect.objectContaining({ upc: ORGANIC_EGGS.upc, status: "rejected" })]);

    const rebuilt = await build(alice);
    expect(rebuilt.id).toBe(run.id);
    expect(lineFor(rebuilt, "Eggs")).toMatchObject({ selectedUpc: ORGANIC_EGGS.upc, chosenBy: "swap" });
    const down = await patchLine(alice, rebuilt, lineFor(rebuilt, "Eggs"), {
      rate: { upc: ORGANIC_EGGS.upc, rating: "down" },
    });
    expect(down.json<{ line: CartLine }>().line).toMatchObject({ selectedUpc: KROGER_EGGS.upc, chosenBy: "default" });
  });

  it("lets the user pick a product their preferences avoid, this time", async () => {
    await addTask(alice, "Milk", { amount: { numeric: 1, unit: "gal" } });
    const first = lineFor(await build(alice), "Milk");
    const other = first.candidates.find(
      (candidate) => candidate.upc !== first.selectedUpc && candidate.brand !== null,
    )!;
    await setRules(alice, [rule("milk", { avoidBrands: [other.brand!] })]);
    const run = await build(alice);
    const milk = lineFor(run, "Milk");
    expect(milk.candidates.find((candidate) => candidate.upc === other.upc)).toMatchObject({ avoided: true });
    const picked = await patchLine(alice, run, milk, { choose: { upc: other.upc } });
    expect(picked.statusCode, picked.body).toBe(200);
    expect(picked.json<{ line: CartLine }>().line).toMatchObject({ selectedUpc: other.upc, chosenBy: "swap" });
  });

  it("skips with no reason given, and a rebuild keeps the skip", async () => {
    const run = await milkRun();
    const skipped = await patchLine(alice, run, lineFor(run, "Milk"), { skip: "noReason" });
    expect(skipped.json<{ line: CartLine }>().line).toMatchObject({ status: "skipped", skipReason: "noReason" });
    const rebuilt = await build(alice);
    expect(lineFor(rebuilt, "Milk")).toMatchObject({ status: "skipped", skipReason: "noReason" });
  });

  it("buys an item elsewhere: saves its store and skips the line, and refuses Kroger", async () => {
    const run = await milkRun();
    const butter = lineFor(run, "Butter");
    const moved = await patchLine(alice, run, butter, { buyElsewhere: { store: "Costco" } });
    expect(moved.statusCode, moved.body).toBe(200);
    expect(moved.json<{ line: CartLine }>().line).toMatchObject({ status: "skipped", skipReason: "elsewhere" });
    expect(await itemSettingsCollection().findOne({ userId: alice.userId, itemKey: "butter" })).toMatchObject({
      store: "Costco",
    });
    expect((await patchLine(alice, run, butter, { buyElsewhere: { store: "Kroger" } })).statusCode).toBe(400);
  });

  it("puts the item's store back when a line bought elsewhere is unskipped, so a rebuild keeps it", async () => {
    const run = await milkRun();
    const butter = lineFor(run, "Butter");
    expect((await patchLine(alice, run, butter, { buyElsewhere: { store: "Costco" } })).statusCode).toBe(200);
    // Another store for it keeps the store it had before the first.
    expect((await patchLine(alice, run, butter, { buyElsewhere: { store: "Aldi" } })).statusCode).toBe(200);
    const unskipped = await patchLine(alice, run, butter, { unskip: true });
    expect(unskipped.statusCode, unskipped.body).toBe(200);
    expect(unskipped.json<{ line: CartLine }>().line).toMatchObject({ skipReason: null });
    expect(await itemSettingsCollection().findOne({ userId: alice.userId, itemKey: "butter" })).toMatchObject({
      store: null,
    });
    expect((await read(alice, run.id)).stale).toBe(false);
    expect(lineFor(await build(alice), "Butter").skipReason).toBeNull();
  });

  it("puts back the store the line was built with when an earlier Buy elsewhere saved the store but not the line", async () => {
    const run = await milkRun();
    const butter = lineFor(run, "Butter");
    // What a press leaves when its line write is refused (a rebuild that read the settings first): saved, not skipped.
    expect((await as(alice).patch("/api/items", { itemKey: "butter", store: "Costco" })).statusCode).toBe(200);
    expect((await patchLine(alice, run, butter, { buyElsewhere: { store: "Costco" } })).statusCode).toBe(200);
    expect((await patchLine(alice, run, butter, { unskip: true })).statusCode).toBe(200);
    expect(await itemSettingsCollection().findOne({ userId: alice.userId, itemKey: "butter" })).toMatchObject({
      store: null,
    });
  });

  it("puts back a store the item had before the run, through a rebuild that includes other stores", async () => {
    await addTask(alice, "Milk", { amount: { numeric: 1, unit: "gal" } });
    expect((await as(alice).patch("/api/items", { itemKey: "milk", store: "Costco" })).statusCode).toBe(200);
    const body = { weekOf: WEEK_OF, includeOtherStores: true };
    const run = await build(alice, body);
    expect((await patchLine(alice, run, lineFor(run, "Milk"), { buyElsewhere: { store: "Aldi" } })).statusCode).toBe(
      200,
    );
    const rebuilt = await build(alice, body);
    expect(lineFor(rebuilt, "Milk").skipReason).toBe("elsewhere");
    expect((await patchLine(alice, rebuilt, lineFor(rebuilt, "Milk"), { unskip: true })).statusCode).toBe(200);
    expect(await itemSettingsCollection().findOne({ userId: alice.userId, itemKey: "milk" })).toMatchObject({
      store: "Costco",
    });
  });

  it("rates a product: a thumbs up on a new pick makes it approved, a thumbs down on the default moves the pick", async () => {
    const run = await milkRun();
    const butter = lineFor(run, "Butter");
    const up = await patchLine(alice, run, butter, { rate: { upc: BUTTER.upc, rating: "up" } });
    expect(up.statusCode, up.body).toBe(200);
    expect(up.json<{ line: CartLine }>().line).toMatchObject({ pick: "approved", selectedUpc: BUTTER.upc });
    const setting = await itemSettingsCollection().findOne({ userId: alice.userId, itemKey: "butter" });
    expect(setting?.products).toEqual([
      expect.objectContaining({ upc: BUTTER.upc, status: "approved", brand: "Meadowbrook" }),
    ]);

    const eggs = lineFor(run, "Eggs");
    const down = await patchLine(alice, run, eggs, { rate: { upc: ORGANIC_EGGS.upc, rating: "down" } });
    expect(down.json<{ line: CartLine }>().line).toMatchObject({ selectedUpc: KROGER_EGGS.upc, pick: "newForYou" });
    expect((await patchLine(alice, run, eggs, { rate: { upc: GOLDEN_OIL.upc, rating: "up" } })).statusCode).toBe(400);
  });

  it("refuses an action on a run that's building, with no item setting written, even at the record limit", async () => {
    const run = await milkRun();
    const butter = lineFor(run, "Butter");
    await cartRunsCollection().updateOne({ _id: new ObjectId(run.id) }, { $set: { status: "building" } });
    for (const body of [
      { buyElsewhere: { store: "Costco" } },
      { rate: { upc: BUTTER.upc, rating: "up" } },
      { skip: "haveIt" },
    ]) {
      const refused = await patchLine(alice, run, butter, body);
      expect(refused.statusCode).toBe(409);
      expect(refused.json<{ message: string }>().message).toMatch(/being rebuilt/);
    }
    expect(await itemSettingsCollection().countDocuments({ userId: alice.userId, itemKey: "butter" })).toBe(0);

    // At the limit, the run's 409 still comes first.
    const now = new Date();
    await itemSettingsCollection().insertMany(
      Array.from({ length: USER_LIMITS.itemSettings.max }, (_, index) => ({
        userId: alice.userId,
        itemKey: `filler ${index}`,
        createdAt: now,
        updatedAt: now,
      })),
    );
    const refused = await patchLine(alice, run, butter, { buyElsewhere: { store: "Costco" } });
    expect(refused.statusCode).toBe(409);
    expect(refused.json<{ message: string }>().message).toMatch(/being rebuilt/);
  });

  it("answers limit-reached for a setting past the record limit on a run under review, and changes nothing", async () => {
    const run = await milkRun();
    const now = new Date();
    await itemSettingsCollection().deleteMany({ userId: alice.userId });
    await itemSettingsCollection().insertMany(
      Array.from({ length: USER_LIMITS.itemSettings.max }, (_, index) => ({
        userId: alice.userId,
        itemKey: `filler ${index}`,
        createdAt: now,
        updatedAt: now,
      })),
    );
    const butter = lineFor(run, "Butter");
    const refused = await patchLine(alice, run, butter, { buyElsewhere: { store: "Costco" } });
    expect(refused.statusCode).toBe(409);
    expect(refused.json<{ message: string }>().message).toMatch(/can keep up to/);
    expect(lineFor(await read(alice, run.id), "Butter").skipReason).toBeNull();
  });

  it("refuses actions on a sent run, and on a failed one", async () => {
    const run = await milkRun();
    const milk = lineFor(run, "Milk");
    await cartRunsCollection().updateOne(
      { _id: new ObjectId(run.id) },
      { $set: { status: "sentToCart" }, $unset: { open: "" } },
    );
    expect((await patchLine(alice, run, milk, { skip: "haveIt" })).json<{ message: string }>().message).toMatch(
      /already sent/,
    );
    await cartRunsCollection().updateOne({ _id: new ObjectId(run.id) }, { $set: { status: "failed" } });
    expect((await patchLine(alice, run, milk, { skip: "haveIt" })).statusCode).toBe(409);
  });

  it("is a 404 for another user's run", async () => {
    const run = await milkRun();
    const milk = lineFor(run, "Milk");
    expect((await patchLine(bob, run, milk, { skip: "haveIt" })).statusCode).toBe(404);
    expect(lineFor(await read(alice, run.id), "Milk").skipReason).toBeNull();
  });
});

describe("a rating saved while the cart changes", () => {
  afterEach(() => {
    hooks.afterRate = null;
  });

  async function butterRun() {
    await addTask(alice, "Butter");
    const run = await build(alice);
    return { run, butter: lineFor(run, "Butter") };
  }

  it("goes on the line of a rebuild that finished meanwhile", async () => {
    const { run, butter } = await butterRun();
    // The rebuild read the ratings before this one was saved, and kept the line as it was.
    hooks.afterRate = async () => {
      await cartRunsCollection().updateOne(
        { _id: new ObjectId(run.id) },
        { $set: { buildId: new ObjectId(), updatedAt: new Date(clock.getTime() + 1000) } },
      );
    };
    const up = await patchLine(alice, run, butter, { rate: { upc: BUTTER.upc, rating: "up" } });
    expect(up.statusCode, up.body).toBe(200);
    expect(up.json<{ line: CartLine }>().line).toMatchObject({ pick: "approved", selectedUpc: BUTTER.upc });
  });

  it("says it was saved and the cart is being rebuilt, while a rebuild runs", async () => {
    const { run, butter } = await butterRun();
    hooks.afterRate = async () => {
      await cartRunsCollection().updateOne(
        { _id: new ObjectId(run.id) },
        { $set: { status: "building", buildId: new ObjectId() } },
      );
    };
    const refused = await patchLine(alice, run, butter, { rate: { upc: BUTTER.upc, rating: "up" } });
    expect(refused.statusCode).toBe(409);
    expect(refused.json<{ message: string }>().message).toBe(SAVED_REBUILDING_MESSAGE);
  });

  it("says it was saved when the cart was deleted meanwhile", async () => {
    const { run, butter } = await butterRun();
    hooks.afterRate = async () => {
      await cartRunsCollection().deleteOne({ _id: new ObjectId(run.id) });
    };
    const refused = await patchLine(alice, run, butter, { rate: { upc: BUTTER.upc, rating: "up" } });
    expect(refused.statusCode).toBe(404);
    expect(refused.json<{ message: string }>().message).toBe(SAVED_DELETED_MESSAGE);
    expect(await itemSettingsCollection().findOne({ userId: alice.userId, itemKey: "butter" })).toMatchObject({
      products: [expect.objectContaining({ upc: BUTTER.upc, status: "approved" })],
    });
  });
});

describe("searching a line", () => {
  it("replaces the candidates with the user's own search, picks none they haven't approved, and lets them choose", async () => {
    await addTask(alice, "TP");
    const run = await build(alice);
    const tp = lineFor(run, "TP");
    const searched = await as(alice).post(`${URL}/${run.id}/lines/${tp.id}/search`, { term: "olive oil" });
    expect(searched.statusCode, searched.body).toBe(200);
    const { line } = searched.json<{ line: CartLine }>();
    expect(line).toMatchObject({ searchTerm: "olive oil", selectedUpc: null, reviewReason: "chooseOne" });
    expect(line.candidates.map((candidate) => candidate.upc).sort()).toEqual([GOLDEN_OIL.upc, KROGER_OIL.upc].sort());
    const chosen = await patchLine(alice, run, tp, { choose: { upc: KROGER_OIL.upc } });
    expect(chosen.json<{ line: CartLine }>().line).toMatchObject({ selectedUpc: KROGER_OIL.upc, chosenBy: "search" });
  });

  it("searches the item's own term as a build would, keeping no search term", async () => {
    await addTask(alice, "Butter", { amount: { numeric: 1, unit: "lb" } });
    kroger.failNextSearch("unavailable");
    const run = await build(alice);
    expect(run.status).toBe("failed");
    // A failed first build has no lines; build again with Kroger answering one term and not another.
    await addTask(alice, "Milk", { amount: { numeric: 1, unit: "gal" } });
    kroger.failNextSearch("unavailable");
    const next = await build(alice);
    const butter = lineFor(next, "Butter");
    expect(butter.reviewReason).toBe("notSearched");
    const searched = await as(alice).post(`${URL}/${next.id}/lines/${butter.id}/search`, { term: " Butter " });
    expect(searched.statusCode, searched.body).toBe(200);
    expect(searched.json<{ line: CartLine }>().line).toMatchObject({
      searchTerm: null,
      selectedUpc: BUTTER.upc,
      pick: "newForYou",
      status: "matched",
    });
  });

  it("is a 409 for a user who turned Kroger off after building, before reading the body, with no search sent", async () => {
    await addTask(alice, "TP");
    const run = await build(alice);
    const tp = lineFor(run, "TP");
    await profilesCollection().updateOne({ userId: alice.userId }, { $set: { krogerOptOut: true } });
    kroger.reset();
    const refused = await as(alice).post(`${URL}/${run.id}/lines/${tp.id}/search`, UNREADABLE_BODY);
    expect(refused.statusCode).toBe(409);
    expect(refused.json<{ message: string }>().message).toBe(KROGER_TURNED_OFF_MESSAGE);
    expect(kroger.calls).toEqual([]);
  });

  it("is a 503 when Kroger fails, and refuses a term too short", async () => {
    await addTask(alice, "TP");
    const run = await build(alice);
    const tp = lineFor(run, "TP");
    kroger.failNext({ kind: "unavailable" });
    expect((await as(alice).post(`${URL}/${run.id}/lines/${tp.id}/search`, { term: "olive oil" })).statusCode).toBe(
      503,
    );
    expect((await as(alice).post(`${URL}/${run.id}/lines/${tp.id}/search`, { term: "ab" })).statusCode).toBe(400);
  });

  it(`refuses a user's searches past ${CART_SEARCHES_HOURLY_LIMIT} an hour, before reading the body`, async () => {
    const searcher = await createUserSession(app);
    await setKrogerLocationId(searcher.userId, STORE);
    await addTask(searcher, "TP");
    const run = await build(searcher);
    const tp = lineFor(run, "TP");
    for (let index = 0; index < CART_SEARCHES_HOURLY_LIMIT; index++) {
      expect((await as(searcher).post(`${URL}/${run.id}/lines/${tp.id}/search`, { term: "milk" })).statusCode).toBe(
        200,
      );
    }
    const refused = await as(searcher).post(`${URL}/${run.id}/lines/${tp.id}/search`, UNREADABLE_BODY);
    expect(refused.statusCode).toBe(429);
    expect(refused.json<{ message: string }>().message).toMatch(/^Kroger can be searched 30 times an hour/);
  });
});

describe("deleting a run", () => {
  it("deletes an unsent run, refuses a sent one, and is a 404 for another user's", async () => {
    await addTask(alice, "Milk");
    const run = await build(alice);
    expect((await as(bob).delete(`${URL}/${run.id}`)).statusCode).toBe(404);
    expect((await as(alice).delete(`${URL}/${run.id}`)).statusCode).toBe(204);
    expect(await cartRunsCollection().countDocuments()).toBe(0);

    const sent = await insertRun(alice, { open: false, status: "sentToCart", sendStartedAt: clock, sentAt: clock });
    expect((await as(alice).delete(`${URL}/${sent._id.toHexString()}`)).statusCode).toBe(409);
    expect(await cartRunsCollection().countDocuments()).toBe(1);
  });

  it("stops a build started between reading the run and deleting it", async () => {
    await addTask(alice, "Milk");
    const raceKroger = new FakeKrogerClient({ now: () => clock });
    const racer = buildApp({ kroger: raceKroger, llm: null, cartRuns: { now: () => clock } });
    await racer.ready();
    const deleteOne = vi.spyOn(Collection.prototype, "deleteOne");
    try {
      const run = await build(alice, { weekOf: WEEK_OF }, racer);
      const store = (await raceKroger.getStore(STORE))!;
      // The rebuild's search, for an item the first build didn't search, waits long enough to see whether it's stopped.
      await addTask(alice, "Butter");
      raceKroger.delayMs = 5000;
      deleteOne.mockImplementationOnce(async function (this: Collection, ...args: Parameters<Collection["deleteOne"]>) {
        const profile = await getProfile(alice.userId, () => {});
        await racer.cartRuns!.start(
          alice.userId,
          { weekOf: WEEK_OF, includeOtherStores: false, profile, store },
          racer.log,
        );
        deleteOne.mockRestore();
        return this.deleteOne(...args);
      } as Collection["deleteOne"]);
      expect(await racer.cartRuns!.remove(alice.userId, new ObjectId(run.id))).toBe("deleted");
      const startedAt = performance.now();
      await racer.cartRuns!.idle();
      expect(performance.now() - startedAt).toBeLessThan(2000);
      expect(await cartRunsCollection().countDocuments({ userId: alice.userId })).toBe(0);
    } finally {
      deleteOne.mockRestore();
      await racer.close();
    }
  });
});

describe("logs", () => {
  it("never logs a term, item, product, UPC, title or price", async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        lines.push(chunk.toString());
        callback();
      },
    });
    const logKroger = new FakeKrogerClient({ now: () => clock });
    const logged = buildApp({
      kroger: logKroger,
      llm: null,
      logger: { level: "trace", stream, base: null },
      cartRuns: { now: () => clock },
    });
    await logged.ready();
    try {
      const user = await createUserSession(logged);
      await setKrogerLocationId(user.userId, STORE);
      await approve(user, "olive oil", GOLDEN_OIL);
      await approve(user, "coffee", KROGER_OIL);
      await addTask(user, "Olive oil", { amount: { numeric: 16, unit: "fl oz" } });
      await addTask(user, "Coffee");
      await addTask(user, "Butter");
      const run = await build(user, { weekOf: WEEK_OF }, logged);
      const butter = lineFor(run, "Butter");
      const oil = lineFor(run, "Olive oil");
      await as(user, logged).patch(`${URL}/${run.id}/lines/${oil.id}`, { choose: { upc: KROGER_OIL.upc } });
      await as(user, logged).patch(`${URL}/${run.id}/lines/${butter.id}`, { rate: { upc: BUTTER.upc, rating: "up" } });
      await as(user, logged).patch(`${URL}/${run.id}/lines/${butter.id}`, { buyElsewhere: { store: "Costco" } });
      await as(user, logged).post(`${URL}/${run.id}/lines/${butter.id}/search`, { term: "salted butter" });
      await as(user, logged).get(`${URL}/current`);
      await as(user, logged).delete(`${URL}/${run.id}`);

      const output = lines.join("\n");
      expect(output).toContain('"outcome":"needsApproval"');
      expect(output).toContain("Cart line changed");
      for (const word of [
        "olive",
        "Olive",
        "coffee",
        "Coffee",
        "butter",
        "Butter",
        "Meadowbrook",
        "Golden Field",
        "Kroger®",
        "Costco",
        GOLDEN_OIL.upc,
        KROGER_OIL.upc,
        BUTTER.upc,
      ]) {
        expect(output, word).not.toContain(word);
      }
    } finally {
      await logged.close();
    }
  });
});

describe("with Kroger off", () => {
  it("has no cart run routes", async () => {
    const off = buildApp({ kroger: null, llm: null });
    await off.ready();
    try {
      const user = await createUserSession(off);
      expect((await as(user, off).get(`${URL}/current`)).statusCode).toBe(404);
      expect((await as(user, off).post(URL, { weekOf: WEEK_OF })).statusCode).toBe(404);
      expect(off.cartRuns).toBeNull();
    } finally {
      await off.close();
    }
  });
});
