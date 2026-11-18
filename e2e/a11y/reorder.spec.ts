import type { Page } from "@playwright/test";

import { expect, tabKey, test } from "../fixtures";

/**
 * Priorities can be reordered without a mouse or drag and drop: each card's
 * Move up / Move down buttons, reached with Tab and pressed with Enter. Focus
 * stays on the pressed button after a move, so pressing Enter again keeps
 * moving the same task, and each move is announced. Runs on both projects,
 * so the same path is checked under the phone layout.
 *
 * A fresh member, so the Priorities list holds only this spec's tasks.
 */

/** Presses Tab until the focused element is the button named `name`. */
async function tabTo(page: Page, name: string): Promise<void> {
  const key = tabKey(page);
  for (let presses = 0; presses < 60; presses++) {
    if (await page.getByRole("button", { name, exact: true }).evaluate((button) => button === document.activeElement)) {
      return;
    }
    await page.keyboard.press(key);
  }
  throw new Error(`Tab never reached the "${name}" button`);
}

test("reorder Priorities with Tab and Enter only; the order survives a reload", async ({ freshMember, unique }) => {
  const { page, api } = freshMember;
  const [first, second, third] = [unique("First"), unique("Second"), unique("Third")];
  for (const title of [first, second, third]) {
    await api.createTodo({ title, isFlagged: true });
  }

  const cards = page.locator("article.todo-card");
  const announcer = page.getByTestId("announcer");
  const expectOrder = (titles: string[]) => expect(cards).toHaveText(titles.map((title) => new RegExp(title)));

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
  await expectOrder([first, second, third]);

  await test.step("Enter twice on the third task's Move up takes it to the top", async () => {
    await tabTo(page, `Move "${third}" up`);
    await page.keyboard.press("Enter");
    await expectOrder([first, third, second]);
    await expect(announcer).toHaveText(`Moved ${third} to position 2 of 3`);
    // Focus is still on the button, now on the card's new place in the list.
    await expect(page.getByRole("button", { name: `Move "${third}" up` })).toBeFocused();

    await page.keyboard.press("Enter");
    await expectOrder([third, first, second]);
    await expect(announcer).toHaveText(`Moved ${third} to position 1 of 3`);
    // At the top, Move up is disabled; focus goes to the same card's Move down.
    await expect(page.getByRole("button", { name: `Move "${third}" up` })).toBeDisabled();
    await expect(page.getByRole("button", { name: `Move "${third}" down` })).toBeFocused();
  });

  await test.step("Tab on to the last task's Move up and press Enter", async () => {
    await tabTo(page, `Move "${second}" up`);
    await page.keyboard.press("Enter");
    await expectOrder([third, second, first]);
    await expect(announcer).toHaveText(`Moved ${second} to position 2 of 3`);
  });

  await test.step("a failed save puts the card back, keeps focus on the button and says so", async () => {
    await page.route("**/api/todos/reorder", (route) => route.fulfill({ status: 500, json: { message: "Down" } }));
    // Every change to the announcer from here on. An announcement empties the
    // region in the same render that fills the alert, so a failure announced
    // there too would show up here by the time the alert has its text.
    const announcerChanges = await announcer.evaluateHandle((region) => {
      const changes: string[] = [];
      new MutationObserver(() => changes.push(region.textContent ?? "")).observe(region, {
        childList: true,
        characterData: true,
        subtree: true,
      });
      return changes;
    });
    // Focus is still on the second task's Move up, pressed in the last step.
    await page.keyboard.press("Enter");
    // Said once, by the alert banner; the announcer is left alone.
    await expect(page.getByRole("alert")).toHaveText("Down");
    await expectOrder([third, second, first]);
    expect(await announcerChanges.evaluate((changes) => changes)).toEqual([]);
    await expect(page.getByRole("button", { name: `Move "${second}" up` })).toBeFocused();
    await page.unroute("**/api/todos/reorder");
  });

  await test.step("after a reload the new order is still there", async () => {
    // The last move's announcement comes once its save returned, so the order is stored.
    await page.reload();
    await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
    await expectOrder([third, second, first]);
    await expect(page.getByRole("button", { name: `Move "${first}" down` })).toBeDisabled();
  });
});
