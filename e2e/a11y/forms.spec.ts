import { expect, MEMBER_PASSWORD, openMenu, pressEnterOn, test, typeInto } from "../fixtures";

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
  await pressEnterOn(page, page.getByRole("button", { name: "+ New to-do" }));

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
    await typeInto(page, composer.getByRole("textbox", { name: "Notes" }), "Typed, not clicked");
  });

  await test.step("create a green bucket from the builder", async () => {
    await pressEnterOn(page, composer.getByRole("button", { name: "+ Create a new bucket" }));
    await typeInto(page, composer.getByRole("textbox", { name: "Bucket name" }), bucketName);
    const green = composer.getByRole("button", { name: "Green", exact: true });
    await pressEnterOn(page, green);
    await expect(green).toHaveAttribute("aria-pressed", "true");
    await pressEnterOn(page, composer.getByRole("button", { name: "Save bucket" }));

    // The builder closes; focus is on the select, which now shows the new bucket.
    const bucketSelect = composer.getByRole("combobox", { name: "Bucket" });
    await expect(bucketSelect).toBeFocused();
    await expect(bucketSelect.locator("option:checked")).toHaveText(bucketName);
  });

  await test.step("add the task", async () => {
    await pressEnterOn(page, composer.getByRole("button", { name: "Add task" }));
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
  await openMenu(page, { keyboard: true });
  await pressEnterOn(page, page.getByRole("button", { name: "+ New bucket" }));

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

  await test.step("two ingredients and a step", async () => {
    await typeInto(page, editor.getByRole("textbox", { name: "Ingredient 1 name" }), "Carrots");
    await typeInto(page, editor.getByRole("textbox", { name: "Ingredient 1 quantity" }), "3 each");
    await typeInto(page, editor.getByRole("textbox", { name: "Ingredient 1 store quantity" }), "1 bag");
    await typeInto(page, editor.getByRole("textbox", { name: "Ingredient 1 best store" }), "Kroger");

    await pressEnterOn(page, editor.getByRole("button", { name: "+ Add ingredient" }));
    // Focus moves into the new row.
    await expect(editor.getByRole("textbox", { name: "Ingredient 2 name" })).toBeFocused();
    await page.keyboard.type("Onion");
    await typeInto(page, editor.getByRole("textbox", { name: "Ingredient 2 quantity" }), "1 each");

    await typeInto(page, editor.getByRole("textbox", { name: "Step 1" }), "Chop everything");
  });

  await test.step("create it", async () => {
    await pressEnterOn(page, editor.getByRole("button", { name: "Create recipe" }));
    await expect(editor).toBeHidden();
  });

  await test.step("its viewer shows what was typed", async () => {
    await pressEnterOn(page, page.getByRole("button", { name: recipeName }));
    const viewer = page.getByRole("dialog", { name: recipeName });
    await expect(viewer).toContainText("serves 5");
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
