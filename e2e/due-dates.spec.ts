import { expect, openMenu, test } from "./fixtures";

/*
 * A due date is a calendar day. Before Phase 4 T1, a task due today read as
 * yesterday's date and "Overdue" anywhere west of UTC, because the stored UTC
 * midnight was read in local time. Chicago is 6 hours behind UTC in November
 * (5 in summer), so it shows the bug at any hour.
 */
test.use({ timezoneId: "America/Chicago" });

test("in Chicago, a task due today shows under Today with today's date", async ({ adminPage: page, unique }) => {
  const title = unique("Due today");
  // Hold the page's clock at this instant (its timers still run), so a run
  // that crosses Chicago midnight still reads the day it typed as today.
  await page.clock.setFixedTime(new Date());
  await page.goto("/");

  // Today as the page sees it: its date input's value and its card label.
  const today = await page.evaluate(() => {
    const now = new Date();
    return {
      day: [
        now.getFullYear(),
        String(now.getMonth() + 1).padStart(2, "0"),
        String(now.getDate()).padStart(2, "0"),
      ].join("-"),
      label: now.toLocaleDateString(undefined, { month: "short", day: "numeric" }),
    };
  });

  await page.getByRole("button", { name: "+ Add", exact: true }).click();
  const composer = page.getByRole("dialog");
  await composer.getByLabel("Title").fill(title);
  await composer.getByLabel("Due date").fill(today.day);
  await composer.getByRole("button", { name: "Add", exact: true }).click();
  await expect(composer).toBeHidden();

  await openMenu(page);
  await page.getByRole("button", { name: "Due date" }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Due date" })).toBeVisible();

  const todayColumn = page.locator(".column", { has: page.getByRole("heading", { level: 3, name: "Today" }) });
  const card = todayColumn.locator("article", { hasText: title });
  await expect(card).toBeVisible();
  await expect(card).toContainText(today.label);
  const overdueColumn = page.locator(".column", { has: page.getByRole("heading", { level: 3, name: "Overdue" }) });
  await expect(overdueColumn.locator("article", { hasText: title })).toHaveCount(0);
});
