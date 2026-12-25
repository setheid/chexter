import { CART_STORE, expectReview, sendCart, signInToKroger } from "./cart";
import {
  chooseStore,
  clickPastRateLimit,
  expect,
  MEMBER_PASSWORD,
  openMenu,
  openPreferences,
  SEEDED_INGREDIENT,
  SEEDED_RECIPE,
  test,
} from "./fixtures";

// The meal ideas' GET is polled, and between polls the service worker could answer it from its cache with an older
// batch (still writing, or not yet saved), as meal-ideas.spec.ts notes. The reload checks below are about what the
// server kept, too. The worker itself is covered by e2e/pwa.
test.use({ serviceWorkers: "block" });

/**
 * The enhancement plan's end-to-end smoke: an admin invites someone, they sign
 * up and use every feature once, and all of it survives a reload. Phase 4
 * added a repeating task and Purchase history. Phase 5 added a Kroger store,
 * chosen in Preferences, whose sales mark a seeded recipe in Meal planning.
 * Phase 6 added meal ideas: three from the fake model, one saved as a recipe.
 * Phase 7 added the Kroger cart: the week's list built into one, and sent
 * through the fake's sign-in to its cart.
 */
test("invite, sign up, and use every feature; everything survives a reload", async ({
  adminPage,
  newContext,
  unique,
}) => {
  // Every feature once, meal ideas' and the cart's polling included, is more than the default 30 seconds on a slow runner.
  test.slow();
  const email = `${unique("smoke").replace(/\W+/g, "-")}@example.com`;
  const displayName = unique("Smoke");
  const bucketName = unique("Bucket");
  const firstTask = unique("First task");
  const secondTask = unique("Second task");
  const weeklyTask = unique("Weekly task");

  await test.step("admin creates and copies an invite link", async () => {
    await adminPage.goto("/");
    await openMenu(adminPage);
    await adminPage.getByRole("button", { name: "Invites" }).click();
    // The specs before this one make about ten invites, so this one can land past the 10-a-minute limit.
    const inviteLink = adminPage.getByLabel("Invite link");
    await clickPastRateLimit(test.info(), adminPage.getByRole("button", { name: "Create invite" }), inviteLink);
    await expect(inviteLink).toHaveValue(/\/signup#invite=/);
    await adminPage.getByRole("button", { name: "Copy link" }).click();
    // Either outcome leaves the link ready to copy; which one depends on the browser's clipboard permission.
    // The panel's own status, not the app-wide announcer outside <main>.
    await expect(adminPage.getByRole("main").getByRole("status")).toHaveText(/Copied|Couldn't copy automatically/);
  });
  const inviteUrl = await adminPage.getByLabel("Invite link").inputValue();

  const page = await (await newContext()).newPage();

  await test.step("the invitee opens the link and signs up", async () => {
    await page.goto(inviteUrl);
    await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Display name").fill(displayName);
    await page.getByLabel("Password").fill(MEMBER_PASSWORD);
    const signedIn = page.getByRole("heading", { level: 1, name: "Chexter" });
    // Signup has the same 10-a-minute limit.
    await clickPastRateLimit(test.info(), page.getByRole("button", { name: "Create account" }), signedIn);
    await expect(signedIn).toBeVisible();
    await openMenu(page);
    await expect(page.getByText(`Signed in as ${displayName}`)).toBeVisible();
  });

  await test.step("create a bucket from the sidebar", async () => {
    await openMenu(page);
    await page.getByRole("button", { name: "+ New list" }).click();
    await page.getByRole("textbox", { name: "List name" }).fill(bucketName);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("heading", { level: 2, name: bucketName })).toBeVisible();
  });

  for (const title of [firstTask, secondTask]) {
    await test.step(`create "${title}" from the composer and prioritize it`, async () => {
      await page.getByRole("button", { name: "+ Add", exact: true }).click();
      // From the list's page it goes on that list, the dialog says so, and Title is the only field.
      const composer = page.getByRole("dialog", { name: `Add to ${bucketName}` });
      const task = composer.getByRole("textbox", { name: "Title" });
      await expect(composer.getByRole("combobox")).toHaveCount(0);
      await task.fill(title);
      await composer.getByRole("button", { name: "Add", exact: true }).click();
      await expect(composer).toBeHidden();

      const card = page.locator("article", { hasText: title });
      await card.getByRole("button", { name: "Prioritize", exact: true }).click();
      await expect(card.getByRole("button", { name: "Unprioritize", exact: true })).toBeVisible();
    });
  }

  const nextWeekly = page.locator("article.todo-card:not(.completed)", { hasText: weeklyTask });

  await test.step("complete a weekly task, and the next one appears", async () => {
    await page.getByRole("button", { name: "+ Add", exact: true }).click();
    const composer = page.getByRole("dialog");
    await composer.getByLabel("Title").fill(weeklyTask);
    // More options shows the rest, with the list already chosen.
    await composer.getByRole("button", { name: "+ More options" }).click();
    await expect(composer.getByRole("textbox", { name: "Notes" })).toBeFocused();
    await expect(composer.getByRole("combobox", { name: "List", exact: true }).locator("option:checked")).toHaveText(
      bucketName,
    );
    // Weekly sets the due date to today when there is none.
    await composer.getByRole("combobox", { name: "Repeat" }).selectOption({ label: "Weekly" });
    await composer.getByRole("button", { name: "Add", exact: true }).click();
    await expect(composer).toBeHidden();

    const weekly = page.locator("article", { hasText: weeklyTask });
    await expect(weekly).toHaveCount(1);
    await weekly.getByRole("checkbox").click();
    // A week on from today; the date itself is the repeating spec's to check.
    await expect(page.getByTestId("announcer")).toHaveText(new RegExp(`^${weeklyTask} completed\\. Next one due `));
    await expect(page.locator("article.completed", { hasText: weeklyTask }).getByRole("checkbox")).toBeChecked();
    await expect(nextWeekly).toContainText("Weekly");
    await expect(nextWeekly.getByRole("checkbox")).not.toBeChecked();
  });

  await test.step("reorder Priorities so the second task comes first", async () => {
    await openMenu(page);
    await page.getByRole("button", { name: "Priorities" }).click();
    await expect(page.locator("article.todo-card")).toHaveText([new RegExp(firstTask), new RegExp(secondTask)]);
    // The Move buttons are the reorder path that works on touch as well as with a mouse or keyboard.
    await page.getByRole("button", { name: `Move "${secondTask}" up` }).click();
    await expect(page.getByTestId("announcer")).toHaveText(`Moved ${secondTask} to position 1 of 2`);
    await expect(page.locator("article.todo-card")).toHaveText([new RegExp(secondTask), new RegExp(firstTask)]);
  });

  await test.step("choose a Kroger store in Preferences", async () => {
    await openPreferences(page);
    // A store of the fake adapter's (e2e runs KROGER_MODE=fake), where chicken thighs are on sale.
    await chooseStore(page, CART_STORE);
  });

  const seededRecipeCard = page.locator(".recipe-card").filter({ hasText: SEEDED_RECIPE });

  await test.step("Meal planning marks a recipe's ingredient on sale at that store", async () => {
    await openMenu(page);
    await page.getByRole("button", { name: "Meal planning" }).click();
    // The count depends on the fake catalog; that there is one is what matters here.
    await expect(seededRecipeCard.locator(".sale-chip")).toHaveText(/^\d+ on sale$/);
    await seededRecipeCard.click();
    const details = page.getByRole("dialog", { name: SEEDED_RECIPE });
    const ingredient = details.locator(".detail-ingredient-block").filter({ hasText: SEEDED_INGREDIENT });
    await expect(ingredient.getByText("On sale", { exact: true })).toBeVisible();
    await expect(
      ingredient.getByRole("button", { name: new RegExp(`deals? for ${SEEDED_INGREDIENT}$`) }),
    ).toBeVisible();
    await details.getByRole("button", { name: "Close" }).click();
    await expect(details).toBeHidden();
  });

  const ideaTitle = await test.step("Suggest meals gives three ideas, and one is saved as a recipe", async () => {
    // e2e runs LLM_MODE=fake, so the ideas are the fake model's ("Example …").
    const ideas = page.getByRole("region", { name: "Ideas for this week" });
    await ideas.getByRole("button", { name: "Suggest meals" }).click();
    const ideaCards = ideas.locator(".idea-card:not(.idea-placeholder)");
    await expect(ideaCards).toHaveCount(3);
    const idea = ideaCards.first();
    const title = (await idea.getByRole("heading").textContent())!;
    await idea.getByRole("button", { name: `Save ${title}` }).click();
    const editor = page.getByRole("dialog", { name: "Save idea as a recipe" });
    await expect(editor.getByLabel("Recipe name")).toHaveValue(title);
    await editor.getByRole("button", { name: "Save recipe" }).click();
    await expect(editor).toBeHidden();
    await expect(idea.getByRole("button", { name: "Open recipe" })).toBeVisible();
    await expect(page.locator(".recipe-card").filter({ hasText: title })).toHaveCount(1);
    return title;
  });

  const sundayLunch = page.locator(".week-day-column").nth(6).locator(".week-slot").nth(1);

  await test.step("add a recipe to an empty slot", async () => {
    await openMenu(page);
    await page.getByRole("button", { name: "Meal planning" }).click();
    await page.getByRole("button", { name: "Weekly Plan" }).click();
    await expect(sundayLunch.locator(".meal-chip")).toHaveCount(0);
    await sundayLunch.locator(".add-slot-button").click();
    const picker = page.getByRole("dialog");
    await picker.getByRole("button", { name: SEEDED_RECIPE }).click();
    await expect(picker).toBeHidden();
    await expect(sundayLunch.locator(".meal-chip-name")).toHaveText(SEEDED_RECIPE);
  });

  await test.step("generate the shopping list", async () => {
    await page.getByRole("button", { name: "Shopping List" }).click();
    await page.getByRole("button", { name: "Generate shopping list" }).click();
    // Appears once the Groceries bucket exists.
    await expect(page.getByRole("button", { name: "Go to Groceries List" })).toBeVisible();
  });

  const cartSent = page.getByRole("heading", { level: 3, name: /^Added \d+ items? to your Kroger cart$/ });
  const sentIngredient = page
    .getByRole("region", { name: /^Added \d+$/ })
    .getByRole("heading", { level: 4, name: SEEDED_INGREDIENT, exact: true });

  await test.step("build the list into a Kroger cart, connect Kroger, and send it", async () => {
    await page.getByRole("button", { name: "Build Kroger cart" }).click();
    await expectReview(page);
    await signInToKroger(page, page.getByRole("button", { name: "Connect Kroger to send" }), "Allow");
    await expectReview(page);
    await sendCart(page);
    await expect(cartSent).toBeVisible({ timeout: 30_000 });
    await expect(sentIngredient).toBeVisible();
  });

  const groceryTask = page.locator("article", { hasText: SEEDED_INGREDIENT });

  await test.step("mark a grocery task complete", async () => {
    // The sidebar's list, whose name carries its count.
    await openMenu(page);
    await page.getByRole("button", { name: /^Groceries/ }).click();
    await expect(page.getByRole("heading", { level: 2, name: "Groceries" })).toBeVisible();
    // Not check(): the box is controlled and turns checked only once the server has saved it.
    await groceryTask.getByRole("checkbox").click();
    await expect(groceryTask.getByRole("checkbox")).toBeChecked();
    await expect(page.getByTestId("announcer")).toHaveText(`${SEEDED_INGREDIENT} completed`);
  });

  await test.step("Purchase history shows the grocery item once, though it was sent and then completed", async () => {
    await openMenu(page);
    await page.getByRole("button", { name: "Purchase history" }).click();
    await expect(page.getByRole("heading", { level: 2, name: "Purchase history" })).toBeVisible();
    await expect(page.getByRole("button", { name: new RegExp(`^${SEEDED_INGREDIENT}`) })).toContainText(
      "Bought 1× · most recently today",
    );
  });

  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Chexter" })).toBeVisible();

  await test.step("after reload: Priorities keep the new order", async () => {
    await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
    await expect(page.locator("article.todo-card")).toHaveText([new RegExp(secondTask), new RegExp(firstTask)]);
  });

  await test.step("after reload: the bucket has both prioritized tasks and the weekly task's next one", async () => {
    await openMenu(page);
    await page.locator(".sidebar-bucket-row", { hasText: bucketName }).click();
    await expect(page.getByRole("heading", { level: 2, name: bucketName })).toBeVisible();
    for (const title of [firstTask, secondTask]) {
      const card = page.locator("article", { hasText: title });
      await expect(card.getByRole("button", { name: "Unprioritize", exact: true })).toBeVisible();
    }
    await expect(nextWeekly).toContainText("Weekly");
  });

  await test.step("after reload: the store is kept, so the recipe is still marked; the saved idea is in the recipe grid; the planned meal is still in its slot", async () => {
    await openMenu(page);
    await page.getByRole("button", { name: "Meal planning" }).click();
    await expect(seededRecipeCard.locator(".sale-chip")).toHaveText(/^\d+ on sale$/);
    await expect(page.locator(".recipe-card").filter({ hasText: ideaTitle })).toHaveCount(1);
    await page.getByRole("button", { name: "Weekly Plan" }).click();
    await expect(sundayLunch.locator(".meal-chip-name")).toHaveText(SEEDED_RECIPE);
  });

  await test.step("after reload: the shopping list is in Groceries, its task still complete", async () => {
    await openMenu(page);
    await page.locator(".sidebar-bucket-row", { hasText: "Groceries" }).click();
    await expect(page.getByRole("heading", { level: 2, name: "Groceries" })).toBeVisible();
    await expect(groceryTask.getByRole("checkbox")).toBeChecked();
  });

  await test.step("after reload: the Kroger cart opens on the one that was sent", async () => {
    await openMenu(page);
    await page.getByRole("button", { name: "Kroger cart", exact: true }).click();
    await expect(cartSent).toBeVisible();
    await expect(sentIngredient).toBeVisible();
  });
});
