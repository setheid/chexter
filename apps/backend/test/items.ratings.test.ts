import { Writable } from "node:stream";

import type { FastifyInstance } from "fastify";
import { Collection, type ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ITEM_PRODUCT_RATINGS_MAX,
  type ItemSetting,
  type ListItemSettingsResponse,
  type ProductRating,
} from "@todo-app/shared/item-settings";
import type { ListPurchaseItemsResponse } from "@todo-app/shared/purchases";

import { buildApp } from "../src/app";
import { itemSettingsCollection, type StoredProductRating } from "../src/db/collections";
import { USER_LIMITS } from "../src/lib/user-limits";
import { markTried, ratingsFor, updateItemSetting } from "../src/modules/items/service";
import { recordSignal } from "../src/modules/purchases/service";
import { originalCollectionMethod } from "./helpers/collection-methods";
import { createUserSession, originHeaders, resetDb, startTestServer, stopTestServer } from "./helpers/server";

/**
 * Product ratings on an item's settings (Phase 7 T3). Every code here is
 * invented. "0001234567890" is a product's Kroger code; "012345678905" is
 * the same product as a receipt's UPC-A (11 digits and its check digit, 5).
 */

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

const MILK = { upc: "0001234567890", brand: "Example", description: "Example 2% Reduced Fat Milk" };
const OAT = { upc: "0001234567891", brand: "Oatly Example", description: "Example Oat Milk" };
const LONG_DESCRIPTION = "x".repeat(260);

function patch(payload: Record<string, unknown>) {
  return app.inject({ method: "PATCH", url: "/api/items", headers: originHeaders, cookies, payload });
}

/** Rates a product of `itemKey` through the route, and returns the setting it saved. */
async function rate(
  itemKey: string,
  product: { upc: string; brand: string | null; description: string | null },
  rating: "up" | "down" | null,
  extra: Record<string, unknown> = {},
): Promise<ItemSetting> {
  const response = await patch({ itemKey, productRating: { ...product, rating, ...extra } });
  expect(response.statusCode, response.body).toBe(200);
  return response.json<ItemSetting>();
}

async function settingsByKey(): Promise<Record<string, ItemSetting>> {
  const response = await app.inject({ method: "GET", url: "/api/items", cookies });
  expect(response.statusCode).toBe(200);
  return Object.fromEntries(
    response.json<ListItemSettingsResponse>().settings.map((setting) => [setting.itemKey, setting]),
  );
}

async function productsOf(itemKey: string): Promise<ProductRating[]> {
  return (await settingsByKey())[itemKey]?.products ?? [];
}

const statuses = (products: readonly { upc: string; status: string }[]) =>
  products.map((product) => [product.upc, product.status]);

/** `count` stored entries for invented codes "1000…", oldest first, a minute apart. */
function entries(count: number, status: StoredProductRating["status"], from = 0): StoredProductRating[] {
  const start = Date.now() - 24 * 60 * 60 * 1000;
  return Array.from({ length: count }, (_, index) => ({
    upc: String(1000 + from + index),
    brand: null,
    description: `Product ${from + index}`,
    status,
    updatedAt: new Date(start + (from + index) * 60_000),
  }));
}

async function store(itemKey: string, products: StoredProductRating[], fields: Record<string, unknown> = {}) {
  const now = new Date();
  await itemSettingsCollection().insertOne({ userId, itemKey, products, createdAt: now, updatedAt: now, ...fields });
}

