import type { Locator, Page } from "@playwright/test";

import { dayToIso, localDay, mondayOf } from "../packages/shared/src/calendar";
import { expect, type Api } from "./fixtures";

/**
 * The Kroger cart's set-up and locators (Phase 7 T6 and T7), shared by its specs, the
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

/**
 * This week's list with milk and the crackers whose call the fake Kroger cart never confirms, alone or with others
 * (user-fake.ts), at store 00000001.
 */
export const UNCONFIRMED = "Example Unconfirmed Crackers";
export async function planUnconfirmedWeek(api: Api): Promise<void> {
  for (const recipe of await api.listRecipes()) {
    await api.deleteRecipe(recipe.id);
  }
  const recipe = await api.createRecipe("Snack night", [
    { name: "Milk", quantity: "1 gal" },
    { name: UNCONFIRMED, quantity: "9 oz" },
  ]);
  await api.planMeal(recipe.id);
  await api.setKrogerStore("00000001");
  await generateCartWeek(api);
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

/**
 * Presses `connect` and answers Kroger's sign-in, which the fake stands in for with a page of two links, then waits
 * to be back in the app with the outcome taken off the address.
 */
export async function signInToKroger(page: Page, connect: Locator, answer: "Allow" | "Deny"): Promise<void> {
  await connect.click();
  await expect(page.getByRole("heading", { name: "Example Kroger sign-in (fake)" })).toBeVisible();
  await page.getByRole("link", { name: answer }).click();
  await expect(page.locator("#main")).toBeVisible();
  await expect(page).toHaveURL("/");
}

/**
 * Presses Send, and confirms each question there is: items that need a look, then ones the server says were sent
 * before. Returns what they said, or null with nothing asked.
 */
export async function sendCart(page: Page): Promise<string | null> {
  const dialog = page.getByRole("dialog", { name: /^Send \d+ items? to your Kroger cart\?$/ });
  await page.getByRole("button", { name: /^Send to Kroger cart/ }).click();
  const started = page.getByRole("heading", { level: 3, name: /Kroger cart…$|to your Kroger cart$|didn't confirm/ });
  const said: string[] = [];
  for (;;) {
    await expect(dialog.or(started).first()).toBeVisible();
    if (!(await dialog.isVisible())) return said.length > 0 ? said.join("\n") : null;
    const points = await dialog.locator(".send-points").innerText();
    said.push(points);
    await dialog.getByRole("button", { name: /^Send \d+ items?$/ }).click();
    // It goes, or the next question takes its place.
    await expect(dialog.filter({ hasText: points })).toBeHidden();
  }
}
