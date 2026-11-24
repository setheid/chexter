import { describe, expect, it } from "vitest";

import type { MonthlyCount } from "@todo-app/shared/purchases";

import {
  applySignal,
  deriveValues,
  isLapsed,
  last30Count,
  projectItem,
  removeSignal,
  stapleScore,
  topStaples,
  usualBrand,
  type EventState,
  type SignalInput,
} from "../src/modules/purchases/ledger";

const WEEK_KEY = "week:2026-11-23:milk";

function signal(fields: Partial<SignalInput> & Pick<SignalInput, "source" | "ref">): SignalInput {
  return {
    at: new Date("2026-11-24T12:00:00.000Z"),
    occurrenceKey: WEEK_KEY,
    itemKey: "milk",
    baseItemKey: "milk",
    rawText: "Milk",
    upc: null,
    brand: null,
    description: null,
    quantity: null,
    ...fields,
  };
}

const cart = signal({
  source: "cartRunSent",
  ref: "line-1",
  at: new Date("2026-11-23T09:00:00.000Z"),
  rawText: "Kroger® 2% Reduced Fat Milk Gallon",
  upc: "0001111041700",
  brand: "Kroger",
  description: "Kroger 2% Reduced Fat Milk",
  quantity: { numeric: 1, unit: "gallon" },
});
const task = signal({ source: "taskCompleted", ref: "task-1", quantity: { numeric: 2, unit: "gallons" } });

function apply(...signals: SignalInput[]): EventState {
  let event: EventState | null = null;
  for (const next of signals) {
    event = applySignal(event, next) ?? event;
  }
  return event!;
}

describe("applySignal", () => {
  it("makes an event from a first signal", () => {
    expect(apply(task)).toEqual({
      occurrenceKey: WEEK_KEY,
      itemKey: "milk",
      baseItemKey: "milk",
      rawText: "Milk",
      upc: null,
      brand: null,
      description: null,
      quantity: { numeric: 2, unit: "gallons" },
      signals: [{ source: "taskCompleted", ref: "task-1", at: task.at }],
      strongestSource: "taskCompleted",
      at: task.at,
    });
  });

  it("changes nothing for a signal already on the event", () => {
    expect(applySignal(apply(task), { ...task, at: new Date() })).toBeNull();
  });

  it("credits the cart's product whichever signal comes first", () => {
    const cartFirst = apply(cart, task);
    const taskFirst = apply(task, cart);

    for (const event of [cartFirst, taskFirst]) {
      expect(event).toMatchObject({
        upc: cart.upc,
        brand: "Kroger",
        description: cart.description,
        quantity: cart.quantity,
        strongestSource: "cartRunSent",
        at: cart.at,
      });
      expect(event.signals).toHaveLength(2);
    }
  });

  it("fills a field the stronger source left empty from a weaker one", () => {
    const quiet = { ...cart, quantity: null };
    expect(apply(quiet, task).quantity).toEqual(task.quantity);
    expect(apply(task, quiet).quantity).toEqual(task.quantity);
  });

  it("keeps the first of two equal sources' fields, and the earliest time", () => {
    const second = signal({ source: "taskCompleted", ref: "task-2", at: new Date("2026-11-20T00:00:00.000Z") });
    const event = apply(task, { ...second, quantity: { numeric: 5, unit: "gallons" } });

    expect(event.quantity).toEqual(task.quantity);
    expect(event.at).toEqual(second.at);
  });

  it("brings back a tombstone as a new event", () => {
    const tombstone = removeSignal(apply(cart), "cartRunSent", "line-1")!;

    expect(applySignal(tombstone, task)).toEqual(apply(task));
  });
});

describe("removeSignal", () => {
  it("takes one signal away and works out the rest again", () => {
    const event = removeSignal(apply(cart, task), "cartRunSent", "line-1")!;

    expect(event.signals.map((entry) => entry.ref)).toEqual(["task-1"]);
    expect(event.strongestSource).toBe("taskCompleted");
    expect(event.at).toEqual(task.at);
    // What the cart said about the product stays.
    expect(event.upc).toBe(cart.upc);
  });

  it("leaves a tombstone when the last signal goes, and nothing to do when it isn't there", () => {
    const event = apply(task);

    expect(removeSignal(event, "taskCompleted", "task-1")?.signals).toEqual([]);
    expect(removeSignal(event, "taskCompleted", "task-2")).toBeNull();
    expect(removeSignal(event, "manualAdd", "task-1")).toBeNull();
  });
});