describe("rating a product", () => {
  it("approves, rejects and takes back a product, keeping the setting's other fields", async () => {
    expect((await patch({ itemKey: "milk", store: "Costco" })).statusCode).toBe(200);

    expect(await rate("milk", MILK, "up")).toMatchObject({
      itemKey: "milk",
      store: "Costco",
      products: [{ ...MILK, status: "approved" }],
    });
    expect(await rate("milk", MILK, "down")).toMatchObject({ products: [{ ...MILK, status: "rejected" }] });
    expect(await productsOf("milk")).toEqual([
      { ...MILK, status: "rejected", updatedAt: expect.any(String) as unknown },
    ]);

    expect(await rate("milk", MILK, null)).toMatchObject({ store: "Costco", products: [] });
    expect(await productsOf("milk")).toEqual([]);
  });

  it("puts a rating newest, replacing the product's entry", async () => {
    await rate("milk", MILK, "up");
    await rate("milk", OAT, "down");
    await rate("milk", MILK, "down");

    expect(statuses(await productsOf("milk"))).toEqual([
      [OAT.upc, "rejected"],
      [MILK.upc, "rejected"],
    ]);
  });

  it("keeps two ratings saved at once", async () => {
    await Promise.all([rate("milk", MILK, "up"), rate("milk", OAT, "down")]);

    expect(statuses(await productsOf("milk")).sort()).toEqual([
      [MILK.upc, "approved"],
      [OAT.upc, "rejected"],
    ]);
  });

  it("makes the setting for an item with none, and takes back nothing without making one", async () => {
    expect(await rate("eggs", MILK, null)).toMatchObject({ itemKey: "eggs", products: [], updatedAt: null });
    expect(await itemSettingsCollection().countDocuments({ userId })).toBe(0);

    expect(await rate("eggs", MILK, "up")).toMatchObject({
      store: null,
      mergeInto: null,
      products: [{ upc: MILK.upc }],
    });
    expect(await itemSettingsCollection().countDocuments({ userId })).toBe(1);
  });

  it("writes nothing when taking back a product that has no rating", async () => {
    await rate("milk", MILK, "up");
    const before = await itemSettingsCollection().findOne({ userId, itemKey: "milk" });

    await rate("milk", OAT, null);

    expect(await itemSettingsCollection().findOne({ userId, itemKey: "milk" })).toEqual(before);
  });

  it("keeps one entry for a product rated on a receipt's PLU, then on Kroger's 13 digits, storing the code given", async () => {
    await rate("bananas", { upc: "4011", brand: null, description: "BANANAS" }, "up");
    await rate("bananas", { upc: "0000000004011", brand: "Example", description: "Example Bananas" }, "down");

    expect(await productsOf("bananas")).toEqual([
      {
        upc: "0000000004011",
        brand: "Example",
        description: "Example Bananas",
        status: "rejected",
        updatedAt: expect.any(String) as unknown,
      },
    ]);

    // And a receipt's UPC-A of a product rated under Kroger's code.
    await rate("milk", MILK, "up");
    await rate("milk", { ...MILK, upc: "012345678905" }, null);
    expect(await productsOf("milk")).toEqual([]);
  });

  it("accepts a product with no brand or description", async () => {
    expect(await rate("milk", { upc: "0001234567890", brand: null, description: null }, "up")).toMatchObject({
      products: [{ upc: "0001234567890", brand: null, description: null, status: "approved" }],
    });
  });

  it("saves under the item the key is merged into", async () => {
    expect((await patch({ itemKey: "2% milk", mergeInto: "milk" })).statusCode).toBe(200);

    expect(await rate("2% milk", MILK, "up")).toMatchObject({ itemKey: "milk", products: [{ upc: MILK.upc }] });
    const settings = await settingsByKey();
    expect(settings["milk"]?.products).toHaveLength(1);
    expect(settings["2% milk"]?.products).toEqual([]);
  });

  it(`drops the oldest tried mark past ${ITEM_PRODUCT_RATINGS_MAX}, before any decision`, async () => {
    await store("milk", [
      ...entries(2, "approved"),
      ...entries(1, "tried", 2),
      ...entries(ITEM_PRODUCT_RATINGS_MAX - 4, "rejected", 3),
      ...entries(1, "tried", ITEM_PRODUCT_RATINGS_MAX - 1),
    ]);

    await rate("milk", MILK, "up");
    let products = await productsOf("milk");
    expect(products).toHaveLength(ITEM_PRODUCT_RATINGS_MAX);
    expect(products.map((product) => product.upc)).not.toContain("1002");
    expect(products.filter((product) => product.status === "tried").map((product) => product.upc)).toEqual([
      String(1000 + ITEM_PRODUCT_RATINGS_MAX - 1),
    ]);
    expect(products.at(-1)).toMatchObject({ upc: MILK.upc, status: "approved" });

    await rate("milk", OAT, "down");
    products = await productsOf("milk");
    expect(products.some((product) => product.status === "tried")).toBe(false);

    // With no tried mark left, the oldest decision goes.
    await rate("milk", { upc: "0001234567892", brand: null, description: null }, "up");
    products = await productsOf("milk");
    expect(products).toHaveLength(ITEM_PRODUCT_RATINGS_MAX);
    expect(products[0]?.upc).toBe("1001");
  });

  it("refuses a rating sent with another change, and a malformed one", async () => {
    const withStore = await patch({ itemKey: "milk", store: "Costco", productRating: { ...MILK, rating: "up" } });
    expect(withStore.statusCode).toBe(400);
    expect(withStore.json()).toEqual({
      message: "Invalid request",
      issues: [{ path: "productRating", message: "Rate a product with no other change" }],
    });
    for (const productRating of [
      { ...MILK, rating: "sideways" },
      { ...MILK, upc: "12-34", rating: "up" },
      { ...MILK, upc: "123456789012345", rating: "up" },
      { ...MILK, description: "x".repeat(241), rating: "up" },
      { ...MILK, brand: "x".repeat(61), rating: "up" },
      { ...MILK, rating: "up", status: "approved" },
      { upc: MILK.upc, rating: "up" },
      { ...MILK, rating: "up", from: "somewhere" },
    ]) {
      expect((await patch({ itemKey: "milk", productRating })).statusCode, JSON.stringify(productRating)).toBe(400);
    }
    expect(await itemSettingsCollection().countDocuments()).toBe(0);
  });

  it("counts a rating that makes a setting against the settings limit, and not one that doesn't", async () => {
    await rate("milk", MILK, "up");
    const now = new Date();
    await itemSettingsCollection().insertMany(
      Array.from({ length: USER_LIMITS.itemSettings.max - 1 }, (_, index) => ({
        userId,
        itemKey: `filler ${index}`,
        createdAt: now,
        updatedAt: now,
      })),
    );

    const refused = await patch({ itemKey: "eggs", productRating: { ...MILK, rating: "up" } });
    expect(refused.statusCode).toBe(409);
    expect(await itemSettingsCollection().countDocuments({ userId })).toBe(USER_LIMITS.itemSettings.max);

    expect((await rate("milk", OAT, "down")).products).toHaveLength(2);
  });
});

