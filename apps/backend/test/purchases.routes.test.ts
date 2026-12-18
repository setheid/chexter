import { randomUUID } from "node:crypto";

import type { FastifyInstance } from "fastify";
import { Collection, ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { groceryOccurrenceKey, KROGER_STORE_NAMES, type Todo } from "@todo-app/shared";
import {
  ITEM_DISTINCT_FROM_MAX,
  type ItemSetting,
  type ListItemSettingsResponse,
} from "@todo-app/shared/item-settings";
import {
  PURCHASE_BULK_MAX,
  type BulkPurchaseResponse,
  type ListPurchaseEventsResponse,
  type ListPurchaseItemsResponse,
  type PurchaseEvent,
  type PurchaseItem,
} from "@todo-app/shared/purchases";

import {
  bucketsCollection,
  itemSettingsCollection,
  purchaseEventsCollection,
  purchaseItemsCollection,
  todosCollection,
  type TodoShopping,
} from "../src/db/collections";
import { projectItem } from "../src/modules/purchases/ledger";
import { rebuildItem, rebuildUnprojectedItems, recordSignal } from "../src/modules/purchases/service";
import { reopenTodo, runPendingEffects } from "../src/modules/todos/effects";
import { originalCollectionMethod } from "./helpers/collection-methods";
import { createUserSession, originHeaders, resetDb, startTestServer, stopTestServer } from "./helpers/server";

let app: FastifyInstance;
let cookies: Record<string, string>;
let userId: ObjectId;
let groceriesId: ObjectId;

beforeAll(async () => {
  app = await startTestServer();
});

afterAll(async () => {
  await stopTestServer();
});

beforeEach(async () => {
  await resetDb();
  ({ cookies, userId } = await createUserSession(app));
  const now = new Date();
  ({ insertedId: groceriesId } = await bucketsCollection().insertOne({
    userId,
    name: "Groceries",
    type: "shopping",
    color: "#00B8C4",
    sortOrder: 0,
    archivedAt: null,
    system: "groceries",
    createdAt: now,
    updatedAt: now,
  }));
});

const TODAY = new Date().toISOString().slice(0, 10);
const WEEK = "2026-11-23";

function request(method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: Record<string, unknown>) {
  return app.inject({ method, url, headers: method === "GET" ? {} : originHeaders, cookies, payload });
}

async function items(): Promise<PurchaseItem[]> {
  const response = await request("GET", "/api/purchases");
  expect(response.statusCode, response.body).toBe(200);
  return response.json<ListPurchaseItemsResponse>().items;
}

async function totals(): Promise<Record<string, number>> {
  return Object.fromEntries((await items()).map((item) => [item.itemKey, item.totalPurchases]));
}

async function events(itemKey: string): Promise<PurchaseEvent[]> {
  const response = await request("GET", `/api/purchases/events?itemKey=${encodeURIComponent(itemKey)}`);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<ListPurchaseEventsResponse>().events;
}

async function createTask(title: string, bucketId: ObjectId | null = groceriesId): Promise<Todo> {
  const response = await request("POST", "/api/todos", {
    title,
    bucketId: bucketId?.toHexString() ?? null,
    dueDate: null,
  });
  expect(response.statusCode, response.body).toBe(201);
  return response.json<Todo>();
}

/** A generated grocery line's task for `itemKey` in `week`, as generation stores it. */
async function insertLine(title: string, itemKey: string, week = WEEK): Promise<string> {
  const now = new Date();
  const shopping: TodoShopping = {
    itemKey,
    weekIso: week,
    occurrenceKey: groceryOccurrenceKey(week, itemKey),
    quantity: { numeric: 2, unit: "lbs", packaged: false },
    quantityText: "2 lbs",
    fromRecipeIds: [],
  };
  const { insertedId } = await todosCollection().insertOne({
    userId,
    title,
    notes: "2 lbs",
    bucketId: groceriesId,
    status: "active",
    isFlagged: false,
    source: "mealPlan",
    dueDate: null,
    priorityOrder: 0,
    completedAt: null,
    shopping,
    createdAt: now,
    updatedAt: now,
  });
  return insertedId.toHexString();
}

async function complete(id: string) {
  const response = await request("POST", `/api/todos/${id}/complete`, { today: TODAY });
  expect(response.statusCode, response.body).toBe(200);
}

async function reopen(id: string) {
  const response = await request("POST", `/api/todos/${id}/reopen`);
  expect(response.statusCode, response.body).toBe(200);
}

function addPurchase(payload: Record<string, unknown>) {
  return request("POST", "/api/purchases", payload);
}

async function added(name: string, fields: Record<string, unknown> = {}): Promise<PurchaseEvent> {
  const response = await addPurchase({ name, ...fields });
  expect(response.statusCode, response.body).toBe(201);
  return response.json<PurchaseEvent>();
}

function saveSetting(payload: Record<string, unknown>) {
  return request("PATCH", "/api/items", payload);
}

async function saved(payload: Record<string, unknown>): Promise<ItemSetting> {
  const response = await saveSetting(payload);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<ItemSetting>();
}

async function settings(): Promise<ItemSetting[]> {
  return (await request("GET", "/api/items")).json<ListItemSettingsResponse>().settings;
}

/** The stored item equals one worked out from scratch from its events, and every event is projected. */
async function expectRebuiltFromScratch(itemKey: string) {
  const stored = await purchaseItemsCollection().findOne({ userId, itemKey });
  const all = await purchaseEventsCollection().find({ userId, itemKey }).toArray();
  const setting = await itemSettingsCollection().findOne({ userId, itemKey });
  const expected = projectItem(itemKey, all, setting, new Date());
  expect(stored).toMatchObject(expected ?? { totalPurchases: 0 });
  expect(await purchaseEventsCollection().countDocuments({ userId, itemKey, projectedAt: null })).toBe(0);
}

/** The projection sweep, as it runs once events are past the grace period. */
function sweep() {
  return rebuildUnprojectedItems({
    now: new Date(Date.now() + 2 * 60 * 1000),
    onFailed: (_, error) => {
      throw error;
    },
  });
}

/** Makes the next call of `method` on `collection` fail, as a process dying there would leave things. */
function failNext(
  collection: string,
  method: "findOne" | "bulkWrite" | "insertOne" | "updateOne" | "findOneAndUpdate" | "updateMany",
) {
  const original = originalCollectionMethod(method);
  const spy = vi.spyOn(Collection.prototype, method).mockImplementation(async function (
    this: Collection,
    ...args: unknown[]
  ) {
    if (this.collectionName === collection) {
      spy.mockRestore();
      throw new Error("The process died here");
    }
    return original.apply(this, args);
  } as never);
  return spy;
}

function manualSignal(name: string, ref: string) {
  return { source: "manualAdd" as const, ref, at: new Date(), occurrenceKey: `manual:${ref}`, rawText: name };
}

/** An unprojected event under `itemKey`, past the sweep's grace period: one a rebuild never reached. */
function staleEvent(itemKey: string, ref: string, baseItemKey = itemKey) {
  return {
    userId,
    occurrenceKey: `manual:${ref}`,
    itemKey,
    baseItemKey,
    rawText: itemKey,
    upc: null,
    brand: null,
    description: null,
    quantity: null,
    signals: [{ source: "manualAdd" as const, ref, at: new Date() }],
    strongestSource: "manualAdd" as const,
    at: new Date(),
    rev: 1,
    updatedAt: new Date(Date.now() - 2 * 60 * 1000),
    projectedAt: null,
  };
}

async function settingsByKey(): Promise<Record<string, ItemSetting>> {
  return Object.fromEntries((await settings()).map((setting) => [setting.itemKey, setting]));
}

describe("completing a Groceries task", () => {
  it("records a purchase, and reopening takes it back", async () => {
    const milk = await createTask("Milk");

    await complete(milk.id);

    expect(await items()).toMatchObject([{ itemKey: "milk", displayName: "Milk", totalPurchases: 1 }]);
    const [event] = await events("milk");
    expect(event).toMatchObject({ rawText: "Milk", sources: ["taskCompleted"], strongestSource: "taskCompleted" });

    await reopen(milk.id);

    expect(await items()).toEqual([]);
    expect(await events("milk")).toEqual([]);
    expect(await purchaseEventsCollection().countDocuments()).toBe(0);
  });

  it("records nothing for a task in another bucket or none", async () => {
    const { insertedId: errands } = await bucketsCollection().insertOne({
      userId,
      name: "Errands",
      type: "shopping",
      color: "#FF8800",
      sortOrder: 1,
      archivedAt: null,
      system: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await complete((await createTask("Nails", errands)).id);
    await complete((await createTask("Milk", null)).id);

    expect(await items()).toEqual([]);
  });

  it("keys a generated line by its week and item, with its amount", async () => {
    await complete(await insertLine("Chicken thighs", "chicken thigh"));

    const [event] = await events("chicken thigh");
    expect(event).toMatchObject({ quantity: { numeric: 2, unit: "lbs" }, rawText: "Chicken thighs" });
    const stored = await purchaseEventsCollection().findOne({ userId });
    expect(stored?.occurrenceKey).toBe("week:2026-11-23:chicken thigh");
  });

  it("keys a task added by hand by its own id and its title's item", async () => {
    const task = await createTask("2 lbs boneless chicken thighs, diced");

    await complete(task.id);

    const stored = await purchaseEventsCollection().findOne({ userId });
    expect(stored).toMatchObject({ occurrenceKey: `task:${task.id}`, itemKey: "chicken thigh" });
  });

  it("counts the same item in two weeks twice", async () => {
    await complete(await insertLine("Milk", "milk", "2026-11-16"));
    await complete(await insertLine("Milk", "milk", "2026-11-23"));

    expect(await totals()).toEqual({ milk: 2 });
  });

  it("counts two tasks for one week's line once, until both are reopened", async () => {
    const first = await insertLine("Milk", "milk");
    const second = await insertLine("Milk", "milk");
    await complete(first);
    await complete(second);

    expect(await totals()).toEqual({ milk: 1 });

    await reopen(first);
    expect(await totals()).toEqual({ milk: 1 });

    await reopen(second);
    expect(await totals()).toEqual({});
  });

  it("credits a cart's product once, whichever of the cart and the task comes first", async () => {
    const cart = {
      source: "cartRunSent" as const,
      ref: "line-1",
      at: new Date(),
      occurrenceKey: groceryOccurrenceKey(WEEK, "milk"),
      itemKey: "milk",
      rawText: "Kroger® 2% Reduced Fat Milk Gallon",
      upc: "0001111041700",
      brand: "Kroger",
      description: "Kroger 2% Reduced Fat Milk",
    };

    const taskFirst = await insertLine("Milk", "milk");
    await complete(taskFirst);
    await recordSignal(userId, cart);
    const afterTaskFirst = (await items())[0];

    await resetDb();
    ({ cookies, userId } = await createUserSession(app));
    ({ insertedId: groceriesId } = await bucketsCollection().insertOne({
      userId,
      name: "Groceries",
      type: "shopping",
      color: "#00B8C4",
      sortOrder: 0,
      archivedAt: null,
      system: "groceries",
      createdAt: new Date(),
      updatedAt: new Date(),
    }));
    await recordSignal(userId, cart);
    await complete(await insertLine("Milk", "milk"));
    const afterCartFirst = (await items())[0];

    for (const item of [afterTaskFirst, afterCartFirst]) {
      expect(item).toMatchObject({ totalPurchases: 1, usualBrand: "Kroger" });
      expect(item.products).toMatchObject([{ upc: "0001111041700", brand: "Kroger", count: 1 }]);
    }
  });

  it("gets its purchase from the effects sweep when the write failed", async () => {
    const milk = await createTask("Milk");
    failNext("purchaseEvents", "insertOne");

    await complete(milk.id);
    expect(await items()).toEqual([]);

    await runPendingEffects({
      now: new Date(Date.now() + 2 * 60 * 1000),
      onFailed: (_, error) => {
        throw error;
      },
    });
    expect(await totals()).toEqual({ milk: 1 });
  });

  it("ends with no purchase when a reopen lands while the complete records it", async () => {
    const milk = await createTask("Milk");
    const original = originalCollectionMethod("insertOne");
    let reopened = false;
    const spy = vi.spyOn(Collection.prototype, "insertOne").mockImplementation(async function (
      this: Collection,
      ...args: unknown[]
    ) {
      if (this.collectionName === "purchaseEvents" && !reopened) {
        reopened = true;
        await reopenTodo(userId, new ObjectId(milk.id), (error) => {
          throw error;
        });
      }
      return original.apply(this, args);
    } as never);

    await complete(milk.id);
    spy.mockRestore();

    expect(reopened).toBe(true);
    expect((await todosCollection().findOne({ _id: new ObjectId(milk.id) }))?.status).toBe("active");
    expect(await totals()).toEqual({});
    expect(await purchaseEventsCollection().countDocuments()).toBe(0);
  });

  it("leaves the purchase when the completed task is deleted", async () => {
    const milk = await createTask("Milk");
    await complete(milk.id);

    expect((await request("DELETE", `/api/todos/${milk.id}`)).statusCode).toBe(204);

    expect(await totals()).toEqual({ milk: 1 });
  });
});

describe("a rebuild that didn't finish", () => {
  it("is finished by the sweep when the process died between the event write and the rebuild", async () => {
    await recordSignal(userId, manualSignal("Milk", "a"));
    failNext("purchaseItems", "findOne");

    await expect(recordSignal(userId, manualSignal("Milk", "b"))).rejects.toThrow("The process died here");
    expect(await totals()).toEqual({ milk: 1 });

    await sweep();
    expect(await totals()).toEqual({ milk: 2 });
    await expectRebuiltFromScratch("milk");

    // Again: nothing left to do, and nothing changes.
    expect(await sweep()).toEqual({ rebuilt: 0, failed: 0 });
    expect(await totals()).toEqual({ milk: 2 });
  });

  it("is finished by the sweep when the process died between the rebuild and the marking", async () => {
    failNext("purchaseEvents", "bulkWrite");

    await expect(recordSignal(userId, manualSignal("Milk", "a"))).rejects.toThrow("The process died here");
    expect(await purchaseEventsCollection().countDocuments({ projectedAt: null })).toBe(1);

    await sweep();
    await expectRebuiltFromScratch("milk");
    expect(await totals()).toEqual({ milk: 1 });
  });

  it("is finished by the sweep when the process died after a purchase was taken back", async () => {
    const milk = await createTask("Milk");
    await complete(milk.id);
    await recordSignal(userId, manualSignal("Milk", "a"));
    failNext("purchaseItems", "findOne");

    // The reopen's effects fail after the signal is withdrawn: the event is a tombstone, and the item still counts it.
    const response = await request("POST", `/api/todos/${milk.id}/reopen`);
    expect(response.statusCode).toBe(200);
    expect(await totals()).toEqual({ milk: 2 });

    await sweep();
    expect(await totals()).toEqual({ milk: 1 });
    await expectRebuiltFromScratch("milk");
    // The tombstone is gone once a rebuild has seen it.
    expect(await purchaseEventsCollection().countDocuments({ userId })).toBe(1);
  });

  it("is left alone by the sweep within its first minute", async () => {
    failNext("purchaseItems", "findOne");
    await expect(recordSignal(userId, manualSignal("Milk", "a"))).rejects.toThrow();

    const summary = await rebuildUnprojectedItems({ onFailed: () => undefined });

    expect(summary).toEqual({ rebuilt: 0, failed: 0 });
  });
});

describe("two rebuilds of one item at once", () => {
  it("can't leave the one that read older events written last", async () => {
    await recordSignal(userId, manualSignal("Milk", "a"));

    // The first rebuild pauses between its read and its write…
    const original = originalCollectionMethod("updateOne");
    let paused!: () => void;
    const reachedWrite = new Promise<void>((resolve) => (paused = resolve));
    let resume!: () => void;
    const held = new Promise<void>((resolve) => (resume = resolve));
    let first = true;
    const spy = vi.spyOn(Collection.prototype, "updateOne").mockImplementation(async function (
      this: Collection,
      ...args: unknown[]
    ) {
      if (this.collectionName === "purchaseItems" && first) {
        first = false;
        paused();
        await held;
      }
      return original.apply(this, args);
    } as never);
    const stale = rebuildItem(userId, "milk");
    await reachedWrite;

    // …while a new purchase is written and its own rebuild finishes.
    await recordSignal(userId, manualSignal("Milk", "b"));
    resume();
    await stale;
    spy.mockRestore();

    expect(await totals()).toEqual({ milk: 2 });
    await expectRebuiltFromScratch("milk");
  });
});

describe("adding a purchase by hand", () => {
  it("records it under the item its name names, now", async () => {
    const before = Date.now();

    const event = await added("2 lbs boneless chicken thighs, diced", { brand: "Simple Truth" });

    expect(event).toMatchObject({
      itemKey: "chicken thigh",
      rawText: "2 lbs boneless chicken thighs, diced",
      brand: "Simple Truth",
      sources: ["manualAdd"],
      strongestSource: "manualAdd",
    });
    expect(new Date(event.at).getTime()).toBeGreaterThanOrEqual(before);
    expect(await items()).toMatchObject([{ itemKey: "chicken thigh", usualBrand: "Simple Truth" }]);
  });

  it("takes a date in the past, and refuses one in the future", async () => {
    const lastWeek = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    expect((await added("Milk", { at: lastWeek })).at).toBe(lastWeek);

    const nextWeek = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const response = await addPurchase({ name: "Milk", at: nextWeek });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ issues: [{ path: "at", message: "A purchase can't be in the future" }] });
  });

  it("refuses a name that names no item, and unknown fields", async () => {
    const amountOnly = await addPurchase({ name: "2 lbs" });
    expect(amountOnly.statusCode).toBe(400);
    expect(amountOnly.json()).toEqual({ message: "Name an item, not only an amount" });

    expect((await addPurchase({ name: "Milk", store: "Costco" })).statusCode).toBe(400);
    expect((await addPurchase({ name: "   " })).statusCode).toBe(400);
    expect(await purchaseEventsCollection().countDocuments()).toBe(0);
  });

  it("records it under the item it names, when given, following merges", async () => {
    await added("Cholula");
    await added("Tapatio");
    await saved({ itemKey: "cholula", displayName: "Hot sauce" });
    await saved({ itemKey: "tapatio", mergeInto: "cholula" });

    expect(await added("Hot sauce", { itemKey: "cholula" })).toMatchObject({
      itemKey: "cholula",
      rawText: "Hot sauce",
    });
    expect(await added("Hot sauce", { itemKey: "tapatio" })).toMatchObject({ itemKey: "cholula" });
    expect(await totals()).toEqual({ cholula: 4 });
  });

  it("counts each entry as its own purchase", async () => {
    await added("Milk");
    await added("Milk");

    expect(await totals()).toEqual({ milk: 2 });
  });
});

describe("adding purchases in bulk", () => {
  function addBulk(entries: Record<string, unknown>[], requestId: string = randomUUID()) {
    return request("POST", "/api/purchases/bulk", { requestId, entries });
  }

  async function addedInBulk(entries: Record<string, unknown>[], requestId?: string): Promise<PurchaseEvent[]> {
    const response = await addBulk(entries, requestId);
    expect(response.statusCode, response.body).toBe(201);
    return response.json<BulkPurchaseResponse>().events;
  }

  it("records each entry as its own purchase, now, and rebuilds each item once", async () => {
    const before = Date.now();

    const added = await addedInBulk([{ name: "Milk" }, { name: "Eggs" }, { name: "Whole milk" }, { name: "milk" }]);

    expect(added.map((event) => event.itemKey)).toEqual(["milk", "egg", "whole milk", "milk"]);
    expect(added.every((event) => new Date(event.at).getTime() >= before)).toBe(true);
    expect(added.every((event) => event.strongestSource === "manualAdd")).toBe(true);
    expect(new Set((await purchaseEventsCollection().find().toArray()).map((event) => event.occurrenceKey)).size).toBe(
      4,
    );
    expect(await totals()).toEqual({ milk: 2, egg: 1, "whole milk": 1 });
    // One rebuild an item: each write bumps the item's seq.
    const seqs = await purchaseItemsCollection().find({ userId }).project({ itemKey: 1, seq: 1, _id: 0 }).toArray();
    expect(seqs.sort((a, b) => String(a.itemKey).localeCompare(String(b.itemKey)))).toEqual([
      { itemKey: "egg", seq: 1 },
      { itemKey: "milk", seq: 1 },
      { itemKey: "whole milk", seq: 1 },
    ]);
    await expectRebuiltFromScratch("milk");
  });

  it("keeps a receipt line as the purchase's description, with its brand, quantity and UPC", async () => {
    const [event] = await addedInBulk([
      {
        name: "2% reduced fat milk",
        brand: "Kroger",
        quantity: { numeric: 2, unit: "" },
        rawText: "KROGER 2% RF MILK 3.49 F",
        upc: "0001111041700",
      },
    ]);

    expect(event).toMatchObject({
      itemKey: "2% reduced fat milk",
      rawText: "2% reduced fat milk",
      brand: "Kroger",
      description: "KROGER 2% RF MILK 3.49 F",
      quantity: { numeric: 2, unit: "" },
      upc: "0001111041700",
    });
    expect(await items()).toMatchObject([
      {
        displayName: "2% reduced fat milk",
        usualBrand: "Kroger",
        products: [expect.objectContaining({ upc: "0001111041700" })],
      },
    ]);
  });

  it("follows the user's merges", async () => {
    await added("Coriander");
    await saved({ itemKey: "coriander", mergeInto: "cilantro" });

    await addedInBulk([{ name: "Coriander" }, { name: "Cilantro" }]);

    expect(await totals()).toEqual({ cilantro: 3 });
  });

  it(`takes up to ${PURCHASE_BULK_MAX} entries, and refuses more, none, and unknown fields`, async () => {
    expect(await addedInBulk(Array.from({ length: PURCHASE_BULK_MAX }, () => ({ name: "Milk" })))).toHaveLength(
      PURCHASE_BULK_MAX,
    );
    expect(await totals()).toEqual({ milk: PURCHASE_BULK_MAX });

    expect((await addBulk(Array.from({ length: PURCHASE_BULK_MAX + 1 }, () => ({ name: "Milk" })))).statusCode).toBe(
      400,
    );
    expect((await addBulk([])).statusCode).toBe(400);
    expect((await addBulk([{ name: "Milk", at: new Date().toISOString() }])).statusCode).toBe(400);
    expect((await addBulk([{ name: "Milk", store: "Costco" }])).statusCode).toBe(400);
    expect(await purchaseEventsCollection().countDocuments()).toBe(PURCHASE_BULK_MAX);
  });

  it("refuses all of them when a name names no item, at that entry", async () => {
    const response = await addBulk([{ name: "Milk" }, { name: "2 lbs" }, { name: "Eggs" }]);

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      message: "Invalid request",
      issues: [{ path: "entries.1.name", message: "Name an item, not only an amount" }],
    });
    expect(await purchaseEventsCollection().countDocuments()).toBe(0);
  });

  it("adds each entry once when a request that failed partway is sent again", async () => {
    const requestId = randomUUID();
    const entries = [{ name: "Milk" }, { name: "Eggs" }, { name: "Bread" }];
    const original = originalCollectionMethod("insertMany");
    const spy = vi.spyOn(Collection.prototype, "insertMany").mockImplementation(async function (
      this: Collection,
      documents: unknown[],
    ) {
      spy.mockRestore();
      await original.call(this, documents.slice(0, 2));
      throw new Error("The connection dropped here");
    } as never);

    expect((await addBulk(entries, requestId)).statusCode).toBe(500);
    expect(await purchaseEventsCollection().countDocuments()).toBe(2);

    const added = await addedInBulk(entries, requestId);

    expect(added.map((event) => event.itemKey)).toEqual(["milk", "egg", "bread"]);
    expect(await purchaseEventsCollection().countDocuments()).toBe(3);
    expect(await totals()).toEqual({ milk: 1, egg: 1, bread: 1 });
    // The same entries under a new id are new purchases.
    await addedInBulk(entries);
    expect(await totals()).toEqual({ milk: 2, egg: 2, bread: 2 });
  });

  it("records again, on a retry, a purchase taken back since", async () => {
    const requestId = randomUUID();
    const entries = [{ name: "Milk" }, { name: "Eggs" }];
    const [milk, eggs] = await addedInBulk(entries, requestId);
    // Milk's tombstone is gone (its rebuild deleted it); the eggs' is still waiting for its rebuild.
    expect((await request("DELETE", `/api/purchases/events/${milk.id}`)).statusCode).toBe(204);
    await purchaseEventsCollection().updateOne(
      { _id: new ObjectId(eggs.id) },
      { $set: { signals: [], projectedAt: null }, $inc: { rev: 1 } },
    );

    const again = await addedInBulk(entries, requestId);

    expect(again.map((event) => event.itemKey)).toEqual(["milk", "egg"]);
    expect(await totals()).toEqual({ milk: 1, egg: 1 });
    expect(await purchaseEventsCollection().countDocuments()).toBe(2);
  });

  it("refuses a request with no id", async () => {
    expect((await request("POST", "/api/purchases/bulk", { entries: [{ name: "Milk" }] })).statusCode).toBe(400);
  });

  it("records the purchases when a rebuild fails, and the sweep finishes it", async () => {
    failNext("purchaseItems", "findOne");

    expect(await addedInBulk([{ name: "Milk" }, { name: "Eggs" }])).toHaveLength(2);

    expect(await purchaseEventsCollection().countDocuments({ projectedAt: null })).toBe(1);
    await sweep();
    expect(await totals()).toEqual({ milk: 1, egg: 1 });
    await expectRebuiltFromScratch("milk");
  });
});

