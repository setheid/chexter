import type { Page } from "@playwright/test";

import { expect, openMenu, test } from "./fixtures";

/**
 * A list's completed tasks: checked off, a task sinks below a "Completed (n)"
 * divider, the latest done first, and stays there after a reload; reopened,
 * it goes back to its place. Clear deletes them after asking, and what a
 * Groceries task bought stays in Purchase history. Invented tasks.
 */

/** A week with no meals: generating it only makes the Groceries list. */
const EMPTY_WEEK = "2030-01-07T00:00:00.000Z";

async function openList(page: Page, name: string): Promise<void> {
  await openMenu(page);
  await page.locator(".sidebar-bucket-row", { hasText: name }).click();
  await expect(page.getByRole("heading", { level: 2, name })).toBeVisible();
}

/** The list's cards, top to bottom, with "--" for the Completed divider. */
function order(page: Page) {
  return page
    .locator(".column-stack > [data-flip-key]")
    .evaluateAll((elements) =>
      elements.map((element) =>
        element.matches(".done-divider") ? "--" : (element.querySelector(".todo-title-row span")?.textContent ?? ""),
      ),
    );
}

test("checked off, a task sinks below Completed and stays there; reopened, it goes back", async ({
  freshMember: { page, api },
}) => {
  const bucket = await api.createBucket("Errands");
  for (const title of ["Return books", "Buy stamps", "Get a haircut"]) {
    await api.createTodo({ title, bucketId: bucket.id });
  }
  await page.goto("/");
  await openList(page, "Errands");
  expect(await order(page)).toEqual(["Return books", "Buy stamps", "Get a haircut"]);

  await test.step("the first one checked off sinks below a divider", async () => {
    await page.getByRole("checkbox", { name: "Return books" }).click();
    await expect(page.getByRole("heading", { level: 3, name: "Completed (1)" })).toBeVisible();
    await expect.poll(() => order(page)).toEqual(["Buy stamps", "Get a haircut", "--", "Return books"]);
  });

  await test.step("the next one done goes above it: the first done ends up last", async () => {
    await page.getByRole("checkbox", { name: "Get a haircut" }).click();
    await expect(page.getByRole("heading", { level: 3, name: "Completed (2)" })).toBeVisible();
    await expect.poll(() => order(page)).toEqual(["Buy stamps", "--", "Get a haircut", "Return books"]);
  });

  await test.step("after a reload, the order is the same", async () => {
    await page.reload();
    // No router: a reload starts on Priorities.
    await openList(page, "Errands");
    await expect(page.getByRole("heading", { level: 3, name: "Completed (2)" })).toBeVisible();
    expect(await order(page)).toEqual(["Buy stamps", "--", "Get a haircut", "Return books"]);
  });

  await test.step("reopened, a task goes back to its place", async () => {
    await page.getByRole("checkbox", { name: "Return books" }).click();
    await expect(page.getByRole("heading", { level: 3, name: "Completed (1)" })).toBeVisible();
    await expect.poll(() => order(page)).toEqual(["Return books", "Buy stamps", "--", "Get a haircut"]);
  });
});

test("Clear deletes a list's completed tasks after asking, and Purchase history keeps what was bought", async ({
  freshMember: { page, api },
}) => {
  const { bucketId } = await api.generateShoppingList(EMPTY_WEEK);
  const milk = await api.createTodo({ title: "Milk", bucketId });
  await api.createTodo({ title: "Eggs", bucketId });
  await api.completeTodo(milk.id);
  await page.goto("/");
  await openList(page, "Groceries");

  const clear = page.getByRole("button", { name: "Clear 1 completed task" });
  const dialog = page.getByRole("dialog", { name: "Clear 1 completed task?" });

  await test.step("Cancel keeps it", async () => {
    await clear.click();
    await expect(dialog).toContainText("Purchase history keeps what you bought.");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("checkbox", { name: "Milk" })).toBeChecked();
  });

  // Where focus goes after it (the list's title) is in a11y/dialogs.spec.ts, from the keyboard: Safari
  // doesn't focus a button that's clicked, so a click leaves no focus to move.
  await test.step("Clear completed deletes it", async () => {
    await clear.click();
    await dialog.getByRole("button", { name: "Clear completed" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("checkbox", { name: "Milk" })).toHaveCount(0);
    await expect(page.getByRole("checkbox", { name: "Eggs" })).not.toBeChecked();
    await expect(page.getByRole("heading", { name: /^Completed/ })).toHaveCount(0);
    await expect(page.getByTestId("announcer")).toHaveText("Cleared 1 completed task");
  });

  await test.step("the purchase is still in Purchase history", async () => {
    expect((await api.listTodos()).map((todo) => todo.title)).not.toContain("Milk");
    expect(await api.listPurchaseItems()).toEqual(
      expect.arrayContaining([expect.objectContaining({ itemKey: "milk", totalPurchases: 1 })]),
    );
    await openMenu(page);
    await page.getByRole("button", { name: "Purchase history" }).click();
    await expect(page.getByRole("button", { name: /^Milk/ })).toBeVisible();
  });
});