const NOW = new Date("2026-11-24T12:00:00.000Z");

/** An event of `itemKey` at `iso`, as the store holds it. */
function event(iso: string, fields: Partial<EventState> = {}): EventState {
  return {
    ...apply(signal({ source: "manualAdd", ref: iso, at: new Date(iso), occurrenceKey: `manual:${iso}` })),
    ...fields,
  };
}

describe("projectItem", () => {
  it("works out the history, whatever order the events come in", () => {
    const events = [
      event("2026-09-02T00:00:00.000Z", { brand: "Kroger", upc: "1" }),
      event("2026-11-03T00:00:00.000Z", { brand: "Simple Truth", upc: "2" }),
      event("2026-11-10T00:00:00.000Z", { brand: "Kroger", upc: "1", rawText: "Whole milk" }),
      event("2026-10-01T00:00:00.000Z"),
    ];

    const item = projectItem("milk", events, null, NOW);

    expect(item).toEqual({
      itemKey: "milk",
      displayName: "Whole milk",
      productTypeKey: "milk",
      totalPurchases: 4,
      monthly: [
        { month: "2026-09", count: 1 },
        { month: "2026-10", count: 1 },
        { month: "2026-11", count: 2 },
      ],
      firstPurchasedAt: new Date("2026-09-02T00:00:00.000Z"),
      lastPurchasedAt: new Date("2026-11-10T00:00:00.000Z"),
      products: [
        { upc: "1", brand: "Kroger", description: null, count: 2, lastAt: new Date("2026-11-10T00:00:00.000Z") },
        { upc: "2", brand: "Simple Truth", description: null, count: 1, lastAt: new Date("2026-11-03T00:00:00.000Z") },
      ],
    });
    expect(projectItem("milk", [...events].reverse(), null, NOW)).toEqual(item);
  });

  it("is null with no live events", () => {
    expect(projectItem("milk", [], null, NOW)).toBeNull();
    expect(projectItem("milk", [{ ...event("2026-11-03T00:00:00.000Z"), signals: [] }], null, NOW)).toBeNull();
  });

  it("leaves tombstones out of the count", () => {
    const item = projectItem(
      "milk",
      [event("2026-11-03T00:00:00.000Z"), { ...event("2026-11-04T00:00:00.000Z"), signals: [] }],
      null,
      NOW,
    );

    expect(item?.totalPurchases).toBe(1);
  });

  it("keeps 24 months of monthly counts and every purchase in the total", () => {
    const item = projectItem(
      "milk",
      [event("2024-11-30T00:00:00.000Z"), event("2024-12-01T00:00:00.000Z"), event("2026-11-01T00:00:00.000Z")],
      null,
      NOW,
    )!;

    expect(item.monthly.map((entry) => entry.month)).toEqual(["2024-12", "2026-11"]);
    expect(item.totalPurchases).toBe(3);
  });

  it("takes the user's name and product type over the worked-out ones", () => {
    const events = [event("2026-11-03T00:00:00.000Z", { rawText: "scallions" })];

    expect(projectItem("green onion", events, null, NOW)).toMatchObject({
      displayName: "scallions",
      productTypeKey: "produce",
    });
    expect(
      projectItem("green onion", events, { displayName: "Green onions", productTypeKey: "garnish" }, NOW),
    ).toMatchObject({ displayName: "Green onions", productTypeKey: "garnish" });
  });

  it("groups products without a UPC by brand and description, case aside", () => {
    const item = projectItem(
      "milk",
      [
        event("2026-11-01T00:00:00.000Z", { brand: "kroger", description: "2% milk" }),
        event("2026-11-02T00:00:00.000Z", { brand: "Kroger", description: "2% Milk" }),
      ],
      null,
      NOW,
    )!;

    expect(item.products).toEqual([
      { upc: null, brand: "Kroger", description: "2% Milk", count: 2, lastAt: new Date("2026-11-02T00:00:00.000Z") },
    ]);
  });
});