describe("reading purchases", () => {
  it("lists items most bought first", async () => {
    await added("Eggs");
    for (let count = 0; count < 3; count += 1) await added("Milk");
    await added("Bread", { at: new Date(Date.now() - 200 * 24 * 60 * 60 * 1000).toISOString() });

    expect((await items()).map((item) => item.itemKey)).toEqual(["milk", "egg", "bread"]);
  });

  it("lists an item's purchases newest first", async () => {
    const day = 24 * 60 * 60 * 1000;
    const older = await added("Milk", { at: new Date(Date.now() - 3 * day).toISOString() });
    const newer = await added("Milk", { at: new Date(Date.now() - day).toISOString() });

    expect((await events("milk")).map((event) => event.id)).toEqual([newer.id, older.id]);
    expect(await events("bread")).toEqual([]);
  });

  it("leaves out a stored item or event that fails the schema", async () => {
    await added("Milk");
    await purchaseItemsCollection().insertOne({
      userId,
      itemKey: "broken",
      totalPurchases: 2,
      seq: 1,
      computedAt: new Date(),
    });
    await purchaseEventsCollection().updateOne({ userId }, { $set: { at: "not a date" as unknown as Date } });

    expect((await items()).map((item) => item.itemKey)).toEqual(["milk"]);
    expect(await events("milk")).toEqual([]);
  });

  it("refuses a missing item key", async () => {
    expect((await request("GET", "/api/purchases/events")).statusCode).toBe(400);
    expect((await request("DELETE", "/api/purchases/items?itemKey=")).statusCode).toBe(400);
  });
});

