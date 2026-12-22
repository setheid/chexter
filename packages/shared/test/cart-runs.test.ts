import { describe, expect, expectTypeOf, it } from "vitest";

import {
  buildCartRunRequestSchema,
  CART_FAILURES,
  CART_PACKAGE_COUNT_MAX,
  CART_REASON_LABELS,
  CART_REVIEW_REASONS,
  CART_RUN_LINES_MAX,
  CART_SKIP_REASONS,
  CART_UNAVAILABLE_REASONS,
  CART_UNKNOWN_LABEL,
  cartLabel,
  cartLineSchema,
  cartNeedSchema,
  cartRunSchema,
  searchCartLineRequestSchema,
  sendCartRunRequestSchema,
  updateCartLineRequestSchema,
  type CartLine,
} from "../src/cart-runs";
import type { Need } from "../src/package-math";
import type { z } from "zod";

const requestId = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

function line(overrides: Partial<CartLine> = {}): CartLine {
  return {
    id: "line-1",
    todoId: "507f1f77bcf86cd799439011",
    title: "Milk",
    itemKey: "milk",
    need: { family: "volume", amount: 128, unit: "gal", quantity: 1 },
    needText: "1 gal",
    status: "matched",
    reviewReason: null,
    reviewed: false,
    skipReason: null,
    pick: "approved",
    chosenBy: "default",
    selectedUpc: "0001111111111",
    offer: null,
    rate: null,
    packageCount: 1,
    countSetByUser: false,
    surplusNote: null,
    searchTerm: null,
    candidates: [],
    selected: null,
    sendResult: null,
    rejectCode: null,
    taskActive: true,
    ...overrides,
  };
}

describe("cart run requests", () => {
  it("builds for a day, with other stores optional, and nothing else", () => {
    expect(buildCartRunRequestSchema.safeParse({ weekOf: "2026-12-14" }).success).toBe(true);
    expect(buildCartRunRequestSchema.safeParse({ weekOf: "2026-12-14", includeOtherStores: true }).success).toBe(true);
    expect(buildCartRunRequestSchema.safeParse({ weekOf: "next week" }).success).toBe(false);
    expect(buildCartRunRequestSchema.safeParse({ weekOf: "2026-12-14", lines: [] }).success).toBe(false);
  });

  it("takes each line action alone", () => {
    const actions = [
      { choose: { upc: "0001111111111" } },
      { keepUsual: true },
      { skip: "haveIt" },
      { skip: "noReason" },
      { unskip: true },
      { buyElsewhere: { store: "Costco" } },
      { packageCount: 1 },
      { packageCount: CART_PACKAGE_COUNT_MAX },
      { confirm: true },
      { rate: { upc: "4011", rating: "up" } },
      { rate: { upc: "0001111111111", rating: "down" } },
    ];
    for (const action of actions) {
      expect(updateCartLineRequestSchema.safeParse(action).success, JSON.stringify(action)).toBe(true);
    }
  });

  it("refuses two actions at once, unknown fields, and values out of bounds", () => {
    const refused = [
      {},
      { keepUsual: true, confirm: true },
      { skip: "elsewhere" },
      { keepUsual: false },
      { packageCount: 0 },
      { packageCount: CART_PACKAGE_COUNT_MAX + 1 },
      { packageCount: 1.5 },
      { choose: { upc: "not-a-upc" } },
      { choose: { upc: "123456789012345" } },
      { choose: { upc: "0001111111111", extra: 1 } },
      { rate: { upc: "4011", rating: "meh" } },
      { rate: { upc: "4011", rating: null } },
    ];
    for (const action of refused) {
      expect(updateCartLineRequestSchema.safeParse(action).success, JSON.stringify(action)).toBe(false);
    }
  });

  it("refuses Kroger, under any of its names, as somewhere else to buy", () => {
    for (const store of ["Kroger", "kroger", "King Soopers", "", null]) {
      expect(updateCartLineRequestSchema.safeParse({ buyElsewhere: { store } }).success, String(store)).toBe(false);
    }
    expect(updateCartLineRequestSchema.parse({ buyElsewhere: { store: "  Costco " } })).toEqual({
      buyElsewhere: { store: "Costco" },
    });
  });

  it("takes a search term of 3–127 characters after trimming", () => {
    expect(searchCartLineRequestSchema.parse({ term: "  oat milk  " })).toEqual({ term: "oat milk" });
    expect(searchCartLineRequestSchema.safeParse({ term: " ab " }).success).toBe(false);
    expect(searchCartLineRequestSchema.safeParse({ term: "a".repeat(127) }).success).toBe(true);
    expect(searchCartLineRequestSchema.safeParse({ term: "a".repeat(128) }).success).toBe(false);
  });

  it("sends with a request id, and optional line ids and again", () => {
    expect(sendCartRunRequestSchema.safeParse({ requestId }).success).toBe(true);
    expect(sendCartRunRequestSchema.safeParse({ requestId, lineIds: ["a"], again: true }).success).toBe(true);
    expect(sendCartRunRequestSchema.safeParse({ requestId: "1" }).success).toBe(false);
    expect(sendCartRunRequestSchema.safeParse({ requestId, lineIds: [] }).success).toBe(false);
    const tooMany = Array.from({ length: CART_RUN_LINES_MAX + 1 }, (_, index) => `line-${index}`);
    expect(sendCartRunRequestSchema.safeParse({ requestId, lineIds: tooMany }).success).toBe(false);
  });
});

