import { randomBytes, randomUUID } from "node:crypto";
import { Writable } from "node:stream";

import type { FastifyInstance } from "fastify";
import { Collection, ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { GROCERIES_BUCKET, groceryItemKey, groceryOccurrenceKey, taskOccurrenceKey } from "@todo-app/shared";
import type { CartLine, CartRun, CartSendRefusal } from "@todo-app/shared/cart-runs";
import { KROGER_TURNED_OFF_MESSAGE } from "@todo-app/shared/recipe-deals";

import { buildApp } from "../src/app";
import { KROGER_CALLBACK_PATH } from "../src/config/kroger-cart";
import {
  bucketsCollection,
  cartRunsCollection,
  itemSettingsCollection,
  krogerTokensCollection,
  profilesCollection,
  purchaseEventsCollection,
  todosCollection,
  type CartRunDocument,
  type TodoShopping,
} from "../src/db/collections";
import type { CartAddOutcome } from "../src/lib/adapters/kroger";
import { FakeKrogerClient } from "../src/lib/adapters/kroger/fake";
import { FAKE_PRODUCTS, FAKE_REFUSED_CODE } from "../src/lib/adapters/kroger/fake-catalog";
import { FakeKrogerUserClient, type FakeKrogerUserCall } from "../src/lib/adapters/kroger/user-fake";
import { CART_SENDS_HOURLY_LIMIT, NEEDS_RELINK_MESSAGE, NOT_LINKED_MESSAGE } from "../src/modules/cart-runs/routes";
import { LINE_REJECTED_MESSAGE, standsForFilter } from "../src/modules/cart-runs/sender";
import {
  CLOSING_MESSAGE,
  FIRST_SEND_NAMES_LINES_MESSAGE,
  NOT_SENT_MESSAGE,
  STILL_SENDING_MESSAGE,
} from "../src/modules/cart-runs/service";
import { standsFor } from "../src/modules/cart-runs/staleness";
import { rateProduct } from "../src/modules/items/ratings";
import { setKrogerLocationId } from "../src/modules/profile/service";
import { originalCollectionMethod } from "./helpers/collection-methods";
import {
  createUserSession,
  originHeaders,
  resetDb,
  startTestServer,
  stopTestServer,
  TEST_ORIGIN,
  type TestUserSession,
} from "./helpers/server";

/**
 * Sending a cart run to the Kroger cart (Phase 7 T5) on the fakes: the send
 * and its follow-ups, each cart call's outcome, the ledger effects that
 * follow, stuck and slow sends, Mark these done, and the send's refusals.
 */

/**
 * `failSignals` makes the next `recordSignal` calls throw: how a test fails a
 * send's effects. `onSignal` runs once, at the next `recordSignal`, before it
 * writes: how a test lands a request in the middle of the effects.
 */
const hooks = vi.hoisted(() => ({ failSignals: 0, onSignal: null as (() => Promise<void>) | null }));

vi.mock("../src/modules/purchases/service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/modules/purchases/service")>();
  return {
    ...actual,
    recordSignal: async (...args: Parameters<typeof actual.recordSignal>) => {
      const onSignal = hooks.onSignal;
      hooks.onSignal = null;
      await onSignal?.();
      if (hooks.failSignals > 0) {
        hooks.failSignals--;
        throw new Error("A signal failed");
      }
      return actual.recordSignal(...args);
    },
  };
});

const URL = "/api/cart-runs";
const STORE = "00000001";
/** A Wednesday: the week shown starts Monday 2026-12-14. */
const WEDNESDAY = new Date("2026-12-16T15:00:00.000Z");
const WEEK_OF = "2026-12-16";
const WEEK_ISO = "2026-12-14";
/** The next week's Wednesday, and its Monday. */
const NEXT_WEEK_OF = "2026-12-23";
const NEXT_WEEK_ISO = "2026-12-21";
const DAY_MS = 24 * 60 * 60 * 1000;
const CALLBACK = `${TEST_ORIGIN}${KROGER_CALLBACK_PATH}`;
/** A body that fails to parse: a refusal that answers with its own status never read it. */
const UNREADABLE_BODY = "{not json";

function fake(description: string, size?: string) {
  const spec = FAKE_PRODUCTS.find(
    (product) => product.description === description && (size === undefined || product.size === size),
  );
  if (!spec) throw new Error(`No fake product "${description}"`);
  return spec;
}

const BUTTER = fake("Meadowbrook Salted Butter");
const RICE = fake("Kroger® Long Grain White Rice");
const KROGER_OIL = fake("Kroger® Olive Oil");
const EGGS = fake("Kroger® Grade A Large Eggs");
const CRACKERS = fake("Example Unconfirmed Crackers");
const SODA = fake("Example Refused Soda");

let app: FastifyInstance;
let kroger: FakeKrogerClient;
let user: FakeKrogerUserClient;
let clock: Date;
let alice: TestUserSession;
let bob: TestUserSession;
let ipCounter = 0;

function appOptions(overrides: { chunkSize?: number; rejectAddsNothing?: boolean } = {}) {
  return {
    kroger,
    krogerUser: user,
    krogerCart: { key: randomBytes(32), redirectUri: CALLBACK },
    krogerRefreshGraceMs: 0,
    llm: null,
    cartRuns: { now: () => clock, chunkSize: 2, ...overrides },
    recipeDeals: { now: () => clock },
  };
}

beforeAll(async () => {
  kroger = new FakeKrogerClient({ now: () => clock });
  user = new FakeKrogerUserClient();
  app = await startTestServer(appOptions());
});

afterAll(async () => {
  await stopTestServer();
});

beforeEach(async () => {
  await app.cartRuns!.idle();
  await resetDb();
  clock = WEDNESDAY;
  hooks.failSignals = 0;
  hooks.onSignal = null;
  user.reset();
  alice = await createUserSession(app);
  bob = await createUserSession(app);
  await setKrogerLocationId(alice.userId, STORE);
  await setKrogerLocationId(bob.userId, STORE);
});

function as(session: TestUserSession, instance: FastifyInstance = app) {
  const { cookies } = session;
  // Each request from its own address, so the API-wide limit never meets these tests.
  const remoteAddress = `10.72.${Math.floor(++ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`;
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
  };
}

/** Links the user's Kroger account through the fake sign-in page, and answers the access token it was given. */
async function connect(session: TestUserSession, instance = app, client = user): Promise<string> {
  const started = await as(session, instance).post("/api/kroger/connect", { returnTo: "cart" });
  expect(started.statusCode, started.body).toBe(200);
  const authorizeUrl = new globalThis.URL(started.json<{ authorizeUrl: string }>().authorizeUrl);
  const page = await instance.inject({ method: "GET", url: `${authorizeUrl.pathname}${authorizeUrl.search}` });
  const href = /<a href="([^"]+)">Allow<\/a>/.exec(page.body)![1].replaceAll("&amp;", "&");
  const allow = new globalThis.URL(href);
  const landed = await as(session, instance).get(`${allow.pathname}${allow.search}`);
  expect(new globalThis.URL(landed.headers.location as string).searchParams.get("kroger")).toBe("linked");
  return client.issued.at(-1)!.accessToken;
}