describe("removing purchases", () => {
  it("removes one purchase, then answers 404 for it", async () => {
    const first = await added("Milk");
    await added("Milk");

    expect((await request("DELETE", `/api/purchases/events/${first.id}`)).statusCode).toBe(204);
    expect(await totals()).toEqual({ milk: 1 });
    expect((await request("DELETE", `/api/purchases/events/${first.id}`)).statusCode).toBe(404);
    expect((await request("DELETE", `/api/purchases/events/${new ObjectId().toHexString()}`)).statusCode).toBe(404);
    expect((await request("DELETE", "/api/purchases/events/not-an-id")).statusCode).toBe(400);
  });

  it("removes every purchase of an item, and keeps its settings", async () => {
    await added("Milk");
    await added("Milk");
    await added("Eggs");
    await saved({ itemKey: "milk", store: "Costco" });

    expect((await request("DELETE", "/api/purchases/items?itemKey=milk")).statusCode).toBe(204);

    expect(await totals()).toEqual({ egg: 1 });
    expect(await events("milk")).toEqual([]);
    expect((await settings()).map((setting) => setting.itemKey)).toEqual(["milk"]);
    expect((await request("DELETE", "/api/purchases/items?itemKey=milk")).statusCode).toBe(404);
  });

  it("counts a purchase again when it is recorded after being removed", async () => {
    const milk = await createTask("Milk");
    await complete(milk.id);
    const [event] = await events("milk");
    await request("DELETE", `/api/purchases/events/${event.id}`);

    await reopen(milk.id);
    await complete(milk.id);

    expect(await totals()).toEqual({ milk: 1 });
  });
});

