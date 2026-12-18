import {
  expect,
  MEMBER_PASSWORD,
  FAKE_RECEIPT_ROWS,
  offerRepeatOnComplete,
  openMenu,
  pressEnterOn,
  RECEIPT_IMAGES,
  tabKey,
  tabTo,
  test,
  typeInto,
} from "../fixtures";

/**
 * Signup and sign-in, the composer, the sidebar's bucket form and the recipe
 * editor, filled and submitted with Tab, typing and Enter only, on both
 * projects. Each one is first submitted empty, to check that the error is on
 * the field and focus is there to hear it. What was saved is checked through
 * the API, the recipe's own viewer, or, for signup and sign-in, the sidebar's
 * "Signed in as" line and where focus lands.
 */

test("composer: a task in a new bucket, with the keyboard only", async ({ adminPage: page, api, unique }) => {
  const [title, bucketName] = [unique("Task"), unique("Bucket")];

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
  await pressEnterOn(page, page.getByRole("button", { name: "+ Add", exact: true }));

  // Its name says which list it adds to, so it changes below.
  const composer = page.getByRole("dialog");
  const task = composer.getByRole("textbox", { name: "Title" });

  await test.step("Enter with no task says so on the field", async () => {
    await expect(composer).toHaveAccessibleName("Add something");
    await expect(task).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(composer.getByText("Enter a title")).toBeVisible();
    await expect(task).toHaveAttribute("aria-invalid", "true");
    await expect(task).toBeFocused();
  });

  await test.step("type the task and notes", async () => {
    await page.keyboard.type(title);
    await typeInto(page, composer.getByRole("textbox", { name: "Notes" }), "Typed, not clicked");
  });

  await test.step("create a green bucket from the builder", async () => {
    await pressEnterOn(page, composer.getByRole("button", { name: "+ New list" }));
    await typeInto(page, composer.getByRole("textbox", { name: "List name" }), bucketName);
    const green = composer.getByRole("button", { name: "Green", exact: true });
    await pressEnterOn(page, green);
    await expect(green).toHaveAttribute("aria-pressed", "true");
    await pressEnterOn(page, composer.getByRole("button", { name: "Save list" }));

    // The builder closes; focus is on the select, which now shows the new bucket.
    const bucketSelect = composer.getByRole("combobox", { name: "List", exact: true });
    await expect(bucketSelect).toBeFocused();
    await expect(bucketSelect.locator("option:checked")).toHaveText(bucketName);
    await expect(composer).toHaveAccessibleName(`Add to ${bucketName}`);
  });

  await test.step("add the task", async () => {
    await pressEnterOn(page, composer.getByRole("button", { name: "Add", exact: true }));
    await expect(composer).toBeHidden();
  });

  const bucket = (await api.listBuckets()).find((candidate) => candidate.name === bucketName);
  expect(bucket?.color).toBe("#22C55E");
  const todo = (await api.listTodos()).find((candidate) => candidate.title === title);
  expect(todo).toMatchObject({ notes: "Typed, not clicked", bucketId: bucket?.id });
});