describe("tried marks (for the cart's sends)", () => {
  it("marks a product with no entry tried, once, and never over a decision", async () => {
    await markTried(userId, "milk", MILK);
    await markTried(userId, "milk", { ...MILK, upc: "012345678905" });
    expect(statuses(await productsOf("milk"))).toEqual([[MILK.upc, "tried"]]);

    await rate("milk", OAT, "down");
    await rate("milk", MILK, "up");
    await markTried(userId, "milk", OAT);
    await markTried(userId, "milk", MILK);
    expect(statuses(await productsOf("milk"))).toEqual([
      [OAT.upc, "rejected"],
      [MILK.upc, "approved"],
    ]);
  });

  it("makes the setting for an item with none, under the item it's merged into", async () => {
    expect((await patch({ itemKey: "2% milk", mergeInto: "milk" })).statusCode).toBe(200);

    await markTried(userId, "2% milk", MILK);

    expect(statuses(await productsOf("milk"))).toEqual([[MILK.upc, "tried"]]);
  });

  it(`writes nothing at ${ITEM_PRODUCT_RATINGS_MAX} approvals and rejections`, async () => {
    await store("milk", [
      ...entries(ITEM_PRODUCT_RATINGS_MAX / 2, "approved"),
      ...entries(ITEM_PRODUCT_RATINGS_MAX / 2, "rejected", ITEM_PRODUCT_RATINGS_MAX / 2),
    ]);
    const before = await itemSettingsCollection().findOne({ userId, itemKey: "milk" });

    await markTried(userId, "milk", MILK);

    expect(await itemSettingsCollection().findOne({ userId, itemKey: "milk" })).toEqual(before);
  });

  it("drops the oldest tried mark at the cap to make room", async () => {
    await store("milk", [
      ...entries(1, "approved"),
      ...entries(2, "tried", 1),
      ...entries(ITEM_PRODUCT_RATINGS_MAX - 3, "rejected", 3),
    ]);

    await markTried(userId, "milk", MILK);

    const products = await productsOf("milk");
    expect(products).toHaveLength(ITEM_PRODUCT_RATINGS_MAX);
    expect(products.filter((product) => product.status === "tried").map((product) => product.upc)).toEqual([
      "1002",
      MILK.upc,
    ]);
  });

  it("isn't refused by the settings limit: it records a purchase", async () => {
    const now = new Date();
    await itemSettingsCollection().insertMany(
      Array.from({ length: USER_LIMITS.itemSettings.max }, (_, index) => ({
        userId,
        itemKey: `filler ${index}`,
        createdAt: now,
        updatedAt: now,
      })),
    );

    await markTried(userId, "milk", MILK);

    expect(statuses(await productsOf("milk"))).toEqual([[MILK.upc, "tried"]]);
  });

  it("ignores a code a rating can't hold", async () => {
    await markTried(userId, "milk", { upc: "ABC123" });
    await markTried(userId, "milk", { upc: "123456789012345" });
    expect(await itemSettingsCollection().countDocuments()).toBe(0);
  });
});