async function groceriesBucket(session: TestUserSession): Promise<ObjectId> {
  const found = await bucketsCollection().findOne({ userId: session.userId, system: GROCERIES_BUCKET.system });
  if (found) return found._id;
  const now = new Date();
  const { insertedId } = await bucketsCollection().insertOne({
    userId: session.userId,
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

/** A Groceries task: generated (with `amount`, as list generation writes it) or added by hand (with `notes`). */
async function addTask(
  session: TestUserSession,
  title: string,
  options: { amount?: { numeric: number; unit: string }; notes?: string } = {},
): Promise<ObjectId> {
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
    userId: session.userId,
    title,
    notes: options.notes ?? null,
    bucketId: await groceriesBucket(session),
    status: "active",
    dueDate: null,
    priorityOrder: priority++,
    completedAt: null,
    ...(shopping ? { shopping, source: "mealPlan" as const } : { source: "manual" as const }),
    createdAt: now,
    updatedAt: now,
  });
  return insertedId;
}

async function approve(
  session: TestUserSession,
  itemKey: string,
  product: { upc: string; brand: string | null; description: string },
) {
  const saved = await rateProduct(session.userId, itemKey, {
    upc: product.upc,
    brand: product.brand,
    description: product.description,
    rating: "up",
  });
  expect(saved).not.toBe("limit-reached");
}

/**
 * Four generated lines, each `matched`: butter, rice and olive oil new for
 * you, and approved eggs; or, with `approveAll`, every product approved, so a
 * send marks none tried and the next build picks them all again.
 */
async function fourLines(session: TestUserSession, { approveAll = false } = {}) {
  await approve(session, "egg", EGGS);
  if (approveAll) {
    await approve(session, "butter", BUTTER);
    await approve(session, "rice", RICE);
    await approve(session, "olive oil", KROGER_OIL);
  }
  return {
    butter: await addTask(session, "Butter", { amount: { numeric: 1, unit: "lb" } }),
    rice: await addTask(session, "Rice", { amount: { numeric: 2, unit: "lb" } }),
    oil: await addTask(session, "Olive oil", { amount: { numeric: 16, unit: "fl oz" } }),
    eggs: await addTask(session, "Eggs", { amount: { numeric: 12, unit: "" } }),
  };
}

/** A task for one of the fake cart's magic products, approved so it's picked whatever the matcher says. */
async function magicTask(session: TestUserSession, title: "Crackers" | "Soda") {
  await approve(session, groceryItemKey(title), title === "Crackers" ? CRACKERS : SODA);
  // Each product's own size, so the line needs no look.
  const amount = title === "Crackers" ? { numeric: 9, unit: "oz" } : { numeric: 2, unit: "l" };
  return addTask(session, title, { amount });
}

async function build(session: TestUserSession, instance = app): Promise<CartRun> {
  const started = await as(session, instance).post(URL, { weekOf: WEEK_OF });
  expect(started.statusCode, started.body).toBe(202);
  const { run } = started.json<{ run: CartRun }>();
  await instance.cartRuns!.idle();
  return read(session, run.id, instance);
}

/** Starts a build and waits for it by polling, as the screen does, without waiting for any send. */
async function buildWhileSending(session: TestUserSession): Promise<CartRun> {
  const started = await as(session).post(URL, { weekOf: WEEK_OF });
  expect(started.statusCode, started.body).toBe(202);
  const { id } = started.json<{ run: CartRun }>().run;
  for (let attempt = 0; attempt < 200; attempt++) {
    const run = await read(session, id);
    if (run.status !== "building") return run;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("The build never finished");
}

async function read(session: TestUserSession, id: string, instance = app): Promise<CartRun> {
  const response = await as(session, instance).get(`${URL}/${id}`);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<{ run: CartRun }>().run;
}

function postSend(
  session: TestUserSession,
  run: Pick<CartRun, "id">,
  body: { requestId?: string; lineIds?: string[]; again?: boolean; sentBefore?: boolean } = {},
  instance = app,
) {
  return as(session, instance).post(`${URL}/${run.id}/send`, { requestId: randomUUID(), ...body });
}

/** Sends, waits for the send to settle, and answers the run as `GET /:id` does. */
async function send(
  session: TestUserSession,
  run: Pick<CartRun, "id">,
  body: { requestId?: string; lineIds?: string[]; again?: boolean; sentBefore?: boolean } = {},
  instance = app,
): Promise<CartRun> {
  const started = await postSend(session, run, body, instance);
  expect(started.statusCode, started.body).toBe(202);
  expect(started.json<{ run: CartRun }>().run.status).toBe("sending");
  await instance.cartRuns!.idle();
  return read(session, run.id, instance);
}

function lineFor(run: CartRun, title: string): CartLine {
  const line = run.lines.find((each) => each.title === title);
  if (!line) throw new Error(`No line "${title}"`);
  return line;
}

const results = (run: CartRun) => Object.fromEntries(run.lines.map((line) => [line.title, line.sendResult]));

async function stored(run: Pick<CartRun, "id">): Promise<CartRunDocument> {
  return (await cartRunsCollection().findOne({ _id: new ObjectId(run.id) }))!;
}

const addCalls = (client = user) =>
  client.calls.filter((call): call is Extract<FakeKrogerUserCall, { call: "addToCart" }> => call.call === "addToCart");

async function eventsOf(session: TestUserSession) {
  return purchaseEventsCollection().find({ userId: session.userId }).sort({ occurrenceKey: 1 }).toArray();
}

/**
 * Meal planning for one recipe that needs a pound of butter: `plan` puts it on
 * a week's Monday and makes that week's Groceries list; `generate` makes the
 * list again.
 */
async function butterPlanner(session: TestUserSession) {
  const recipe = await as(session).post("/api/recipes", {
    name: "Breakfast",
    servings: 2,
    instructions: [],
    ingredients: [{ name: "butter", quantity: "1 lb", storeQuantity: "1 lb" }],
  });
  expect(recipe.statusCode, recipe.body).toBe(201);
  const recipeId = recipe.json<{ id: string }>().id;
  const generate = async (weekOf: string) => {
    const generated = await as(session).post("/api/meal-plans/generate-shopping-list", {
      weekOf: `${weekOf}T00:00:00.000Z`,
    });
    expect(generated.statusCode, generated.body).toBe(200);
  };
  const plan = async (weekOf: string) => {
    const entry = await as(session).post("/api/meal-plans", {
      recipeId,
      weekOf: `${weekOf}T00:00:00.000Z`,
      dayOfWeek: "monday",
      slot: "dinner",
      servingsPlanned: 2,
    });
    expect(entry.statusCode, entry.body).toBe(201);
    await generate(weekOf);
  };
  return { plan, generate };
}

const butterTask = async (session: TestUserSession) =>
  (await todosCollection().findOne({ userId: session.userId, title: "butter" }))!;

/** Lets the next cart call through, and answers the one after it as `outcome`. */
function failSecondCall(outcome: CartAddOutcome, client = user) {
  let seen = false;
  client.beforeReply = (call) => {
    if (call.call !== "addToCart" || seen) return;
    seen = true;
    client.failNext({ call: "addToCart", as: outcome });
  };
}

/** A cart call Kroger refuses whole, with `status` and, when its body names one, a code. */
const refusal = (status: number, code: string | null = null): CartAddOutcome => ({
  outcome: "rejected",
  status,
  code,
});

/** Holds the next cart call open, after its effect and before its answer, until `release`. */
function holdNextCall(client = user) {
  let release!: () => void;
  let reached!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const arrived = new Promise<void>((resolve) => (reached = resolve));
  let used = false;
  client.beforeReply = async (call) => {
    if (call.call !== "addToCart" || used) return;
    used = true;
    reached();
    await held;
  };
  return { arrived, release: () => release() };
}

describe("sending a run", () => {
  it("adds every line to the Kroger cart, in chunks, and records each purchase once on its task's occurrence", async () => {
    const tasks = await fourLines(alice);
    const token = await connect(alice);
    const built = await build(alice);
    expect(built.lines.map((line) => [line.title, line.status])).toEqual([
      ["Butter", "matched"],
      ["Rice", "matched"],
      ["Olive oil", "matched"],
      ["Eggs", "matched"],
    ]);

    const run = await send(alice, built);
    expect(run).toMatchObject({
      status: "sentToCart",
      failure: null,
      sendSummary: { added: 4, rejected: 0, unknown: 0, notSent: 0 },
      sentBefore: null,
    });
    expect(results(run)).toEqual({ Butter: "added", Rice: "added", "Olive oil": "added", Eggs: "added" });
    expect(run.sentAt).toBe(WEDNESDAY.toISOString());
    // Two calls of two lines each, with each line's package count.
    expect(addCalls().map((call) => call.items.length)).toEqual([2, 2]);
    expect(user.cartOf(token)).toEqual(
      built.lines.map((line) => ({ upc: line.selectedUpc, quantity: line.packageCount })),
    );
    // The estimated total is the added lines', as they were priced.
    expect(run.estimatedTotal).toBe(built.estimatedTotal);

    // One event per line, from the send, on the generated line's occurrence, with Kroger's product.
    const events = await eventsOf(alice);
    expect(events.map((event) => event.occurrenceKey).sort()).toEqual(
      ["butter", "rice", "olive oil", "egg"].map((key) => groceryOccurrenceKey(WEEK_ISO, key)).sort(),
    );
    for (const event of events) {
      expect(event.signals.map((signal) => signal.source)).toEqual(["cartRunSent"]);
      expect(event.upc).not.toBeNull();
    }
    const butterEvent = events.find((event) => event.itemKey === "butter")!;
    expect(butterEvent).toMatchObject({ upc: BUTTER.upc, brand: "Meadowbrook", description: BUTTER.description });
    // The key the send recorded is on each task.
    expect((await todosCollection().findOne({ _id: tasks.butter }))!.cartOccurrenceKey).toBe(
      groceryOccurrenceKey(WEEK_ISO, "butter"),
    );
  });

  it("lands a completion on the send's event, even after the task is renamed (shopping: null)", async () => {
    const tasks = await fourLines(alice);
    await connect(alice);
    await send(alice, await build(alice));
    const before = await eventsOf(alice);

    // Renamed after the send: the task is no longer the generated line, but completing it is the same purchase.
    const renamed = await as(alice).patch(`/api/todos/${tasks.rice.toHexString()}`, { title: "Basmati rice" });
    expect(renamed.statusCode, renamed.body).toBe(200);
    expect((await todosCollection().findOne({ _id: tasks.rice }))!.shopping).toBeNull();
    for (const id of [tasks.rice, tasks.butter]) {
      const completed = await as(alice).post(`/api/todos/${id.toHexString()}/complete`, { today: WEEK_OF });
      expect(completed.statusCode, completed.body).toBe(200);
    }

    const after = await eventsOf(alice);
    expect(after.map((event) => event._id)).toEqual(before.map((event) => event._id));
    const signals = (itemKey: string) =>
      after.find((event) => event.itemKey === itemKey)!.signals.map((signal) => signal.source);
    expect(signals("rice")).toEqual(["cartRunSent", "taskCompleted"]);
    expect(signals("butter")).toEqual(["cartRunSent", "taskCompleted"]);
  });

  it("records the quantity completing the task would: a generated line's, and none for a task added by hand", async () => {
    await addTask(alice, "Butter", { amount: { numeric: 1, unit: "lb" } });
    const eggs = await addTask(alice, "Eggs", { notes: "12" });
    await connect(alice);
    const built = await build(alice);
    expect(lineFor(built, "Eggs").status).toBe("matched");
    await send(alice, built);
    const events = await eventsOf(alice);
    expect(events.find((event) => event.itemKey === "butter")!.quantity).toEqual({ numeric: 1, unit: "lb" });
    const handAdded = events.find((event) => event.itemKey === "egg")!;
    expect(handAdded).toMatchObject({ occurrenceKey: taskOccurrenceKey(eggs.toHexString()), quantity: null });
  });

  it("marks tried only products the user hadn't approved, removes the candidates, and unsets open", async () => {
    await fourLines(alice);
    await connect(alice);
    const built = await build(alice);
    expect(lineFor(built, "Eggs").pick).toBe("approved");
    expect(lineFor(built, "Butter").pick).toBe("newForYou");
    await send(alice, built);

    const settings = await itemSettingsCollection().find({ userId: alice.userId }).toArray();
    const products = (itemKey: string) => settings.find((setting) => setting.itemKey === itemKey)?.products ?? [];
    expect(products("egg").map((entry) => entry.status)).toEqual(["approved"]);
    expect(products("butter")).toMatchObject([{ upc: BUTTER.upc, status: "tried", brand: "Meadowbrook" }]);
    expect(products("rice")).toMatchObject([{ upc: RICE.upc, status: "tried" }]);
    expect(products("olive oil")).toMatchObject([{ upc: KROGER_OIL.upc, status: "tried" }]);

    const doc = await stored(built);
    expect(doc.open).toBeUndefined();
    expect(doc.lines.every((line) => line.candidates.length === 0)).toBe(true);
    // What was sent stays: the product as Kroger listed it, with the price it was sent at.
    expect(doc.lines.find((line) => line.title === "Butter")!.selected).toMatchObject({
      upc: BUTTER.upc,
      description: BUTTER.description,
      size: "16 oz",
      price: 3.99,
    });
    expect(doc).toMatchObject({ sendCount: 1, sendCalls: { added: 2 }, effectsPendingSince: null });
    expect(doc.expiresAt).toEqual(new Date(WEDNESDAY.getTime() + 180 * DAY_MS));
    // The next build is a new run.
    const next = await build(alice);
    expect(next.id).not.toBe(built.id);
  });

  it("leaves out a line whose task was completed after the build, and lines that need a look", async () => {
    const tasks = await fourLines(alice);
    await addTask(alice, "TP");
    await connect(alice);
    const built = await build(alice);
    expect(lineFor(built, "TP").status).toBe("needsReview");
    await todosCollection().updateOne({ _id: tasks.rice }, { $set: { status: "completed", completedAt: new Date() } });
    const run = await send(alice, built);
    expect(results(run)).toEqual({ Butter: "added", Rice: null, "Olive oil": "added", Eggs: "added", TP: null });
    expect(run.status).toBe("sentToCart");
    expect(run.sendSummary).toEqual({ added: 3, rejected: 0, unknown: 0, notSent: 0 });
  });

  it("answers a retry with the same request id as it stands, without sending again", async () => {
    await fourLines(alice);
    await connect(alice);
    const built = await build(alice);
    const requestId = randomUUID();
    await send(alice, built, { requestId });
    const retried = await postSend(alice, built, { requestId });
    expect(retried.statusCode, retried.body).toBe(202);
    expect(retried.json<{ run: CartRun }>().run.status).toBe("sentToCart");
    await app.cartRuns!.idle();
    expect(addCalls()).toHaveLength(2);
  });

  it("starts one send for a double press, and refuses another request id while sending or once sent", async () => {
    await fourLines(alice);
    await connect(alice);
    const built = await build(alice);
    const { arrived, release } = holdNextCall();
    const [first, second] = await Promise.all([postSend(alice, built), postSend(alice, built)]);
    expect([first.statusCode, second.statusCode].sort()).toEqual([202, 409]);
    await arrived;
    const sending = await postSend(alice, built);
    expect(sending.statusCode).toBe(409);
    expect(sending.json<CartSendRefusal>().message).toBe("This cart is being sent to Kroger.");
    release();
    await app.cartRuns!.idle();
    expect(addCalls()).toHaveLength(2);
    const sent = await postSend(alice, built);
    expect(sent.statusCode).toBe(409);
    expect(sent.json<CartSendRefusal>().message).toBe("This cart was already sent to Kroger.");
  });

  it("refuses lines named on a first send, then a follow-up's lines not on the run, unsendable or rejected", async () => {
    await addTask(alice, "Butter", { amount: { numeric: 1, unit: "lb" } });
    await magicTask(alice, "Soda");
    await addTask(alice, "Rice", { amount: { numeric: 2, unit: "lb" } });
    await addTask(alice, "TP");
    await connect(alice);
    const built = await build(alice);
    // A first send sends every line that's ready: an item is left out by skipping it.
    const named = await postSend(alice, built, { lineIds: [lineFor(built, "Butter").id] });
    expect(named.statusCode).toBe(400);
    expect(named.json<CartSendRefusal>().message).toBe(FIRST_SEND_NAMES_LINES_MESSAGE);
    expect((await stored(built)).status).toBe("needsApproval");

    // Stopped before any call was answered: every line is left to send.
    user.failNext({ call: "addToCart", as: rateLimited(null) });
    const stopped = await send(alice, built);
    expect(stopped).toMatchObject({ status: "sendStopped", failure: "rateLimited", sendSummary: { notSent: 3 } });
    expect((await postSend(alice, built, { lineIds: ["f".repeat(24)] })).statusCode).toBe(400);
    const tp = await postSend(alice, built, { lineIds: [lineFor(built, "TP").id] });
    expect(tp.statusCode).toBe(400);
    expect(tp.json<CartSendRefusal>().message).toContain("can't be sent");

    // Kroger refuses the soda, sent alone; naming it again is refused as Kroger's refusal, not as sent.
    const soda = await send(alice, built, { lineIds: [lineFor(built, "Soda").id] });
    expect(results(soda)).toEqual({ Butter: null, Soda: "rejected", Rice: null, TP: null });
    expect(soda).toMatchObject({ status: "sendStopped", failure: "rateLimited" });
    const rejected = await postSend(alice, built, { lineIds: [lineFor(built, "Soda").id] });
    expect(rejected.statusCode).toBe(400);
    expect(rejected.json<CartSendRefusal>().message).toBe(LINE_REJECTED_MESSAGE);
  });

  it("refuses a failed run, one that isn't there, and an id that names no run", async () => {
    await fourLines(alice);
    await connect(alice);
    const built = await build(alice);
    await cartRunsCollection().updateOne({ _id: new ObjectId(built.id) }, { $set: { status: "failed" } });
    expect((await postSend(alice, built)).statusCode).toBe(409);
    expect((await postSend(alice, { id: new ObjectId().toHexString() })).statusCode).toBe(404);
    expect((await postSend(alice, { id: "nope" })).statusCode).toBe(400);
  });
});

describe("sending again", () => {
  it("refuses lines another run sent lately until the user confirms, and sends them then", async () => {
    await fourLines(alice, { approveAll: true });
    await connect(alice);
    await send(alice, await build(alice));

    const second = await build(alice);
    expect(second.sentBefore).toEqual({ count: 4, lastSentAt: WEDNESDAY.toISOString() });
    const refused = await postSend(alice, second);
    expect(refused.statusCode).toBe(409);
    expect(refused.json<CartSendRefusal>()).toMatchObject({ code: "sentBefore", count: 4 });
    expect((await stored(second)).status).toBe("needsApproval");

    // Confirming the other refusal doesn't confirm this one.
    const unknownOnly = await postSend(alice, second, { again: true });
    expect(unknownOnly.json<CartSendRefusal>()).toMatchObject({ code: "sentBefore", count: 4 });

    const sent = await send(alice, second, { sentBefore: true });
    expect(sent.status).toBe("sentToCart");
    expect(addCalls()).toHaveLength(4);
    // The same purchases: still one event each.
    expect(await eventsOf(alice)).toHaveLength(4);
  });

  it("counts another run's lines as sent while it's still sending, its later chunks only queued", async () => {
    await fourLines(alice);
    await connect(alice);
    const first = await build(alice);
    const { arrived, release } = holdNextCall();
    expect((await postSend(alice, first)).statusCode).toBe(202);
    await arrived;
    const doc = await stored(first);
    expect(doc.lines.map((line) => line.sendResult)).toEqual(["pending", "pending", "queued", "queued"]);
    expect(doc.lines.every((line) => line.queuedAt?.getTime() === WEDNESDAY.getTime())).toBe(true);

    const second = await buildWhileSending(alice);
    expect(second.id).not.toBe(first.id);
    const refused = await postSend(alice, second);
    expect(refused.json<CartSendRefusal>()).toMatchObject({ code: "sentBefore", count: 4 });
    release();
    await app.cartRuns!.idle();
  });

  it("counts a send a restart interrupted, by its unknown lines, and repairs it on read", async () => {
    await fourLines(alice);
    await connect(alice);
    const first = await build(alice);
    // As a restart leaves a send: the first chunk's call out, the second queued, and no heartbeat for minutes.
    const startedAt = new Date(clock.getTime() - 5 * 60_000);
    const doc = await stored(first);
    await cartRunsCollection().updateOne(
      { _id: doc._id },
      {
        $set: {
          status: "sending",
          sendRequestId: randomUUID(),
          sendStartedAt: startedAt,
          heartbeatAt: new Date(clock.getTime() - 3 * 60_000),
          // Every line's, as a send starts with.
          estimatedTotal: first.estimatedTotal,
          lines: doc.lines.map((line, at) => ({
            ...line,
            sendResult: at < 2 ? "pending" : "queued",
            queuedAt: startedAt,
          })),
        },
        $unset: { open: "" },
      },
    );

    const repaired = await read(alice, first.id);
    expect(first.estimatedTotal).toBeGreaterThan(0);
    expect(repaired.estimatedTotal).toBe(0);
    expect(repaired).toMatchObject({
      status: "sendStopped",
      failure: "interrupted",
      sentAt: null,
      sendSummary: { added: 0, unknown: 2, notSent: 2 },
    });
    expect(repaired.lines.map((line) => line.sendResult)).toEqual(["unknown", "unknown", null, null]);
    const after = await stored(first);
    expect(after.sendStartedAt).toEqual(startedAt);
    expect(after.expiresAt).toEqual(new Date(startedAt.getTime() + 180 * DAY_MS));
    expect(after.lines.every((line) => line.queuedAt?.getTime() === startedAt.getTime())).toBe(true);
    // GET /current still finds it: its send started lately.
    expect((await as(alice).get(`${URL}/current`)).json<{ run: CartRun }>().run.id).toBe(first.id);

    const second = await build(alice);
    expect(second.sentBefore).toEqual({ count: 2, lastSentAt: startedAt.toISOString() });
    expect((await postSend(alice, second)).json<CartSendRefusal>()).toMatchObject({ code: "sentBefore", count: 2 });
  });

  it("warns a new run only about a follow-up's lines once the first send's are outside the window", async () => {
    await fourLines(alice);
    await connect(alice);
    const built = await build(alice);
    // The second chunk is refused for a rate limit: two lines added, two left.
    let calls = 0;
    user.beforeReply = (call) => {
      if (call.call === "addToCart" && ++calls === 1) user.failNext({ call: "addToCart", as: rateLimited(30_000) });
    };
    const stopped = await send(alice, built);
    user.beforeReply = null;
    expect(stopped).toMatchObject({ status: "sendStopped", failure: "rateLimited" });
    expect(results(stopped)).toEqual({ Butter: "added", Rice: "added", "Olive oil": null, Eggs: null });

    // Ten days on, "Send the rest".
    const followUpAt = new Date(WEDNESDAY.getTime() + 10 * DAY_MS);
    clock = followUpAt;
    const finished = await send(alice, built);
    expect(finished).toMatchObject({ status: "sentToCart", failure: null, sentAt: followUpAt.toISOString() });
    const doc = await stored(built);
    expect(doc.sendCount).toBe(2);
    // The first send's lines keep their window.
    expect(doc.lines.map((line) => line.queuedAt?.getTime())).toEqual([
      WEDNESDAY.getTime(),
      WEDNESDAY.getTime(),
      followUpAt.getTime(),
      followUpAt.getTime(),
    ]);

    // Five days later still: the first send's are 15 days old, the follow-up's 5.
    clock = new Date(followUpAt.getTime() + 5 * DAY_MS);
    const next = await build(alice);
    expect(next.sentBefore).toEqual({ count: 2, lastSentAt: followUpAt.toISOString() });
    expect((await postSend(alice, next)).json<CartSendRefusal>()).toMatchObject({ code: "sentBefore", count: 2 });
  });

  it("sends a generated task again once a new week's list reuses it, with no warning, as a second purchase", async () => {
    const { plan } = await butterPlanner(alice);
    // Approved, so week 1's send marks it no tried product, and week 2's build picks it again.
    await approve(alice, "butter", BUTTER);
    await plan(WEEK_OF);
    await connect(alice);
    const first = await send(alice, await build(alice));
    expect(results(first)).toEqual({ butter: "added" });
    const task = await butterTask(alice);
    expect(task.cartOccurrenceKey).toBe(groceryOccurrenceKey(WEEK_ISO, "butter"));

    // Next week's list reuses the still-active task: it stands for that week's purchase now.
    await plan(NEXT_WEEK_OF);
    const reused = (await todosCollection().findOne({ _id: task._id }))!;
    expect(reused.shopping?.weekIso).toBe(NEXT_WEEK_ISO);
    expect(reused.cartOccurrenceKey).toBeUndefined();

    const second = await build(alice);
    expect(lineFor(second, "butter").id).toBe(task._id.toHexString());
    expect(second.sentBefore).toBeNull();
    const sent = await send(alice, second);
    expect(results(sent)).toEqual({ butter: "added" });
    expect((await eventsOf(alice)).map((event) => event.occurrenceKey)).toEqual([
      groceryOccurrenceKey(WEEK_ISO, "butter"),
      groceryOccurrenceKey(NEXT_WEEK_ISO, "butter"),
    ]);
  });

  it("keeps the send's key when the same week's list is made again, so a rename and completion count one purchase", async () => {
    const { plan, generate } = await butterPlanner(alice);
    await plan(WEEK_OF);
    await connect(alice);
    expect(results(await send(alice, await build(alice)))).toEqual({ butter: "added" });
    const key = groceryOccurrenceKey(WEEK_ISO, "butter");

    // The same week's list again: the task still stands for the purchase sent.
    await generate(WEEK_OF);
    const task = await butterTask(alice);
    expect(task.shopping?.occurrenceKey).toBe(key);
    expect(task.cartOccurrenceKey).toBe(key);

    // Renamed, then completed: the completion lands on the send's event.
    expect((await as(alice).patch(`/api/todos/${task._id.toHexString()}`, { title: "Salted butter" })).statusCode).toBe(
      200,
    );
    const completed = await as(alice).post(`/api/todos/${task._id.toHexString()}/complete`, { today: WEEK_OF });
    expect(completed.statusCode, completed.body).toBe(200);
    const events = await eventsOf(alice);
    expect(events.map((event) => [event.occurrenceKey, event.signals.map((signal) => signal.source)])).toEqual([
      [key, ["cartRunSent", "taskCompleted"]],
    ]);
  });

  it("leaves a stopped run's line out once a newer week's list reuses its task: it isn't sent again, nor shown left", async () => {
    const { plan } = await butterPlanner(alice);
    await approve(alice, "butter", BUTTER);
    await plan(WEEK_OF);
    await connect(alice);
    user.failNext({ call: "addToCart", as: rateLimited(null) });
    const stopped = await send(alice, await build(alice));
    expect(stopped).toMatchObject({ status: "sendStopped", failure: "rateLimited", sendSummary: { notSent: 1 } });

    // Next week's list reuses the task: this run's line is the old week's purchase, so it reads as done.
    await plan(NEXT_WEEK_OF);
    const reread = await read(alice, stopped.id);
    expect(lineFor(reread, "butter").taskActive).toBe(false);
    expect(reread.sendSummary).toMatchObject({ notSent: 0 });
    const rest = await postSend(alice, stopped);
    expect(rest.statusCode).toBe(409);
    expect(rest.json<CartSendRefusal>().message).toBe("Nothing on this cart can be sent now.");
    const named = await postSend(alice, stopped, { lineIds: [lineFor(reread, "butter").id] });
    expect(named.statusCode).toBe(409);
    expect(addCalls()).toHaveLength(1);
    // The new week's build sends it, as that week's purchase.
    const next = await build(alice);
    expect(results(await send(alice, next))).toEqual({ butter: "added" });
    expect((await eventsOf(alice)).map((event) => event.occurrenceKey)).toEqual([
      groceryOccurrenceKey(NEXT_WEEK_ISO, "butter"),
    ]);
  });

  it("sends a task under one key: once a run sends it, another run's line for it under another key reads as done", async () => {
    await addTask(alice, "Rice", { amount: { numeric: 2, unit: "lb" } });
    await addTask(alice, "Olive oil", { amount: { numeric: 16, unit: "fl oz" } });
    const butter = await addTask(alice, "Butter", { amount: { numeric: 1, unit: "lb" } });
    await approve(alice, "rice", RICE);
    await approve(alice, "olive oil", KROGER_OIL);
    await approve(alice, "butter", BUTTER);
    await connect(alice);
    const weekKey = groceryOccurrenceKey(WEEK_ISO, "butter");
    // The first run stops before the butter's chunk.
    failSecondCall(rateLimited(null));
    const first = await send(alice, await build(alice));
    expect(results(first)).toEqual({ Rice: "added", "Olive oil": "added", Butter: null });

    // Renamed (shopping: null), so a new run keys its line by the task's own id.
    const renamed = await as(alice).patch(`/api/todos/${butter.toHexString()}`, { title: "butter" });
    expect(renamed.statusCode, renamed.body).toBe(200);
    const second = await build(alice);
    // Ready to send: its product, looked at (a renamed task has no amount).
    const looked = await as(alice).patch(`${URL}/${second.id}/lines/${lineFor(second, "butter").id}`, {
      confirm: true,
    });
    expect(looked.statusCode, looked.body).toBe(200);
    const ready = lineFor(await read(alice, second.id), "butter");
    expect(ready).toMatchObject({ selectedUpc: BUTTER.upc, reviewed: true, taskActive: true });

    // "Send the rest" on the first run sends it under the week's key...
    expect(results(await send(alice, first))).toMatchObject({ Butter: "added" });
    expect((await todosCollection().findOne({ _id: butter }))!.cartOccurrenceKey).toBe(weekKey);
    // ...so the second run's line is done: it isn't sent again, and the week's key isn't written over.
    expect(lineFor(await read(alice, second.id), "butter").taskActive).toBe(false);
    const callsBefore = addCalls().length;
    const sent = await send(alice, second, { sentBefore: true });
    expect(lineFor(sent, "butter").sendResult).toBeNull();
    const upcs = addCalls()
      .slice(callsBefore)
      .flatMap((call) => call.items.map((item) => item.upc));
    expect(upcs).toEqual([RICE.upc, KROGER_OIL.upc]);
    expect((await todosCollection().findOne({ _id: butter }))!.cartOccurrenceKey).toBe(weekKey);

    // Completed, it's the one purchase sent.
    const completed = await as(alice).post(`/api/todos/${butter.toHexString()}/complete`, { today: WEEK_OF });
    expect(completed.statusCode, completed.body).toBe(200);
    const butterEvents = (await eventsOf(alice)).filter((event) => event.itemKey === "butter");
    expect(butterEvents.map((event) => [event.occurrenceKey, event.signals.map((signal) => signal.source)])).toEqual([
      [weekKey, ["cartRunSent", "taskCompleted"]],
    ]);
  });

  it("confirms each refusal on its own: again for unknown lines doesn't send a line another run sent lately", async () => {
    await magicTask(alice, "Crackers");
    await addTask(alice, "Rice", { amount: { numeric: 2, unit: "lb" } });
    await addTask(alice, "Butter", { amount: { numeric: 1, unit: "lb" } });
    await connect(alice);
    const first = await send(alice, await build(alice));
    expect(results(first)).toEqual({ Crackers: "unknown", Rice: "unknown", Butter: null });

    // Another run sends the butter alone.
    const other = await build(alice);
    for (const title of ["Crackers", "Rice"]) {
      const skipped = await as(alice).patch(`${URL}/${other.id}/lines/${lineFor(other, title).id}`, { skip: "haveIt" });
      expect(skipped.statusCode, skipped.body).toBe(200);
    }
    expect(results(await send(alice, other))).toMatchObject({ Butter: "added" });

    // The crackers again, and the butter the first run never sent: each refusal is confirmed on its own.
    const lineIds = [lineFor(first, "Crackers").id, lineFor(first, "Butter").id];
    const unconfirmed = await postSend(alice, first, { lineIds });
    expect(unconfirmed.statusCode).toBe(409);
    expect(unconfirmed.json<CartSendRefusal>()).toMatchObject({ code: "sendAgain", count: 1 });
    const sentElsewhere = await postSend(alice, first, { lineIds, again: true });
    expect(sentElsewhere.statusCode).toBe(409);
    expect(sentElsewhere.json<CartSendRefusal>()).toMatchObject({ code: "sentBefore", count: 1 });
    expect((await stored(first)).status).toBe("sendStopped");
    const both = await postSend(alice, first, { lineIds, again: true, sentBefore: true });
    expect(both.statusCode, both.body).toBe(202);
    await app.cartRuns!.idle();
  });
});

function rateLimited(retryAfterMs: number | null) {
  return { outcome: "rateLimited" as const, retryAfterMs };
}

describe("each cart call's outcome", () => {
  it("stops on an unknown answer after one call, leaving the rest not sent; sends the rest, and unknown lines only with again", async () => {
    await addTask(alice, "Butter", { amount: { numeric: 1, unit: "lb" } });
    await magicTask(alice, "Crackers");
    await addTask(alice, "Rice", { amount: { numeric: 2, unit: "lb" } });
    await addTask(alice, "Olive oil", { amount: { numeric: 16, unit: "fl oz" } });
    const token = await connect(alice);
    const built = await build(alice);
    expect(lineFor(built, "Crackers").selectedUpc).toBe(CRACKERS.upc);

    const stopped = await send(alice, built);
    expect(stopped).toMatchObject({
      status: "sendStopped",
      failure: "uncertain",
      sendSummary: { added: 0, unknown: 2, notSent: 2 },
    });
    expect(results(stopped)).toEqual({ Butter: "unknown", Crackers: "unknown", Rice: null, "Olive oil": null });
    // One call for the chunk, never retried. The fake added its items, as a lost answer may have.
    expect(addCalls()).toHaveLength(1);
    expect(user.cartOf(token).map((item) => item.upc)).toEqual([BUTTER.upc, CRACKERS.upc]);
    expect(await eventsOf(alice)).toHaveLength(0);

    // "Send the rest": the lines never sent, with no warning.
    const rest = await send(alice, built);
    expect(results(rest)).toEqual({ Butter: "unknown", Crackers: "unknown", Rice: "added", "Olive oil": "added" });
    expect(rest).toMatchObject({ status: "sendStopped", failure: "uncertain" });

    // "Send these again": only with again.
    const unknown = [lineFor(rest, "Butter").id];
    const refused = await postSend(alice, built, { lineIds: unknown });
    expect(refused.statusCode).toBe(409);
    expect(refused.json<CartSendRefusal>()).toMatchObject({ code: "sendAgain", count: 1 });
    const again = await send(alice, built, { lineIds: unknown, again: true });
    expect(results(again)).toMatchObject({ Butter: "added", Crackers: "unknown" });
    expect(again).toMatchObject({ status: "sendStopped", failure: "uncertain" });
    const crackers = lineFor(again, "Crackers");
    const lastTry = await send(alice, built, { lineIds: [crackers.id], again: true });
    expect(lineFor(lastTry, "Crackers").sendResult).toBe("unknown");
  });

  it("keeps a line sent again unknown when the send stops before its call", async () => {
    await magicTask(alice, "Crackers");
    await addTask(alice, "Butter", { amount: { numeric: 1, unit: "lb" } });
    await addTask(alice, "Rice", { amount: { numeric: 2, unit: "lb" } });
    await connect(alice);
    const built = await build(alice);
    const stopped = await send(alice, built);
    expect(results(stopped)).toEqual({ Crackers: "unknown", Butter: "unknown", Rice: null });
    user.failNext({ call: "addToCart", as: rateLimited(null) });
    const busy = await send(alice, built, { again: true, lineIds: stopped.lines.map((line) => line.id) });
    expect(busy).toMatchObject({ status: "sendStopped", failure: "rateLimited" });
    expect(results(busy)).toEqual({ Crackers: "unknown", Butter: "unknown", Rice: null });
  });

  it("settles as interrupted, not uncertain, once Send these again confirms every unknown line with others left", async () => {
    await fourLines(alice);
    await connect(alice);
    const built = await build(alice);
    user.failNext({ call: "addToCart", as: { outcome: "unknown", cause: "timeout" } });
    const stopped = await send(alice, built);
    expect(stopped).toMatchObject({ status: "sendStopped", failure: "uncertain" });
    expect(results(stopped)).toEqual({ Butter: "unknown", Rice: "unknown", "Olive oil": null, Eggs: null });

    const unknown = [lineFor(stopped, "Butter").id, lineFor(stopped, "Rice").id];
    const again = await send(alice, built, { lineIds: unknown, again: true });
    expect(results(again)).toEqual({ Butter: "added", Rice: "added", "Olive oil": null, Eggs: null });
    expect(again).toMatchObject({
      status: "sendStopped",
      failure: "interrupted",
      sendSummary: { added: 2, unknown: 0, notSent: 2 },
    });
    // "Send the rest".
    expect(await send(alice, built)).toMatchObject({ status: "sentToCart", failure: null });
  });

  it("settles as interrupted, not needsRelink, once a follow-up has got through with the sign-in", async () => {
    await fourLines(alice);
    await connect(alice);
    const built = await build(alice);
    user.failNext({ call: "addToCart", as: { outcome: "unknown", cause: "timeout" } });
    const stopped = await send(alice, built);
    // The rest meets a 403, which only signing in again can help.
    user.failNext({ call: "addToCart", as: refusal(403) });
    expect(await send(alice, built)).toMatchObject({ status: "sendStopped", failure: "needsRelink" });

    // Signed in again, Kroger takes the two sent again. The two left aren't waiting on a sign-in any more.
    await connect(alice);
    const lineIds = [lineFor(stopped, "Butter").id, lineFor(stopped, "Rice").id];
    const again = await send(alice, built, { lineIds, again: true });
    expect(results(again)).toEqual({ Butter: "added", Rice: "added", "Olive oil": null, Eggs: null });
    expect(again).toMatchObject({ status: "sendStopped", failure: "interrupted" });
  });

  it("leaves nothing to confirm once an unknown line's task is done, so the rest settles as sent", async () => {
    const crackers = await magicTask(alice, "Crackers");
    const butter = await addTask(alice, "Butter", { amount: { numeric: 1, unit: "lb" } });
    await addTask(alice, "Rice", { amount: { numeric: 2, unit: "lb" } });
    await connect(alice);
    const built = await build(alice);
    const stopped = await send(alice, built);
    expect(stopped).toMatchObject({ failure: "uncertain", sendSummary: { unknown: 2, notSent: 1 } });

    // The user finds both in their Kroger cart, and checks them off.
    for (const id of [crackers, butter]) {
      const completed = await as(alice).post(`/api/todos/${id.toHexString()}/complete`, { today: WEEK_OF });
      expect(completed.statusCode, completed.body).toBe(200);
    }
    expect((await read(alice, built.id)).sendSummary).toMatchObject({ unknown: 0, notSent: 1 });
    // "Send the rest".
    expect(await send(alice, built)).toMatchObject({
      status: "sentToCart",
      failure: null,
      sendSummary: { added: 1, unknown: 0, notSent: 0 },
    });
  });

  it("rejects a line Kroger refuses alone, with Kroger's code, and settles as sent", async () => {
    await addTask(alice, "Butter", { amount: { numeric: 1, unit: "lb" } });
    await addTask(alice, "Rice", { amount: { numeric: 2, unit: "lb" } });
    await magicTask(alice, "Soda");
    await connect(alice);
    const run = await send(alice, await build(alice));
    expect(results(run)).toEqual({ Butter: "added", Rice: "added", Soda: "rejected" });
    expect(lineFor(run, "Soda").rejectCode).toBe(FAKE_REFUSED_CODE);
    expect(run).toMatchObject({ status: "sentToCart", sendSummary: { added: 2, rejected: 1 } });
    // A rejected product isn't bought, nor marked tried.
    expect((await eventsOf(alice)).map((event) => event.itemKey).sort()).toEqual(["butter", "rice"]);
  });

  it("marks a refused chunk of several lines unknown, goes on to the next, and sends each alone when sent again", async () => {
    await addTask(alice, "Butter", { amount: { numeric: 1, unit: "lb" } });
    await magicTask(alice, "Soda");
    await addTask(alice, "Rice", { amount: { numeric: 2, unit: "lb" } });
    const token = await connect(alice);
    const run = await send(alice, await build(alice));
    expect(results(run)).toEqual({ Butter: "unknown", Soda: "unknown", Rice: "added" });
    expect(lineFor(run, "Butter").rejectCode).toBe(FAKE_REFUSED_CODE);
    expect(run).toMatchObject({ status: "sendStopped", failure: "uncertain" });
    expect(addCalls().map((call) => call.items.length)).toEqual([2, 1]);
    expect(user.cartOf(token).map((item) => item.upc)).toEqual([RICE.upc]);
    expect((await stored(run)).sendCalls).toEqual({ refused: 1, added: 1 });

    // Sent again in one call, Kroger would refuse them again: alone, it takes the butter and refuses the soda.
    const lineIds = [lineFor(run, "Butter").id, lineFor(run, "Soda").id];
    const again = await send(alice, run, { lineIds, again: true });
    expect(results(again)).toEqual({ Butter: "added", Soda: "rejected", Rice: "added" });
    expect(lineFor(again, "Soda").rejectCode).toBe(FAKE_REFUSED_CODE);
    expect(again).toMatchObject({ status: "sentToCart", failure: null });
    expect(addCalls().map((call) => call.items.length)).toEqual([2, 1, 1, 1]);
  });

  it("stops with the chunk not sent when Kroger refuses the account or the request, not the lines", async () => {
    await fourLines(alice);
    await connect(alice);
    const built = await build(alice);
    // A 403: the account, or the sign-in's scope. Every chunk would meet it, so the send stops after one call.
    user.failNext({ call: "addToCart", as: refusal(403, FAKE_REFUSED_CODE) });
    const forbidden = await send(alice, built);
    expect(forbidden).toMatchObject({ status: "sendStopped", failure: "needsRelink", sendSummary: { notSent: 4 } });
    expect(forbidden.lines.every((line) => line.sendResult === null)).toBe(true);
    // A refusal with no cart code before Kroger has taken anything is the request's, as far as can be told.
    user.failNext({ call: "addToCart", as: refusal(400) });
    const refused = await send(alice, built);
    expect(refused).toMatchObject({ status: "sendStopped", failure: "unavailable", sendSummary: { notSent: 4 } });
    expect(addCalls()).toHaveLength(2);
    expect((await stored(built)).sendCalls).toEqual({ requestRefused: 2 });

    // "Send the rest": the chunk refused without a code goes a line at a time, after the rest.
    expect((await send(alice, built)).status).toBe("sentToCart");
    expect(addCalls().map((call) => call.items.map((item) => item.upc))).toEqual([
      [BUTTER.upc, RICE.upc],
      [BUTTER.upc, RICE.upc],
      [KROGER_OIL.upc, EGGS.upc],
      [BUTTER.upc],
      [RICE.upc],
    ]);
  });

  it("rejects a line refused alone once its chunk was refused without a code, though Kroger has taken nothing yet", async () => {
    await addTask(alice, "Butter", { amount: { numeric: 1, unit: "lb" } });
    await addTask(alice, "Rice", { amount: { numeric: 2, unit: "lb" } });
    await connect(alice);
    const built = await build(alice);
    user.failNext({ call: "addToCart", as: refusal(400) });
    expect(await send(alice, built)).toMatchObject({ status: "sendStopped", failure: "unavailable" });
    user.failNext({ call: "addToCart", as: refusal(400) });
    const rest = await send(alice, built);
    expect(results(rest)).toEqual({ Butter: "rejected", Rice: "added" });
    expect(rest).toMatchObject({ status: "sentToCart", failure: null });
    expect(addCalls().map((call) => call.items.length)).toEqual([2, 1, 1]);
  });

  it("takes a refusal without a code as the lines' once Kroger has added a chunk of the send", async () => {
    await fourLines(alice);
    await connect(alice);
    failSecondCall(refusal(400));
    const run = await send(alice, await build(alice));
    expect(results(run)).toEqual({ Butter: "added", Rice: "added", "Olive oil": "unknown", Eggs: "unknown" });
    expect(run).toMatchObject({ status: "sendStopped", failure: "uncertain" });
    expect((await stored(run)).sendCalls).toEqual({ added: 1, refused: 1 });
  });

  it("rejects a line whose product no cart call can carry, with no call for it, and sends the rest", async () => {
    await fourLines(alice);
    await connect(alice);
    const built = await build(alice);
    // A UPC of 15 digits, as a product Kroger lists oddly could carry: addToCart would refuse its whole call.
    const bad = "123456789012345";
    const doc = await stored(built);
    await cartRunsCollection().updateOne(
      { _id: doc._id },
      {
        $set: {
          lines: doc.lines.map((line) =>
            line.title !== "Rice"
              ? line
              : {
                  ...line,
                  selectedUpc: bad,
                  candidates: line.candidates.map((candidate) =>
                    candidate.upc === line.selectedUpc ? { ...candidate, upc: bad } : candidate,
                  ),
                },
          ),
        },
      },
    );
    const run = await send(alice, built);
    expect(results(run)).toEqual({ Butter: "added", Rice: "rejected", "Olive oil": "added", Eggs: "added" });
    expect(lineFor(run, "Rice").rejectCode).toBeNull();
    expect(run).toMatchObject({ status: "sentToCart", failure: null });
    expect(addCalls().map((call) => call.items.map((item) => item.upc))).toEqual([
      [BUTTER.upc, KROGER_OIL.upc],
      [EGGS.upc],
    ]);
  });

  it("splits a refused chunk down to its bad line once a refused call is known to add nothing", async () => {
    const splitting = buildApp(appOptions({ chunkSize: 4, rejectAddsNothing: true }));
    await splitting.ready();
    try {
      const session = await createUserSession(splitting);
      await setKrogerLocationId(session.userId, STORE);
      await addTask(session, "Butter", { amount: { numeric: 1, unit: "lb" } });
      await magicTask(session, "Soda");
      await addTask(session, "Rice", { amount: { numeric: 2, unit: "lb" } });
      await addTask(session, "Olive oil", { amount: { numeric: 16, unit: "fl oz" } });
      const token = await connect(session, splitting);
      const run = await send(session, await build(session, splitting), {}, splitting);
      expect(results(run)).toEqual({ Butter: "added", Soda: "rejected", Rice: "added", "Olive oil": "added" });
      expect(run.status).toBe("sentToCart");
      // [all four] refused, [Butter, Soda] refused, [Butter] added, [Soda] refused, [Rice, Olive oil] added.
      expect(addCalls().map((call) => call.items.length)).toEqual([4, 2, 1, 1, 2]);
      expect(user.cartOf(token).map((item) => item.upc)).toEqual([BUTTER.upc, RICE.upc, KROGER_OIL.upc]);
    } finally {
      await splitting.close();
    }
  });

  it("refreshes the token after a 401 and sends the chunk once more", async () => {
    await fourLines(alice);
    await connect(alice);
    user.failNext({ call: "addToCart", as: { outcome: "unauthorized" } });
    const run = await send(alice, await build(alice));
    expect(run.status).toBe("sentToCart");
    expect(user.calls.filter((call) => call.call !== "authorizeUrl").map((call) => call.call)).toEqual([
      "exchangeCode",
      "addToCart",
      "refresh",
      "addToCart",
      "addToCart",
    ]);
  });

  it("stops as needsRelink, with the lines not sent, when the refresh's grant is gone", async () => {
    await fourLines(alice);
    await connect(alice);
    user.failNext({ call: "addToCart", as: { outcome: "unauthorized" } });
    user.failNext({ call: "refresh", as: "invalidGrant" });
    const run = await send(alice, await build(alice));
    expect(run).toMatchObject({ status: "sendStopped", failure: "needsRelink" });
    expect(run.lines.every((line) => line.sendResult === null)).toBe(true);
    expect((await as(alice).get("/api/kroger/connection")).json()).toMatchObject({ status: "needsRelink" });
    // Reconnecting, then "Send the rest".
    const refused = await postSend(alice, run);
    expect(refused.json<CartSendRefusal>()).toMatchObject({ code: "needsRelink" });
    await connect(alice);
    expect((await send(alice, run)).status).toBe("sentToCart");
  });

  it("stops as needsRelink when Kroger refuses a token it just refreshed", async () => {
    await fourLines(alice);
    await connect(alice);
    user.failNext({ call: "addToCart", as: { outcome: "unauthorized" } });
    user.failNext({ call: "addToCart", as: { outcome: "unauthorized" } });
    const run = await send(alice, await build(alice));
    expect(run).toMatchObject({ status: "sendStopped", failure: "needsRelink" });
    expect(run.lines.every((line) => line.sendResult === null)).toBe(true);
  });

  it("stops as needsRelink when a stored token no longer opens", async () => {
    await fourLines(alice);
    await connect(alice);
    const built = await build(alice);
    // The access token alone: the route's check opens only the refresh token, so the send starts.
    const tokens = (await krogerTokensCollection().findOne({ userId: alice.userId }))!;
    await krogerTokensCollection().updateOne(
      { userId: alice.userId },
      { $set: { accessTokenEnc: `${tokens.accessTokenEnc.slice(0, -4)}AAAA` } },
    );
    const run = await send(alice, built);
    expect(run).toMatchObject({ status: "sendStopped", failure: "needsRelink" });
    expect(run.lines.every((line) => line.sendResult === null)).toBe(true);
    expect(addCalls()).toHaveLength(0);
  });

  it("stops with the chunk not sent on a refresh Kroger didn't answer", async () => {
    await fourLines(alice);
    await connect(alice);
    user.failNext({ call: "addToCart", as: { outcome: "unauthorized" } });
    user.failNext({ call: "refresh", as: "unavailable" });
    const run = await send(alice, await build(alice));
    expect(run).toMatchObject({ status: "sendStopped", failure: "unavailable" });
    expect(run.lines.every((line) => line.sendResult === null)).toBe(true);
  });

  it("stops with the chunk and the queued lines not sent on a rate limit, and on a spent budget", async () => {
    await fourLines(alice);
    await connect(alice);
    const built = await build(alice);
    user.failNext({ call: "addToCart", as: rateLimited(60_000) });
    const busy = await send(alice, built);
    expect(busy).toMatchObject({ status: "sendStopped", failure: "rateLimited", sendSummary: { notSent: 4 } });
    expect(busy.lines.every((line) => line.sendResult === null)).toBe(true);
    // The day's budget spent answers as a rate limit with no time to wait.
    user.failNext({ call: "addToCart", as: rateLimited(null) });
    const spent = await send(alice, built);
    expect(spent).toMatchObject({ status: "sendStopped", failure: "rateLimited" });
    expect(addCalls()).toHaveLength(2);
    expect((await stored(built)).sendCalls).toEqual({ stopped: 2 });
  });
});

describe("stuck and slow sends", () => {
  it("doesn't read a slow send as stuck while it beats its heartbeat, and the effects sweep leaves it alone", async () => {
    const client = new FakeKrogerUserClient();
    const sender = buildApp({
      ...appOptions(),
      krogerUser: client,
      cartRuns: { now: () => new Date(), chunkSize: 2, heartbeatMs: 20, stuckMs: 150 },
    });
    const reader = buildApp({
      kroger: new FakeKrogerClient(),
      krogerUser: null,
      llm: null,
      cartRuns: { now: () => new Date(), stuckMs: 150, effectsGraceMs: 0 },
    });
    await Promise.all([sender.ready(), reader.ready()]);
    try {
      await fourLines(alice);
      await connect(alice, sender, client);
      const built = await build(alice, sender);
      const { arrived, release } = holdNextCall(client);
      expect((await postSend(alice, built, {}, sender)).statusCode).toBe(202);
      await arrived;
      await new Promise((resolve) => setTimeout(resolve, 300));
      // Older than stuckMs since it started, but beating: still sending, and its effects are its own.
      expect((await read(alice, built.id, reader)).status).toBe("sending");
      expect(await reader.cartRuns!.sweepEffects()).toEqual({ ran: 0, failed: 0 });
      release();
      await sender.cartRuns!.idle();
      expect((await read(alice, built.id, reader)).status).toBe("sentToCart");
    } finally {
      await sender.close();
      await reader.close();
    }
  });

  it("stops a sender whose run was repaired under it, writing nothing more", async () => {
    await fourLines(alice);
    await connect(alice);
    const built = await build(alice);
    const { arrived, release } = holdNextCall();
    expect((await postSend(alice, built)).statusCode).toBe(202);
    await arrived;
    // Another process repairs it meanwhile, as if its heartbeat had stopped.
    const repairedAt = new Date(clock.getTime() + 1);
    const doc = await stored(built);
    await cartRunsCollection().updateOne(
      { _id: doc._id },
      {
        $set: {
          status: "sendStopped",
          failure: "interrupted",
          updatedAt: repairedAt,
          lines: doc.lines.map((line) => ({
            ...line,
            sendResult:
              line.sendResult === "pending" ? "unknown" : line.sendResult === "queued" ? null : line.sendResult,
          })),
        },
      },
    );
    const repaired = await stored(built);
    release();
    await app.cartRuns!.idle();
    expect(await stored(built)).toEqual(repaired);
    expect(addCalls()).toHaveLength(1);
    expect(await eventsOf(alice)).toHaveLength(0);
  });

  it("repairs a stuck send before writing its effects in the sweep, then clears them", async () => {
    const tasks = await fourLines(alice);
    await connect(alice);
    const built = await build(alice);
    // As a restart leaves a send whose first chunk Kroger added before the effects were written.
    const doc = await stored(built);
    const startedAt = new Date(clock.getTime() - 5 * 60_000);
    await cartRunsCollection().updateOne(
      { _id: doc._id },
      {
        $set: {
          status: "sending",
          sendRequestId: randomUUID(),
          sendStartedAt: startedAt,
          heartbeatAt: new Date(clock.getTime() - 3 * 60_000),
          effectsPendingSince: startedAt,
          lines: doc.lines.map((line, at) => ({
            ...line,
            selected: line.candidates.find((candidate) => candidate.upc === line.selectedUpc)!,
            candidates: [],
            sendResult: at < 2 ? "added" : at === 2 ? "pending" : "queued",
            queuedAt: startedAt,
          })),
        },
        $unset: { open: "" },
      },
    );

    expect(await app.cartRuns!.sweepEffects()).toEqual({ ran: 1, failed: 0 });
    const after = await stored(built);
    expect(after).toMatchObject({ status: "sendStopped", failure: "interrupted", effectsPendingSince: null });
    expect(after.lines.map((line) => line.sendResult)).toEqual(["added", "added", "unknown", null]);
    const events = await eventsOf(alice);
    expect(events.map((event) => event.itemKey).sort()).toEqual(["butter", "rice"]);
    expect(events.every((event) => event.at.getTime() === startedAt.getTime())).toBe(true);
    expect((await todosCollection().findOne({ _id: tasks.butter }))!.cartOccurrenceKey).toBe(
      groceryOccurrenceKey(WEEK_ISO, "butter"),
    );
    // Nothing more to do.
    expect(await app.cartRuns!.sweepEffects()).toEqual({ ran: 0, failed: 0 });
  });

  it("leaves effects that failed pending for the sweep, which writes them a minute later", async () => {
    await fourLines(alice);
    await connect(alice);
    hooks.failSignals = 1;
    const run = await send(alice, await build(alice));
    expect(run.status).toBe("sentToCart");
    const doc = await stored(run);
    expect(doc.effectsPendingSince).toEqual(WEDNESDAY);
    // The first chunk's failed at its first signal; the second chunk's were written.
    expect((await eventsOf(alice)).map((event) => event.itemKey).sort()).toEqual(["egg", "olive oil"]);

    expect(await app.cartRuns!.sweepEffects()).toEqual({ ran: 0, failed: 0 });
    clock = new Date(WEDNESDAY.getTime() + 2 * 60_000);
    expect(await app.cartRuns!.sweepEffects()).toEqual({ ran: 1, failed: 0 });
    expect(await eventsOf(alice)).toHaveLength(4);
    expect((await stored(run)).effectsPendingSince).toBeNull();
  });

  it("keeps the effects mark when a follow-up settles while the sweep writes, so its lines' effects come next", async () => {
    await fourLines(alice);
    await connect(alice);
    hooks.failSignals = 1;
    failSecondCall(rateLimited(null));
    const stopped = await send(alice, await build(alice));
    expect(results(stopped)).toEqual({ Butter: "added", Rice: "added", "Olive oil": null, Eggs: null });
    expect((await stored(stopped)).effectsPendingSince).toEqual(WEDNESDAY);
    expect(await eventsOf(alice)).toHaveLength(0);

    // While the sweep writes the first send's effects, "Send the rest" starts and settles, and its own effects fail.
    clock = new Date(WEDNESDAY.getTime() + 2 * 60_000);
    hooks.onSignal = async () => {
      hooks.failSignals = 1;
      expect((await send(alice, stopped)).status).toBe("sentToCart");
    };
    expect(await app.cartRuns!.sweepEffects()).toEqual({ ran: 1, failed: 0 });
    expect((await eventsOf(alice)).map((event) => event.itemKey).sort()).toEqual(["butter", "rice"]);
    // The follow-up's lines are still owed, so the mark stays for the next sweep.
    expect((await stored(stopped)).effectsPendingSince).toEqual(WEDNESDAY);
    expect(await app.cartRuns!.sweepEffects()).toEqual({ ran: 1, failed: 0 });
    expect(await eventsOf(alice)).toHaveLength(4);
    expect((await stored(stopped)).effectsPendingSince).toBeNull();
  });

  it("doesn't put an old week's key back on a task a new week's list reused before the sweep ran", async () => {
    const tasks = await fourLines(alice);
    await connect(alice);
    hooks.failSignals = 1;
    const run = await send(alice, await build(alice));
    expect((await stored(run)).effectsPendingSince).not.toBeNull();
    // The failed chunk wrote its keys before its signals failed; a new week's list then reuses the butter task.
    const nextWeek = groceryOccurrenceKey("2026-12-21", "butter");
    await todosCollection().updateOne(
      { _id: tasks.butter },
      {
        $set: { "shopping.weekIso": "2026-12-21", "shopping.occurrenceKey": nextWeek },
        $unset: { cartOccurrenceKey: "" },
      },
    );
    clock = new Date(WEDNESDAY.getTime() + 2 * 60_000);
    expect(await app.cartRuns!.sweepEffects()).toEqual({ ran: 1, failed: 0 });
    expect((await todosCollection().findOne({ _id: tasks.butter }))!.cartOccurrenceKey).toBeUndefined();
    expect((await todosCollection().findOne({ _id: tasks.rice }))!.cartOccurrenceKey).toBe(
      groceryOccurrenceKey(WEEK_ISO, "rice"),
    );
  });

  it("stops a send before its next call when the server closes", async () => {
    const closing = buildApp(appOptions());
    await closing.ready();
    try {
      const session = await createUserSession(closing);
      await setKrogerLocationId(session.userId, STORE);
      await fourLines(session);
      await connect(session, closing);
      const built = await build(session, closing);
      const { arrived, release } = holdNextCall();
      expect((await postSend(session, built, {}, closing)).statusCode).toBe(202);
      await arrived;
      closing.cartRuns!.close();
      release();
      await closing.cartRuns!.idle();
      const run = await read(session, built.id);
      expect(run).toMatchObject({ status: "sendStopped", failure: "interrupted" });
      expect(results(run)).toEqual({ Butter: "added", Rice: "added", "Olive oil": null, Eggs: null });
    } finally {
      await closing.close();
    }
  });

  it("refuses a send once the server is closing, leaving the run under review", async () => {
    const closing = buildApp(appOptions());
    await closing.ready();
    try {
      const session = await createUserSession(closing);
      await setKrogerLocationId(session.userId, STORE);
      await fourLines(session);
      await connect(session, closing);
      const built = await build(session, closing);
      const before = await stored(built);
      closing.cartRuns!.close();
      const refused = await as(session, closing).post(`${URL}/${built.id}/send`, UNREADABLE_BODY);
      expect(refused.statusCode).toBe(503);
      expect(refused.json<CartSendRefusal>().message).toBe(CLOSING_MESSAGE);
      // A request past that check when closing starts is refused before the write that starts the send.
      const late = await closing.cartRuns!.send(
        session.userId,
        new ObjectId(built.id),
        { requestId: randomUUID() },
        closing.log,
      );
      expect(late).toEqual({ status: 503, message: CLOSING_MESSAGE });
      expect(await stored(built)).toEqual(before);
      expect(addCalls()).toHaveLength(0);
    } finally {
      await closing.close();
    }
  });

  it("stops a send whose save failed at once, though a heartbeat lands before the repair", async () => {
    await fourLines(alice);
    await connect(alice);
    const built = await build(alice);
    const updateOne = originalCollectionMethod("updateOne");
    const findOneAndUpdate = originalCollectionMethod("findOneAndUpdate");
    type Update = { $set?: Record<string, unknown> };
    let failed = false;
    const saves = vi.spyOn(Collection.prototype, "updateOne").mockImplementation(async function (
      this: Collection,
      ...args: unknown[]
    ) {
      const update = args[1] as Update;
      // The first chunk's save, before its call.
      if (!failed && this.collectionName === "cartRuns" && Array.isArray(update.$set?.lines)) {
        failed = true;
        throw new Error("A save failed");
      }
      return updateOne.apply(this, args);
    } as never);
    const repairs = vi.spyOn(Collection.prototype, "findOneAndUpdate").mockImplementation(async function (
      this: Collection,
      ...args: unknown[]
    ) {
      const update = args[1] as Update;
      if (this.collectionName === "cartRuns" && update.$set?.failure === "interrupted") {
        // A beat that was in flight lands between the sender's read and its repair.
        await updateOne.call(this, { _id: new ObjectId(built.id) }, { $set: { heartbeatAt: new Date() } });
      }
      return findOneAndUpdate.apply(this, args);
    } as never);
    try {
      expect((await postSend(alice, built)).statusCode).toBe(202);
      await app.cartRuns!.idle();
    } finally {
      saves.mockRestore();
      repairs.mockRestore();
    }
    expect(failed).toBe(true);
    const run = await read(alice, built.id);
    expect(run).toMatchObject({ status: "sendStopped", failure: "interrupted" });
    expect(run.lines.every((line) => line.sendResult === null)).toBe(true);
    expect(addCalls()).toHaveLength(0);
  });
});

describe("marking a sent run done", () => {
  it("completes the added lines' tasks, each purchase counted once", async () => {
    const tasks = await fourLines(alice);
    await magicTask(alice, "Soda");
    await connect(alice);
    const built = await build(alice);
    // Too early: nothing was sent.
    expect((await as(alice).post(`${URL}/${built.id}/mark-done`, { today: WEEK_OF })).statusCode).toBe(409);
    const run = await send(alice, built);
    expect(lineFor(run, "Soda").sendResult).toBe("rejected");
    // One task done already: not counted again.
    expect(
      (await as(alice).post(`/api/todos/${tasks.oil.toHexString()}/complete`, { today: WEEK_OF })).statusCode,
    ).toBe(200);

    const done = await as(alice).post(`${URL}/${run.id}/mark-done`, { today: WEEK_OF });
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json()).toEqual({ completed: 3 });
    const statuses = await todosCollection()
      .find({ userId: alice.userId }, { projection: { title: 1, status: 1 } })
      .toArray();
    expect(Object.fromEntries(statuses.map((task) => [task.title, task.status]))).toEqual({
      Butter: "completed",
      Rice: "completed",
      "Olive oil": "completed",
      Eggs: "completed",
      Soda: "active",
    });
    const events = await eventsOf(alice);
    expect(events).toHaveLength(4);
    for (const event of events) {
      expect(event.signals.map((signal) => signal.source).sort()).toEqual(["cartRunSent", "taskCompleted"]);
    }
    expect((await as(alice).post(`${URL}/${run.id}/mark-done`, { today: WEEK_OF })).json()).toEqual({ completed: 0 });
  });

  it("leaves a task a newer week's list reused to that week, completing only the tasks still the send's", async () => {
    const { plan } = await butterPlanner(alice);
    await approve(alice, "butter", BUTTER);
    await plan(WEEK_OF);
    const rice = await addTask(alice, "Rice", { amount: { numeric: 2, unit: "lb" } });
    await connect(alice);
    const sent = await send(alice, await build(alice));
    expect(results(sent)).toEqual({ butter: "added", Rice: "added" });

    // Next week's list reuses the butter task before the run is marked done.
    await plan(NEXT_WEEK_OF);
    const done = await as(alice).post(`${URL}/${sent.id}/mark-done`, { today: WEEK_OF });
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json()).toEqual({ completed: 1 });
    expect((await butterTask(alice)).status).toBe("active");
    expect((await todosCollection().findOne({ _id: rice }))!.status).toBe("completed");
    // Next week's butter is still to buy: no completion on either week's event.
    const events = await eventsOf(alice);
    const butterEvents = events.filter((event) => event.itemKey === "butter");
    expect(butterEvents.map((event) => [event.occurrenceKey, event.signals.map((signal) => signal.source)])).toEqual([
      [groceryOccurrenceKey(WEEK_ISO, "butter"), ["cartRunSent"]],
    ]);
  });

  it("counts each task once when two presses land together", async () => {
    await fourLines(alice);
    await connect(alice);
    const run = await send(alice, await build(alice));
    const presses = await Promise.all([
      as(alice).post(`${URL}/${run.id}/mark-done`, { today: WEEK_OF }),
      as(alice).post(`${URL}/${run.id}/mark-done`, { today: WEEK_OF }),
    ]);
    const counts = presses.map((press) => {
      expect(press.statusCode, press.body).toBe(200);
      return press.json<{ completed: number }>().completed;
    });
    expect(counts[0] + counts[1]).toBe(4);
    for (const event of await eventsOf(alice)) {
      expect(event.signals.map((signal) => signal.source).sort()).toEqual(["cartRunSent", "taskCompleted"]);
    }
  });

  it("refuses a run still sending, and a body without the day", async () => {
    await fourLines(alice);
    await connect(alice);
    const built = await build(alice);
    const { arrived, release } = holdNextCall();
    expect((await postSend(alice, built)).statusCode).toBe(202);
    await arrived;
    expect((await as(alice).post(`${URL}/${built.id}/mark-done`, { today: WEEK_OF })).statusCode).toBe(409);
    release();
    await app.cartRuns!.idle();
    expect((await as(alice).post(`${URL}/${built.id}/mark-done`, {})).statusCode).toBe(400);
    expect((await as(bob).post(`${URL}/${built.id}/mark-done`, { today: WEEK_OF })).statusCode).toBe(404);
  });
});