test("repeating task: create, edit, repeat and scope, with the keyboard only", async ({
  freshMember: { page, api },
  unique,
}) => {
  const title = unique("Water plants");
  const announcer = page.getByTestId("announcer");
  await page.clock.setFixedTime(new Date());
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();

  await test.step("a weekly task: choosing the repeat sets the due date", async () => {
    await pressEnterOn(page, page.getByRole("button", { name: "+ Add", exact: true }));
    const composer = page.getByRole("dialog", { name: "Add something" });
    await expect(composer.getByRole("textbox", { name: "Title" })).toBeFocused();
    await page.keyboard.type(title);
    const repeat = composer.getByRole("combobox", { name: "Repeat" });
    await tabTo(page, repeat);
    // Typing a letter picks the first option it starts.
    await page.keyboard.type("W");
    await expect(repeat).toHaveValue("weekly");
    await expect(repeat).toHaveAccessibleDescription("Due date set to today: something that repeats needs one.");
    await pressEnterOn(page, composer.getByRole("button", { name: "Add", exact: true }));
    await expect(composer).toBeHidden();
    await expect(announcer).toHaveText(`${title} added`);
  });

  const created = (await api.listTodos()).find((todo) => todo.title === title);
  expect(created?.recurrence).toMatchObject({ freq: "weekly", interval: 1, byWeekday: null });

  const dialog = page.getByRole("dialog", { name: "Edit", exact: true });
  async function openEdit() {
    await pressEnterOn(page, page.getByRole("button", { name: `Edit ${title}` }));
    await expect(dialog.getByRole("textbox", { name: "Title" })).toBeFocused();
  }

  await test.step("open it from the Due date board", async () => {
    await openMenu(page, { keyboard: true, shift: true });
    await pressEnterOn(page, page.getByRole("navigation", { name: "Views" }).getByRole("button", { name: "Due date" }));
    await expect(page.getByRole("heading", { level: 2, name: "Due date" })).toBeFocused();
    await openEdit();
  });

  await test.step("move this and later ones", async () => {
    const due = dialog.getByLabel("Due date");
    await tabTo(page, due);
    // A date field's arrows step the part with focus.
    await page.keyboard.press("ArrowUp");
    await expect(due).not.toHaveValue(created?.recurrence?.anchor ?? "");
    const choice = dialog.getByRole("group", { name: "This repeats" });
    const onlyThis = choice.getByRole("radio", { name: "Change only this one" });
    await expect(onlyThis).toBeChecked();
    await tabTo(page, onlyThis);
    await page.keyboard.press("ArrowDown");
    await expect(choice.getByRole("radio", { name: "Change this and later ones" })).toBeChecked();
    await pressEnterOn(page, dialog.getByRole("button", { name: "Save changes" }));
    await expect(dialog).toBeHidden();
    await expect(announcer).toHaveText(`${title} saved`);
    // The card moved to Upcoming; focus is on its Edit button there, not lost.
    await expect(page.getByRole("button", { name: `Edit ${title}` })).toBeFocused();
  });

  const moved = (await api.listTodos()).find((todo) => todo.title === title);
  expect(moved?.recurrence?.anchor).not.toBe(created?.recurrence?.anchor);
  expect(moved?.recurrence?.anchor).toBe(moved?.dueDate?.slice(0, 10));

  await test.step("make it every 2 weeks on Monday and Thursday", async () => {
    await openEdit();
    await tabTo(page, dialog.getByRole("combobox", { name: "Repeat" }));
    await page.keyboard.type("C");
    const every = dialog.getByRole("spinbutton", { name: "Every" });
    await tabTo(page, every);
    await page.keyboard.press("Backspace");
    await page.keyboard.type("2");
    const days = dialog.getByRole("group", { name: "On these days" });
    for (const day of ["Mon", "Thu"]) {
      await tabTo(page, days.getByRole("checkbox", { name: day }));
      await page.keyboard.press("Space");
    }
    await pressEnterOn(page, dialog.getByRole("button", { name: "Save changes" }));
    await expect(dialog).toBeHidden();
  });

  const custom = (await api.listTodos()).find((todo) => todo.title === title);
  expect(custom?.recurrence).toMatchObject({ freq: "weekly", interval: 2, byWeekday: [1, 4] });
  await expect(page.locator("article", { hasText: title })).toContainText("Every 2 weeks on Mon, Thu");
});

test("edit dialog: a task moved out of the view leaves focus on the page's title", async ({
  freshMember: { page, api },
  unique,
}) => {
  const [title, bucketName] = [unique("Task"), unique("Bucket")];
  const bucket = await api.createBucket(bucketName);
  await api.createTodo({ title, bucketId: bucket.id });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
  await openMenu(page, { keyboard: true });
  await pressEnterOn(
    page,
    page.getByRole("navigation", { name: "Lists", exact: true }).getByRole("button", { name: bucketName }),
  );
  const heading = page.getByRole("heading", { level: 2, name: bucketName });
  await expect(heading).toBeFocused();

  await pressEnterOn(page, page.getByRole("button", { name: `Edit ${title}` }));
  const dialog = page.getByRole("dialog", { name: "Edit", exact: true });
  const bucketSelect = dialog.getByRole("combobox", { name: "List", exact: true });
  await tabTo(page, bucketSelect);
  // Typing a letter picks the first option it starts.
  await page.keyboard.type("N");
  await expect(bucketSelect.locator("option:checked")).toHaveText("Not on a list");
  await pressEnterOn(page, dialog.getByRole("button", { name: "Save changes" }));
  await expect(dialog).toBeHidden();

  // The card left the bucket, and its Edit button with it; focus isn't lost on <body>.
  await expect(page.locator("article", { hasText: title })).toHaveCount(0);
  await expect(heading).toBeFocused();
});

