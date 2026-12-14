import type { Locator, Page } from "@playwright/test";

import { expect, openMenu, SEEDED_RECIPE, tabKey, test } from "../fixtures";

/**
 * Every modal is the shared Dialog (a native <dialog> opened with
 * showModal()), so the browser owns the focus trap, Esc and focus return.
 * This checks that each one actually gets them, on both projects: opened with
 * the keyboard, focus starts inside, Tab and Shift+Tab cycle inside, Esc
 * closes, and focus is back on the control that opened it.
 */

/** Where focus is: inside the open dialog (and where), on the page behind it, or nowhere in the page. */
type FocusStop =
  { where: "dialog"; index: number; label: string } | { where: "page"; label: string } | { where: "none" };

async function focusStop(page: Page): Promise<FocusStop> {
  return page.evaluate(() => {
    const active = document.activeElement;
    if (!active || active === document.body) return { where: "none" as const };
    const label = `<${active.tagName.toLowerCase()}> ${active.getAttribute("aria-label") ?? active.textContent?.trim().slice(0, 30) ?? ""}`;
    const dialog = document.querySelector("dialog[open]");
    if (!dialog?.contains(active)) return { where: "page" as const, label };
    // The dialog itself is -1; its descendants are numbered in document order.
    const index = active === dialog ? -1 : [...dialog.querySelectorAll("*")].indexOf(active);
    return { where: "dialog" as const, index, label };
  });
}

/**
 * Presses `key` until focus has wrapped around the dialog and come back to
 * the first stop it reached, and checks the cycle: focus never reaches the page behind
 * the dialog, and from the last stop it goes to the first one (from the first
 * to the last, backwards). At the wrap, a browser may pass focus once through
 * its own UI first (Chromium's address bar), where nothing in the page has
 * focus; that is the native modal behavior, not a leak.
 */
async function expectFocusCycles(page: Page, direction: "forward" | "backward"): Promise<void> {
  const forward = direction === "forward";
  const key = tabKey(page, { shift: !forward });
  // Start from a Tab stop: the initial focus may be the heading, which isn't
  // one, and focus may be at the wrap, outside the page.
  let start = await focusStop(page);
  for (let presses = 0; presses < 2; presses++) {
    await page.keyboard.press(key);
    start = await focusStop(page);
    if (start.where === "dialog") break;
  }
  if (start.where !== "dialog") {
    throw new Error(`${key} should reach a stop inside the dialog, not ${JSON.stringify(start)}`);
  }

  // Every stop, starting with where focus was.
  const stops: FocusStop[] = [start];
  for (let presses = 0; presses < 60; presses++) {
    await page.keyboard.press(key);
    const stop = await focusStop(page);
    stops.push(stop);
    if (stop.where === "dialog" && stop.index === start.index) break;
  }

  const leaks = stops.flatMap((stop) => (stop.where === "page" ? [stop.label] : []));
  expect(leaks, `${key} moved focus behind the dialog`).toEqual([]);

  // The stops inside the dialog, with their position in `stops`.
  const inside = stops.flatMap((stop, at) => (stop.where === "dialog" ? [{ index: stop.index, at }] : []));
  expect(inside.length, `${key} came back to where it started`).toBeGreaterThan(1);
  expect(inside.at(-1)!.at, `${key} came back to where it started`).toBe(stops.length - 1);

  // The wrap is the one step that goes against document order.
  const wraps = inside.slice(1).flatMap((to, i) => {
    const from = inside[i]!;
    return (forward ? to.index < from.index : to.index > from.index) ? [{ from, to }] : [];
  });
  expect(wraps, `${key} wrapped exactly once`).toHaveLength(1);

  const { from, to } = wraps[0]!;
  const indexes = inside.map((stop) => stop.index);
  const [first, last] = [Math.min(...indexes), Math.max(...indexes)];
  expect(from.index, `${key} wrapped from the ${forward ? "last" : "first"} stop`).toBe(forward ? last : first);
  expect(to.index, `${key} wrapped to the ${forward ? "first" : "last"} stop`).toBe(forward ? first : last);
  expect(to.at - from.at, `${key} passed through at most one stop outside the page`).toBeLessThanOrEqual(2);
}

/**
 * Opens a dialog from `opener` with the keyboard, checks where focus starts,
 * that Tab and Shift+Tab cycle inside it, and that Esc closes it and returns
 * focus to the opener.
 */
async function checkDialog(page: Page, opener: Locator, name: string, initialFocus: Locator): Promise<void> {
  await test.step(name, async () => {
    await opener.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name });
    await expect(dialog).toBeVisible();
    await expect(initialFocus).toBeFocused();

    await expectFocusCycles(page, "forward");
    await expectFocusCycles(page, "backward");

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
  });
}

