import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { llmUsageCollection } from "../src/db/collections";
import { createMongoLlmMeter, nextMonthStart, utcMonth } from "../src/lib/adapters/llm/usage";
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

const DECEMBER = new Date("2026-12-31T23:59:00.000Z");
const JANUARY = new Date("2027-01-01T00:01:00.000Z");
const alice = new ObjectId();
const bob = new ObjectId();

async function rows() {
  const all = await llmUsageCollection()
    .find({}, { projection: { _id: 0, createdAt: 0, updatedAt: 0 } })
    .sort({ month: 1, userId: 1 })
    .toArray();
  return all.map((row) => ({ ...row, userId: row.userId?.toHexString() ?? null }));
}

describe("the model usage meter", () => {
  it("adds each call to the user's row and the app's, per UTC month, and stores nothing else", async () => {
    const meter = createMongoLlmMeter();
    await meter.record(alice, "ideas", { inputTokens: 3000, outputTokens: 2000, costMicros: 26_000 }, DECEMBER);
    await meter.record(alice, "cuisine", { inputTokens: 500, outputTokens: 50, costMicros: 75 }, DECEMBER);
    await meter.record(bob, "ideas", { inputTokens: 0, outputTokens: 0, costMicros: 0 }, DECEMBER);
    await meter.record(alice, "ideas", { inputTokens: 10, outputTokens: 10, costMicros: 120 }, JANUARY);

    expect(await rows()).toEqual([
      {
        month: "2026-12",
        userId: null,
        calls: { ideas: 2, cuisine: 1 },
        inputTokens: 3500,
        outputTokens: 2050,
        costMicros: 26_075,
      },
      {
        month: "2026-12",
        userId: alice.toHexString(),
        calls: { ideas: 1, cuisine: 1 },
        inputTokens: 3500,
        outputTokens: 2050,
        costMicros: 26_075,
      },
      {
        month: "2026-12",
        userId: bob.toHexString(),
        calls: { ideas: 1 },
        inputTokens: 0,
        outputTokens: 0,
        costMicros: 0,
      },
      { month: "2027-01", userId: null, calls: { ideas: 1 }, inputTokens: 10, outputTokens: 10, costMicros: 120 },
      {
        month: "2027-01",
        userId: alice.toHexString(),
        calls: { ideas: 1 },
        inputTokens: 10,
        outputTokens: 10,
        costMicros: 120,
      },
    ]);
    const stored = await llmUsageCollection().findOne({ month: "2026-12", userId: alice });
    expect(Object.keys(stored!).sort()).toEqual(
      ["_id", "calls", "costMicros", "createdAt", "inputTokens", "month", "outputTokens", "updatedAt", "userId"].sort(),
    );
    expect(stored!.createdAt).toEqual(DECEMBER);
  });

  it("reads what a month has spent, the user's and the app's", async () => {
    const meter = createMongoLlmMeter();
    expect(await meter.spent(alice, "2026-12")).toEqual({ user: 0, total: 0 });
    await meter.record(alice, "ideas", { inputTokens: 1, outputTokens: 1, costMicros: 700 }, DECEMBER);
    await meter.record(bob, "ideas", { inputTokens: 1, outputTokens: 1, costMicros: 300 }, DECEMBER);
    expect(await meter.spent(alice, "2026-12")).toEqual({ user: 700, total: 1000 });
    expect(await meter.spent(bob, "2026-12")).toEqual({ user: 300, total: 1000 });
    expect(await meter.spent(alice, "2027-01")).toEqual({ user: 0, total: 0 });
  });

  it("counts every call when many land at once", async () => {
    const meter = createMongoLlmMeter();
    await Promise.all(
      Array.from({ length: 20 }, () =>
        meter.record(alice, "cuisine", { inputTokens: 1, outputTokens: 1, costMicros: 5 }, DECEMBER),
      ),
    );
    expect(await meter.spent(alice, "2026-12")).toEqual({ user: 100, total: 100 });
  });

  it("names the UTC month and the day it turns", () => {
    expect(utcMonth(DECEMBER)).toBe("2026-12");
    expect(nextMonthStart(DECEMBER)).toBe("2027-01-01");
    expect(nextMonthStart(new Date("2027-01-31T12:00:00.000Z"))).toBe("2027-02-01");
  });
});