test("edit dialog: where you buy a Groceries item, with the keyboard only", async ({
  freshMember: { page, api },
  unique,
}) => {
  const title = unique("Paper towels");
  // A week with no meals makes only the Groceries bucket.
  const { bucketId } = await api.generateShoppingList("2030-01-07T00:00:00.000Z");
  await api.createTodo({ title, bucketId });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
  await openMenu(page, { keyboard: true });
  await pressEnterOn(
    page,
    page.getByRole("navigation", { name: "Lists", exact: true }).getByRole("button", { name: "Groceries" }),
  );
  await expect(page.getByRole("heading", { level: 2, name: "Groceries" })).toBeFocused();
  const card = page.locator("article", { hasText: title });

  await test.step("type a store and save", async () => {
    await pressEnterOn(page, page.getByRole("button", { name: `Edit ${title}` }));
    const dialog = page.getByRole("dialog", { name: "Edit", exact: true });
    const store = dialog.getByRole("combobox", { name: "Where you buy it" });
    await typeInto(page, store, "Costco");
    // Enter in a text field submits the form.
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("announcer")).toHaveText(`${title}: bought at Costco from now on`);
    await expect(page.getByRole("button", { name: `Edit ${title}` })).toBeFocused();
  });

  await expect(card).toContainText("At Costco");
  const settings = await api.listItemSettings();
  expect(settings.filter((setting) => setting.store === "Costco")).toHaveLength(1);
});

test("preferences: shopping defaults and a product rule, with the keyboard only", async ({
  freshMember: { page, api },
}) => {
  const announcer = page.getByTestId("announcer");
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();

  await test.step("open Preferences", async () => {
    await openMenu(page, { keyboard: true });
    await pressEnterOn(
      page,
      page.getByRole("navigation", { name: "Views" }).getByRole("button", { name: "Preferences" }),
    );
    await expect(page.getByRole("heading", { level: 2, name: "Preferences" })).toBeFocused();
  });

  await test.step("save the shopping defaults", async () => {
    const noPreference = page.getByRole("radio", { name: "No preference" });
    await tabTo(page, noPreference);
    // Arrows move through a radio group.
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("radio", { name: "Store brand" })).toBeChecked();
    await typeInto(page, page.getByRole("spinbutton", { name: "Default servings" }), "4");
    await pressEnterOn(page, page.getByRole("button", { name: "Save", exact: true }));
    await expect(announcer).toHaveText("Preferences saved");
  });

  const dialog = page.getByRole("dialog", { name: "Add a rule" });
  await test.step("Save rule with nothing chosen says what's missing", async () => {
    await pressEnterOn(page, page.getByRole("button", { name: "Add a rule" }));
    const type = dialog.getByRole("combobox", { name: "Product type" });
    await expect(type).toBeFocused();
    await pressEnterOn(page, dialog.getByRole("button", { name: "Save rule" }));
    await expect(type).toBeFocused();
    await expect(type).toHaveAttribute("aria-invalid", "true");
  });

  await test.step("add Pasta: always gluten-free, avoid Kraft", async () => {
    await page.keyboard.type("Pasta");
    await tabTo(page, dialog.getByRole("group", { name: "Always" }).getByRole("checkbox", { name: "gluten-free" }));
    await page.keyboard.press("Space");
    await typeInto(page, dialog.getByRole("textbox", { name: "Brands to avoid" }), "Kraft");
    await pressEnterOn(page, dialog.getByRole("button", { name: "Save rule" }));
    await expect(dialog).toBeHidden();
    await expect(announcer).toHaveText("Rule for Pasta saved");
  });

  const profile = (await (await api.request.get("/api/profile")).json()) as Record<string, unknown>;
  expect(profile).toMatchObject({
    defaultQualityTier: "storeBrand",
    servingsDefault: 4,
    productTypeRules: [{ productTypeKey: "pasta", require: ["glutenFree"], avoidBrands: ["Kraft"] }],
  });
});

