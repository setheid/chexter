import type { Page } from "@playwright/test";

import { expect, openMenu, SEEDED_INGREDIENT, SEEDED_RECIPE, test, type Api } from "./fixtures";

/**
 * Purchase history (Phase 4 T9): the ledger fills from completed Groceries
 * tasks and from what the user adds, and each item can be told where it's
 * bought, combined with another, or have purchases removed. Purchases are
 * invented.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS).toISOString();

const row = (page: Page, name: string) => page.getByRole("button", { name: new RegExp(`^${name}`) });

async function openHistory(page: Page) {
  await openMenu(page);
  await page.getByRole("button", { name: "Purchase history" }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Purchase history" })).toBeVisible();
}

/** Signs in to the app with the history `seed` makes already there, and opens Purchase history. */
async function openWith(page: Page, api: Api, seed: () => Promise<unknown>) {
  await seed();
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
  await openHistory(page);
}

test("a completed Groceries task shows as bought once, and reopening it takes that back", async ({
  freshMember: { page },
}) => {
  const groceryTask = page.locator("article", { hasText: SEEDED_INGREDIENT });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();

  await test.step("an empty history says what fills it", async () => {
    await openHistory(page);
    await expect(page.getByRole("heading", { name: "Nothing bought yet" })).toBeVisible();
  });

  await test.step("generate the week's list and complete the chicken", async () => {
    await openMenu(page);
    await page.getByRole("button", { name: "Meal planning" }).click();
    await page.getByRole("button", { name: "Weekly Plan" }).click();
    await page.getByRole("button", { name: "Add a meal to Sunday Lunch" }).click();
    await page.getByRole("dialog").getByRole("button", { name: SEEDED_RECIPE }).click();
    await page.getByRole("button", { name: "Shopping List" }).click();
    await page.getByRole("button", { name: "Generate shopping list" }).click();
    await page.getByRole("button", { name: "Go to Groceries List" }).click();
    await groceryTask.getByRole("checkbox").click();
    await expect(page.getByTestId("announcer")).toHaveText(`${SEEDED_INGREDIENT} completed`);
  });

  await test.step("Purchase history: bought once, today", async () => {
    await openHistory(page);
    await expect(row(page, SEEDED_INGREDIENT)).toContainText("Bought 1× · most recently today");
    await expect(page.getByText("1 item", { exact: true })).toBeVisible();
  });

  await test.step("reopen the task: the purchase is gone", async () => {
    await openMenu(page);
    await page.getByRole("navigation", { name: "Buckets" }).getByRole("button", { name: "Groceries" }).click();
    await groceryTask.getByRole("checkbox").click();
    await expect(groceryTask.getByRole("checkbox")).not.toBeChecked();
    await openHistory(page);
    await expect(page.getByRole("heading", { name: "Nothing bought yet" })).toBeVisible();
  });
});

test("add a purchase by hand", async ({ freshMember: { page, api } }) => {
  await openWith(page, api, () => Promise.resolve());
  await page.getByRole("button", { name: "Add a purchase" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a purchase" });
  await dialog.getByRole("combobox", { name: /What you bought/ }).fill("Oat milk");
  await dialog.getByRole("textbox", { name: "Brand (optional)" }).fill("Oatly");
  await dialog.getByRole("button", { name: "Add purchase" }).click();

  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("announcer")).toHaveText("Added a purchase of Oat milk");
  await expect(row(page, "Oat milk")).toContainText("Bought 1× · most recently today · usually Oatly");
  expect(await api.listPurchaseItems()).toEqual([
    expect.objectContaining({ itemKey: "oat milk", displayName: "Oat milk", totalPurchases: 1 }),
  ]);
});

test("where you buy it: the row says at Costco, until it's cleared", async ({ freshMember: { page, api } }) => {
  await openWith(page, api, () => api.addPurchase("Olive oil", { brand: "California Olive Ranch" }));
  const dialog = page.getByRole("dialog", { name: "Olive oil" });
  const store = dialog.getByRole("combobox", { name: "Where you buy it" });

  await test.step("set Costco", async () => {
    await row(page, "Olive oil").click();
    await store.fill("Costco");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("announcer")).toHaveText("Olive oil saved");
    await expect(row(page, "Olive oil")).toContainText("at Costco");
    expect(await api.listItemSettings()).toContainEqual(
      expect.objectContaining({ itemKey: "olive oil", store: "Costco" }),
    );
  });

  await test.step("clear it: Kroger again", async () => {
    await row(page, "Olive oil").click();
    await expect(store).toHaveValue("Costco");
    await store.fill("");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();
    await expect(row(page, "Olive oil")).not.toContainText(" at ");
  });
});

test("renaming an item to another item's name combines them", async ({ freshMember: { page, api } }) => {
  await openWith(page, api, async () => {
    await api.addPurchase("Hot sauce", { at: daysAgo(20) });
    await api.addPurchase("Hot sauce", { at: daysAgo(6) });
    await api.addPurchase("Sriracha", { at: daysAgo(2) });
  });
  await row(page, "Sriracha").click();
  const dialog = page.getByRole("dialog", { name: "Sriracha" });
  await dialog.getByRole("textbox", { name: "Name" }).fill("Hot sauce");
  await expect(dialog.getByRole("status")).toHaveText(
    "This will combine it with Hot sauce (2×). Its purchases will count there from now on.",
  );
  await dialog.getByRole("button", { name: "Combine and save" }).click();

  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("announcer")).toHaveText("Sriracha combined with Hot sauce");
  await expect(row(page, "Hot sauce")).toContainText("Bought 3×");
  await expect(row(page, "Sriracha")).toHaveCount(0);
  // Named as the warning said, though Sriracha is the newest purchase.
  expect(await api.listPurchaseItems()).toEqual([
    expect.objectContaining({ itemKey: "hot sauce", displayName: "Hot sauce", totalPurchases: 3 }),
  ]);
});

test("remove a purchase, then a whole item", async ({ freshMember: { page, api } }) => {
  await openWith(page, api, async () => {
    await api.addPurchase("Eggs", { at: daysAgo(9) });
    await api.addPurchase("Eggs", { at: daysAgo(2) });
    await api.addPurchase("Sourdough bread", { at: daysAgo(4) });
  });

  await test.step("remove one of the eggs", async () => {
    await row(page, "Eggs").click();
    const dialog = page.getByRole("dialog", { name: "Eggs" });
    const removes = dialog.getByRole("button", { name: /^Remove the purchase on / });
    await expect(removes).toHaveCount(2);
    await removes.first().click();
    await expect(removes).toHaveCount(1);
    await expect(removes).toBeFocused();
    await expect(dialog).toContainText("Bought 1×");
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(row(page, "Eggs")).toContainText("Bought 1×");
  });

  await test.step("remove the bread, after saying yes", async () => {
    await row(page, "Sourdough bread").click();
    const dialog = page.getByRole("dialog", { name: "Sourdough bread" });
    await dialog.getByRole("button", { name: "Remove item…" }).click();
    await expect(dialog.getByRole("button", { name: "Keep it" })).toBeFocused();
    await dialog.getByRole("button", { name: "Remove item", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("announcer")).toHaveText("Sourdough bread removed");
    await expect(row(page, "Sourdough bread")).toHaveCount(0);
    expect((await api.listPurchaseItems()).map(({ itemKey }) => itemKey)).toEqual(["egg"]);
  });
});
