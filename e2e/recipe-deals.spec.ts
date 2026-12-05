import type { Locator, Page } from "@playwright/test";

import { expect, openMenu, test } from "./fixtures";

/**
 * Sales as marks on the user's recipes (Phase 5 T7), from the real
 * `GET /api/recipe-deals` route on the fake adapter (KROGER_MODE=fake,
 * e2e/env.ts). In the fake catalog at store 00000001, chicken thighs and
 * onions are on sale; cheese, eggs and olive oil are on sale too but are
 * on-hand items, not main ones, so they mark nothing.
 */

// The rename step holds the deals request with page.route, which can't see a
// request the service worker makes; the reply is no-store, so the worker
// adds nothing here anyway.
test.use({ serviceWorkers: "block" });

const THIGHS = "Weeknight thighs";
const SCRAMBLE = "Cheesy scramble";
const STORE = "Example Market Exampleton";

async function openMealPlanning(page: Page): Promise<void> {
  await openMenu(page);
  await page.getByRole("button", { name: "Meal planning" }).click();
  await expect(page.getByRole("heading", { level: 3, name: "Recipes" })).toBeVisible();
}

async function openPriorities(page: Page): Promise<void> {
  await openMenu(page);
  await page.getByRole("button", { name: "Priorities" }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
}

/** Opens an ingredient's deals in the details and returns its panel (the toggle's `aria-controls`). */
async function openDeals(dialog: Locator, ingredient: string): Promise<Locator> {
  const toggle = dialog.getByRole("button", { name: new RegExp(`deals? for ${ingredient}$`) });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const panel = dialog.locator(`[id="${await toggle.getAttribute("aria-controls")}"]`);
  await expect(panel.locator(".deal").first()).toBeVisible();
  return panel;
}

/** A recipe's card in the grid (the row's buttons in Good this week say "on sale" but no ingredient count). */
function card(page: Page, name: string) {
  return page.locator(".recipe-card").filter({ hasText: name });
}

test("Meal planning marks the recipes with ingredients on sale, from the user's store", async ({
  freshMember: { page, api },
}) => {
  await test.step("two recipes, and store 00000001", async () => {
    // The seeded recipes have sale items too; start from only these two.
    for (const recipe of await api.listRecipes()) {
      await api.deleteRecipe(recipe.id);
    }
    await api.createRecipe(THIGHS, ["Chicken thighs", "Onion", "Baby potatoes"]);
    await api.createRecipe(SCRAMBLE, ["Cheddar cheese", "Eggs", "Olive oil"]);
    await api.setKrogerStore("00000001");
  });

  await test.step("a bought product becomes the usual, first among the chicken deals", async () => {
    const { deals } = await api.recipeDeals();
    const thighs = deals["chicken thigh"]!;
    const meadowbrook = thighs.find((deal) => deal.description.startsWith("Meadowbrook"))!;
    expect(thighs[0]!.productId).not.toBe(meadowbrook.productId);
    await api.addPurchaseOf("chicken thighs", meadowbrook.productId);
  });

  const band = page.getByRole("region", { name: "Good this week" });
  await page.goto("/");
  await openMealPlanning(page);

  await test.step("the first recipe is in Good this week with 2 on sale; the second has no chip", async () => {
    await expect(band).toContainText(`Sales at ${STORE} · checked`);
    await expect(band.getByRole("button")).toHaveCount(1);
    await expect(band.getByRole("button", { name: new RegExp(THIGHS) })).toContainText("2 on sale");
    await expect(band.getByRole("button", { name: new RegExp(THIGHS) })).toContainText("Chicken thighs, onion");
    await expect(card(page, THIGHS)).toContainText("2 on sale");
    await expect(card(page, SCRAMBLE)).not.toContainText("on sale");
    await expect(page.getByTestId("announcer")).toHaveText("1 recipe has ingredients on sale this week.");
  });

  await test.step("its details show the chicken deal with the usual brand first", async () => {
    await band.getByRole("button", { name: new RegExp(THIGHS) }).click();
    const dialog = page.getByRole("dialog", { name: THIGHS });
    await expect(dialog.getByText("On sale")).toHaveCount(2);
    const first = (await openDeals(dialog, "Chicken thighs")).locator(".deal").first();
    await expect(first).toContainText("Meadowbrook Bone-In Chicken Thighs");
    await expect(first).toContainText("Your usual");
    await expect(first).toContainText(/Sale \$\d+\.\d\d\/lb · Regular \$\d+\.\d\d\/lb/);
    await expect(dialog).toContainText("Prices come from Kroger for your store. Digital coupons aren't included.");
    await dialog.getByRole("button", { name: "Close" }).click();
  });

  await test.step("leaving and coming back asks again: a 'prefers organic produce' rule puts the organic onion first", async () => {
    await api.setProductRules([{ productTypeKey: "produce", preferTags: ["organic"] }]);
    await openPriorities(page);
    const asked = page.waitForResponse((response) => response.url().endsWith("/api/recipe-deals"));
    await openMealPlanning(page);
    await asked;
    await band.getByRole("button", { name: new RegExp(THIGHS) }).click();
    const dialog = page.getByRole("dialog", { name: THIGHS });
    const first = (await openDeals(dialog, "Onion")).locator(".deal").first();
    await expect(first).toContainText("Simple Truth Organic® Yellow Onions");
    await expect(first).toContainText("Labeled organic, which you prefer");
  });

  await test.step("renaming the recipe hides its chip until the next answer", async () => {
    const dialog = page.getByRole("dialog", { name: THIGHS });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(
      "**/api/recipe-deals",
      async (route) => {
        await held;
        await route.continue();
      },
      { times: 1 },
    );
    try {
      await dialog.getByRole("button", { name: "Edit recipe" }).click();
      const editor = page.getByRole("dialog", { name: "Edit recipe" });
      await editor.getByRole("textbox", { name: "Recipe name" }).fill(`${THIGHS} with lemon`);
      await editor.getByRole("button", { name: "Save changes" }).click();
      await expect(editor).toBeHidden();
      // The row that opened the details left Good this week with the save: focus goes to the card.
      await expect(card(page, `${THIGHS} with lemon`)).toBeFocused();
      await expect(card(page, `${THIGHS} with lemon`)).toBeVisible();
      await expect(card(page, `${THIGHS} with lemon`)).not.toContainText("on sale");
      await expect(band).toBeHidden();
    } finally {
      release();
    }
    await expect(card(page, `${THIGHS} with lemon`)).toContainText("2 on sale");
    await expect(band.getByRole("button", { name: new RegExp(`${THIGHS} with lemon`) })).toBeVisible();
  });

  await test.step("offline shows no marks", async () => {
    await page.context().setOffline(true);
    try {
      await expect(page.getByRole("region", { name: "Offline" })).toBeVisible();
      await expect(band).toBeHidden();
      await expect(page.locator(".sale-chip")).toHaveCount(0);
      await expect(page.getByText(/Checking sales|couldn't be checked/)).toHaveCount(0);
    } finally {
      await page.context().setOffline(false);
    }
  });
});