describe("merging an item with ratings", () => {
  it("copies the ratings onto the target, where the target's own rating of a product wins", async () => {
    await rate("2% milk", MILK, "up");
    await rate("2% milk", OAT, "up");
    await rate("milk", OAT, "down");

    expect((await patch({ itemKey: "2% milk", mergeInto: "milk" })).statusCode).toBe(200);

    expect(statuses(await productsOf("milk")).sort()).toEqual([
      [MILK.upc, "approved"],
      [OAT.upc, "rejected"],
    ]);
    // The source keeps its own, which count again if the merge is taken back.
    expect(await productsOf("2% milk")).toHaveLength(2);
  });

  it("makes the target's setting to hold them, counted against the settings limit", async () => {
    await rate("2% milk", MILK, "up");
    const now = new Date();
    await itemSettingsCollection().insertMany(
      Array.from({ length: USER_LIMITS.itemSettings.max - 1 }, (_, index) => ({
        userId,
        itemKey: `filler ${index}`,
        createdAt: now,
        updatedAt: now,
      })),
    );

    expect((await patch({ itemKey: "2% milk", mergeInto: "milk" })).statusCode).toBe(409);
    expect(await itemSettingsCollection().findOne({ userId, itemKey: "milk" })).toBeNull();

    expect((await patch({ itemKey: "2% milk", mergeInto: "filler 0" })).statusCode).toBe(200);
    expect(statuses(await productsOf("filler 0"))).toEqual([[MILK.upc, "approved"]]);
  });

  it("takes the copies back with the merge, keeping a product rated on the target since", async () => {
    await rate("2% milk", MILK, "up");
    await rate("2% milk", OAT, "up");
    await rate("milk", { upc: "0001234567892", brand: null, description: null }, "down");
    expect((await patch({ itemKey: "2% milk", mergeInto: "milk" })).statusCode).toBe(200);
    await rate("2% milk", OAT, "down");

    expect((await patch({ itemKey: "2% milk", mergeInto: null })).statusCode).toBe(200);

    expect(statuses(await productsOf("milk"))).toEqual([
      ["0001234567892", "rejected"],
      [OAT.upc, "rejected"],
    ]);
    expect(statuses(await productsOf("2% milk"))).toEqual([
      [MILK.upc, "approved"],
      [OAT.upc, "approved"],
    ]);
  });

  it("moves the copies when the merge is pointed at another item", async () => {
    await rate("2% milk", MILK, "up");
    expect((await patch({ itemKey: "2% milk", mergeInto: "milk" })).statusCode).toBe(200);

    expect((await patch({ itemKey: "2% milk", mergeInto: "dairy milk" })).statusCode).toBe(200);

    expect(await productsOf("milk")).toEqual([]);
    expect(statuses(await productsOf("dairy milk"))).toEqual([[MILK.upc, "approved"]]);
  });

  /** Skim milk into 2% milk, then 2% milk into milk: skim milk is merged into milk now. */
  async function chainMerges() {
    await rate("skim milk", OAT, "up");
    expect((await patch({ itemKey: "skim milk", mergeInto: "2% milk" })).statusCode).toBe(200);
    await rate("2% milk", MILK, "up");
    const merged = await patch({ itemKey: "2% milk", mergeInto: "milk" });
    expect(merged.statusCode).toBe(200);
    // The answer is 2% milk as saved, without the copy it gave up.
    expect(statuses(merged.json<ItemSetting>().products)).toEqual([[MILK.upc, "approved"]]);

    expect(statuses(await productsOf("milk")).sort()).toEqual([
      [MILK.upc, "approved"],
      [OAT.upc, "approved"],
    ]);
    // Skim milk's copy went with skim milk: 2% milk keeps only its own.
    expect(statuses(await productsOf("2% milk"))).toEqual([[MILK.upc, "approved"]]);
  }

  it("takes back the right copies when merges chain: the first item's", async () => {
    await chainMerges();

    expect((await patch({ itemKey: "skim milk", mergeInto: null })).statusCode).toBe(200);

    expect(statuses(await productsOf("milk"))).toEqual([[MILK.upc, "approved"]]);
  });

  it("takes back the right copies when merges chain: the second item's", async () => {
    await chainMerges();

    expect((await patch({ itemKey: "2% milk", mergeInto: null })).statusCode).toBe(200);

    // Skim milk is still merged into milk, so its copy stays there, and 2% milk doesn't get it back.
    expect(statuses(await productsOf("milk"))).toEqual([[OAT.upc, "approved"]]);
    expect(statuses(await productsOf("2% milk"))).toEqual([[MILK.upc, "approved"]]);
  });

  it("copies back another merged item's rating of a product when the copy it gave way to is taken back", async () => {
    await rate("2% milk", MILK, "up");
    await rate("skim milk", MILK, "down");
    await rate("skim milk", OAT, "up");
    expect((await patch({ itemKey: "2% milk", mergeInto: "milk" })).statusCode).toBe(200);
    expect((await patch({ itemKey: "skim milk", mergeInto: "milk" })).statusCode).toBe(200);
    // 2% milk's copy came first, so skim milk's gave way.
    expect(statuses(await productsOf("milk")).sort()).toEqual([
      [MILK.upc, "approved"],
      [OAT.upc, "approved"],
    ]);

    expect((await patch({ itemKey: "2% milk", mergeInto: null })).statusCode).toBe(200);

    expect(statuses(await productsOf("milk")).sort()).toEqual([
      [MILK.upc, "rejected"],
      [OAT.upc, "approved"],
    ]);
    // It's skim milk's copy now, so taking skim milk back takes it too.
    expect((await patch({ itemKey: "skim milk", mergeInto: null })).statusCode).toBe(200);
    expect(await productsOf("milk")).toEqual([]);
  });

  it("lets the merged item's decision replace a tried mark on the target, and nothing else", async () => {
    const eggs = { upc: "0001234567892", brand: null, description: null };
    await rate("2% milk", MILK, "down");
    await rate("2% milk", OAT, "up");
    await markTried(userId, "2% milk", eggs);
    await markTried(userId, "milk", MILK);
    await markTried(userId, "milk", OAT);
    await rate("milk", eggs, "up");

    expect((await patch({ itemKey: "2% milk", mergeInto: "milk" })).statusCode).toBe(200);

    expect(statuses(await productsOf("milk")).sort()).toEqual([
      [MILK.upc, "rejected"],
      [OAT.upc, "approved"],
      [eggs.upc, "approved"],
    ]);
  });

  /** Runs `write` while every compare-and-swap on a target's list loses its race. */
  async function losingCopies<T>(write: () => Promise<T>): Promise<T> {
    const original = originalCollectionMethod("updateOne");
    const spy = vi.spyOn(Collection.prototype, "updateOne").mockImplementation(async function (
      this: Collection,
      ...args: unknown[]
    ) {
      const [filter] = args as [Record<string, unknown>];
      if (this.collectionName === "itemSettings" && "_id" in filter && "products" in filter) {
        // Another write changed the target's list since it was read.
        return { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 0, upsertedId: null };
      }
      return original.apply(this, args);
    } as never);
    try {
      return await write();
    } finally {
      spy.mockRestore();
    }
  }

  it("keeps the copies an item holds when its merge's copies lose every race, and copies them when it's saved again", async () => {
    await rate("skim milk", OAT, "up");
    expect((await patch({ itemKey: "skim milk", mergeInto: "2% milk" })).statusCode).toBe(200);
    await rate("2% milk", MILK, "up");
    await rate("milk", { upc: "0001234567892", brand: null, description: null }, "up");
    const log = { info: vi.fn(), warn: vi.fn() };

    await losingCopies(() => updateItemSetting(userId, { itemKey: "2% milk", mergeInto: "milk" }, log));

    expect(log.warn).toHaveBeenCalledWith("An item's product ratings weren't copied to the item it was combined with");
    expect(statuses(await productsOf("milk"))).toEqual([["0001234567892", "approved"]]);
    // 2% milk still holds skim milk's copy, though skim milk is merged into milk now.
    expect(statuses(await productsOf("2% milk")).sort()).toEqual([
      [MILK.upc, "approved"],
      [OAT.upc, "approved"],
    ]);

    expect((await patch({ itemKey: "2% milk", mergeInto: "milk" })).statusCode).toBe(200);

    expect(statuses(await productsOf("milk")).sort()).toEqual([
      [MILK.upc, "approved"],
      [OAT.upc, "approved"],
      ["0001234567892", "approved"],
    ]);
    expect(statuses(await productsOf("2% milk"))).toEqual([[MILK.upc, "approved"]]);
    // Skim milk's copy kept its origin: taking skim milk back takes only it.
    expect((await patch({ itemKey: "skim milk", mergeInto: null })).statusCode).toBe(200);
    expect(statuses(await productsOf("milk")).sort()).toEqual([
      [MILK.upc, "approved"],
      ["0001234567892", "approved"],
    ]);
  });

  it("drops the copies a failed copy left when that item's merge is taken back", async () => {
    await rate("skim milk", OAT, "up");
    expect((await patch({ itemKey: "skim milk", mergeInto: "2% milk" })).statusCode).toBe(200);
    await rate("2% milk", MILK, "up");
    await losingCopies(() => updateItemSetting(userId, { itemKey: "2% milk", mergeInto: "milk" }));

    const response = await patch({ itemKey: "2% milk", mergeInto: null });

    expect(response.statusCode).toBe(200);
    // Skim milk is merged into milk, not 2% milk, so its rating isn't 2% milk's.
    expect(statuses(response.json<ItemSetting>().products)).toEqual([[MILK.upc, "approved"]]);
    expect(statuses(await productsOf("2% milk"))).toEqual([[MILK.upc, "approved"]]);
  });

  it("finishes a merge whose copies lose every race to other writes, and logs it", async () => {
    const event = await app.inject({
      method: "POST",
      url: "/api/purchases",
      headers: originHeaders,
      cookies,
      payload: { name: "Skim milk" },
    });
    expect(event.statusCode, event.body).toBe(201);
    const { itemKey } = event.json<{ itemKey: string }>();
    await rate(itemKey, MILK, "up");
    await rate("milk", OAT, "up");
    const log = { info: vi.fn(), warn: vi.fn() };

    const result = await losingCopies(() =>
      updateItemSetting(userId, { itemKey, mergeInto: "milk", distinctFrom: { add: "oat milk" } }, log),
    );

    expect(result).toMatchObject({ itemKey, mergeInto: "milk", distinctFrom: ["oat milk"] });
    expect(log.warn).toHaveBeenCalledWith("An item's product ratings weren't copied to the item it was combined with");
    expect(statuses(await productsOf("milk"))).toEqual([[OAT.upc, "approved"]]);
    // The purchases moved all the same.
    const purchases = await app.inject({ method: "GET", url: "/api/purchases", cookies });
    expect(purchases.json<ListPurchaseItemsResponse>().items.map((item) => item.itemKey)).toEqual(["milk"]);
  });

  /** Runs `rating` with a merge of 2% milk into milk saved after it reads the setting and before it writes. */
  async function ratedWhileMerging<T>(rating: () => Promise<T>): Promise<T> {
    const original = originalCollectionMethod("findOneAndUpdate");
    let merged = false;
    const spy = vi.spyOn(Collection.prototype, "findOneAndUpdate").mockImplementation(async function (
      this: Collection,
      ...args: unknown[]
    ) {
      const [filter, update] = args as [Record<string, unknown>, unknown];
      // A rating's write is a pipeline; the merge's own write isn't.
      if (
        !merged &&
        this.collectionName === "itemSettings" &&
        filter["itemKey"] === "2% milk" &&
        Array.isArray(update)
      ) {
        merged = true;
        expect((await patch({ itemKey: "2% milk", mergeInto: "milk" })).statusCode).toBe(200);
      }
      return original.apply(this, args);
    } as never);
    try {
      return await rating();
    } finally {
      spy.mockRestore();
      expect(merged).toBe(true);
    }
  }

  it("saves a rating that races its item's merge under the item it's merged into, as the user's own there", async () => {
    await rate("2% milk", OAT, "up");

    const saved = await ratedWhileMerging(() => rate("2% milk", MILK, "up"));

    expect(saved.itemKey).toBe("milk");
    expect(statuses(saved.products).sort()).toEqual([
      [MILK.upc, "approved"],
      [OAT.upc, "approved"],
    ]);
    // Nothing was written to 2% milk, which no merge would copy: it's milk's own rating, as if the merge came first.
    expect(statuses(await productsOf("2% milk"))).toEqual([[OAT.upc, "approved"]]);
    expect((await patch({ itemKey: "2% milk", mergeInto: null })).statusCode).toBe(200);
    expect(statuses(await productsOf("milk"))).toEqual([[MILK.upc, "approved"]]);
  });

  it("replaces the target's own rating of the product with one that races the merge", async () => {
    await rate("milk", MILK, "down");

    const saved = await ratedWhileMerging(() => rate("2% milk", MILK, "up"));

    expect(statuses(saved.products)).toEqual([[MILK.upc, "approved"]]);
    expect(statuses(await productsOf("milk"))).toEqual([[MILK.upc, "approved"]]);
  });

  it("takes back the target's entry for a rating taken back while its item is merged", async () => {
    await rate("2% milk", MILK, "up");
    await rate("2% milk", OAT, "up");

    const saved = await ratedWhileMerging(() => rate("2% milk", MILK, null));

    expect(saved.itemKey).toBe("milk");
    expect(statuses(saved.products)).toEqual([[OAT.upc, "approved"]]);
    // 2% milk keeps its own, which count again if the merge is taken back.
    expect(statuses(await productsOf("2% milk"))).toHaveLength(2);
  });

  it("puts a tried mark that races its item's merge on the item it's merged into", async () => {
    await rate("2% milk", OAT, "up");

    await ratedWhileMerging(() => markTried(userId, "2% milk", MILK));

    expect(statuses(await productsOf("milk")).sort()).toEqual([
      [MILK.upc, "tried"],
      [OAT.upc, "approved"],
    ]);
    expect(statuses(await productsOf("2% milk"))).toEqual([[OAT.upc, "approved"]]);
  });

  it("refuses a rating that races a merge into an item with no setting at the limit, before writing anything", async () => {
    const now = new Date();
    await itemSettingsCollection().insertMany(
      Array.from({ length: USER_LIMITS.itemSettings.max }, (_, index) => ({
        userId,
        itemKey: index === 0 ? "2% milk" : `filler ${index}`,
        createdAt: now,
        updatedAt: now,
      })),
    );
    const log = { info: vi.fn(), warn: vi.fn() };

    const result = await ratedWhileMerging(() =>
      updateItemSetting(userId, { itemKey: "2% milk", productRating: { ...MILK, rating: "up" } }, log),
    );

    expect(result).toBe("limit-reached");
    expect(await itemSettingsCollection().findOne({ userId, itemKey: "milk" })).toBeNull();
    expect(await productsOf("2% milk")).toEqual([]);
    // Nothing saved, so nothing counted.
    expect(log.info).not.toHaveBeenCalled();
  });

  it("takes a merge back when the target's stored list isn't one", async () => {
    await rate("2% milk", MILK, "up");
    expect((await patch({ itemKey: "2% milk", mergeInto: "milk" })).statusCode).toBe(200);
    await itemSettingsCollection().updateOne(
      { userId, itemKey: "milk" },
      { $set: { products: { copiedFrom: "2% milk" } as unknown as StoredProductRating[] } },
    );

    expect((await patch({ itemKey: "2% milk", mergeInto: null })).statusCode).toBe(200);
    expect(await productsOf("milk")).toEqual([]);
  });

  it(`trims two full lists to ${ITEM_PRODUCT_RATINGS_MAX}, keeping every decision that fits`, async () => {
    await store("2% milk", [...entries(10, "approved"), ...entries(ITEM_PRODUCT_RATINGS_MAX - 10, "tried", 10)]);
    await store("milk", [...entries(5, "rejected", 100), ...entries(ITEM_PRODUCT_RATINGS_MAX - 5, "tried", 105)]);

    expect((await patch({ itemKey: "2% milk", mergeInto: "milk" })).statusCode).toBe(200);

    const products = await productsOf("milk");
    expect(products).toHaveLength(ITEM_PRODUCT_RATINGS_MAX);
    expect(products.filter((product) => product.status !== "tried")).toHaveLength(15);
    // The tried marks kept are the newest.
    const tried = products.filter((product) => product.status === "tried").map((product) => Number(product.upc));
    expect(Math.min(...tried)).toBe(105 + ITEM_PRODUCT_RATINGS_MAX - 5 - 15 + 1000);
  });
});

