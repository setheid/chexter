import { readFileSync } from "node:fs";

import type { Page } from "@playwright/test";

import {
  expect,
  FAKE_RECEIPT_ROWS,
  jpegSize,
  openMenu,
  RECEIPT_IMAGES,
  SEEDED_INGREDIENT,
  SEEDED_RECIPE,
  test,
  type Api,
} from "./fixtures";

/**
 * Purchase history (Phase 4 T9): the ledger fills from completed Groceries
 * tasks and from what the user adds, and each item can be told where it's
 * bought, combined with another, or have purchases removed. Purchases are
 * invented.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS).toISOString();

/**
 * A copied order receipt, laid out as the receipt for a pickup order on
 * Kroger's site reads (invented; the shared parser's ORDER_RECEIPT fixture
 * has the full one): a title, its price, a quantity line and a UPC line.
 */
const ORDER_RECEIPT = [
  "Item Details",
  "5 Items",
  "Kroger® 2% Reduced Fat Milk Gallon",
  "$3.49",
  "1 x $3.49 each",
  "UPC: 0001111041700",
  "Kroger® Vitamin D Whole Milk Half Gallon",
  "$4.58",
  "2 x $2.29 $2.49 each",
  "Item Coupon/Sale: -$0.40",
  "UPC: 0001111040601",
  "Fresh Yellow Onion, 1 ct",
  "$2.37",
  "3 x $0.79 each",
  "UPC: 0000000000101",
  "Fresh Banana, 1 ct",
  "$1.42",
  "2.40 lbs x $0.59 each (approx.)",
  "UPC: 0000000000102",
  "Simple Truth Organic® Cage Free Large Brown Eggs, 12 ct",
  "$4.99",
  "1 x $4.99 each",
  "UPC: 0000000000103",
].join("\n");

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
    await page
      .getByRole("navigation", { name: "Lists", exact: true })
      .getByRole("button", { name: "Groceries" })
      .click();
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

test("start from common items: tick three, and the history shows three", async ({ freshMember: { page, api } }) => {
  await openWith(page, api, () => Promise.resolve());
  await page.getByRole("button", { name: "Start from common items" }).click();
  const dialog = page.getByRole("dialog", { name: "Add several" });
  await dialog.getByRole("checkbox", { name: "Eggs", exact: true }).check();
  await dialog.getByRole("textbox", { name: "Brand of Eggs (optional)" }).fill("Simple Truth");
  await dialog.getByRole("checkbox", { name: "Bananas", exact: true }).check();
  await dialog.getByRole("checkbox", { name: "Coffee", exact: true }).check();
  await dialog.getByRole("button", { name: "Add 3 purchases" }).click();

  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("announcer")).toHaveText("Added 3 purchases");
  await expect(page.getByText("3 items", { exact: true })).toBeVisible();
  await expect(row(page, "Eggs")).toContainText("Bought 1× · most recently today · usually Simple Truth");
  await expect(row(page, "Bananas")).toContainText("Bought 1× · most recently today");
  await expect(row(page, "Coffee")).toContainText("Bought 1× · most recently today");
});

test("paste a receipt, fix a name, and add what's ticked", async ({ freshMember: { page, api } }) => {
  await openWith(page, api, () => api.addPurchase("Milk"));
  await page.getByRole("button", { name: "Add several" }).click();
  const dialog = page.getByRole("dialog", { name: "Add several" });
  await dialog.getByRole("tab", { name: "Paste a receipt" }).click();
  await dialog.getByRole("textbox", { name: "Receipt text" }).fill(ORDER_RECEIPT);
  await dialog.getByRole("button", { name: "Read the receipt" }).click();

  await expect(dialog.getByRole("group", { name: "Found 5 items · 5 ticked" })).toBeVisible();
  await dialog.getByRole("textbox", { name: "Name for Fresh Yellow Onion, 1 ct" }).fill("Onions");
  await dialog.getByRole("checkbox", { name: "Add Cage free brown egg" }).uncheck();
  await dialog.getByRole("button", { name: "Add 4 purchases" }).click();

  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("announcer")).toHaveText("Added 4 purchases from the receipt");
  await expect(row(page, "Onions")).toContainText("Bought 1× · most recently today");
  await expect(row(page, "Whole milk")).toContainText("usually Kroger");
  await expect(page.getByText("5 items", { exact: true })).toBeVisible();
  expect(await api.listPurchaseItems()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        itemKey: "onion",
        displayName: "Onions",
        products: [expect.objectContaining({ upc: "0000000000101" })],
      }),
    ]),
  );
});

