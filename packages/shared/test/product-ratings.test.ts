import { describe, expect, it } from "vitest";

import type { RatingLike } from "../src/cart-picking";
import {
  itemSettingSchema,
  productRatingSchema,
  updateItemSettingRequestSchema,
  type ProductRating,
} from "../src/item-settings";
import { PURCHASE_BRAND_MAX_LENGTH, PURCHASE_DESCRIPTION_MAX_LENGTH, savedProductWords } from "../src/purchases";

// Invented codes and words.
const RATING: ProductRating = {
  upc: "0001234567890",
  brand: "Example",
  description: "Example 2% Reduced Fat Milk",
  status: "approved",
  updatedAt: "2026-12-17T12:00:00.000Z",
};

describe("product ratings on an item's setting (Phase 7 T3)", () => {
  it("reads a setting saved before ratings, as a cached one is, with none", () => {
    const setting = itemSettingSchema.parse({
      itemKey: "milk",
      store: null,
      mergeInto: null,
      displayName: null,
      productTypeKey: null,
      distinctFrom: [],
      updatedAt: null,
    });
    expect(setting.products).toEqual([]);
  });

  it("takes a rating with no brand or description, and refuses one over the ledger's limits", () => {
    expect(productRatingSchema.safeParse({ ...RATING, brand: null, description: null }).success).toBe(true);
    expect(productRatingSchema.safeParse({ ...RATING, upc: "4011" }).success).toBe(true);
    expect(productRatingSchema.safeParse({ ...RATING, brand: "x".repeat(PURCHASE_BRAND_MAX_LENGTH + 1) }).success).toBe(
      false,
    );
    expect(
      productRatingSchema.safeParse({ ...RATING, description: "x".repeat(PURCHASE_DESCRIPTION_MAX_LENGTH + 1) })
        .success,
    ).toBe(false);
    for (const upc of ["", "12-34", "123456789012345"]) {
      expect(productRatingSchema.safeParse({ ...RATING, upc }).success, upc).toBe(false);
    }
    expect(productRatingSchema.safeParse({ ...RATING, status: "liked" }).success).toBe(false);
  });

  it("is the rating picking reads", () => {
    const rating: RatingLike = RATING;
    expect(rating.status).toBe("approved");
  });
});

describe("a rating request", () => {
  const change = { upc: " 0001234567890 ", brand: "Example", description: "Example Milk", rating: "up" } as const;

  it("rates one product, trimmed, with no other change", () => {
    expect(updateItemSettingRequestSchema.parse({ itemKey: "milk", productRating: change })).toEqual({
      itemKey: "milk",
      productRating: { ...change, upc: "0001234567890" },
    });
    expect(
      updateItemSettingRequestSchema.safeParse({ itemKey: "milk", productRating: { ...change, rating: null } }).success,
    ).toBe(true);
    expect(
      updateItemSettingRequestSchema.safeParse({ itemKey: "milk", productRating: { ...change, from: "cart" } }).success,
    ).toBe(true);
  });

  it("refuses a rating with another change, unknown fields, or a missing brand or description", () => {
    expect(
      updateItemSettingRequestSchema.safeParse({ itemKey: "milk", store: "Costco", productRating: change }).success,
    ).toBe(false);
    expect(
      updateItemSettingRequestSchema.safeParse({ itemKey: "milk", productRating: { ...change, status: "approved" } })
        .success,
    ).toBe(false);
    const { brand: _brand, ...noBrand } = change;
    expect(updateItemSettingRequestSchema.safeParse({ itemKey: "milk", productRating: noBrand }).success).toBe(false);
    expect(
      updateItemSettingRequestSchema.safeParse({ itemKey: "milk", productRating: { ...change, from: "receipt" } })
        .success,
    ).toBe(false);
  });
});

describe("savedProductWords", () => {
  it("keeps words within their limits, and saves longer or empty ones as null, never cut short", () => {
    expect(savedProductWords({ brand: "Example", description: "Example Milk" })).toEqual({
      brand: "Example",
      description: "Example Milk",
    });
    expect(
      savedProductWords({
        brand: "x".repeat(PURCHASE_BRAND_MAX_LENGTH + 1),
        description: "x".repeat(PURCHASE_DESCRIPTION_MAX_LENGTH + 20),
      }),
    ).toEqual({ brand: null, description: null });
    expect(
      savedProductWords({
        brand: "x".repeat(PURCHASE_BRAND_MAX_LENGTH),
        description: "x".repeat(PURCHASE_DESCRIPTION_MAX_LENGTH),
      }),
    ).toEqual({
      brand: "x".repeat(PURCHASE_BRAND_MAX_LENGTH),
      description: "x".repeat(PURCHASE_DESCRIPTION_MAX_LENGTH),
    });
    expect(savedProductWords({ brand: "", description: undefined })).toEqual({ brand: null, description: null });
  });
});
