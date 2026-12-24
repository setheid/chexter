import {
  cartGroupOf,
  cartRow,
  expectReview,
  generateCartWeek,
  planCartWeek,
  planUnconfirmedWeek,
  UNCONFIRMED,
} from "../cart";
import { expect, openMenu, pressEnterOn, SEEDED_INGREDIENT, SEEDED_RECIPE, tabKey, tabTo, test } from "../fixtures";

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
      page.getByRole("navigation", { name: "Lists", exact: true }).getByRole("button", { name: bucketName }),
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

test("check off tasks on a list, one after another, with the keyboard only", async ({ freshMember: { page, api } }) => {
  const bucket = await api.createBucket("Errands");
  for (const title of ["Return books", "Buy stamps", "Get a haircut"]) {
    await api.createTodo({ title, bucketId: bucket.id });
  }
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
  await openMenu(page, { keyboard: true });
  await pressEnterOn(
    page,
    page.getByRole("navigation", { name: "Lists", exact: true }).getByRole("button", { name: "Errands" }),
  );
  await expect(page.getByRole("heading", { level: 2, name: "Errands" })).toBeFocused();

  // Each one checked moves below Completed; focus stays where it was, on the next one to check.
  await tabTo(page, page.getByRole("checkbox", { name: "Return books" }));
  await page.keyboard.press("Space");
  await expect(page.getByRole("checkbox", { name: "Return books" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Buy stamps" })).toBeFocused();
  await page.keyboard.press("Space");
  await expect(page.getByRole("checkbox", { name: "Buy stamps" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Get a haircut" })).toBeFocused();
  await expect(page.getByRole("heading", { level: 3, name: "Completed (2)" })).toBeVisible();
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

  await test.step("Space checks off an item, and focus stays at its place in the list", async () => {
    const boxes = page.locator(".column-stack input[type='checkbox']");
    await tabTo(page, groceryItem);
    const place = await boxes.evaluateAll((all) => all.indexOf(document.activeElement as HTMLInputElement));
    await page.keyboard.press("Space");
    await expect(groceryItem).toBeChecked();
    await expect(announcer).toHaveText(`${SEEDED_INGREDIENT} completed`);
    // It moved below Completed; the box now in its place has focus, the next one to check off.
    await expect(page.getByRole("heading", { level: 3, name: "Completed (1)" })).toBeVisible();
    await expect(boxes.nth(place)).toBeFocused();
  });
});

test("sales on Meal planning: the store link, a recipe's deals, with the keyboard only", async ({
  freshMember: { page, api },
}) => {
  const band = page.getByRole("region", { name: "Good this week" });

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();

  await test.step("with no store, the line in the row's place opens Preferences", async () => {
    await openMenu(page, { keyboard: true });
    await pressEnterOn(page, page.getByRole("button", { name: "Meal planning" }));
    await expect(page.getByRole("heading", { level: 2, name: "Meal planning" })).toBeFocused();
    await pressEnterOn(page, page.getByRole("button", { name: "Choose your Kroger store in Preferences" }));
    await expect(page.getByRole("heading", { level: 2, name: "Preferences" })).toBeFocused();
    await expect(page.getByRole("region", { name: "Your Kroger store" })).toBeVisible();
  });

  // The store picker's own keyboard spec is in forms.spec.ts.
  await api.setKrogerStore("00000001");

  const row = band.getByRole("button", { name: new RegExp(SEEDED_RECIPE) });
  await test.step("back on Meal planning, a recipe in Good this week opens its details", async () => {
    await openMenu(page, { keyboard: true });
    await pressEnterOn(page, page.getByRole("button", { name: "Meal planning" }));
    await expect(row).toContainText("on sale");
    await pressEnterOn(page, row);
    await expect(page.getByRole("dialog", { name: SEEDED_RECIPE })).toBeVisible();
  });

  await test.step("the disclosure shows an ingredient's deals, and Escape returns to the row", async () => {
    const dialog = page.getByRole("dialog", { name: SEEDED_RECIPE });
    const toggle = dialog.getByRole("button", { name: new RegExp(`deals? for ${SEEDED_INGREDIENT}$`) });
    await pressEnterOn(page, toggle);
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(toggle).toBeFocused();
    await expect(dialog.locator(".deal").first()).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(row).toBeFocused();
  });
});

test("meal ideas: suggest, read one, pass on one, save one into the week, with the keyboard only", async ({
  freshMember: { page, api },
}) => {
  await api.setKrogerStore("00000001");
  const row = page.getByRole("region", { name: "Ideas for this week" });
  const cards = row.locator(".idea-card:not(.idea-placeholder)");

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();

  await test.step("Suggest meals; the heading takes focus while they're written", async () => {
    await openMenu(page, { keyboard: true });
    await pressEnterOn(page, page.getByRole("button", { name: "Meal planning" }));
    await pressEnterOn(page, row.getByRole("button", { name: "Suggest meals" }));
    await expect(row.getByRole("heading", { name: "Ideas for this week" })).toBeFocused();
    await expect(cards).toHaveCount(3);
  });

  const first = cards.nth(0);
  const firstTitle = (await first.getByRole("heading").textContent())!;
  await test.step("a title opens the details, and Escape returns to it", async () => {
    const title = first.getByRole("button", { name: firstTitle, exact: true });
    await pressEnterOn(page, title);
    const details = page.getByRole("dialog", { name: firstTitle });
    await expect(details).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(details).toBeHidden();
    await expect(title).toBeFocused();
  });

  await test.step("Not for me: an ingredient, then Undo takes focus", async () => {
    await pressEnterOn(page, first.getByRole("button", { name: `Not for me: ${firstTitle}` }));
    const dialog = page.getByRole("dialog", { name: "What's not for you?" });
    const ingredient = dialog.getByRole("radio", { name: "An ingredient" });
    await tabTo(page, ingredient);
    await page.keyboard.press("Space");
    await expect(ingredient).toBeChecked();
    const which = dialog.getByRole("group", { name: "Which one?" }).getByRole("radio").first();
    await tabTo(page, which);
    await page.keyboard.press("Space");
    await expect(which).toBeChecked();
    await pressEnterOn(page, dialog.getByRole("button", { name: "Done" }));
    await expect(dialog).toBeHidden();
    await expect(row.getByRole("button", { name: `Undo, show ${firstTitle} again` })).toBeFocused();
  });

  const second = cards.nth(1);
  const secondTitle = (await second.getByRole("heading").textContent())!;
  await test.step("Save, planned for Wednesday; focus returns to the card", async () => {
    await pressEnterOn(page, second.getByRole("button", { name: `Save ${secondTitle}` }));
    const editor = page.getByRole("dialog", { name: "Save idea as a recipe" });
    const plan = editor.getByRole("combobox", { name: "Also plan it for" });
    await tabTo(page, plan);
    await page.keyboard.type("W");
    await expect(plan).toHaveValue("wednesday");
    await pressEnterOn(page, editor.getByRole("button", { name: "Save recipe" }));
    await expect(editor).toBeHidden();
    await expect(second).toContainText("Saved · planned for Wednesday");
    await expect(second.getByRole("button", { name: secondTitle, exact: true })).toBeFocused();
  });
});

test("meal ideas in Preferences: forget a taste, allow a never again, and undo, with the keyboard only", async ({
  freshMember: { page, api },
}) => {
  // The seeded recipes on the meal plan are likes already; an idea passed on for good adds a never.
  const batch = await api.suggestMeals();
  const idea = batch.ideas[0]!;
  const ingredient = idea.mainIngredients[0]!;
  await api.ideaFeedback(batch.id, idea.id, {
    kind: "notForMe",
    reason: "ingredient",
    trait: ingredient.itemKey,
    never: true,
  });
  const learned = page.getByRole("region", { name: "Meal ideas" });
  const never = learned.getByRole("list", { name: "Never: ingredients" });

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
  await openMenu(page, { keyboard: true });
  await pressEnterOn(page, page.getByRole("button", { name: "Preferences" }));
  await expect(never).toBeVisible();

  await test.step("Forget a like: announced, and focus moves to the next chip", async () => {
    const likes = learned.getByRole("list", { name: "More of: ingredients" });
    const buttons = likes.getByRole("button");
    const second = (await buttons.nth(1).getAttribute("aria-label"))!;
    await pressEnterOn(page, buttons.first());
    await expect(page.getByTestId("announcer")).toContainText(/^Chexter forgot /);
    await expect(likes.getByRole("button", { name: second, exact: true })).toBeFocused();
  });

  await test.step("Allow the never again: its cluster's Undo takes focus once the chips are gone", async () => {
    const name = ingredient.name.toLowerCase();
    await pressEnterOn(page, never.getByRole("button", { name: `Allow ${name} again` }));
    await expect(page.getByTestId("announcer")).toContainText(
      `${name.charAt(0).toUpperCase()}${name.slice(1)} can be suggested again.`,
    );
    await expect(never).toBeHidden();
    await expect(learned.getByRole("button", { name: "Undo" })).toBeFocused();
  });

  await test.step("Undo: the chip comes back and takes focus", async () => {
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("announcer")).toContainText("Undone.");
    await expect(never.getByRole("button", { name: `Allow ${ingredient.name.toLowerCase()} again` })).toBeFocused();
  });
});

test("review a Kroger cart with the keyboard only", async ({ freshMember: { page, api } }) => {
  await planCartWeek(api);
  await generateCartWeek(api);
  const announcer = page.getByTestId("announcer");
  /** The line the focused control is in, by its title; null outside the lines. */
  const focusedLine = () =>
    page.evaluate(() => document.activeElement?.closest("[data-line-id]")?.querySelector("h4")?.textContent ?? null);

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();

  await test.step("Build Kroger cart from the Groceries list", async () => {
    await openMenu(page, { keyboard: true });
    await pressEnterOn(
      page,
      page.getByRole("navigation", { name: "Lists", exact: true }).getByRole("button", { name: /^Groceries/ }),
    );
    await expect(page.getByRole("heading", { level: 2, name: "Groceries" })).toBeFocused();
    await pressEnterOn(page, page.getByRole("button", { name: "Build Kroger cart" }));
    await expect(page.getByRole("heading", { level: 2, name: "Kroger cart" })).toBeFocused();
    await expectReview(page);
  });

  await test.step("switch to the cheaper option: focus goes on to the next line", async () => {
    await pressEnterOn(page, page.getByRole("button", { name: "Switch this time: Spaghetti" }));
    await expect(announcer).toContainText("Switched Spaghetti this time.");
    await expect.poll(() => cartGroupOf(page, "Spaghetti")).toBe("In your cart");
    await expect.poll(focusedLine).not.toBeNull();
    expect(await focusedLine()).not.toBe("Spaghetti");
  });

  await test.step("confirm the brand with Yes", async () => {
    await pressEnterOn(page, page.getByRole("button", { name: /^Yes, pick Meadowbrook/ }), { shift: true });
    await expect(announcer).toContainText("will be picked for your cart.");
    await expect.poll(() => cartGroupOf(page, "Chicken thighs")).toBe("In your cart");
  });

  const milk = cartRow(page, "Milk");

  await test.step("open Milk, and the stepper keeps focus as it counts", async () => {
    await pressEnterOn(page, milk.getByRole("button", { name: "Change Milk" }), { shift: true });
    // Open, it reads Close.
    await expect(milk.getByRole("button", { name: "Close Milk" })).toHaveAttribute("aria-expanded", "true");
    const more = milk.getByRole("button", { name: "More packages of Milk" });
    await pressEnterOn(page, more);
    await expect(announcer).toContainText(/^Milk: \d+\./);
    await expect(more).toBeFocused();
  });

  await test.step("Swap opens a dialog, Esc closes it, and focus returns to Swap", async () => {
    const swapButton = milk.getByRole("button", { name: "Swap Milk" });
    await pressEnterOn(page, swapButton);
    const dialog = page.getByRole("dialog", { name: "Swap Milk" });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(swapButton).toBeFocused();
  });

  await test.step("buy it elsewhere: the dialog closes, and focus goes on from the line as it folds away", async () => {
    await pressEnterOn(page, milk.getByRole("button", { name: "Buy elsewhere: Milk" }));
    const dialog = page.getByRole("dialog", { name: "Buy Milk elsewhere" });
    const store = dialog.getByRole("combobox", { name: "Store" });
    await expect(store).toBeFocused();
    await page.keyboard.type("Corner Market");
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    await expect(announcer).toContainText("Buying Milk at Corner Market.");
    await expect.poll(() => cartGroupOf(page, "Milk")).toBe("Skipped");
    await expect.poll(focusedLine).not.toBeNull();
    expect(await focusedLine()).not.toBe("Milk");
  });

  await test.step("skip the butter from its Change", async () => {
    const butter = cartRow(page, "Butter");
    await pressEnterOn(page, butter.getByRole("button", { name: "Change Butter" }), { shift: true });
    await pressEnterOn(page, butter.getByRole("button", { name: "Skip Butter", exact: true }));
    await expect(announcer).toContainText("Skipped Butter.");
    await expect.poll(() => cartGroupOf(page, "Butter")).toBe("Skipped");
    // Focus never drops to the page: it's on a control, whatever took the line's place.
    await page.keyboard.press(tabKey(page));
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY");
  });

  const title = page.getByRole("heading", { level: 2, name: "Kroger cart" });

  await test.step("discard the cart: its button goes with it, and focus goes to the page title", async () => {
    await pressEnterOn(page, page.getByRole("button", { name: "Discard cart" }));
    const dialog = page.getByRole("dialog", { name: "Discard this cart?" });
    await pressEnterOn(page, dialog.getByRole("button", { name: "Discard cart" }));
    await expect(page.getByText("Nothing to review. Build a cart from your Groceries list.")).toBeVisible();
    await expect(title).toBeFocused();
  });

  await test.step("build again from the empty cart: focus goes to the page title", async () => {
    await pressEnterOn(page, page.getByRole("button", { name: "Build Kroger cart" }));
    await expectReview(page);
    await expect(title).toBeFocused();
  });
});

test("connect Kroger, send a cart, recover from items it didn't confirm, and mark them done, with the keyboard only", async ({
  freshMember: { page, api },
}) => {
  await planUnconfirmedWeek(api);
  const announcer = page.getByTestId("announcer");
  const title = page.getByRole("heading", { level: 2, name: "Kroger cart" });
  const openGroceries = async (shift: boolean) => {
    const opened = await openMenu(page, { keyboard: true, shift });
    const lists = page.getByRole("navigation", { name: "Lists", exact: true });
    await pressEnterOn(page, lists.getByRole("button", { name: /^Groceries/ }), { shift: shift && !opened });
    await expect(page.getByRole("heading", { level: 2, name: "Groceries" })).toBeFocused();
  };

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();

  await test.step("build the cart, and connect from Send", async () => {
    await openGroceries(false);
    await pressEnterOn(page, page.getByRole("button", { name: "Build Kroger cart" }));
    await expectReview(page);
    await pressEnterOn(page, page.getByRole("button", { name: "Connect Kroger to send" }));
    await expect(page.getByRole("heading", { name: "Example Kroger sign-in (fake)" })).toBeVisible();
    await pressEnterOn(page, page.getByRole("link", { name: "Allow" }));
    await expect(title).toBeVisible();
    await expect(announcer).toHaveText("Kroger connected.");
    await expectReview(page);
  });

  await test.step("send: focus goes to the title, and the stop is announced", async () => {
    await pressEnterOn(page, page.getByRole("button", { name: "Send to Kroger cart (2 items)" }));
    await expect(page.getByRole("heading", { level: 3, name: "Kroger didn't confirm these 2 items" })).toBeVisible({
      timeout: 30_000,
    });
    await expect(announcer).toHaveText("Kroger didn't confirm these 2 items.");
    await expect(title).toBeFocused();
  });

  await test.step("Send these again asks first: focus starts on Cancel, and returns to the button", async () => {
    const again = page.getByRole("button", { name: "Send these again" });
    await pressEnterOn(page, again);
    const dialog = page.getByRole("dialog", { name: "Send these 2 items again?" });
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    await expect(again).toBeFocused();
  });

  await test.step("the crackers are in the Kroger cart: check them off on the Groceries list", async () => {
    await openGroceries(true);
    const crackers = page.locator("article", { hasText: UNCONFIRMED }).getByRole("checkbox");
    await tabTo(page, crackers);
    await page.keyboard.press("Space");
    await expect(announcer).toContainText(UNCONFIRMED);
    await expect
      .poll(async () => (await api.listTodos()).find((todo) => todo.title === UNCONFIRMED)?.status)
      .toBe("completed");
  });

  await test.step("the milk isn't: send it again, and it's added", async () => {
    const opened = await openMenu(page, { keyboard: true, shift: true });
    await pressEnterOn(
      page,
      page.getByRole("navigation", { name: "Views" }).getByRole("button", { name: "Kroger cart" }),
      { shift: !opened },
    );
    await expect(title).toBeFocused();
    await pressEnterOn(page, page.getByRole("button", { name: "Send it again" }));
    const dialog = page.getByRole("dialog", { name: "Send this item again?" });
    await pressEnterOn(page, dialog.getByRole("button", { name: "Send again" }));
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("heading", { level: 3, name: "Added 1 item to your Kroger cart" })).toBeVisible({
      timeout: 30_000,
    });
    await expect(announcer).toHaveText("Added 1 item to your Kroger cart.");
    await expect(title).toBeFocused();
  });

  await test.step("mark it done", async () => {
    await pressEnterOn(page, page.getByRole("button", { name: "Mark these done" }));
    await expect(announcer).toHaveText("Marked 1 item done on your Groceries list.");
    await expect(title).toBeFocused();
    expect((await api.listTodos()).find((todo) => todo.title === "Milk")?.status).toBe("completed");
  });
});