test("Kroger store: search, choose and remove, with the keyboard only", async ({ freshMember: { page, api } }) => {
  const announcer = page.getByTestId("announcer");
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();

  await test.step("open Preferences", async () => {
    await openMenu(page, { keyboard: true });
    await pressEnterOn(
      page,
      page.getByRole("navigation", { name: "Views" }).getByRole("button", { name: "Preferences" }),
    );
    await expect(page.getByRole("heading", { level: 2, name: "Preferences" })).toBeFocused();
  });

  const section = page.getByRole("region", { name: "Your Kroger store" });
  const dialog = page.getByRole("dialog", { name: "Choose your Kroger store" });
  const zip = dialog.getByRole("textbox", { name: "ZIP code" });

  await test.step("a short ZIP says what's wrong, with focus on the field", async () => {
    await pressEnterOn(page, section.getByRole("button", { name: "Choose a store" }));
    await expect(zip).toBeFocused();
    await page.keyboard.type("0000");
    // Enter in the field submits the search.
    await page.keyboard.press("Enter");
    await expect(zip).toBeFocused();
    await expect(zip).toHaveAttribute("aria-invalid", "true");
    await expect(zip).toHaveAccessibleDescription(/Enter a 5-digit ZIP code/);
  });

  await test.step("search 00001 and choose Sampleville by its own button", async () => {
    await page.keyboard.type("1");
    await page.keyboard.press("Enter");
    await expect(announcer).toHaveText("3 stores found");
    await pressEnterOn(page, dialog.getByRole("button", { name: "Use this store Example Market Sampleville" }));
    await expect(dialog).toBeHidden();
    await expect(announcer).toHaveText("Your store is now Example Market Sampleville");
    // Back on the button that opened the picker, which now says Change store.
    await expect(section.getByRole("button", { name: "Change store" })).toBeFocused();
    await expect(section).toContainText("Example Market Sampleville");
  });

  await test.step("Esc closes the picker, back on Change store", async () => {
    await page.keyboard.press("Enter");
    await expect(zip).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(section.getByRole("button", { name: "Change store" })).toBeFocused();
  });

  await test.step("remove it, and focus moves to Choose a store", async () => {
    await pressEnterOn(page, section.getByRole("button", { name: "Remove" }));
    await expect(announcer).toHaveText("Store removed");
    await expect(section.getByRole("button", { name: "Choose a store" })).toBeFocused();
  });

  const profile = (await (await api.request.get("/api/profile")).json()) as { krogerLocationId: string | null };
  expect(profile.krogerLocationId).toBeNull();
});

test("purchase history: add a purchase and set where it's bought, with the keyboard only", async ({
  freshMember: { page, api },
}) => {
  const announcer = page.getByTestId("announcer");
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();

  await test.step("open Purchase history", async () => {
    await openMenu(page, { keyboard: true });
    await pressEnterOn(
      page,
      page.getByRole("navigation", { name: "Views" }).getByRole("button", { name: "Purchase history" }),
    );
    await expect(page.getByRole("heading", { level: 2, name: "Purchase history" })).toBeFocused();
  });

  const add = page.getByRole("dialog", { name: "Add a purchase" });
  const name = add.getByRole("combobox", { name: /What you bought/ });
  await test.step("Add purchase with no name says what's missing", async () => {
    await pressEnterOn(page, page.getByRole("button", { name: "Add a purchase" }));
    await expect(name).toBeFocused();
    await pressEnterOn(page, add.getByRole("button", { name: "Add purchase" }));
    await expect(name).toBeFocused();
    await expect(name).toHaveAttribute("aria-invalid", "true");
  });

  await test.step("add oat milk", async () => {
    await page.keyboard.type("Oat milk");
    await typeInto(page, add.getByRole("textbox", { name: "Brand (optional)" }), "Oatly");
    await pressEnterOn(page, add.getByRole("button", { name: "Add purchase" }));
    await expect(add).toBeHidden();
    await expect(announcer).toHaveText("Added a purchase of Oat milk");
  });

  const row = page.getByRole("button", { name: /^Oat milk/ });
  await test.step("open it, type a store and save with Enter", async () => {
    await pressEnterOn(page, row);
    const details = page.getByRole("dialog", { name: "Oat milk" });
    await expect(details.getByRole("textbox", { name: "Name" })).toBeFocused();
    await typeInto(page, details.getByRole("combobox", { name: "Where you buy it" }), "Costco");
    // Enter in a text field submits the form.
    await page.keyboard.press("Enter");
    await expect(details).toBeHidden();
    await expect(announcer).toHaveText("Oat milk saved");
    await expect(row).toBeFocused();
    await expect(row).toContainText("at Costco");
  });

  await test.step("Esc closes the dialog and returns to the row", async () => {
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog", { name: "Oat milk" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Oat milk" })).toBeHidden();
    await expect(row).toBeFocused();
  });

  expect(await api.listItemSettings()).toContainEqual(
    expect.objectContaining({ itemKey: "oat milk", store: "Costco" }),
  );
});