describe("item settings", () => {
  it("saves a store trimmed, and any of Kroger's names as Kroger (null)", async () => {
    expect(await saved({ itemKey: "milk", store: "  Costco  " })).toMatchObject({ itemKey: "milk", store: "Costco" });

    for (const name of KROGER_STORE_NAMES) {
      for (const typed of [name, name.toUpperCase(), name.replace(/[^a-zA-Z0-9 ]/g, ""), name.replace(/ /g, "")]) {
        expect((await saved({ itemKey: "milk", store: typed })).store, typed).toBeNull();
      }
    }
  });

  it("refuses an empty store, and a store too long", async () => {
    expect((await saveSetting({ itemKey: "milk", store: "  " })).statusCode).toBe(400);
    expect((await saveSetting({ itemKey: "milk", store: "x".repeat(61) })).statusCode).toBe(400);
  });

  it("saves and lists a setting for an item never bought", async () => {
    await saved({ itemKey: "saffron", store: "Penzeys" });

    expect(await settings()).toMatchObject([
      { itemKey: "saffron", store: "Penzeys", mergeInto: null, displayName: null, productTypeKey: null },
    ]);
    expect(await items()).toEqual([]);
  });

  it("keeps the fields a save leaves out, and writes nothing for a save with none", async () => {
    await saved({ itemKey: "milk", store: "Costco" });
    await saved({ itemKey: "milk", displayName: "Oat milk" });

    expect(await saved({ itemKey: "milk" })).toMatchObject({ store: "Costco", displayName: "Oat milk" });
    expect(await saved({ itemKey: "eggs" })).toEqual({
      itemKey: "eggs",
      store: null,
      mergeInto: null,
      displayName: null,
      productTypeKey: null,
      distinctFrom: [],
      products: [],
      updatedAt: null,
    });
    expect(await itemSettingsCollection().countDocuments()).toBe(1);
  });

  it("shows the user's name and product type on the item's history", async () => {
    await added("Scallions");

    await saved({ itemKey: "green onion", displayName: "Green onions", productTypeKey: "Fish and seafood" });

    expect(await items()).toMatchObject([
      { itemKey: "green onion", displayName: "Green onions", productTypeKey: "seafood" },
    ]);
  });

  it("refuses a product type that names nothing", async () => {
    for (const productTypeKey of ["3", "*"]) {
      const response = await saveSetting({ itemKey: "milk", productTypeKey });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        message: "Invalid request",
        issues: [{ path: "productTypeKey", message: "Name a product type" }],
      });
    }
  });
});