test("read two photos of a receipt, fix a name, and add what's ticked", async ({ freshMember: { page, api } }) => {
  await openWith(page, api, () => Promise.resolve());
  await page.getByRole("button", { name: "Start from common items" }).click();
  const dialog = page.getByRole("dialog", { name: "Add several" });
  await dialog.getByRole("tab", { name: "Photo" }).click();
  await dialog.getByLabel("Choose photos").setInputFiles([RECEIPT_IMAGES.paper, RECEIPT_IMAGES.order]);

  // Made ready in the browser: each a JPEG thumbnail, a blob: URL the page's CSP allows.
  const thumbnails = dialog.getByRole("list", { name: "Chosen photos" }).getByRole("img");
  await expect(thumbnails).toHaveCount(2);
  for (const thumbnail of await thumbnails.all()) {
    await expect(thumbnail).toHaveAttribute("src", /^blob:/);
    await expect.poll(() => thumbnail.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  }
  const sent = page.waitForRequest("**/api/purchases/receipt-photo");
  await dialog.getByRole("button", { name: "Read receipt" }).click();
  // Each photo went as a JPEG of at most 2,000 px on its long edge: the paper receipt's photo is taller, so scaled.
  const { images } = (await sent).postDataJSON() as { images: string[] };
  const [paper, order] = images.map(jpegSize);
  expect(paper?.height).toBe(2000);
  expect(order).toEqual(jpegSize(readFileSync(RECEIPT_IMAGES.order).toString("base64")));

  await expect(dialog.getByRole("group", { name: "Found 4 items · 4 ticked" })).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: `Name for ${FAKE_RECEIPT_ROWS[0]}` })).toBeFocused();
  await dialog.getByRole("textbox", { name: `Name for ${FAKE_RECEIPT_ROWS[3]}` }).fill("Lean ground beef");
  await dialog.getByRole("checkbox", { name: "Add Banana" }).uncheck();
  await dialog.getByRole("button", { name: "Add 3 purchases" }).click();

  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("announcer")).toHaveText("Added 3 purchases from the receipt");
  await expect(row(page, "Lean ground beef")).toContainText("Bought 1× · most recently today");
  await expect(row(page, "2% reduced fat milk")).toContainText("usually Kroger");
  await expect(page.getByText("3 items", { exact: true })).toBeVisible();
  expect(await api.listPurchaseItems()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        itemKey: "brown egg",
        products: [expect.objectContaining({ upc: "0000000000123", brand: "Example Farms" })],
      }),
    ]),
  );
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