test("purchase history: rate a product for the Kroger cart, with the keyboard only", async ({
  freshMember: { page, api },
}) => {
  // The fake catalog's 2% milk, bought with its code (Phase 7 T3).
  await api.addPurchaseOf("Milk", "0000000000052", { brand: "Kroger", rawText: "Kroger® 2% Reduced Fat Milk" });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
  await openMenu(page, { keyboard: true });
  await pressEnterOn(
    page,
    page.getByRole("navigation", { name: "Views" }).getByRole("button", { name: "Purchase history" }),
  );
  await expect(page.getByRole("heading", { level: 2, name: "Purchase history" })).toBeFocused();

  const row = page.getByRole("button", { name: /^Milk/ });
  const details = page.getByRole("dialog", { name: "Milk" });
  const pick = details.getByRole("button", { name: "Pick Kroger® 2% Reduced Fat Milk for my cart", exact: true });
  const never = details.getByRole("button", {
    name: "Don't pick Kroger® 2% Reduced Fat Milk for my cart",
    exact: true,
  });

  await test.step("approve it with Space; focus stays on the button", async () => {
    await pressEnterOn(page, row);
    await expect(details.getByRole("textbox", { name: "Name" })).toBeFocused();
    await tabTo(page, pick);
    await page.keyboard.press("Space");
    await expect(pick).toHaveAttribute("aria-pressed", "true");
    await expect(pick).toBeFocused();
  });

  await test.step("never pick it, with Enter", async () => {
    await pressEnterOn(page, never);
    await expect(never).toHaveAttribute("aria-pressed", "true");
    await expect(pick).toHaveAttribute("aria-pressed", "false");
    await expect(never).toBeFocused();
  });

  await test.step("Esc closes the dialog and returns to the row", async () => {
    await page.keyboard.press("Escape");
    await expect(details).toBeHidden();
    await expect(row).toBeFocused();
  });

  await expect
    .poll(async () => (await api.listItemSettings()).find((setting) => setting.itemKey === "milk")?.products)
    .toEqual([expect.objectContaining({ upc: "0000000000052", status: "rejected" })]);
});

test("purchase history: combine a suggested pair and keep another apart, with the keyboard only", async ({
  freshMember: { page, api },
}) => {
  for (const name of ["Chicken breast", "Chix breast bnls", "Brown eggs", "Example Farms brown eggs"]) {
    await api.addPurchase(name);
  }
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
  await openMenu(page, { keyboard: true });
  await pressEnterOn(
    page,
    page.getByRole("navigation", { name: "Views" }).getByRole("button", { name: "Purchase history" }),
  );
  await expect(page.getByRole("heading", { level: 2, name: "Purchase history" })).toBeFocused();

  const find = page.getByRole("button", { name: "Find items to combine" });
  const dialog = page.getByRole("dialog", { name: "Items to combine" });
  const pairs = dialog.getByRole("list", { name: "Items that may be the same" });
  await test.step("open the suggestions", async () => {
    await pressEnterOn(page, find);
    await expect(pairs.getByRole("listitem")).toHaveCount(2);
  });

  await test.step("Combine moves focus to its Undo, and Undo back to Combine", async () => {
    const combine = pairs.getByRole("button", { name: "Combine Chix breast bnls into Chicken breast" });
    await pressEnterOn(page, combine);
    const undo = pairs.getByRole("button", { name: "Undo combining Chix breast bnls into Chicken breast" });
    await expect(undo).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(combine).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(undo).toBeFocused();
  });

  await test.step("Not the same on the next pair", async () => {
    await pressEnterOn(
      page,
      pairs.getByRole("button", { name: "Not the same: Example Farms brown eggs and Brown eggs" }),
    );
    await expect(
      pairs.getByRole("button", { name: "Undo keeping Example Farms brown eggs and Brown eggs apart" }),
    ).toBeFocused();
    await expect(dialog.getByRole("status").first()).toHaveText("That's every suggestion.");
  });

  await test.step("Done closes the dialog and returns to the button", async () => {
    await pressEnterOn(page, dialog.getByRole("button", { name: "Done" }));
    await expect(dialog).toBeHidden();
    await expect(find).toBeFocused();
    await expect(page.getByRole("button", { name: /^Chicken breast/ })).toContainText("Bought 2×");
  });

  expect(await api.listItemSettings()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ itemKey: "chix breast bnl", mergeInto: "chicken breast" }),
      expect.objectContaining({ itemKey: "example farms brown egg", distinctFrom: ["brown egg"] }),
    ]),
  );
});