describe("marking items Not the same (Phase 6 T7)", () => {
  it("adds a mark, keeps the setting's other fields, and lists it", async () => {
    await saved({ itemKey: "chicken breast", store: "Costco" });

    expect(await saved({ itemKey: "chicken breast", distinctFrom: { add: "chicken thigh" } })).toMatchObject({
      itemKey: "chicken breast",
      store: "Costco",
      distinctFrom: ["chicken thigh"],
    });
    expect(await settings()).toMatchObject([{ itemKey: "chicken breast", distinctFrom: ["chicken thigh"] }]);
  });

  it("makes the setting for an item with none, counted against the settings limit", async () => {
    expect(await saved({ itemKey: "whole milk", distinctFrom: { add: "2% reduced fat milk" } })).toMatchObject({
      store: null,
      mergeInto: null,
      distinctFrom: ["2% reduced fat milk"],
    });
    expect(await itemSettingsCollection().countDocuments({ userId })).toBe(1);
  });

  it("takes a mark off an item with no setting without making one", async () => {
    expect(await saved({ itemKey: "milk", distinctFrom: { remove: "eggs" } })).toMatchObject({
      itemKey: "milk",
      distinctFrom: [],
      updatedAt: null,
    });
    expect(await itemSettingsCollection().countDocuments({ userId })).toBe(0);
  });

  it("keeps marks saved at once, a repeat once and newest last, and takes one back", async () => {
    await Promise.all(
      ["cherry tomato", "roma tomato", "grape tomato"].map((add) =>
        saved({ itemKey: "tomato", distinctFrom: { add } }),
      ),
    );
    expect((await settings())[0].distinctFrom.sort()).toEqual(["cherry tomato", "grape tomato", "roma tomato"]);

    await saved({ itemKey: "tomato", distinctFrom: { add: "cherry tomato" } });
    expect((await settings())[0].distinctFrom.at(-1)).toBe("cherry tomato");
    expect((await settings())[0].distinctFrom).toHaveLength(3);

    expect(await saved({ itemKey: "tomato", distinctFrom: { remove: "roma tomato" } })).toMatchObject({
      distinctFrom: expect.not.arrayContaining(["roma tomato"]) as unknown,
    });
    expect((await settings())[0].distinctFrom).toHaveLength(2);
  });

  it(`keeps the newest ${ITEM_DISTINCT_FROM_MAX}, dropping the oldest`, async () => {
    for (let index = 0; index <= ITEM_DISTINCT_FROM_MAX; index++) {
      await saved({ itemKey: "milk", distinctFrom: { add: `milk ${index}` } });
    }
    const { distinctFrom } = (await settings())[0];
    expect(distinctFrom).toHaveLength(ITEM_DISTINCT_FROM_MAX);
    expect(distinctFrom[0]).toBe("milk 1");
    expect(distinctFrom.at(-1)).toBe(`milk ${ITEM_DISTINCT_FROM_MAX}`);
  });

  it("refuses a mark on the item itself, and anything but one add or remove", async () => {
    const self = await saveSetting({ itemKey: "milk", distinctFrom: { add: "milk" } });
    expect(self.statusCode).toBe(400);
    expect(self.json()).toEqual({
      message: "Invalid request",
      issues: [{ path: "distinctFrom.add", message: "An item is always the same as itself" }],
    });
    for (const distinctFrom of [["eggs"], "eggs", { add: "eggs", remove: "bread" }, { add: "" }, {}]) {
      expect((await saveSetting({ itemKey: "milk", distinctFrom })).statusCode, JSON.stringify(distinctFrom)).toBe(400);
    }
    expect(await itemSettingsCollection().countDocuments()).toBe(0);
  });

  it("reads a setting saved before marks as none, and replaces a list that isn't one", async () => {
    const now = new Date();
    await itemSettingsCollection().insertMany([
      { userId, itemKey: "milk", store: "Costco", createdAt: now, updatedAt: now },
      { userId, itemKey: "eggs", distinctFrom: "broken" as unknown as string[], createdAt: now, updatedAt: now },
    ]);
    expect(await settingsByKey()).toMatchObject({ milk: { distinctFrom: [] }, eggs: { distinctFrom: [] } });

    expect(await saved({ itemKey: "eggs", distinctFrom: { add: "brown egg" } })).toMatchObject({
      distinctFrom: ["brown egg"],
    });
  });
});

