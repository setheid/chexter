import type { Page } from "@playwright/test";

import { addDays, dayToIso, localDay } from "../packages/shared/src/calendar";
import { expect, offerRepeatOnComplete, tapOrClick, test, type Api } from "./fixtures";

/**
 * Repeat suggestions (Phase 4 T10): a completion that makes a regular cadence
 * offers to make the task repeat, and nothing repeats until the user says
 * yes. The offer is added to a real completion's answer (the cadence itself
 * is the backend's tests'); everything after it goes through the real API.
 * Task titles are invented.
 */

// The offer is added by page.route, which in WebKit stops seeing even the
// worker's pass-through POSTs once the service worker controls the page.
test.use({ serviceWorkers: "block" });

/** Opens Priorities with a flagged task titled `title` on it. */
async function openWithTask(page: Page, api: Api, title: string) {
  await api.createTodo({ title, isFlagged: true });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
  return page.locator("article", { hasText: title });
}

/** The user's saved "don't ask again" titles. */
async function dismissals(page: Page): Promise<string[]> {
  const response = await page.request.get("/api/profile");
  return ((await response.json()) as { recurrenceDismissals: string[] }).recurrenceDismissals;
}

test("a regular task is offered as a repeating one, and Make it repeat makes it weekly", async ({
  freshMember: { page, api },
  unique,
}) => {
  const title = unique("Water plants");
  const card = await openWithTask(page, api, title);
  const bar = page.getByRole("region", { name: "Repeat suggestion" });
  const nextDue = dayToIso(addDays(localDay(), 7));

  await test.step("completing it shows the offer, read out once and never focused", async () => {
    await offerRepeatOnComplete(page, title);
    await tapOrClick(card.getByRole("checkbox"));
    await expect(bar).toHaveText(
      new RegExp(`^You've done "${title}" every week lately\\. Make it repeat weekly\\?Make it repeatNot now`),
    );
    await expect(page.getByTestId("announcer")).toHaveText(
      `${title} completed. You've done "${title}" every week lately. Make it repeat weekly?`,
    );
    expect(await bar.evaluate((region) => region.contains(document.activeElement))).toBe(false);
  });

  await test.step("nothing repeats until it's accepted", async () => {
    const todos = (await api.listTodos()).filter((todo) => todo.title === title);
    expect(todos.map(({ status, recurrence }) => [status, recurrence])).toEqual([["completed", null]]);
  });

  await test.step("Make it repeat creates the next task, weekly", async () => {
    await tapOrClick(bar.getByRole("button", { name: "Make it repeat" }));
    await expect(bar).toBeHidden();
    await expect(page.getByTestId("announcer")).toHaveText(
      new RegExp(`^${title} repeats weekly\\. Next one due \\w+ \\d+\\.$`),
    );
    const next = (await api.listTodos()).find((todo) => todo.title === title && todo.status === "active");
    expect(next).toMatchObject({
      dueDate: nextDue,
      isFlagged: true,
      recurrence: { freq: "weekly", interval: 1, byWeekday: null },
    });
    await expect(page.locator("article", { hasText: title }).filter({ hasText: "Weekly" })).toBeVisible();
  });
});

test("Not now closes the offer; Don't ask again keeps the title from being offered", async ({
  freshMember: { page, api },
  unique,
}) => {
  const title = unique("Take out the bins");
  const card = await openWithTask(page, api, title);
  const bar = page.getByRole("region", { name: "Repeat suggestion" });
  const checkbox = card.getByRole("checkbox");

  await offerRepeatOnComplete(page, title);

  await test.step("Not now", async () => {
    await tapOrClick(checkbox);
    await tapOrClick(bar.getByRole("button", { name: "Not now" }));
    await expect(bar).toBeHidden();
    expect(await dismissals(page)).toEqual([]);
  });

  await test.step("reopen and complete it again: Don't ask again", async () => {
    await tapOrClick(checkbox);
    await expect(checkbox).not.toBeChecked();
    await tapOrClick(checkbox);
    await tapOrClick(bar.getByRole("button", { name: "Don't ask again" }));
    await expect(bar).toBeHidden();
    await expect(page.getByTestId("announcer")).toHaveText(`Won't suggest repeating ${title} again`);
    expect(await dismissals(page)).toEqual([title.toLowerCase()]);
  });

  expect((await api.listTodos()).filter((todo) => todo.recurrence !== null)).toEqual([]);
});