describe("text over its limit", () => {
  it("is saved as null through a rating, a tried mark and a merge, and the setting still reads", async () => {
    const long = { upc: "0001234567893", brand: "x".repeat(61), description: LONG_DESCRIPTION };
    expect(
      await updateItemSetting(userId, { itemKey: "milk", productRating: { ...long, rating: "up" } }),
    ).toMatchObject({ products: [{ upc: long.upc, brand: null, description: null }] });

    await markTried(userId, "eggs", { ...long, upc: "0001234567894" });
    await store("2% milk", [{ ...long, upc: "0001234567895", status: "approved", updatedAt: new Date() }]);
    expect((await patch({ itemKey: "2% milk", mergeInto: "bread" })).statusCode).toBe(200);

    const settings = await settingsByKey();
    expect(settings["milk"]?.products).toMatchObject([{ brand: null, description: null }]);
    expect(settings["eggs"]?.products).toMatchObject([{ brand: null, description: null }]);
    expect(settings["bread"]?.products).toMatchObject([{ brand: null, description: null }]);
  });

  it("is saved as null by the ledger too", async () => {
    await recordSignal(userId, {
      source: "cartRunSent",
      ref: "line-1",
      at: new Date(),
      occurrenceKey: "cart:line-1",
      rawText: "Milk",
      upc: MILK.upc,
      brand: "x".repeat(61),
      description: LONG_DESCRIPTION,
    });

    const response = await app.inject({ method: "GET", url: "/api/purchases", cookies });
    expect(response.json<ListPurchaseItemsResponse>().items).toMatchObject([
      { itemKey: "milk", products: [{ upc: MILK.upc, brand: null, description: null }] },
    ]);
  });

  it("leaves out a stored entry that fails the schema, and keeps the rest of the setting", async () => {
    await store(
      "milk",
      [
        { ...MILK, description: LONG_DESCRIPTION, status: "approved", updatedAt: new Date() },
        { ...OAT, status: "rejected", updatedAt: new Date() },
      ],
      { store: "Costco" },
    );
    await store("eggs", "broken" as unknown as StoredProductRating[]);

    const settings = await settingsByKey();
    expect(settings["milk"]).toMatchObject({ store: "Costco", products: [{ upc: OAT.upc, status: "rejected" }] });
    expect(settings["eggs"]?.products).toEqual([]);
  });
});