describe("merging an item into another", () => {
  it("moves its purchases, and counts later ones under the other", async () => {
    await added("Coriander");
    await added("Coriander");
    await added("Cilantro");

    expect(await saved({ itemKey: "coriander", mergeInto: "cilantro" })).toMatchObject({ mergeInto: "cilantro" });

    expect(await totals()).toEqual({ cilantro: 3 });
    expect((await events("cilantro")).map((event) => event.rawText).sort()).toEqual([
      "Cilantro",
      "Coriander",
      "Coriander",
    ]);
    expect(await events("coriander")).toEqual([]);

    await added("Coriander");
    const coriander = await createTask("coriander");
    await complete(coriander.id);
    expect(await totals()).toEqual({ cilantro: 5 });
    await expectRebuiltFromScratch("cilantro");
  });

  it("gives the other item this one's store when it has none", async () => {
    await added("Coriander");
    await added("Cilantro");
    await saved({ itemKey: "coriander", store: "Costco" });

    await saved({ itemKey: "coriander", mergeInto: "cilantro" });

    const byKey = Object.fromEntries((await settings()).map((setting) => [setting.itemKey, setting]));
    expect(byKey.cilantro.store).toBe("Costco");
  });

  it("leaves the other item its own store", async () => {
    await saved({ itemKey: "coriander", store: "Costco" });
    await saved({ itemKey: "cilantro", store: "Aldi" });

    await saved({ itemKey: "coriander", mergeInto: "cilantro" });

    const byKey = Object.fromEntries((await settings()).map((setting) => [setting.itemKey, setting]));
    expect(byKey.cilantro.store).toBe("Aldi");
  });

  it("keeps merges one hop", async () => {
    await added("Chinese parsley");
    await saved({ itemKey: "chinese parsley", mergeInto: "coriander" });
    await saved({ itemKey: "coriander", mergeInto: "cilantro" });

    const byKey = Object.fromEntries((await settings()).map((setting) => [setting.itemKey, setting]));
    expect(byKey["chinese parsley"].mergeInto).toBe("cilantro");
    expect(await totals()).toEqual({ cilantro: 1 });

    // Merging into an item that is itself merged goes to where it went.
    await saved({ itemKey: "dhania", mergeInto: "coriander" });
    expect((await settings()).find((setting) => setting.itemKey === "dhania")?.mergeInto).toBe("cilantro");
  });

  it("refuses merging an item into itself, or into one merged into it", async () => {
    const self = await saveSetting({ itemKey: "cilantro", mergeInto: "cilantro" });
    expect(self.statusCode).toBe(400);
    expect(self.json()).toEqual({
      message: "Invalid request",
      issues: [{ path: "mergeInto", message: "An item can't be combined with itself" }],
    });

    await saved({ itemKey: "coriander", mergeInto: "cilantro" });
    expect((await saveSetting({ itemKey: "cilantro", mergeInto: "coriander" })).statusCode).toBe(400);
  });

  it("catches a purchase written under the old key after the merge", async () => {
    await added("Cilantro");
    await saved({ itemKey: "coriander", mergeInto: "cilantro" });
    // A signal that worked out its key before the merge was saved.
    await purchaseEventsCollection().insertOne(staleEvent("coriander", "late"));

    await sweep();

    expect(await totals()).toEqual({ cilantro: 2 });
  });
});

