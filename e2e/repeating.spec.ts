import type { Page } from "@playwright/test";

import { addDays, dayToIso } from "../packages/shared/src/calendar";
import { expect, openMenu, test } from "./fixtures";

/**
 * Repeating tasks (Phase 4 T6): made from the composer, completed from the
 * Due date board, and moved from the edit dialog, one occurrence or the whole
 * series. Each spec holds the page's clock at its start, so a run that
 * crosses midnight still reads the day it started on as today.
 */

/** Today as the page sees it: its date input's form. */
function pageToday(page: Page): Promise<string> {
  return page.evaluate(() => {
    const now = new Date();
    return [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, "0"),
      String(now.getDate()).padStart(2, "0"),
    ].join("-");
  });
}

/** A day as a card shows it ("Dec 1"). */
function labelOf(page: Page, day: string): Promise<string> {
  return page.evaluate(
    (iso) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" }),
    dayToIso(day),
  );
}

async function openDueDate(page: Page) {
  await openMenu(page);
  await page.getByRole("button", { name: "Due date" }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Due date" })).toBeVisible();
}

function column(page: Page, name: string) {
  return page.locator(".column", { has: page.getByRole("heading", { level: 3, name }) });
}

const weekly = { freq: "weekly", interval: 1, byWeekday: null } as const;

test("a weekly task due today comes back under Upcoming a week on when it's completed", async ({
  freshMember: { page },
  unique,
}) => {
  const title = unique("Water plants");
  await page.clock.setFixedTime(new Date());
  await page.goto("/");
  const today = await pageToday(page);

  await test.step("make it weekly from the composer", async () => {
    await page.getByRole("button", { name: "+ Add", exact: true }).click();
    const composer = page.getByRole("dialog", { name: "Add something" });
    await composer.getByRole("textbox", { name: "Title" }).fill(title);
    const repeat = composer.getByRole("combobox", { name: "Repeat" });
    await repeat.selectOption({ label: "Weekly" });
    // A repeat needs a due date: today, and the field says so.
    await expect(composer.getByLabel("Due date")).toHaveValue(today);
    await expect(repeat).toHaveAccessibleDescription("Due date set to today: something that repeats needs one.");
    await composer.getByRole("button", { name: "Add", exact: true }).click();
    await expect(composer).toBeHidden();
  });

  await openDueDate(page);
  const card = column(page, "Today").locator("article", { hasText: title });
  await expect(card).toContainText("Weekly");

  await test.step("complete it", async () => {
    // Clicked, not check(): the box is checked once the server answers.
    await card.getByRole("checkbox").click();
    const nextWeek = await labelOf(page, addDays(today, 7));
    await expect(page.getByTestId("announcer")).toHaveText(`${title} completed. Next one due ${nextWeek}.`);
    const next = column(page, "Upcoming").locator("article", { hasText: title });
    await expect(next).toContainText(nextWeek);
    await expect(next).toContainText("Weekly");
  });
});

test("moving only this one keeps the series on its day; moving this and later ones moves the series", async ({
  freshMember: { page, api },
  unique,
}) => {
  await page.clock.setFixedTime(new Date());
  await page.goto("/");
  const today = await pageToday(page);
  const cases = [
    { title: unique("Only this one"), scope: "Change only this one", nextDay: addDays(today, 7) },
    { title: unique("This and later"), scope: "Change this and later ones", nextDay: addDays(today, 9) },
  ];
  for (const { title } of cases) {
    await api.createTodo({ title, dueDate: dayToIso(today), recurrence: weekly });
  }
  await page.reload();
  await openDueDate(page);

  for (const { title, scope, nextDay } of cases) {
    await test.step(scope, async () => {
      await column(page, "Today")
        .getByRole("button", { name: `Edit ${title}` })
        .click();
      const dialog = page.getByRole("dialog", { name: "Edit", exact: true });
      await dialog.getByLabel("Due date").fill(addDays(today, 2));
      const choice = dialog.getByRole("group", { name: "This repeats" });
      await expect(choice.getByRole("radio", { name: "Change only this one" })).toBeChecked();
      await choice.getByRole("radio", { name: scope }).check();
      await dialog.getByRole("button", { name: "Save changes" }).click();
      await expect(dialog).toBeHidden();

      const moved = column(page, "Upcoming").locator("article", { hasText: title });
      await expect(moved).toContainText(await labelOf(page, addDays(today, 2)));
      await moved.getByRole("checkbox").click();

      // Completed, it moves to Completed, and the next one is under Upcoming on the series' next day.
      await expect(column(page, "Completed").locator("article", { hasText: title })).toBeVisible();
      await expect(column(page, "Upcoming").locator("article", { hasText: title })).toContainText(
        await labelOf(page, nextDay),
      );
    });
  }
});
