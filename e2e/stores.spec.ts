import type { Page } from "@playwright/test";

import { expect, openMenu, SEEDED_INGREDIENT, SEEDED_RECIPE, test } from "./fixtures";

/**
 * Where you buy it (Phase 4 T13): set on a Groceries task's edit dialog, it
 * is the item's own setting, so the task's card and the item's pending line
 * in the Shopping List both say "At Costco". Cleared, the item is bought at
 * Kroger again and neither says anything.
 */

const groceryCard = (page: Page) => page.locator("article", { hasText: SEEDED_INGREDIENT });
const pendingLine = (page: Page) => page.locator(".pending-row", { hasText: SEEDED_INGREDIENT });

async function setStore(page: Page, store: string) {
  await groceryCard(page)
    .getByRole("button", { name: `Edit ${SEEDED_INGREDIENT}` })
    .click();
  const dialog = page.getByRole("dialog", { name: "Edit", exact: true });
  await dialog.getByRole("combobox", { name: "Where you buy it" }).fill(store);
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("announcer")).toHaveText(
    `${SEEDED_INGREDIENT}: bought at ${store || "Kroger"} from now on`,
  );
}

async function openShoppingList(page: Page) {
  await openMenu(page);
  await page.getByRole("button", { name: "Meal planning" }).click();
  await page.getByRole("button", { name: "Shopping List" }).click();
}

test("a store set on a Groceries task labels its card and the item's pending line, until it's cleared", async ({
  freshMember: { page, api },
}) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();

  await test.step("plan the seeded chicken this week and generate the list", async () => {
    await openMenu(page);
    await page.getByRole("button", { name: "Meal planning" }).click();
    await page.getByRole("button", { name: "Weekly Plan" }).click();
    await page.getByRole("button", { name: "Add a meal to Sunday Lunch" }).click();
    await page.getByRole("dialog").getByRole("button", { name: SEEDED_RECIPE }).click();
    await page.getByRole("button", { name: "Shopping List" }).click();
    await expect(pendingLine(page)).not.toContainText("At ");
    await page.getByRole("button", { name: "Generate shopping list" }).click();
    await page.getByRole("button", { name: "Go to Groceries List" }).click();
    await expect(page.getByRole("heading", { level: 2, name: "Groceries" })).toBeVisible();
    // Bought at Kroger: no label, and the note is the amount alone.
    await expect(groceryCard(page)).not.toContainText("At ");
    await expect(groceryCard(page).locator(".todo-notes")).not.toContainText("·");
  });

  await test.step("set Costco: the card says so", async () => {
    await setStore(page, "Costco");
    await expect(groceryCard(page)).toContainText("At Costco");
    expect(await api.listItemSettings()).toContainEqual(
      expect.objectContaining({ itemKey: "chicken thigh", store: "Costco" }),
    );
  });

  await test.step("so does the pending line for the same item", async () => {
    await openShoppingList(page);
    await expect(pendingLine(page)).toContainText("At Costco");
  });

  await test.step("clear it: Kroger again, and neither says anything", async () => {
    await page.getByRole("button", { name: "Go to Groceries List" }).click();
    await expect(groceryCard(page).getByRole("button", { name: `Edit ${SEEDED_INGREDIENT}` })).toBeVisible();
    await groceryCard(page)
      .getByRole("button", { name: `Edit ${SEEDED_INGREDIENT}` })
      .click();
    await expect(page.getByRole("dialog").getByRole("combobox", { name: "Where you buy it" })).toHaveValue("Costco");
    await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
    await setStore(page, "");
    await expect(groceryCard(page)).not.toContainText("At ");
    await openShoppingList(page);
    await expect(pendingLine(page)).not.toContainText("At ");
  });
});