describe("cart run responses", () => {
  it("parse a code a newer server writes", () => {
    const newer = line({ status: "someNewStatus", reviewReason: "someNewReason", sendResult: "someNewResult" });
    expect(cartLineSchema.safeParse(newer).success).toBe(true);
    const run = {
      id: "run-1",
      status: "someNewStatus",
      weekIso: "2026-12-14",
      store: null,
      includeOtherStores: false,
      leftOut: 0,
      builtAt: "2026-12-16T12:00:00.000Z",
      pricesAsOf: "2026-12-16T12:00:00.000Z",
      pricesStale: false,
      stale: false,
      lines: [newer],
      estimatedTotal: 0,
      sentAt: null,
      sendSummary: null,
      sentBefore: null,
      failure: "someNewFailure",
    };
    expect(cartRunSchema.safeParse(run).success).toBe(true);
  });

  it("read a need as package-math writes one", () => {
    expectTypeOf<Need>().toExtend<z.infer<typeof cartNeedSchema>>();
    expect(cartNeedSchema.safeParse({ family: "package", amount: 2, unit: "bag", quantity: 2 }).success).toBe(true);
  });
});

describe("cart labels", () => {
  it("has words for every code", () => {
    for (const code of CART_REVIEW_REASONS) expect(cartLabel("review", code)).not.toBe(CART_UNKNOWN_LABEL);
    for (const code of CART_UNAVAILABLE_REASONS) expect(cartLabel("unavailable", code)).not.toBe(CART_UNKNOWN_LABEL);
    for (const code of CART_SKIP_REASONS) expect(cartLabel("skip", code)).not.toBe(CART_UNKNOWN_LABEL);
    for (const code of CART_FAILURES) expect(cartLabel("failure", code)).not.toBe(CART_UNKNOWN_LABEL);
  });

  it("says nothing for a plain skip, and why for the others", () => {
    expect(cartLabel("skip", "noReason")).toBe("");
    expect(cartLabel("skip", "haveIt")).toBe("You have it");
  });

  it("falls back for a code this build doesn't know, and never reads the object's own keys", () => {
    expect(cartLabel("review", "someNewReason")).toBe(CART_UNKNOWN_LABEL);
    expect(cartLabel("failure", "constructor")).toBe(CART_UNKNOWN_LABEL);
    expect(cartLabel("review", "noMatch")).toBe(CART_REASON_LABELS.review.noMatch);
  });
});