test("rate a product for the Kroger cart, and it stays rated after a reload", async ({
  freshMember: { page, api },
}) => {
  // The fake catalog's 2% milk, bought from an order receipt with its code (Phase 7 T3).
  await openWith(page, api, () =>
    api.addPurchaseOf("Milk", "0000000000052", { brand: "Kroger", rawText: "Kroger® 2% Reduced Fat Milk" }),
  );
  const dialog = page.getByRole("dialog", { name: "Milk" });
  const products = dialog.getByRole("region", { name: "Products" });
  const pick = products.getByRole("button", { name: "Pick Kroger® 2% Reduced Fat Milk for my cart", exact: true });
  const never = products.getByRole("button", {
    name: "Don't pick Kroger® 2% Reduced Fat Milk for my cart",
    exact: true,
  });

  await test.step("approve it", async () => {
    await row(page, "Milk").click();
    await expect(pick).toHaveAttribute("aria-pressed", "false");
    await pick.click();
    await expect(pick).toHaveAttribute("aria-pressed", "true");
    await expect(products).toContainText("Picked for your cart.");
    await expect
      .poll(async () => (await api.listItemSettings()).find((setting) => setting.itemKey === "milk")?.products)
      .toEqual([expect.objectContaining({ upc: "0000000000052", status: "approved" })]);
  });

  await test.step("reload: still approved; then never pick it, and take that back", async () => {
    await page.reload();
    await openHistory(page);
    await row(page, "Milk").click();
    await expect(pick).toHaveAttribute("aria-pressed", "true");

    await never.click();
    await expect(never).toHaveAttribute("aria-pressed", "true");
    await expect(pick).toHaveAttribute("aria-pressed", "false");
    await never.click();
    await expect(never).toHaveAttribute("aria-pressed", "false");
    await expect
      .poll(async () => (await api.listItemSettings()).find((setting) => setting.itemKey === "milk")?.products)
      .toEqual([]);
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

test("find items to combine: combine a pair, undo it, combine it again, and the history shows one item", async ({
  freshMember: { page, api },
}) => {
  await openWith(page, api, async () => {
    await api.addPurchase("Chicken breast", { at: daysAgo(9) });
    await api.addPurchase("Chix breast bnls", { at: daysAgo(2) });
    await api.addPurchase("Milk", { at: daysAgo(3) });
  });
  await page.getByRole("button", { name: "Find items to combine" }).click();
  const dialog = page.getByRole("dialog", { name: "Items to combine" });
  const status = dialog.getByRole("status").first();
  await expect(status).toHaveText("1 pair of items may be the same.");
  const pairs = dialog.getByRole("list", { name: "Items that may be the same" });
  await expect(pairs.getByRole("listitem")).toContainText([
    "Chix breast bnls and Chicken breast may be the same item.",
  ]);

  await pairs.getByRole("button", { name: "Combine Chix breast bnls into Chicken breast" }).click();
  await expect(pairs).toContainText("Combined: Chix breast bnls now counts as Chicken breast.");
  await expect(status).toHaveText("That's every suggestion.");
  expect(await api.listPurchaseItems()).toEqual(
    expect.arrayContaining([expect.objectContaining({ itemKey: "chicken breast", totalPurchases: 2 })]),
  );

  // Undone as any combine is: its purchases move back.
  await pairs.getByRole("button", { name: "Undo combining Chix breast bnls into Chicken breast" }).click();
  await expect(pairs).toContainText("Chix breast bnls and Chicken breast may be the same item.");
  await expect
    .poll(async () => (await api.listPurchaseItems()).map((item) => item.itemKey).sort())
    .toEqual(["chicken breast", "chix breast bnl", "milk"]);

  await pairs.getByRole("button", { name: "Combine Chix breast bnls into Chicken breast" }).click();
  await expect(pairs).toContainText("Combined:");
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toBeHidden();
  await expect(row(page, "Chicken breast")).toContainText("Bought 2×");
  await expect(row(page, "Chix breast bnls")).toHaveCount(0);
});

test("find items to combine: a pair marked Not the same isn't suggested again", async ({
  freshMember: { page, api },
}) => {
  await openWith(page, api, async () => {
    await api.addPurchase("Brown eggs", { at: daysAgo(9) });
    await api.addPurchase("Example Farms brown eggs", { at: daysAgo(2) });
  });
  await page.getByRole("button", { name: "Find items to combine" }).click();
  const dialog = page.getByRole("dialog", { name: "Items to combine" });
  const pairs = dialog.getByRole("list", { name: "Items that may be the same" });
  await pairs.getByRole("button", { name: "Not the same: Example Farms brown eggs and Brown eggs" }).click();
  await expect(pairs).toContainText("Kept apart: Example Farms brown eggs and Brown eggs.");
  await dialog.getByRole("button", { name: "Done" }).click();

  await page.getByRole("button", { name: "Find items to combine" }).click();
  await expect(dialog.getByRole("status").first()).toHaveText("No items look alike.");
  await expect(row(page, "Brown eggs")).toHaveCount(1);
  await expect(row(page, "Example Farms brown eggs")).toHaveCount(1);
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
