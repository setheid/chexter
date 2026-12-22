import { describe, expect, it } from "vitest";

import { lineFromPick, pickLine, repickLine, type LineBasis, type PickContext } from "@todo-app/shared/cart-picking";
import type { CartLine } from "@todo-app/shared/cart-runs";
import { toDealProduct } from "@todo-app/shared/deals";
import type { KrogerProduct } from "@todo-app/shared/kroger";
import { needAmount, type Need } from "@todo-app/shared/package-math";
import { effectiveRule, emptyProfile } from "@todo-app/shared/profile";

import { carryOver, sameLineItem } from "../src/modules/cart-runs/builder";

/**
 * Carrying the user's choices over to a rebuilt line (Phase 7 T4), on hand-made
 * products: what the route tests can't set up through a task alone.
 */

const NOW = new Date("2026-12-16T15:00:00.000Z");
const GALLON_UPC = "0000000000101";

const GALLON: KrogerProduct = {
  productId: GALLON_UPC,
  upc: GALLON_UPC,
  brand: "Kroger",
  description: "Kroger® 2% Reduced Fat Milk",
  categories: [],
  size: "1 gal",
  soldBy: "UNIT",
  price: { regular: 3.99, promo: null, effectiveAt: null, expiresAt: null },
  stockLevel: null,
  fulfillment: { curbside: true, delivery: true, inStore: true, shipToHome: false },
  labels: { organicClaim: null, nonGmoClaim: null, declarations: [], allergens: [] },
};

const gallons = (numeric: number) => needAmount({ numeric, unit: "gal" });

/** The milk item, approved in gallons, as one type or another: milk is perishable, rice isn't. */
function context(itemTypeKey: "milk" | "rice", need: Need | null): PickContext {
  return {
    itemKey: "milk",
    itemTypeKey,
    need,
    ratings: [
      {
        upc: GALLON_UPC,
        brand: GALLON.brand,
        description: GALLON.description,
        status: "approved",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ],
    history: [],
    rule: effectiveRule(emptyProfile(), itemTypeKey),
  };
}

/** A line built from the gallon (or the products given), as a build picks it. */
function built(pickContext: PickContext, products: readonly KrogerProduct[] = [GALLON]): CartLine {
  const basis: LineBasis = {
    id: "line",
    todoId: "line",
    title: "Milk",
    itemKey: "milk",
    need: pickContext.need,
    needText: null,
    taskActive: true,
    searchTerm: null,
  };
  return lineFromPick(
    basis,
    pickLine({
      ...pickContext,
      now: NOW,
      products: products.map(toDealProduct),
      sameItem: () => false,
      timezone: null,
    }),
  );
}

describe("carrying a count over", () => {
  it("keeps the review when the count's reason is the same", () => {
    const milk = context("milk", gallons(1));
    const previous = repickLine(built(milk), { kind: "count", packageCount: 3 }, milk);
    expect(previous).toMatchObject({ reviewReason: "largeSurplus", reviewed: true, countSetByUser: true });

    expect(carryOver(built(milk), previous, milk, true)).toMatchObject({
      packageCount: 3,
      countSetByUser: true,
      reviewReason: "largeSurplus",
      reviewed: true,
    });
  });

  it("doesn't count it as reviewed when the count now has another reason", () => {
    // Three gallons for one is no surplus to ask about for rice, but is for milk, which goes off.
    const rice = context("rice", gallons(1));
    const previous = repickLine(built(rice), { kind: "count", packageCount: 3 }, rice);
    expect(previous).toMatchObject({ reviewReason: null, reviewed: true });

    const milk = context("milk", gallons(1));
    expect(carryOver(built(milk), previous, milk, true)).toMatchObject({
      packageCount: 3,
      countSetByUser: true,
      status: "needsReview",
      reviewReason: "largeSurplus",
      reviewed: false,
    });
  });

  it("leaves a count behind once the need has changed", () => {
    const before = context("milk", null);
    const previous = repickLine(built(before), { kind: "count", packageCount: 2 }, before);
    expect(previous).toMatchObject({ reviewReason: "noAmount", reviewed: true, packageCount: 2 });

    // The task now says 5 gallons: two would be short, with no reason to ask.
    const after = context("rice", gallons(5));
    expect(carryOver(built(after), previous, after, true)).toMatchObject({
      packageCount: 5,
      countSetByUser: false,
      reviewed: false,
    });
  });
});

describe("carrying choices to another purchase", () => {
  it("carries a count, but not a skip or a review, to a new week's purchase on the same task", () => {
    const milk = context("milk", gallons(1));
    const counted = repickLine(built(milk), { kind: "count", packageCount: 3 }, milk);
    const skipped = repickLine(counted, { kind: "skip", reason: "haveIt" }, milk);
    expect(skipped).toMatchObject({ skipReason: "haveIt", reviewed: true });

    const next = carryOver(built(milk), skipped, milk, false);
    expect(next).toMatchObject({ packageCount: 3, countSetByUser: true, skipReason: null, reviewed: false });
    expect(next.status).not.toBe("skipped");
    expect(carryOver(built(milk), skipped, milk, true)).toMatchObject({ skipReason: "haveIt", status: "skipped" });
  });
});

describe("carrying a product the user chose", () => {
  const OTHER_UPC = "0000000000202";
  const OTHER: KrogerProduct = {
    ...GALLON,
    productId: OTHER_UPC,
    upc: OTHER_UPC,
    brand: "Example Farms",
    description: "Example Farms 2% Reduced Fat Milk",
  };
  const milk = context("milk", gallons(1));
  const turnedDown: PickContext = {
    ...milk,
    ratings: [
      ...milk.ratings,
      {
        upc: OTHER_UPC,
        brand: OTHER.brand,
        description: OTHER.description,
        status: "rejected",
        updatedAt: "2026-12-15T00:00:00.000Z",
      },
    ],
  };

  it("drops a swap turned down since, back to the default", () => {
    const swapped = repickLine(built(milk, [GALLON, OTHER]), { kind: "choose", upc: OTHER_UPC }, milk);
    expect(swapped).toMatchObject({ selectedUpc: OTHER_UPC, chosenBy: "swap" });
    expect(carryOver(built(milk, [GALLON, OTHER]), swapped, milk, true)).toMatchObject({
      selectedUpc: OTHER_UPC,
      chosenBy: "swap",
    });
    expect(carryOver(built(turnedDown, [GALLON, OTHER]), swapped, turnedDown, true)).toMatchObject({
      selectedUpc: GALLON_UPC,
      chosenBy: "default",
    });
  });

  it("keeps one already turned down when it was picked this time", () => {
    const picked = repickLine(built(turnedDown, [GALLON, OTHER]), { kind: "choose", upc: OTHER_UPC }, turnedDown);
    expect(carryOver(built(turnedDown, [GALLON, OTHER]), picked, turnedDown, true)).toMatchObject({
      selectedUpc: OTHER_UPC,
      chosenBy: "swap",
    });
  });
});

describe("sameLineItem", () => {
  it("is the same item before merges, or after them", () => {
    expect(sameLineItem({ baseItemKey: "tp", itemKey: "tp" }, { baseItemKey: "tp", itemKey: "toilet paper" })).toBe(
      true,
    );
    expect(
      sameLineItem(
        { baseItemKey: "tp", itemKey: "toilet paper" },
        { baseItemKey: "toilet paper", itemKey: "toilet paper" },
      ),
    ).toBe(true);
    expect(
      sameLineItem({ baseItemKey: "tp", itemKey: "tp" }, { baseItemKey: "paper towel", itemKey: "paper towel" }),
    ).toBe(false);
  });
});
