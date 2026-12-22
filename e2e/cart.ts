import type { Page } from "@playwright/test";

import { dayToIso, localDay, mondayOf } from "../packages/shared/src/calendar";
import { expect, type Api } from "./fixtures";

/**
 * The Kroger cart's set-up and locators (Phase 7 T6), shared by its spec, the
 * accessibility scan and the keyboard flows. On the fake adapter at store
 * 00000001: Golden Field Spaghetti is the user's pick and Pasta Nonna's is
 * cheaper this week (two packages for 32 oz), a purchase of Meadowbrook
 * chicken thighs makes that brand the one to confirm, and Valuemax's are
 * turned down.
 */

export const CART_STORE = "Example Market Exampleton";

const PRODUCTS = {
  goldenSpaghetti: { upc: "0000000000023", brand: "Golden Field", description: "Golden Field Spaghetti" },
  valuemaxThighs: { upc: "0000000000004", brand: "Valuemax", description: "Valuemax Chicken Thighs Family Pack" },
};

/** A week planned with chicken thighs, milk, spaghetti and butter, store 00000001, and the ratings above. */
export async function planCartWeek(api: Api): Promise<void> {
  for (const recipe of await api.listRecipes()) {
    await api.deleteRecipe(recipe.id);
  }
  const recipe = await api.createRecipe("Cart night", [
    { name: "Chicken thighs", quantity: "1 lb" },
    { name: "Milk", quantity: "1 gal" },
    { name: "Spaghetti", quantity: "32 oz" },
    { name: "Butter", quantity: "16 oz" },
  ]);
  await api.planMeal(recipe.id);
  await api.setKrogerStore("00000001");
  await api.rateProduct("spaghetti", PRODUCTS.goldenSpaghetti, "up");
  await api.rateProduct("chicken thigh", PRODUCTS.valuemaxThighs, "down");
  await api.addPurchase("Chicken thighs", { brand: "Meadowbrook" });
}

/** Generates this week's list into Groceries, as Generate does. */
export async function generateCartWeek(api: Api): Promise<void> {
  await api.generateShoppingList(dayToIso(mondayOf(localDay())));
}

/** A line's row in the review, by its task's title. */
export function cartRow(page: Page, title: string) {
  return page
    .locator("[data-line-id]")
    .filter({ has: page.getByRole("heading", { level: 4, name: title, exact: true }) });
}

/** The group a line shows in now: its section's heading, without the count. */
export async function cartGroupOf(page: Page, title: string): Promise<string | null> {
  const heading = page
    .locator("section.cart-group")
    .filter({ has: cartRow(page, title) })
    .getByRole("heading", { level: 3 });
  return ((await heading.textContent()) ?? "").replace(/\s*\d+$/, "").trim() || null;
}

/** Waits for a built run's review: the store's name over the summary. */
export async function expectReview(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { level: 3, name: CART_STORE })).toBeVisible({ timeout: 30_000 });
}
