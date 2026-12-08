import { addDays, dayToIso, localDay } from "../../packages/shared/src/calendar";
import { SEEDED_RECIPE, expect, openMenu, test } from "../fixtures";
import { expectControlled } from "./update";

/**
 * The offline read-only mode (Phase 3 T6), on both projects, as a fresh
 * member (seeded recipes and this week's plan). The last-fetched lists render
 * behind the offline banner, every write is off, and coming back online
 * reloads them and turns writes back on. The rules per board are unit-tested
 * (apps/frontend/test/offlineControls.test.tsx).
 *
 * `context.setOffline` takes the page and its service worker offline, sets
 * `navigator.onLine` and fires `offline` and `online`, in both browsers.
 */

const BANNER_WITH_TIME = /^You're offline\. Showing your lists as of .+\. Changes are off until you reconnect\.$/;

test("offline, the last-fetched lists show read-only, and reconnecting turns writes back on", async ({
  freshMember: { page, api },
  unique,
}) => {
  const context = page.context();
  // Due tomorrow, so the Due date view lists it too.
  const task = await api.createTodo({
    title: unique("Flagged task"),
    isFlagged: true,
    dueDate: dayToIso(addDays(localDay(), 1)),
  });
  const announcer = page.getByTestId("announcer");
  const banner = page.getByText(/^You're offline\./);
  const newTodo = page.getByRole("button", { name: "+ Add", exact: true });

  await test.step("online: Priorities and the week's meal plan load, through the worker", async () => {
    await page.goto("/");
    await expectControlled(page);
    // The first load installed the worker; this one is cached through it.
    await page.reload();
    await expect(page.getByText(task.title)).toBeVisible();
    await openMenu(page);
    await page.getByRole("button", { name: "Meal planning" }).click();
    await page.getByRole("button", { name: "Weekly Plan" }).click();
    await expect(page.locator(".week-board .meal-chip").first()).toBeVisible();
  });

  await test.step("offline, a reload shows the banner with a time, the task and the planned week", async () => {
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
    await expect(banner).toHaveText(BANNER_WITH_TIME);
    await expect(page.getByText(task.title)).toBeVisible();
    await expect(newTodo).toBeDisabled();
    await expect(page.getByRole("checkbox", { name: task.title })).toBeDisabled();

    await openMenu(page);
    await page.getByRole("button", { name: "Meal planning" }).click();
    await page.getByRole("button", { name: "Weekly Plan" }).click();
    await expect(page.locator(".week-board .meal-chip").first()).toBeVisible();
    await expect(page.getByRole("button", { name: /^Add a meal to / }).first()).toBeDisabled();

    await page.getByRole("button", { name: "Recipes" }).click();
    await expect(page.getByRole("button", { name: SEEDED_RECIPE })).toBeVisible();
    await expect(page.getByRole("button", { name: "+ New recipe" })).toBeDisabled();

    await openMenu(page);
    await page.getByRole("button", { name: "Due date" }).click();
    await expect(page.getByRole("heading", { level: 2, name: "Due date" })).toBeVisible();
    await expect(page.getByRole("checkbox", { name: task.title })).toBeDisabled();
    // Every list came from the cache: no read failed.
    await expect(page.getByText("Connect to the internet to load this.")).toHaveCount(0);
  });

  await test.step("back online: announced, the banner goes, and writes are on", async () => {
    await context.setOffline(false);
    await expect(announcer).toHaveText("Back online");
    await expect(banner).toHaveCount(0);
    await openMenu(page);
    await page.getByRole("button", { name: "Priorities" }).click();
    await expect(newTodo).toBeEnabled();
  });

  await test.step("a composer opened before going offline keeps its draft, and can't save until back", async () => {
    const draft = unique("Drafted task");
    await newTodo.click();
    const dialog = page.getByRole("dialog", { name: "Add something" });
    await dialog.getByRole("textbox", { name: "Title" }).fill(draft);

    await context.setOffline(true);
    await expect(announcer).toHaveText("You're offline");
    await expect(dialog.getByRole("button", { name: "Add", exact: true })).toBeDisabled();
    await expect(dialog.getByRole("textbox", { name: "Title" })).toHaveValue(draft);

    await context.setOffline(false);
    await expect(announcer).toHaveText("Back online");
    await dialog.getByRole("button", { name: "Add", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(announcer).toHaveText(`${draft} added`);
    expect((await api.listTodos()).map((todo) => todo.title)).toContain(draft);
  });
});

test("offline and signed out, the sign-in page says to connect, and a sign-in says the same", async ({
  newContext,
}) => {
  const context = await newContext();
  const page = await context.newPage();
  const offlineText = "You're offline. Connect to the internet to sign in.";
  await page.goto("/");
  await expectControlled(page);

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  await expect(page.getByText(offlineText)).toBeVisible();
  await expect(page.getByText(/Unable to check your session|Failed to fetch|Load failed/)).toHaveCount(0);

  await page.getByRole("textbox", { name: "Email" }).fill("someone@example.com");
  await page.getByLabel("Password").fill("not a real password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText(offlineText)).toBeFocused();
});