test("purchase history: add from the common items and a pasted receipt, with the keyboard only", async ({
  freshMember: { page, api },
}) => {
  const announcer = page.getByTestId("announcer");
  const list = page.getByRole("dialog", { name: "Add several" });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
  await openMenu(page, { keyboard: true });
  await pressEnterOn(
    page,
    page.getByRole("navigation", { name: "Views" }).getByRole("button", { name: "Purchase history" }),
  );
  await expect(page.getByRole("heading", { level: 2, name: "Purchase history" })).toBeFocused();

  await test.step("tick eggs with Space, give a brand, add with Enter", async () => {
    await pressEnterOn(page, page.getByRole("button", { name: "Start from common items" }));
    const eggs = list.getByRole("checkbox", { name: "Eggs", exact: true });
    await expect(eggs).toBeFocused();
    await page.keyboard.press("Space");
    await expect(eggs).toBeChecked();
    await typeInto(page, list.getByRole("textbox", { name: "Brand of Eggs (optional)" }), "Simple Truth");
    // Enter in a text field submits the list.
    await page.keyboard.press("Enter");
    await expect(list).toBeHidden();
    await expect(announcer).toHaveText("Added 1 purchase");
  });

  await test.step("from the toolbar, arrow to the receipt tab and read a pasted receipt", async () => {
    await pressEnterOn(page, page.getByRole("button", { name: "Add several" }));
    await expect(list.getByRole("checkbox", { name: "Eggs in your history" })).toBeFocused();
    await tabTo(page, list.getByRole("tab", { name: "Common items" }), { shift: true });
    await page.keyboard.press("ArrowRight");
    await expect(list.getByRole("tab", { name: "Paste a receipt" })).toBeFocused();
    await typeInto(
      page,
      list.getByRole("textbox", { name: "Receipt text" }),
      "LEMONS 3.98\n2 @ 1.99\nKRO VITAMIN D MILK 3.79",
    );
    await pressEnterOn(page, list.getByRole("button", { name: "Read the receipt" }));
    await expect(list.getByRole("textbox", { name: "Name for LEMONS 3.98" })).toBeFocused();
  });

  await test.step("fix the first name and add with Enter", async () => {
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("Meyer lemons");
    await page.keyboard.press("Enter");
    await expect(list).toBeHidden();
    await expect(announcer).toHaveText("Added 2 purchases from the receipt");
  });

  await test.step("Esc closes it without adding", async () => {
    await pressEnterOn(page, page.getByRole("button", { name: "Add several" }));
    await expect(list).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(list).toBeHidden();
    await expect(page.getByRole("button", { name: "Add several" })).toBeFocused();
  });

  expect(await api.listPurchaseItems()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ itemKey: "egg", totalPurchases: 1 }),
      expect.objectContaining({ itemKey: "meyer lemon", displayName: "Meyer lemons", totalPurchases: 1 }),
      expect.objectContaining({ itemKey: "whole milk", totalPurchases: 1 }),
    ]),
  );
});

