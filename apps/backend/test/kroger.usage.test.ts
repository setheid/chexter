import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { krogerUsageCollection } from "../src/db/collections";
import { createMongoKrogerUsage, utcDay } from "../src/lib/adapters/kroger/usage";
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

const DAY_ONE = new Date("2026-12-02T23:59:00.000Z");
const DAY_TWO = new Date("2026-12-03T00:01:00.000Z");

async function rows() {
  const all = await krogerUsageCollection()
    .find({}, { projection: { _id: 0 } })
    .sort({ day: 1, endpoint: 1 })
    .toArray();
  return all.map(({ day, endpoint, count }) => ({ day, endpoint, count }));
}

describe("Kroger usage counter", () => {
  it("counts per UTC day and endpoint, and stores nothing else", async () => {
    let now = DAY_ONE;
    const usage = createMongoKrogerUsage({ products: 10, locations: 10, cart: 1 }, () => now);
    await usage.take("products");
    await usage.take("products");
    await usage.take("token");
    await usage.take("locations");
    now = DAY_TWO;
    await usage.take("products");
    expect(await rows()).toEqual([
      { day: "2026-12-02", endpoint: "locations", count: 1 },
      { day: "2026-12-02", endpoint: "products", count: 2 },
      { day: "2026-12-02", endpoint: "token", count: 1 },
      { day: "2026-12-03", endpoint: "products", count: 1 },
    ]);
    const stored = await krogerUsageCollection().findOne({ day: "2026-12-02", endpoint: "products" });
    expect(Object.keys(stored!).sort()).toEqual(["_id", "count", "createdAt", "day", "endpoint"]);
    expect(stored!.createdAt).toEqual(DAY_ONE);
  });

  it("refuses Products and Locations calls past their budgets, without counting them", async () => {
    const usage = createMongoKrogerUsage({ products: 2, locations: 1, cart: 1 }, () => DAY_ONE);
    await usage.take("products");
    await usage.take("products");
    await expect(usage.take("products")).rejects.toMatchObject({ kind: "budget" });
    await usage.take("locations");
    await expect(usage.take("locations")).rejects.toMatchObject({ kind: "budget" });
    expect(await rows()).toEqual([
      { day: "2026-12-02", endpoint: "locations", count: 1 },
      { day: "2026-12-02", endpoint: "products", count: 2 },
    ]);
  });

  it("refuses cart calls past their budget, and counts them on their own row (Phase 7 T2)", async () => {
    const usage = createMongoKrogerUsage({ products: 1, locations: 1, cart: 2 }, () => DAY_ONE);
    await usage.take("cart");
    await usage.take("cart");
    await expect(usage.take("cart")).rejects.toMatchObject({ kind: "budget" });
    await usage.take("products");
    expect(await rows()).toEqual([
      { day: "2026-12-02", endpoint: "cart", count: 2 },
      { day: "2026-12-02", endpoint: "products", count: 1 },
    ]);
  });

  it("never refuses the token", async () => {
    const usage = createMongoKrogerUsage({ products: 1, locations: 1, cart: 1 }, () => DAY_ONE);
    for (let i = 0; i < 3; i++) await usage.take("token");
    expect(await rows()).toEqual([{ day: "2026-12-02", endpoint: "token", count: 3 }]);
  });

  it("counts exactly up to the budget under concurrent calls on a new day", async () => {
    const usage = createMongoKrogerUsage({ products: 5, locations: 1, cart: 1 }, () => DAY_ONE);
    const results = await Promise.allSettled(Array.from({ length: 12 }, () => usage.take("products")));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(5);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(7);
    expect(await rows()).toEqual([{ day: "2026-12-02", endpoint: "products", count: 5 }]);
  });

  it("counts every concurrent token request on a new day", async () => {
    const usage = createMongoKrogerUsage({ products: 1, locations: 1, cart: 1 }, () => DAY_ONE);
    await Promise.all(Array.from({ length: 12 }, () => usage.take("token")));
    expect(await rows()).toEqual([{ day: "2026-12-02", endpoint: "token", count: 12 }]);
  });

  it("names the day in UTC", () => {
    expect(utcDay(new Date("2026-12-02T23:59:59.999-05:00"))).toBe("2026-12-03");
  });
});