describe("refusals before the body is read", () => {
  it("is a 409 with a code when Kroger isn't connected, or needs signing in again", async () => {
    await fourLines(alice);
    const built = await build(alice);
    const notLinked = await as(alice).post(`${URL}/${built.id}/send`, UNREADABLE_BODY);
    expect(notLinked.statusCode).toBe(409);
    expect(notLinked.json()).toEqual({ message: NOT_LINKED_MESSAGE, code: "notLinked" });
    expect(notLinked.headers["cache-control"]).toBe("no-store");

    await connect(alice);
    await krogerTokensCollection().updateOne({ userId: alice.userId }, { $set: { status: "needsRelink" } });
    const relink = await as(alice).post(`${URL}/${built.id}/send`, UNREADABLE_BODY);
    expect(relink.statusCode).toBe(409);
    expect(relink.json()).toEqual({ message: NEEDS_RELINK_MESSAGE, code: "needsRelink" });
  });

  it("is a 409 with needsRelink for tokens that no longer open, marking the link", async () => {
    await fourLines(alice);
    await connect(alice);
    const built = await build(alice);
    const tokens = (await krogerTokensCollection().findOne({ userId: alice.userId }))!;
    await krogerTokensCollection().updateOne(
      { userId: alice.userId },
      { $set: { refreshTokenEnc: `${tokens.refreshTokenEnc.slice(0, -4)}AAAA` } },
    );
    const refused = await as(alice).post(`${URL}/${built.id}/send`, UNREADABLE_BODY);
    expect(refused.json<CartSendRefusal>()).toMatchObject({ code: "needsRelink" });
    expect((await krogerTokensCollection().findOne({ userId: alice.userId }))!.status).toBe("needsRelink");
  });

  it("is a 409 for a user who turned Kroger off", async () => {
    await fourLines(alice);
    await connect(alice);
    const built = await build(alice);
    await profilesCollection().updateOne({ userId: alice.userId }, { $set: { krogerOptOut: true } });
    const refused = await as(alice).post(`${URL}/${built.id}/send`, UNREADABLE_BODY);
    expect(refused.statusCode).toBe(409);
    expect(refused.json<{ message: string }>().message).toBe(KROGER_TURNED_OFF_MESSAGE);
  });

  it(`refuses a user's sends past ${CART_SENDS_HOURLY_LIMIT} an hour, and no one else's`, async () => {
    await connect(alice);
    await connect(bob);
    const id = new ObjectId().toHexString();
    for (let i = 0; i < CART_SENDS_HOURLY_LIMIT; i++) {
      // Past the limit and the link check, then refused: no such run.
      expect((await as(alice).post(`${URL}/${id}/send`, UNREADABLE_BODY)).statusCode).toBe(404);
    }
    const limited = await as(alice).post(`${URL}/${id}/send`, UNREADABLE_BODY);
    expect(limited.statusCode).toBe(429);
    expect(limited.headers["retry-after"]).toBeDefined();
    expect((await as(bob).post(`${URL}/${id}/send`, UNREADABLE_BODY)).statusCode).toBe(404);
  });

  it("refuses a send to a run not there, building or failed, and Mark these done before a send settles", async () => {
    await fourLines(alice);
    await connect(alice);
    const built = await build(alice);
    const post = (session: TestUserSession, path: string) => as(session).post(`${URL}/${path}`, UNREADABLE_BODY);
    const message = (response: { json: <T>() => T }) => response.json<{ message: string }>().message;

    expect((await post(alice, `${new ObjectId().toHexString()}/send`)).statusCode).toBe(404);
    expect((await post(alice, "nope/send")).statusCode).toBe(400);
    for (const status of ["building", "failed"] as const) {
      await cartRunsCollection().updateOne({ _id: new ObjectId(built.id) }, { $set: { status } });
      expect((await post(alice, `${built.id}/send`)).statusCode).toBe(409);
    }
    await cartRunsCollection().updateOne({ _id: new ObjectId(built.id) }, { $set: { status: "needsApproval" } });

    const early = await post(alice, `${built.id}/mark-done`);
    expect(early.statusCode).toBe(409);
    expect(message(early)).toBe(NOT_SENT_MESSAGE);
    expect((await post(alice, `${new ObjectId().toHexString()}/mark-done`)).statusCode).toBe(404);
    expect((await post(alice, "nope/mark-done")).statusCode).toBe(400);

    const { arrived, release } = holdNextCall();
    expect((await postSend(alice, built)).statusCode).toBe(202);
    await arrived;
    const sending = await post(alice, `${built.id}/mark-done`);
    expect(sending.statusCode).toBe(409);
    expect(message(sending)).toBe(STILL_SENDING_MESSAGE);
    // A send to a run sending is read: a retry with the same request id answers it.
    expect((await post(alice, `${built.id}/send`)).statusCode).toBe(400);
    release();
    await app.cartRuns!.idle();
    expect((await post(bob, `${built.id}/mark-done`)).statusCode).toBe(404);
  });
});