describe("changing a merge", () => {
  it("moves the purchases back when it is taken back", async () => {
    await added("Coriander");
    await added("Coriander");
    await added("Cilantro");
    await saved({ itemKey: "coriander", mergeInto: "cilantro" });

    expect(await saved({ itemKey: "coriander", mergeInto: null })).toMatchObject({ mergeInto: null });

    expect(await totals()).toEqual({ cilantro: 1, coriander: 2 });
    expect((await events("coriander")).map((event) => event.rawText)).toEqual(["Coriander", "Coriander"]);
    await added("Coriander");
    expect(await totals()).toEqual({ cilantro: 1, coriander: 3 });
    await expectRebuiltFromScratch("coriander");
    await expectRebuiltFromScratch("cilantro");
  });

  it("moves the purchases on when it points somewhere else", async () => {
    await added("Coriander");
    await added("Cilantro");
    await added("Parsley");
    await saved({ itemKey: "coriander", mergeInto: "cilantro" });

    await saved({ itemKey: "coriander", mergeInto: "parsley" });

    expect(await totals()).toEqual({ cilantro: 1, parsley: 2 });
    await expectRebuiltFromScratch("cilantro");
    await expectRebuiltFromScratch("parsley");
  });

  it("moves the purchases of an item merged into it with the rest, and back on its own", async () => {
    await added("Chinese parsley");
    await added("Coriander");
    await saved({ itemKey: "chinese parsley", mergeInto: "coriander" });
    await saved({ itemKey: "coriander", mergeInto: "cilantro" });
    expect(await totals()).toEqual({ cilantro: 2 });

    await saved({ itemKey: "chinese parsley", mergeInto: null });

    expect(await totals()).toEqual({ cilantro: 1, "chinese parsley": 1 });
  });

  it("is finished by the sweep when the process died after the merge was saved", async () => {
    await added("Coriander");
    await added("Coriander");
    await added("Cilantro");
    // The merge is saved; moving the other settings on fails.
    failNext("itemSettings", "updateMany");

    expect((await saveSetting({ itemKey: "coriander", mergeInto: "cilantro" })).statusCode).toBe(500);
    expect((await settingsByKey()).coriander.mergeInto).toBe("cilantro");

    await sweep();
    expect(await totals()).toEqual({ cilantro: 3 });
    await expectRebuiltFromScratch("cilantro");
    await expectRebuiltFromScratch("coriander");
  });

  it("is finished by the sweep when the process died before a merge taken back moved anything", async () => {
    await added("Coriander");
    await added("Cilantro");
    await saved({ itemKey: "coriander", mergeInto: "cilantro" });
    failNext("purchaseItems", "findOne");

    expect((await saveSetting({ itemKey: "coriander", mergeInto: null })).statusCode).toBe(500);

    await sweep();
    expect(await totals()).toEqual({ cilantro: 1, coriander: 1 });
    await expectRebuiltFromScratch("cilantro");
    await expectRebuiltFromScratch("coriander");
  });

  it("follows a chain a save that didn't finish left behind", async () => {
    await added("Chinese parsley");
    await saved({ itemKey: "chinese parsley", mergeInto: "coriander" });
    // Coriander's merge is saved, but chinese parsley is never moved on to cilantro.
    failNext("itemSettings", "updateMany");
    expect((await saveSetting({ itemKey: "coriander", mergeInto: "cilantro" })).statusCode).toBe(500);

    await sweep();
    expect(await totals()).toEqual({ cilantro: 1 });
    await added("Chinese parsley");
    expect(await totals()).toEqual({ cilantro: 2 });
  });

  it("leaves Kroger, when the user chose it, as the other item's store", async () => {
    await saved({ itemKey: "milk", store: "Kroger" });
    await saved({ itemKey: "whole milk", store: "Costco" });

    await saved({ itemKey: "whole milk", mergeInto: "milk" });

    expect((await settingsByKey()).milk.store).toBeNull();
    expect((await itemSettingsCollection().findOne({ userId, itemKey: "milk" }))?.store).toBeNull();
  });

  it("refuses one of two merges the opposite ways saved at once, and keeps the other", async () => {
    await added("Coriander");
    await added("Cilantro");
    // Coriander's merge has been checked; cilantro's merge lands before it is saved.
    const original = originalCollectionMethod("findOneAndUpdate");
    let raced = false;
    let other: Promise<{ statusCode: number }> | undefined;
    const spy = vi.spyOn(Collection.prototype, "findOneAndUpdate").mockImplementation(async function (
      this: Collection,
      ...args: unknown[]
    ) {
      if (this.collectionName === "itemSettings" && !raced) {
        raced = true;
        other = saveSetting({ itemKey: "cilantro", mergeInto: "coriander" });
        await other;
      }
      return original.apply(this, args);
    } as never);

    const first = await saveSetting({ itemKey: "coriander", mergeInto: "cilantro" });
    spy.mockRestore();

    expect(first.statusCode).toBe(400);
    expect(first.json()).toEqual({
      message: "Invalid request",
      issues: [{ path: "mergeInto", message: "That item was just combined with this one" }],
    });
    expect((await other)?.statusCode).toBe(200);
    const byKey = await settingsByKey();
    expect(byKey.coriander.mergeInto).toBeNull();
    expect(byKey.cilantro.mergeInto).toBe("coriander");
    expect(await totals()).toEqual({ coriander: 2 });
    await expectRebuiltFromScratch("coriander");
    await expectRebuiltFromScratch("cilantro");
  });
});