/** `perMonth` purchases in each of the `months` months up to November 2026. */
function steady(perMonth: number, months: number): MonthlyCount[] {
  return Array.from({ length: months }, (_, index) => {
    const month = 11 - (months - 1 - index);
    const date = new Date(Date.UTC(2026, month - 1, 1));
    return { month: date.toISOString().slice(0, 7), count: perMonth };
  });
}

describe("derived values", () => {
  it("ranks a weekly buyer above a monthly one", () => {
    const weekly = stapleScore(steady(4, 6), NOW);
    const monthly = stapleScore(steady(1, 6), NOW);

    expect(weekly).toBeGreaterThan(monthly);
    expect(weekly).toBeCloseTo(monthly * 4, 2);
  });

  it("halves a month's weight every three months", () => {
    expect(stapleScore([{ month: "2026-11", count: 2 }], NOW)).toBe(2);
    expect(stapleScore([{ month: "2026-08", count: 2 }], NOW)).toBe(1);
    expect(stapleScore([{ month: "2026-05", count: 2 }], NOW)).toBe(0.5);
  });

  it("counts this month and last month's share of the 30 days", () => {
    const monthly = [
      { month: "2026-10", count: 31 },
      { month: "2026-11", count: 4 },
    ];

    // November 24th: the 30 days reach 6 days into October's 31.
    expect(last30Count(monthly, NOW)).toBe(10);
    // On the 30th they don't reach into October at all.
    expect(last30Count(monthly, new Date("2026-11-30T00:00:00.000Z"))).toBe(4);
    // On the 1st, most of last month counts.
    expect(last30Count(monthly, new Date("2026-11-01T00:00:00.000Z"))).toBe(4 + 29);
    // January reaches back into December of the year before.
    expect(last30Count([{ month: "2026-12", count: 31 }], new Date("2027-01-10T00:00:00.000Z"))).toBe(20);
  });

  it("calls an item lapsed once it was bought 4 times and not for 182 days", () => {
    const lastPurchasedAt = new Date(NOW.getTime() - 182 * 24 * 60 * 60 * 1000);

    expect(isLapsed({ totalPurchases: 4, lastPurchasedAt }, NOW)).toBe(true);
    expect(isLapsed({ totalPurchases: 3, lastPurchasedAt }, NOW)).toBe(false);
    expect(isLapsed({ totalPurchases: 4, lastPurchasedAt: new Date(lastPurchasedAt.getTime() + 1) }, NOW)).toBe(false);
  });

  it("takes the brand bought most as usual, and the latest on a tie", () => {
    const at = (day: number) => new Date(Date.UTC(2026, 10, day));
    const product = (brand: string | null, count: number, day: number) => ({
      upc: null,
      brand,
      description: null,
      count,
      lastAt: at(day),
    });

    expect(usualBrand([product("Kroger", 1, 1), product("kroger", 2, 3), product("Simple Truth", 2, 9)])).toBe(
      "kroger",
    );
    expect(usualBrand([product("Kroger", 2, 1), product("Simple Truth", 2, 9)])).toBe("Simple Truth");
    expect(usualBrand([product(null, 5, 1)])).toBeNull();
  });

  it("works every value out from an item's history", () => {
    const item = projectItem(
      "milk",
      [event("2026-11-03T00:00:00.000Z", { brand: "Kroger" }), event("2026-11-10T00:00:00.000Z")],
      null,
      NOW,
    )!;

    expect(deriveValues(item, NOW)).toEqual({ last30Count: 2, stapleScore: 2, lapsed: false, usualBrand: "Kroger" });
  });

  it("picks the top staples by score, then by the latest purchase", () => {
    const items = [
      { key: "a", stapleScore: 1, lastPurchasedAt: "2026-11-01T00:00:00.000Z" },
      { key: "b", stapleScore: 3, lastPurchasedAt: "2026-10-01T00:00:00.000Z" },
      { key: "c", stapleScore: 1, lastPurchasedAt: "2026-11-05T00:00:00.000Z" },
    ];

    expect(topStaples(items, 2).map((item) => item.key)).toEqual(["b", "c"]);
  });
});