describe("whether a task still stands for a line's purchase", () => {
  it("is the same test in code and as a query", async () => {
    const bucketId = await groceriesBucket(alice);
    const week = groceryOccurrenceKey(WEEK_ISO, "butter");
    const nextWeek = groceryOccurrenceKey(NEXT_WEEK_ISO, "butter");
    const shopping = (occurrenceKey: string): TodoShopping => ({
      itemKey: "butter",
      weekIso: occurrenceKey === week ? WEEK_ISO : NEXT_WEEK_ISO,
      occurrenceKey,
      quantity: null,
      quantityText: "1 lb",
      fromRecipeIds: [],
    });
    const own = (id: ObjectId) => taskOccurrenceKey(id.toHexString());
    const cases: {
      task: { shopping?: TodoShopping | null; cartOccurrenceKey?: string };
      key: (id: ObjectId) => string;
      stands: boolean;
    }[] = [
      { task: { shopping: shopping(week) }, key: () => week, stands: true },
      { task: { shopping: shopping(nextWeek) }, key: () => week, stands: false },
      { task: { shopping: shopping(nextWeek), cartOccurrenceKey: week }, key: () => week, stands: true },
      { task: { shopping: null }, key: () => week, stands: true },
      { task: { shopping: null, cartOccurrenceKey: week }, key: () => week, stands: true },
      { task: {}, key: () => week, stands: false },
      { task: {}, key: own, stands: true },
      { task: { shopping: null }, key: own, stands: true },
      { task: { shopping: shopping(week) }, key: own, stands: false },
      // A task with a cart key stands for that key alone.
      { task: { cartOccurrenceKey: week }, key: own, stands: false },
      { task: { shopping: null, cartOccurrenceKey: nextWeek }, key: () => week, stands: false },
      { task: { shopping: shopping(week), cartOccurrenceKey: nextWeek }, key: () => week, stands: false },
      // An empty key is none, and so is a shopping storedShopping refuses, as a build reads them.
      { task: { shopping: shopping(week), cartOccurrenceKey: "" }, key: () => week, stands: true },
      { task: { shopping: { ...shopping(week), itemKey: "" } }, key: own, stands: true },
      { task: { shopping: { ...shopping(week), itemKey: "" } }, key: () => week, stands: false },
    ];
    for (const [at, { task, key, stands }] of cases.entries()) {
      const now = new Date();
      const _id = new ObjectId();
      const doc = {
        _id,
        userId: alice.userId,
        title: "Butter",
        notes: null,
        bucketId,
        status: "active" as const,
        dueDate: null,
        priorityOrder: at,
        completedAt: null,
        source: "manual" as const,
        createdAt: now,
        updatedAt: now,
        ...task,
      };
      await todosCollection().insertOne(doc);
      const occurrenceKey = key(_id);
      expect(standsFor(doc, occurrenceKey), `case ${at}`).toBe(stands);
      const matched = await todosCollection().countDocuments({
        ...standsForFilter({ todoId: _id, occurrenceKey }),
        _id,
      });
      expect(matched, `case ${at} as a query`).toBe(stands ? 1 : 0);
    }
  });
});

