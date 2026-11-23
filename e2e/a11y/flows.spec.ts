import { expect, openMenu, pressEnterOn, SEEDED_INGREDIENT, SEEDED_RECIPE, tabTo, test } from "../fixtures";

/**
 * The flows that aren't a form: flagging a task from its bucket, adding a
 * meal to a slot, generating the shopping list and checking off one of its
 * items. Each is reached with Tab and pressed with Enter (Space for a
 * checkbox), on both projects, and each result is checked where a screen
 * reader user would hear it: the announcer, and where focus lands.
 */

test("flag a task from its bucket, with the keyboard only", async ({ adminPage: page, api, unique }) => {
  const [bucketName, title] = [unique("Bucket"), unique("Task")];
  const bucket = await api.createBucket(bucketName);
  const todo = await api.createTodo({ title, bucketId: bucket.id });

  const announcer = page.getByTestId("announcer");
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();

  await test.step("open the bucket from the sidebar", async () => {
    await openMenu(page, { keyboard: true });
    await pressEnterOn(
      page,
      page.getByRole("navigation", { name: "Buckets" }).getByRole("button", { name: bucketName }),
    );
    await expect(page.getByRole("heading", { level: 2, name: bucketName })).toBeFocused();
  });

  const card = page.locator("article", { hasText: title });

  await test.step("Prioritize it", async () => {
    await pressEnterOn(page, card.getByRole("button", { name: "Prioritize", exact: true }));
    await expect(announcer).toHaveText(`${title} flagged`);
    // The same button, renamed: focus stays on it.
    await expect(card.getByRole("button", { name: "Unprioritize", exact: true })).toBeFocused();
  });

  await test.step("it is on Priorities", async () => {
    // The sidebar comes before the bucket's cards: Shift+Tab back to it. In
    // the narrow layout, back to the Menu button, then on into the drawer.
    const opened = await openMenu(page, { keyboard: true, shift: true });
    await pressEnterOn(
      page,
      page.getByRole("navigation", { name: "Views" }).getByRole("button", { name: "Priorities" }),
      { shift: !opened },
    );
    await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeFocused();
    await expect(page.locator("article.todo-card", { hasText: title })).toBeVisible();
  });

  expect((await api.listTodos()).find((candidate) => candidate.id === todo.id)?.isFlagged).toBe(true);

  // The admin is shared: take the task off Priorities so later specs start from the list they expect.
  await api.flagTodo(todo.id, false);
});

test("plan a meal, generate the shopping list, check off an item, with the keyboard only", async ({
  freshMember: { page },
}) => {
  const announcer = page.getByTestId("announcer");
  const addToSundayLunch = page.getByRole("button", { name: "Add a meal to Sunday Lunch" });

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();

  await test.step("open the Weekly Plan", async () => {
    await openMenu(page, { keyboard: true });
    await pressEnterOn(page, page.getByRole("button", { name: "Meal planning" }));
    await expect(page.getByRole("heading", { level: 2, name: "Meal planning" })).toBeFocused();
    await pressEnterOn(page, page.getByRole("button", { name: "Weekly Plan" }));
    await expect(addToSundayLunch).toBeVisible();
  });

  await test.step("add a recipe to Sunday lunch", async () => {
    await pressEnterOn(page, addToSundayLunch);
    const picker = page.getByRole("dialog", { name: "Add to Sun · Lunch" });
    await expect(picker).toBeVisible();
    await pressEnterOn(page, picker.getByRole("button", { name: SEEDED_RECIPE }));
    await expect(picker).toBeHidden();
    await expect(announcer).toHaveText(`Added ${SEEDED_RECIPE} to Sunday Lunch`);
    // Focus returns to the slot's add button.
    await expect(addToSundayLunch).toBeFocused();
    await expect(page.getByRole("button", { name: `Remove ${SEEDED_RECIPE} from Sunday Lunch` })).toBeVisible();
  });

  await test.step("generate the shopping list", async () => {
    // Forward, round the end of the page: the tabs come before the plan's slots, but WebKit's
    // Shift+Tab out of the "Week of" date input between them drops focus to the body.
    await pressEnterOn(page, page.getByRole("button", { name: "Shopping List" }));
    await pressEnterOn(page, page.getByRole("button", { name: "Generate shopping list" }));
    await expect(announcer).toHaveText(/^Shopping list generated: \d+ items? in Groceries$/);
  });

  const groceryItem = page.locator("article", { hasText: SEEDED_INGREDIENT }).getByRole("checkbox");

  await test.step("go to the Groceries list", async () => {
    await pressEnterOn(page, page.getByRole("button", { name: "Go to Groceries List" }));
    await expect(page.getByRole("heading", { level: 2, name: "Groceries" })).toBeFocused();
  });

  await test.step("Space checks off an item", async () => {
    await tabTo(page, groceryItem);
    await page.keyboard.press("Space");
    await expect(groceryItem).toBeChecked();
    await expect(announcer).toHaveText(`${SEEDED_INGREDIENT} completed`);
    await expect(groceryItem).toBeFocused();
  });
});
