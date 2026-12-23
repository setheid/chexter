import type { Locator, Page } from "@playwright/test";

import { expect, openMenu, test } from "./fixtures";

/**
 * The week's meal ideas (Phase 6 T8), from the real routes on the fake model
 * and the fake Kroger catalog (LLM_MODE=fake, KROGER_MODE=fake, e2e/env.ts).
 * At store 00000001 chicken thighs and onions are on sale, so the fake writes
 * its close ideas on them ("Example Chicken Thigh …") and its new one on an
 * exploration item on sale.
 */

// Polling and recipe-deals are asked again while the screen is open; the service worker would answer the
// ideas' GET from its cache between them, which this spec doesn't need.
test.use({ serviceWorkers: "block" });

async function openMealPlanning(page: Page): Promise<Locator> {
  await openMenu(page);
  await page.getByRole("button", { name: "Meal planning" }).click();
  await expect(page.getByRole("heading", { level: 3, name: "Recipes" })).toBeVisible();
  return page.getByRole("region", { name: "Ideas for this week" });
}

function cards(row: Locator): Locator {
  return row.locator(".idea-card:not(.idea-placeholder)");
}

function card(row: Locator, title: RegExp | string): Locator {
  return cards(row).filter({ has: row.page().getByRole("heading", { name: title }) });
}

test("Meal ideas: suggest, pass on one for good, refresh, and save one into the week", async ({
  freshMember: { page, api },
}) => {
  await api.setKrogerStore("00000001");
  await page.goto("/");
  const row = await openMealPlanning(page);

  await test.step("none yet: Suggest meals", async () => {
    await expect(row).toContainText("Three dinner ideas built around this week's sales and what you like");
    await row.getByRole("button", { name: "Suggest meals" }).click();
  });

  await test.step("three cards: the close ones on sale, the new one Something new", async () => {
    await expect(cards(row)).toHaveCount(3);
    const close = card(row, /^Example Chicken Thigh /);
    await expect(close).toContainText(/\d on sale/);
    const fresh = cards(row).filter({ hasText: "Something new" });
    await expect(fresh).toHaveCount(1);
    await expect(row.getByRole("button", { name: "New ideas" })).toHaveAccessibleDescription("2 more this week");
    await expect(row).toContainText("Ideas are written by AI. Check the ingredients for allergies.");
  });

  await test.step("Not for me: an ingredient, chicken thighs, never", async () => {
    await card(row, /^Example Chicken Thigh /)
      .getByRole("button", { name: /^Not for me/ })
      .click();
    const dialog = page.getByRole("dialog", { name: "What's not for you?" });
    await dialog.getByRole("radio", { name: "An ingredient" }).check();
    await dialog.getByRole("radio", { name: "Chicken thighs" }).check();
    await dialog.getByRole("checkbox", { name: "Never suggest chicken thighs again" }).check();
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toBeHidden();
    await expect(row.locator(".idea-hidden")).toContainText("Ideas like it will come up less.");
    await expect(row.getByRole("button", { name: /^Undo, show Example Chicken Thigh / })).toBeFocused();
  });

  await test.step("New ideas: a batch without chicken thighs, and 1 more this week", async () => {
    await row.getByRole("button", { name: "New ideas" }).click();
    await expect(row).toContainText("Writing ideas… this can take up to a minute.");
    await expect(cards(row)).toHaveCount(3);
    await expect(row).not.toContainText(/chicken thigh/i);
    await expect(row.getByRole("button", { name: "New ideas" })).toHaveAccessibleDescription("1 more this week");
  });

  await test.step("a third batch leaves New ideas aria-disabled until the week turns", async () => {
    await row.getByRole("button", { name: "New ideas" }).click();
    // Until this shows, the cards are still the last batch's.
    await expect(row).toContainText("Writing ideas… this can take up to a minute.");
    await expect(cards(row)).toHaveCount(3);
    const newIdeas = row.getByRole("button", { name: "New ideas" });
    await expect(newIdeas).toHaveAttribute("aria-disabled", "true");
    await expect(newIdeas).toHaveAccessibleDescription(/^New ideas from \w+day, /);
  });

  const first = cards(row).first();
  const title = (await first.getByRole("heading").textContent())!;

  await test.step("Save, planned for Wednesday", async () => {
    await first.getByRole("button", { name: `Save ${title}` }).click();
    const editor = page.getByRole("dialog", { name: "Save idea as a recipe" });
    await expect(editor.getByLabel("Recipe name")).toHaveValue(title);
    const plan = editor.getByLabel("Also plan it for");
    await plan.selectOption({ label: (await plan.locator("option", { hasText: "Wednesday" }).textContent())! });
    await editor.getByRole("button", { name: "Save recipe" }).click();
    await expect(editor).toBeHidden();
    await expect(first).toContainText("Saved · planned for Wednesday");
    await expect(first.getByRole("button", { name: "Open recipe" })).toBeVisible();
  });

  await test.step("the recipe is in the grid, and on Wednesday in Weekly Plan", async () => {
    await expect(page.locator(".recipe-card").filter({ hasText: title })).toHaveCount(1);
    await page.getByRole("button", { name: "Weekly Plan" }).click();
    await expect(page.getByRole("group", { name: `Servings of ${title} on Wednesday Dinner` })).toBeVisible();
  });
});