describe("without the cart sign-in", () => {
  it("has no send route, and still marks nothing done", async () => {
    const dryRun = buildApp({ kroger: new FakeKrogerClient(), krogerUser: null, llm: null });
    await dryRun.ready();
    try {
      const session = await createUserSession(dryRun);
      const id = new ObjectId().toHexString();
      expect((await as(session, dryRun).post(`${URL}/${id}/send`, { requestId: randomUUID() })).statusCode).toBe(404);
      const done = await as(session, dryRun).post(`${URL}/${id}/mark-done`, { today: WEEK_OF });
      expect(done.statusCode).toBe(404);
      expect(done.json<{ message: string }>().message).toBe("Cart not found");
    } finally {
      await dryRun.close();
    }
  });
});

describe("logs", () => {
  it("never logs a product, item, title, UPC, price or token", async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        lines.push(chunk.toString());
        callback();
      },
    });
    const client = new FakeKrogerUserClient();
    const logged = buildApp({
      ...appOptions(),
      krogerUser: client,
      logger: { level: "trace", stream, base: null },
    });
    await logged.ready();
    try {
      const session = await createUserSession(logged);
      await setKrogerLocationId(session.userId, STORE);
      await addTask(session, "Butter", { amount: { numeric: 1, unit: "lb" } });
      await magicTask(session, "Soda");
      await magicTask(session, "Crackers");
      await connect(session, logged, client);
      client.failNext({ call: "addToCart", as: { outcome: "unauthorized" } });
      const run = await send(session, await build(session, logged), {}, logged);
      expect(run.status).toBe("sendStopped");
      await as(session, logged).post(`${URL}/${run.id}/send`, { requestId: randomUUID() });
      await logged.cartRuns!.idle();
      await as(session, logged).post(`${URL}/${run.id}/mark-done`, { today: WEEK_OF });

      const output = lines.join("\n");
      expect(output).toContain("Cart run sent");
      expect(output).toContain('"rejectCodes":{"CART-9999":2}');
      expect(output).toContain("Cart run marked done");
      const secrets = client.issued.flatMap((tokens) => [tokens.accessToken, tokens.refreshToken]);
      for (const word of [
        "butter",
        "Butter",
        "Meadowbrook",
        "Soda",
        "Fizzbrook",
        "Crackers",
        "Crunchwell",
        BUTTER.upc,
        SODA.upc,
        CRACKERS.upc,
        "3.99",
        ...secrets,
      ]) {
        expect(output, word).not.toContain(word);
      }
    } finally {
      await logged.close();
    }
  });
});
