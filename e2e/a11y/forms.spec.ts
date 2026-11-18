import type { Locator, Page } from "@playwright/test";

import { expect, tabKey, test } from "../fixtures";

/**
 * The composer, the sidebar's bucket form and the recipe editor, filled and
 * submitted with Tab, typing and Enter only, on both projects. Each one is
 * first submitted empty, to check that the error is on the field and focus
 * is there to hear it. What was saved is checked through the API or the
 * recipe's own viewer.
 */

/** Presses Tab until `target` has focus. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  const key = tabKey(page);
  for (let presses = 0; presses < 80; presses++) {
    if (await target.evaluate((element) => element === document.activeElement)) {
      return;
    }
    await page.keyboard.press(key);
  }
  throw new Error(`Tab never reached ${target.toString()}`);
}

/** Tabs to `target`, presses Enter. */
async function press(page: Page, target: Locator): Promise<void> {
  await tabTo(page, target);
  await page.keyboard.press("Enter");
}

/** Tabs to `target`, types `text`. */
async function fill(page: Page, target: Locator, text: string): Promise<void> {
  await tabTo(page, target);
  await page.keyboard.type(text);
}

test("composer: a task in a new bucket, with the keyboard only", async ({ adminPage: page, api, unique }) => {
  const [title, bucketName] = [unique("Task"), unique("Bucket")];

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
  await press(page, page.getByRole("button", { name: "+ New to-do" }));

  const composer = page.getByRole("dialog", { name: "Create a task" });
  const task = composer.getByRole("textbox", { name: "Task" });

  await test.step("Enter with no task says so on the field", async () => {
    await expect(task).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(composer.getByText("Enter a task")).toBeVisible();
    await expect(task).toHaveAttribute("aria-invalid", "true");
    await expect(task).toBeFocused();
  });

  await test.step("type the task and notes", async () => {
    await page.keyboard.type(title);
    await fill(page, composer.getByRole("textbox", { name: "Notes" }), "Typed, not clicked");
  });

  await test.step("create a green bucket from the builder", async () => {
    await press(page, composer.getByRole("button", { name: "+ Create a new bucket" }));
    await fill(page, composer.getByRole("textbox", { name: "Bucket name" }), bucketName);
    const green = composer.getByRole("button", { name: "Green", exact: true });
    await press(page, green);
    await expect(green).toHaveAttribute("aria-pressed", "true");
    await press(page, composer.getByRole("button", { name: "Save bucket" }));

    // The builder closes; focus is on the select, which now shows the new bucket.
    const bucketSelect = composer.getByRole("combobox", { name: "Bucket" });
    await expect(bucketSelect).toBeFocused();
    await expect(bucketSelect.locator("option:checked")).toHaveText(bucketName);
  });

  await test.step("add the task", async () => {
    await press(page, composer.getByRole("button", { name: "Add task" }));
    await expect(composer).toBeHidden();
  });

  const bucket = (await api.listBuckets()).find((candidate) => candidate.name === bucketName);
  expect(bucket?.color).toBe("#22C55E");
  const todo = (await api.listTodos()).find((candidate) => candidate.title === title);
  expect(todo).toMatchObject({ notes: "Typed, not clicked", bucketId: bucket?.id });
});

test("sidebar: a new bucket, with the keyboard only", async ({ adminPage: page, unique }) => {
  const bucketName = unique("Bucket");

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
  await press(page, page.getByRole("button", { name: "+ New bucket" }));

  const name = page.getByRole("textbox", { name: "Bucket name" });
  await expect(name).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Enter a bucket name")).toBeVisible();
  await expect(name).toBeFocused();

  await page.keyboard.type(bucketName);
  await page.keyboard.press("Enter");
  // Saving opens the new bucket.
  await expect(page.getByRole("heading", { level: 2, name: bucketName })).toBeFocused();
});

test("recipe editor: a new recipe, with the keyboard only", async ({ adminPage: page, unique }) => {
  const recipeName = unique("Recipe");

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
  await press(page, page.getByRole("button", { name: "Meal planning" }));
  await press(page, page.getByRole("button", { name: "+ New recipe" }));

  const editor = page.getByRole("dialog", { name: "New recipe" });
  const name = editor.getByRole("textbox", { name: "Recipe name" });

  await test.step("Enter with no name says so on the field", async () => {
    await expect(name).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(editor.getByText("Enter a recipe name")).toBeVisible();
    await expect(name).toBeFocused();
    await page.keyboard.type(recipeName);
  });

  await test.step("one more serving", async () => {
    await press(page, editor.getByRole("button", { name: "More servings" }));
    await expect(editor.getByRole("group", { name: "Serves" }).locator("output")).toHaveText("5");
  });

  await test.step("two ingredients and a step", async () => {
    await fill(page, editor.getByRole("textbox", { name: "Ingredient 1 name" }), "Carrots");
    await fill(page, editor.getByRole("textbox", { name: "Ingredient 1 quantity" }), "3 each");
    await fill(page, editor.getByRole("textbox", { name: "Ingredient 1 store quantity" }), "1 bag");
    await fill(page, editor.getByRole("textbox", { name: "Ingredient 1 best store" }), "Kroger");

    await press(page, editor.getByRole("button", { name: "+ Add ingredient" }));
    // Focus moves into the new row.
    await expect(editor.getByRole("textbox", { name: "Ingredient 2 name" })).toBeFocused();
    await page.keyboard.type("Onion");
    await fill(page, editor.getByRole("textbox", { name: "Ingredient 2 quantity" }), "1 each");

    await fill(page, editor.getByRole("textbox", { name: "Step 1" }), "Chop everything");
  });

  await test.step("create it", async () => {
    await press(page, editor.getByRole("button", { name: "Create recipe" }));
    await expect(editor).toBeHidden();
  });

  await test.step("its viewer shows what was typed", async () => {
    await press(page, page.getByRole("button", { name: recipeName }));
    const viewer = page.getByRole("dialog", { name: recipeName });
    await expect(viewer).toContainText("serves 5");
    for (const text of ["Carrots", "1 bag", "Onion", "1 each", "Chop everything"]) {
      await expect(viewer).toContainText(text);
    }
    await page.keyboard.press("Escape");
    await expect(viewer).toBeHidden();
  });
});