test("composer", async ({ adminPage: page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
  const opener = page.getByRole("button", { name: "+ Add", exact: true });
  await checkDialog(page, opener, "Add something", page.getByRole("textbox", { name: "Title" }));

  await test.step("composer with the new-list form open", async () => {
    await opener.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("dialog").getByRole("button", { name: "+ New list" }).click();
    await expect(page.getByRole("textbox", { name: "List name" })).toBeVisible();
    await page.getByRole("textbox", { name: "Title" }).focus();
    await expectFocusCycles(page, "forward");
    await expectFocusCycles(page, "backward");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(opener).toBeFocused();
  });

  await test.step("a click on the backdrop closes it, a click inside doesn't", async () => {
    await opener.click();
    const dialog = page.getByRole("dialog", { name: "Add something" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("heading", { name: "Add something" }).click();
    await expect(dialog).toBeVisible();
    // The top-left corner is outside the dialog, which sits centered below a margin.
    await page.mouse.click(4, 4);
    await expect(dialog).toBeHidden();
  });
});

test("meal planning dialogs", async ({ freshMember: { page } }) => {
  await page.goto("/");
  await openMenu(page);
  await page.getByRole("button", { name: "Meal planning" }).click();
  await expect(page.getByRole("button", { name: SEEDED_RECIPE })).toBeVisible();

  await checkDialog(
    page,
    page.getByRole("button", { name: SEEDED_RECIPE }),
    SEEDED_RECIPE,
    page.getByRole("heading", { name: SEEDED_RECIPE }),
  );

  await checkDialog(
    page,
    page.getByRole("button", { name: "+ New recipe" }),
    "New recipe",
    page.getByRole("textbox", { name: "Recipe name" }),
  );

  await page.getByRole("button", { name: "Weekly Plan" }).click();
  await checkDialog(
    page,
    page.getByRole("button", { name: "Add a meal to Monday Breakfast" }),
    "Add to Mon · Breakfast",
    page.getByRole("heading", { name: "Add to Mon · Breakfast" }),
  );

  await test.step("deleting a recipe moves focus to + New recipe, since its card is gone", async () => {
    await page.getByRole("button", { name: "Recipes", exact: true }).click();
    await page.getByRole("button", { name: SEEDED_RECIPE }).focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: SEEDED_RECIPE });
    await dialog.getByRole("button", { name: "Delete" }).focus();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("button", { name: SEEDED_RECIPE })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "+ New recipe" })).toBeFocused();
  });
});

test("delete list confirmation", async ({ freshMember: { page, api } }) => {
  const bucket = await api.createBucket("Errands to delete");
  await api.createTodo({ title: "Return library books", bucketId: bucket.id });
  await page.goto("/");
  await openMenu(page);
  await page.locator(".sidebar-bucket-row", { hasText: bucket.name }).click();
  await expect(page.getByRole("heading", { level: 2, name: bucket.name })).toBeVisible();

  const opener = page.getByRole("button", { name: "Delete list" });
  const name = `Delete the list “${bucket.name}”?`;
  await checkDialog(page, opener, name, page.getByRole("dialog", { name }).getByRole("button", { name: "Cancel" }));

  await test.step("confirming deletes the list and moves focus to the Priorities title", async () => {
    await opener.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name });
    await dialog.getByRole("button", { name: "Delete list" }).focus();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    const title = page.getByRole("heading", { level: 2, name: "Priorities" });
    await expect(title).toBeFocused();
    await openMenu(page);
    await expect(page.locator(".sidebar-bucket-row", { hasText: bucket.name })).toHaveCount(0);
  });
});

test("clear completed confirmation", async ({ freshMember: { page, api } }) => {
  const bucket = await api.createBucket("Errands to clear");
  const done = await api.createTodo({ title: "Mail the card", bucketId: bucket.id });
  await api.createTodo({ title: "Water the plants", bucketId: bucket.id });
  await api.completeTodo(done.id);
  await page.goto("/");
  await openMenu(page);
  await page.locator(".sidebar-bucket-row", { hasText: bucket.name }).click();
  await expect(page.getByRole("heading", { level: 2, name: bucket.name })).toBeVisible();

  const opener = page.getByRole("button", { name: "Clear 1 completed task" });
  const name = "Clear 1 completed task?";
  await checkDialog(page, opener, name, page.getByRole("dialog", { name }).getByRole("button", { name: "Cancel" }));

  await test.step("confirming clears them and moves focus to the list's title, since Clear is gone", async () => {
    await opener.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name });
    await dialog.getByRole("button", { name: "Clear completed" }).focus();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("heading", { level: 2, name: bucket.name })).toBeFocused();
    await expect(page.getByRole("checkbox", { name: "Mail the card" })).toHaveCount(0);
  });
});