test("purchase history: read a receipt's photos, with the keyboard only", async ({ freshMember: { page, api } }) => {
  const announcer = page.getByTestId("announcer");
  const list = page.getByRole("dialog", { name: "Add several" });
  const chooser = list.getByLabel(/^Choose (more )?photos$/);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
  await openMenu(page, { keyboard: true });
  await pressEnterOn(
    page,
    page.getByRole("navigation", { name: "Views" }).getByRole("button", { name: "Purchase history" }),
  );
  await expect(page.getByRole("heading", { level: 2, name: "Purchase history" })).toBeFocused();

  await test.step("arrow from the first tab round to Photo, and Tab to the choose button", async () => {
    await pressEnterOn(page, page.getByRole("button", { name: "Start from common items" }));
    await tabTo(page, list.getByRole("tab", { name: "Common items" }), { shift: true });
    await page.keyboard.press("ArrowLeft");
    await expect(list.getByRole("tab", { name: "Photo" })).toBeFocused();
    await page.keyboard.press(tabKey(page));
    await expect(chooser).toBeFocused();
  });

  await test.step("Space opens the chooser; two photos are chosen", async () => {
    const opened = page.waitForEvent("filechooser");
    await page.keyboard.press("Space");
    await (await opened).setFiles([RECEIPT_IMAGES.paper, RECEIPT_IMAGES.order]);
    await expect(list.getByRole("list", { name: "Chosen photos" }).getByRole("img")).toHaveCount(2);
  });

  await test.step("Remove the second with Enter: focus goes to the first's Remove", async () => {
    await tabTo(page, list.getByRole("button", { name: "Remove part 2" }));
    await page.keyboard.press("Enter");
    await expect(list.getByRole("button", { name: "Remove part 1" })).toBeFocused();
    await expect(list.getByRole("img")).toHaveCount(1);
  });

  await test.step("read it with Enter: focus goes to the first row's name", async () => {
    await tabTo(page, list.getByRole("button", { name: "Read receipt" }));
    await page.keyboard.press("Enter");
    await expect(list.getByRole("textbox", { name: `Name for ${FAKE_RECEIPT_ROWS[0]}` })).toBeFocused();
  });

  await test.step("fix the first name and add with Enter", async () => {
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("Milk");
    await page.keyboard.press("Enter");
    await expect(list).toBeHidden();
    await expect(announcer).toHaveText("Added 4 purchases from the receipt");
  });

  expect(await api.listPurchaseItems()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ itemKey: "milk", displayName: "Milk", totalPurchases: 1 }),
      expect.objectContaining({ itemKey: "banana", totalPurchases: 1 }),
    ]),
  );
});

test.describe(() => {
  // The offer is added by page.route, which in WebKit misses requests from a
  // page the service worker controls.
  test.use({ serviceWorkers: "block" });

  test("repeat suggestion: make a task repeat, with the keyboard only", async ({
    freshMember: { page, api },
    unique,
  }) => {
    const title = unique("Water plants");
    const announcer = page.getByTestId("announcer");
    await api.createTodo({ title, isFlagged: true });
    await offerRepeatOnComplete(page, title);
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
    const checkbox = page.locator("article", { hasText: title }).getByRole("checkbox");
    const bar = page.getByRole("region", { name: "Repeat suggestion" });

    await test.step("complete it: the offer shows, and focus stays on the task", async () => {
      await tabTo(page, checkbox);
      await page.keyboard.press("Space");
      await expect(bar).toBeVisible();
      await expect(announcer).toContainText(`Make it repeat weekly?`);
      await expect(checkbox).toBeFocused();
    });

    await test.step("back to the bar: Make it repeat", async () => {
      await pressEnterOn(page, bar.getByRole("button", { name: "Make it repeat" }), { shift: true });
      await expect(bar).toBeHidden();
      await expect(announcer).toContainText(`${title} repeats weekly.`);
      // The bar went with the button: focus is on the page's title, not lost.
      await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeFocused();
    });

    const repeating = (await api.listTodos()).filter((todo) => todo.title === title && todo.recurrence !== null);
    expect(repeating).toHaveLength(1);
  });
});