describe("ratingsFor", () => {
  it("gives each item's ratings, and none for an item without", async () => {
    await rate("milk", MILK, "up");

    const ratings = await ratingsFor(userId, ["milk", "eggs"]);

    expect(statuses(ratings.get("milk") ?? [])).toEqual([[MILK.upc, "approved"]]);
    expect(ratings.get("eggs")).toEqual([]);
  });
});

describe("rating logs", () => {
  it("count each rating by kind and where it was given, with no product or item", async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        lines.push(chunk.toString());
        callback();
      },
    });
    const logged = buildApp({ logger: { level: "trace", stream } });
    try {
      await logged.ready();
      const user = await createUserSession(logged);
      const send = (productRating: Record<string, unknown>) =>
        logged.inject({
          method: "PATCH",
          url: "/api/items",
          cookies: user.cookies,
          headers: originHeaders,
          payload: { itemKey: "chocolate milk", productRating },
        });

      expect((await send({ ...MILK, rating: "up" })).statusCode).toBe(200);
      expect((await send({ ...MILK, rating: "down", from: "cart" })).statusCode).toBe(200);
      expect((await send({ ...MILK, rating: null })).statusCode).toBe(200);
      // Nothing left to take back: nothing is saved, so nothing is counted.
      expect((await send({ ...MILK, rating: null })).statusCode).toBe(200);
      expect((await send({ ...MILK, rating: "sideways" })).statusCode).toBe(400);

      const rated = lines
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((line) => line["msg"] === "Product rated")
        .map(({ rating, from }) => ({ rating, from }));
      expect(rated).toEqual([
        { rating: "up", from: "purchaseHistory" },
        { rating: "down", from: "cart" },
        { rating: "cleared", from: "purchaseHistory" },
      ]);
      const output = lines.join("\n");
      for (const secret of [MILK.upc, MILK.brand, MILK.description, "chocolate milk", "sideways"]) {
        expect(output).not.toContain(secret);
      }
    } finally {
      await logged.close();
    }
  });
});
