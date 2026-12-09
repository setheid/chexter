import type { Page } from "@playwright/test";

import { expect, openMenu, openPreferences, SEEDED_INGREDIENT, SEEDED_RECIPE, test } from "./fixtures";

/**
 * Turning Kroger off, for someone with no Kroger near them: from Meal
 * planning's no-store line, kept on the profile across a reload, and turned
 * back on in Preferences. While it's off, Meal planning asks for no sales,
 * and an item with no store is bought at "your usual store".
 */

// Counting the deals requests needs to see them: page.route and request
// events miss the ones a service worker makes.
test.use({ serviceWorkers: "block" });

async function openMealPlanning(page: Page): Promise<void> {
  await openMenu(page);
  await page.getByRole("button", { name: "Meal planning" }).click();
  await expect(page.getByRole("heading", { level: 3, name: "Recipes" })).toBeVisible();
}

test("Kroger is turned off from Meal planning, stays off, and is turned back on in Preferences", async ({
  freshMember: { page, api },
}) => {
  let dealsRequests = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/recipe-deals") dealsRequests += 1;
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();

  await test.step("with no store, Meal planning offers to turn Kroger off", async () => {
    await openMealPlanning(page);
    await page.getByRole("button", { name: "Turn Kroger off" }).click();
    const preferences = page.locator(".deals-note").getByRole("button", { name: "Preferences" });
    await expect(page.locator(".deals-note")).toHaveText("Kroger is off. You can turn it back on in Preferences.");
    await expect(preferences).toBeFocused();
    await expect(page.getByRole("button", { name: "Choose your Kroger store in Preferences" })).toBeHidden();
    const profile = (await (await api.request.get("/api/profile")).json()) as { krogerOptOut: boolean };
    expect(profile.krogerOptOut).toBe(true);
  });

  await test.step("after a reload, Meal planning says nothing of Kroger and asks for no sales", async () => {
    await page.reload();
    await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
    dealsRequests = 0;
    await openMealPlanning(page);
    await expect(page.locator(".deals-note, .deals-band, .sale-chip")).toHaveCount(0);
    expect(dealsRequests).toBe(0);
  });

  await test.step("an item with no store is bought at your usual store", async () => {
    // The seeded recipe planned and the list generated, which makes the Groceries list.
    await page.getByRole("button", { name: "Weekly Plan" }).click();
    await page.getByRole("button", { name: "Add a meal to Sunday Lunch" }).click();
    await page.getByRole("dialog").getByRole("button", { name: SEEDED_RECIPE }).click();
    await page.getByRole("button", { name: "Shopping List" }).click();
    await page.getByRole("button", { name: "Generate shopping list" }).click();
    await page.getByRole("button", { name: "Go to Groceries List" }).click();
    await expect(page.getByRole("heading", { level: 2, name: "Groceries" })).toBeVisible();
    await page.getByRole("button", { name: `Edit ${SEEDED_INGREDIENT}` }).click();
    const dialog = page.getByRole("dialog", { name: "Edit", exact: true });
    await expect(dialog.getByRole("combobox", { name: "Where you buy it" })).toHaveAccessibleDescription(
      "Leave empty, or enter Kroger, for your usual store. Applies to this item from now on, in every week's list.",
    );
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toBeHidden();
  });

  await test.step("Preferences says Kroger is off, and turns it back on", async () => {
    await openPreferences(page);
    const off = page.getByRole("region", { name: "Kroger", exact: true });
    await expect(off).toContainText("Kroger is off");
    await off.getByRole("button", { name: "Turn Kroger on" }).click();
    const section = page.getByRole("region", { name: "Your Kroger store" });
    await expect(section.getByRole("button", { name: "Choose a store" })).toBeFocused();
  });

  await test.step("back on Meal planning, the no-store line asks again", async () => {
    await openMealPlanning(page);
    await expect(page.getByRole("button", { name: "Choose your Kroger store in Preferences" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Turn Kroger off" })).toBeVisible();
  });
});