test("sidebar: a new bucket, with the keyboard only", async ({ adminPage: page, unique }) => {
  const bucketName = unique("Bucket");

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
  await openMenu(page, { keyboard: true });
  await pressEnterOn(page, page.getByRole("button", { name: "+ New list" }));

  const name = page.getByRole("textbox", { name: "List name" });
  await expect(name).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Enter a list name")).toBeVisible();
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
  await openMenu(page, { keyboard: true });
  await pressEnterOn(page, page.getByRole("button", { name: "Meal planning" }));
  await pressEnterOn(page, page.getByRole("button", { name: "+ New recipe" }));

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
    await pressEnterOn(page, editor.getByRole("button", { name: "More servings" }));
    await expect(editor.getByRole("group", { name: "Serves" }).locator("output")).toHaveText("5");
  });

  await test.step("a cuisine", async () => {
    const cuisine = editor.getByRole("combobox", { name: "Cuisine" });
    await tabTo(page, cuisine);
    // Typing a letter picks the first option it starts.
    await page.keyboard.type("K");
    await expect(cuisine).toHaveValue("korean");
  });

  await test.step("two ingredients and a step", async () => {
    await typeInto(page, editor.getByRole("textbox", { name: "Ingredient 1 name" }), "Carrots");
    await typeInto(page, editor.getByRole("textbox", { name: "Ingredient 1 Recipe amount" }), "3 each");
    await typeInto(page, editor.getByRole("textbox", { name: "Ingredient 1 Amount to buy" }), "1 bag");

    await pressEnterOn(page, editor.getByRole("button", { name: "+ Add ingredient" }));
    // Focus moves into the new row.
    await expect(editor.getByRole("textbox", { name: "Ingredient 2 name" })).toBeFocused();
    await page.keyboard.type("Onion");
    await typeInto(page, editor.getByRole("textbox", { name: "Ingredient 2 Recipe amount" }), "1 each");

    await typeInto(page, editor.getByRole("textbox", { name: "Step 1" }), "Chop everything");
  });

  await test.step("create it", async () => {
    await pressEnterOn(page, editor.getByRole("button", { name: "Create recipe" }));
    await expect(editor).toBeHidden();
  });

  await test.step("its viewer shows what was typed", async () => {
    await pressEnterOn(page, page.getByRole("button", { name: recipeName }));
    const viewer = page.getByRole("dialog", { name: recipeName });
    await expect(viewer).toHaveAccessibleDescription("Meal · Korean · serves 5");
    for (const text of ["Carrots", "1 bag", "Onion", "1 each", "Chop everything"]) {
      await expect(viewer).toContainText(text);
    }
    await page.keyboard.press("Escape");
    await expect(viewer).toBeHidden();
  });
});

test("signup from an invite, log out, sign back in, with the keyboard only", async ({ api, newContext, unique }) => {
  const email = `${unique("keyboard").replace(/\W+/g, "-")}@example.com`;
  const displayName = unique("Keyboard");
  const invite = await api.createInvite();
  const page = await (await newContext()).newPage();

  await test.step("signup: Enter with nothing filled in says so, on the first field", async () => {
    await page.goto(invite.url);
    // The invite checks out, and focus moves to the form's heading.
    await expect(page.getByRole("heading", { level: 1, name: "Create your account" })).toBeFocused();
    await pressEnterOn(page, page.getByRole("button", { name: "Create account" }));
    await expect(page.getByText("Enter your email address")).toBeVisible();
    await expect(page.getByText("Enter a display name")).toBeVisible();
    await expect(page.getByText("Enter a password")).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Email" })).toBeFocused();
  });

  await test.step("signup: fill it in, Enter in the last field", async () => {
    await page.keyboard.type(email);
    await typeInto(page, page.getByRole("textbox", { name: "Display name" }), displayName);
    await typeInto(page, page.getByLabel("Password"), MEMBER_PASSWORD);
    await page.keyboard.press("Enter");
    // The signup form is gone; focus is on the title of the page that replaced it.
    await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeFocused();
    // In the narrow layout the name is in the drawer: back from the title to the Menu button.
    await openMenu(page, { keyboard: true, shift: true });
    await expect(page.getByText(`Signed in as ${displayName}`)).toBeVisible();
  });

  await test.step("log out", async () => {
    await pressEnterOn(page, page.getByRole("button", { name: "Log out" }));
    await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  });

  const signInEmail = page.getByRole("textbox", { name: "Email" });
  const signInPassword = page.getByLabel("Password");

  await test.step("sign in: Enter with nothing filled in says so, on the first field", async () => {
    await pressEnterOn(page, page.getByRole("button", { name: "Sign in" }));
    await expect(page.getByText("Enter your email address")).toBeVisible();
    await expect(page.getByText("Enter your password")).toBeVisible();
    await expect(signInEmail).toBeFocused();
  });

  await test.step("sign in: a wrong password puts focus on the form's error", async () => {
    await page.keyboard.type(email);
    await typeInto(page, signInPassword, "not the password");
    await page.keyboard.press("Enter");
    const formError = page.locator("#login-form-error");
    await expect(formError).toBeFocused();
    await expect(formError).not.toBeEmpty();
    await expect(signInPassword).toHaveValue("");
  });

  await test.step("sign in: the right password", async () => {
    await typeInto(page, signInPassword, MEMBER_PASSWORD);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
    await openMenu(page);
    await expect(page.getByText(`Signed in as ${displayName}`)).toBeVisible();
  });
});