describe("the projection sweep", () => {
  it("reaches every waiting item in a pass, however many events one has", async () => {
    await purchaseEventsCollection().insertMany(
      Array.from({ length: 501 }, (_, index) => staleEvent("milk", `milk-${index}`)),
    );
    await purchaseEventsCollection().insertOne(staleEvent("eggs", "eggs"));

    expect(await sweep()).toEqual({ rebuilt: 2, failed: 0 });

    expect(await totals()).toEqual({ milk: 501, eggs: 1 });
  });
});

describe("completing a repeating Groceries task", () => {
  it("answers with the next occurrence when recording the purchase failed", async () => {
    const response = await request("POST", "/api/todos", {
      title: "Milk",
      bucketId: groceriesId.toHexString(),
      dueDate: `${TODAY}T00:00:00.000Z`,
      recurrence: { freq: "weekly", interval: 1, byWeekday: null },
    });
    expect(response.statusCode, response.body).toBe(201);
    failNext("purchaseEvents", "insertOne");

    const completion = await request("POST", `/api/todos/${response.json<Todo>().id}/complete`, { today: TODAY });

    expect(completion.statusCode, completion.body).toBe(200);
    expect(completion.json<{ nextOccurrence: Todo | null }>().nextOccurrence).toMatchObject({ title: "Milk" });
    expect(await items()).toEqual([]);
  });
});
