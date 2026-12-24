import { mkdir } from "node:fs/promises";
import path from "node:path";

import type { Page } from "@playwright/test";

import { addDays, dayToIso, localDay } from "../../packages/shared/src/calendar";
import {
  expect,
  offerRepeatOnComplete,
  openMenu,
  openPreferences,
  RECEIPT_IMAGES,
  SEEDED_INGREDIENT,
  SEEDED_RECIPE,
  tapOrClick,
  test,
} from "../fixtures";
import { cartRow, expectReview, generateCartWeek, planCartWeek, signInToKroger } from "../cart";
import { pretendIosSafari } from "../pwa/install";
import { expectControlled, openWithUpdateWaiting } from "../pwa/update";
import { expectNoA11yViolations, expectTargetSizes } from "./scan";

/**
 * The accessibility audit: every view and modal state, on both projects,
 * scanned by axe (scan.ts), held to the 24×24 target size, and saved as a
 * screenshot under <outputDir>/a11y-screenshots/<project>/ (test-results/ by
 * default) so a reviewer can see what each state looks like. Uploaded by CI
 * on every run.
 */

function slug(state: string): string {
  return state
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/** Scan, size-check and screenshot the page as it is now. */
async function checkState(page: Page, state: string): Promise<void> {
  await test.step(state, async () => {
    await expectNoA11yViolations(page, state);
    await expectTargetSizes(page, state);

    // Written once, outside the per-test folders, so CI can upload them as one set.
    const { outputDir, name } = test.info().project;
    const dir = path.join(outputDir, "a11y-screenshots", name);
    await mkdir(dir, { recursive: true });
    await page.screenshot({ path: path.join(dir, `${slug(state)}.png`), fullPage: true });
  });
}

/** POST /api/auth/invite-status's response (InviteStatusResponse in @todo-app/shared). */
type InviteStatus = { valid: true } | { valid: false; reason: "used" | "expired" | "revoked" | "unknown" };

test("signed out: sign in", async ({ newContext }) => {
  const page = await (await newContext()).newPage();
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await checkState(page, "sign in");
});

// Each screen is decided by the invite-status response alone, so it's mocked:
// real invites would spend the 10-per-minute invite and invite-status limits
// the smoke spec and the fixtures need.
const SIGNUP_SCREENS: Array<{ state: string; status: InviteStatus; heading: string }> = [
  { state: "signup: valid invite", status: { valid: true }, heading: "Create your account" },
  {
    state: "signup: used invite",
    status: { valid: false, reason: "used" },
    heading: "This invite has already been used",
  },
  { state: "signup: expired invite", status: { valid: false, reason: "expired" }, heading: "This invite has expired" },
  {
    state: "signup: revoked invite",
    status: { valid: false, reason: "revoked" },
    heading: "This invite was cancelled",
  },
  {
    state: "signup: unknown invite",
    status: { valid: false, reason: "unknown" },
    heading: "We couldn't find this invite",
  },
];

test.describe(() => {
  // In Chromium, page.route doesn't see requests a service worker handles; in
  // WebKit, not even the POSTs it passes through.
  test.use({ serviceWorkers: "block" });

  test("signed out: signup screens", async ({ newContext }) => {
    const page = await (await newContext()).newPage();

    for (const { state, status, heading } of SIGNUP_SCREENS) {
      await page.route("**/api/auth/invite-status", (route) => route.fulfill({ json: status }));
      await page.goto(`/signup#invite=${slug(state)}-token`);
      await expect(page.getByRole("heading", { name: heading })).toBeVisible();
      await checkState(page, state);
      await page.unroute("**/api/auth/invite-status");
    }

    await page.goto("/signup");
    await expect(page.getByRole("heading", { name: "You need an invite to sign up" })).toBeVisible();
    await checkState(page, "signup: missing invite");
  });

  test("member: repeat suggestion bar", async ({ freshMember: { page, api }, unique }) => {
    const title = unique("Water plants");
    await api.createTodo({ title, isFlagged: true });
    await offerRepeatOnComplete(page, title);
    await page.goto("/");
    await tapOrClick(page.locator("article", { hasText: title }).getByRole("checkbox"));
    await expect(page.getByRole("region", { name: "Repeat suggestion" })).toBeVisible();
    await checkState(page, "repeat suggestion bar");
  });

  // Meal planning's code loads when it's first opened (Phase 5 T0). Its chunk
  // is held until the loading note has been scanned.
  test("member: meal planning loading", async ({ freshMember: { page } }) => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(/\/assets\/MealPlanningView-[\w-]+\.js$/, async (route) => {
      await held;
      await route.continue();
    });
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();

    await openMenu(page);
    await page.getByRole("button", { name: "Meal planning" }).click();
    try {
      // In the page, not the announcer, which says it too once its delay is up.
      await expect(page.locator("#main").getByText("Loading meal planning…")).toBeVisible();
      await checkState(page, "meal planning: loading");
    } finally {
      // Let the held chunk through even when the scan fails, so the route
      // handler isn't left waiting at teardown.
      release();
    }
    await expect(page.getByRole("button", { name: SEEDED_RECIPE })).toBeVisible();
  });
});

// The update bar, reached the way a deploy reaches an open tab (see update.ts).
test("signed out: update available", async ({ newContext }) => {
  const page = await (await newContext()).newPage();
  await openWithUpdateWaiting(page, "/");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await checkState(page, "sign in: update available");
});

test("admin: update available", async ({ adminPage: page }) => {
  await openWithUpdateWaiting(page, "/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
  await checkState(page, "priorities: update available");
});

// The Install app button and its iOS steps (Phase 3 T5), on both projects.
test("admin: install app", async ({ adminPage: page }) => {
  await pretendIosSafari(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
  // In the narrow layout, this is the open drawer's scan.
  await openMenu(page);
  await expect(page.getByRole("button", { name: "Install app" })).toBeVisible();
  await checkState(page, "sidebar: install app");

  await page.getByRole("button", { name: "Install app" }).click();
  await expect(page.getByRole("dialog", { name: "Install Chexter" })).toBeVisible();
  await checkState(page, "install app: iOS steps");
});

// The offline mode (Phase 3 T6): the app read from the cache, and the
// sign-in page with no session to read.
test("admin: offline with cached data", async ({ adminPage: page }) => {
  await page.goto("/");
  await expectControlled(page);
  // The first load installed the worker; this one is cached through it.
  await page.reload();
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();

  await page.context().setOffline(true);
  await page.reload();
  await expect(page.getByText(/^You're offline\. Showing your lists as of /)).toBeVisible();
  await checkState(page, "priorities: offline with cached data");

  await openMenu(page);
  await page.getByRole("button", { name: "Invites" }).click();
  await expect(page.getByText("Invites need a connection.")).toBeVisible();
  await checkState(page, "invites: offline");
});

test("signed out: offline", async ({ newContext }) => {
  const context = await newContext();
  const page = await context.newPage();
  await page.goto("/");
  await expectControlled(page);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText("You're offline. Connect to the internet to sign in.")).toBeVisible();
  await checkState(page, "sign in: offline");
});

test("admin: views, sidebar form and composer", async ({ adminPage: page, api, unique }) => {
  const bucket = await api.createBucket(unique("Bucket"), "#F97316");
  const flagged = await api.createTodo({
    title: unique("Flagged task"),
    notes: "Bring the receipt.",
    bucketId: bucket.id,
    dueDate: dayToIso(addDays(localDay(), 1)),
    isFlagged: true,
  });
  const done = await api.createTodo({
    title: unique("Completed task"),
    bucketId: bucket.id,
    dueDate: dayToIso(addDays(localDay(), -1)),
    isFlagged: true,
  });
  await api.completeTodo(done.id);
  const repeating = await api.createTodo({
    title: unique("Repeating task"),
    bucketId: bucket.id,
    dueDate: dayToIso(localDay()),
    isFlagged: true,
    recurrence: { freq: "weekly", interval: 1, byWeekday: null },
  });
  await api.createTodo({ title: unique("Plain task"), bucketId: bucket.id });
  await api.createInvite();

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
  await expect(page.locator("article", { hasText: flagged.title })).toBeVisible();
  await checkState(page, "priorities populated");

  await openMenu(page);
  await page.locator(".sidebar-bucket-row", { hasText: bucket.name }).click();
  await expect(page.getByRole("heading", { level: 2, name: bucket.name })).toBeVisible();
  await expect(page.locator("article", { hasText: done.title })).toBeVisible();
  await checkState(page, "bucket");

  await page.getByRole("button", { name: "Delete list" }).click();
  const deleteDialog = page.getByRole("dialog", { name: `Delete the list “${bucket.name}”?` });
  await expect(deleteDialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await checkState(page, "delete list confirmation");
  await deleteDialog.getByRole("button", { name: "Cancel" }).click();
  await expect(deleteDialog).toBeHidden();

  // The completed task is under the Completed divider (scanned with "bucket"); its Clear asks first.
  await page.getByRole("button", { name: "Clear 1 completed task" }).click();
  const clearDialog = page.getByRole("dialog", { name: "Clear 1 completed task?" });
  await expect(clearDialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await checkState(page, "clear completed confirmation");
  await clearDialog.getByRole("button", { name: "Cancel" }).click();
  await expect(clearDialog).toBeHidden();

  await openMenu(page);
  await page.getByRole("button", { name: "Due date" }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Due date" })).toBeVisible();
  await expect(page.getByText(flagged.title)).toBeVisible();
  await checkState(page, "due date");

  await openMenu(page);
  await page.getByRole("button", { name: "Invites" }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Invites" })).toBeVisible();
  await expect(page.locator(".invites-table tbody tr").first()).toBeVisible();
  await checkState(page, "invites");

  await page
    .getByRole("button", { name: /^Revoke invite created/ })
    .first()
    .click();
  const revokeDialog = page.getByRole("dialog", { name: "Revoke this invite?" });
  await expect(revokeDialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await checkState(page, "revoke invite confirmation");
  await revokeDialog.getByRole("button", { name: "Cancel" }).click();
  await expect(revokeDialog).toBeHidden();

  await openMenu(page);
  await page.getByRole("button", { name: "+ New list" }).click();
  await expect(page.getByRole("textbox", { name: "List name" })).toBeFocused();
  await checkState(page, "sidebar bucket form");
  await page.getByRole("button", { name: "Cancel" }).click();

  await page.getByRole("button", { name: "Priorities" }).click();
  await page.getByRole("button", { name: "+ Add", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Add something" })).toBeVisible();
  await checkState(page, "composer");

  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByText("Enter a title")).toBeVisible();
  await checkState(page, "composer with an error");

  await page.getByRole("dialog").getByRole("button", { name: "+ New list" }).click();
  await expect(page.getByPlaceholder("Errands")).toBeVisible();
  await checkState(page, "composer with bucket builder");
  await page.getByRole("button", { name: "Cancel" }).click();

  // The repeating task's card, from Priorities, with its repeat badge.
  const editButton = page.getByRole("button", { name: `Edit ${repeating.title}` });
  await editButton.click();
  const editor = page.getByRole("dialog", { name: "Edit", exact: true });
  await expect(editor.getByRole("combobox", { name: "Repeat" })).toHaveValue("weekly");
  await checkState(page, "edit dialog");

  await editor.getByRole("combobox", { name: "Repeat" }).selectOption({ label: "Custom" });
  await expect(editor.getByRole("group", { name: "On these days" })).toBeVisible();
  await checkState(page, "edit dialog with a custom repeat");

  await editor.getByRole("combobox", { name: "Repeat" }).selectOption({ label: "Weekly" });
  await editor.getByLabel("Due date").fill(addDays(localDay(), 3));
  await expect(editor.getByRole("group", { name: "This repeats" })).toBeVisible();
  await checkState(page, "edit dialog asking which occurrences move");
  await editor.getByRole("button", { name: "Cancel" }).click();
});

test("admin: already signed in, on an invite link", async ({ adminPage: page }) => {
  await page.goto("/signup#invite=already-signed-in-token");
  await expect(page.getByRole("heading", { name: "You're already signed in" })).toBeVisible();
  await checkState(page, "already signed in");
});

// A new account: nothing prioritized, and the seeded recipes and this week's
// seeded plan (seedMealPlanningData). An empty week is one far from the seed.
const EMPTY_WEEK = "2030-01-07";

test("member: empty priorities and meal planning", async ({ freshMember: { page } }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
  await checkState(page, "priorities empty");

  await openMenu(page);
  await page.getByRole("button", { name: "Meal planning" }).click();
  await expect(page.getByRole("button", { name: SEEDED_RECIPE })).toBeVisible();
  await checkState(page, "meal planning: recipes");

  await page.getByRole("button", { name: SEEDED_RECIPE }).click();
  await expect(page.getByRole("dialog", { name: SEEDED_RECIPE })).toBeVisible();
  await checkState(page, "recipe viewer");
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();

  await page.getByRole("button", { name: "+ New recipe" }).click();
  await expect(page.getByRole("dialog", { name: "New recipe" })).toBeVisible();
  await checkState(page, "recipe editor");
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();

  await page.getByRole("button", { name: "Weekly Plan" }).click();
  await expect(page.getByRole("heading", { name: "Weekly plan" })).toBeVisible();
  await checkState(page, "meal planning: weekly plan");

  await page.locator(".add-slot-button").first().click();
  const picker = page.getByRole("dialog");
  await expect(picker.getByText("Pick a recipe for this slot.")).toBeVisible();
  await checkState(page, "meal picker");
  await picker.getByRole("button", { name: SEEDED_RECIPE }).click();
  await expect(picker).toBeHidden();

  await page.getByRole("button", { name: "Shopping List" }).click();
  await expect(page.getByRole("button", { name: "Generate shopping list" })).toBeEnabled();
  await checkState(page, "shopping list before generation");

  // Left-out meals and ignored items are styled as dimmed; dimmed text must still read.
  await page.locator(".plan-select-row").first().click();
  await expect(page.locator(".plan-select-row.excluded")).toHaveCount(1);
  await page.locator(".pending-row").getByRole("checkbox").first().click();
  await expect(page.locator(".pending-row.ignored")).toHaveCount(1);
  await checkState(page, "shopping list with exclusions");

  await page.getByRole("button", { name: "Generate shopping list" }).click();
  await expect(page.getByRole("button", { name: "Go to Groceries List" })).toBeVisible();
  // The app-wide announcer, by test id: each planned meal's servings <output>
  // is a status region inside <main> too.
  await expect(page.getByTestId("announcer")).toHaveText(/^Shopping list generated: \d+ items? in Groceries$/);
  await checkState(page, "shopping list after generation");

  await page.getByRole("button", { name: "Weekly Plan" }).click();
  await expect(page.locator(".week-board .meal-chip").first()).toBeVisible();
  await page.getByLabel("Week of").fill(EMPTY_WEEK);
  await expect(page.locator(".week-board .meal-chip")).toHaveCount(0);
  await checkState(page, "meal planning: empty week");

  await page.getByRole("button", { name: "Shopping List" }).click();
  await expect(page.getByText("No meals planned yet")).toBeVisible();
  await checkState(page, "shopping list: no meals planned");
});

test("member: where you buy it, in the edit dialog, on cards and on pending lines", async ({
  freshMember: { page },
}) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
  await openMenu(page);
  await page.getByRole("button", { name: "Meal planning" }).click();
  await page.getByRole("button", { name: "Weekly Plan" }).click();
  await page.getByRole("button", { name: "Add a meal to Sunday Lunch" }).click();
  await page.getByRole("dialog").getByRole("button", { name: SEEDED_RECIPE }).click();
  await page.getByRole("button", { name: "Shopping List" }).click();
  await page.getByRole("button", { name: "Generate shopping list" }).click();
  await page.getByRole("button", { name: "Go to Groceries List" }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Groceries" })).toBeVisible();

  await page.getByRole("button", { name: `Edit ${SEEDED_INGREDIENT}` }).click();
  const dialog = page.getByRole("dialog", { name: "Edit", exact: true });
  await expect(dialog.getByRole("combobox", { name: "Where you buy it" })).toBeVisible();
  await checkState(page, "edit dialog for a Groceries task");

  await dialog.getByRole("combobox", { name: "Where you buy it" }).fill("Costco");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator("article", { hasText: SEEDED_INGREDIENT })).toContainText("At Costco");
  await checkState(page, "groceries cards with a store label");

  await openMenu(page);
  await page.getByRole("button", { name: "Meal planning" }).click();
  await page.getByRole("button", { name: "Shopping List" }).click();
  await expect(page.locator(".pending-row", { hasText: SEEDED_INGREDIENT })).toContainText("At Costco");
  await checkState(page, "pending list with a store label");
});

test("member: preferences, with and without rules, and the rule dialog with errors", async ({
  freshMember: { page },
}) => {
  await page.goto("/");
  await openMenu(page);
  await page.getByRole("button", { name: "Preferences" }).click();
  await expect(page.getByText(/No rules yet/)).toBeVisible();
  await checkState(page, "preferences with no rules");

  await page.getByRole("button", { name: "Add a rule" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a rule" });
  await dialog.getByRole("button", { name: "Save rule" }).click();
  await expect(dialog.getByText("Choose at least one thing for this rule to do")).toBeVisible();
  await checkState(page, "rule dialog with errors");

  await dialog.getByRole("combobox", { name: "Product type" }).fill("Pasta");
  await dialog.getByRole("group", { name: "Always" }).getByRole("checkbox", { name: "gluten-free" }).check();
  await dialog.getByRole("textbox", { name: "Brands to avoid" }).fill("Kraft");
  await dialog.getByRole("button", { name: "Save rule" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Pasta:" })).toBeVisible();
  await checkState(page, "preferences with rules");
});

test("member: meal ideas in Preferences, empty, with tastes, and after a change", async ({
  freshMember: { page, api },
}) => {
  const learned = page.getByRole("region", { name: "Meal ideas" });
  // The seeded recipes are on the meal plan, so a new account has likes already; empty is an account without them.
  for (const recipe of await api.listRecipes()) await api.deleteRecipe(recipe.id);
  await page.goto("/");
  await openMenu(page);
  await page.getByRole("button", { name: "Preferences" }).click();
  await expect(learned).toContainText("Nothing learned yet.");
  await checkState(page, "meal ideas in preferences: empty");

  // A like (a recipe saved and planned), a dislike (a cuisine passed on) and a never (an ingredient, for good).
  const recipe = await api.createRecipe("Pork Chops", ["pork chops"]);
  await api.planMeal(recipe.id);
  const batch = await api.suggestMeals();
  const first = batch.ideas[0]!;
  const second = batch.ideas[1]!;
  await api.ideaFeedback(batch.id, first.id, {
    kind: "notForMe",
    reason: "ingredient",
    trait: first.mainIngredients[0]!.itemKey,
    never: true,
  });
  await api.ideaFeedback(batch.id, second.id, { kind: "notForMe", reason: "cuisine", trait: second.cuisine });

  await page.reload();
  await openMenu(page);
  await page.getByRole("button", { name: "Preferences" }).click();
  await expect(learned.getByRole("heading", { name: "More of" })).toBeVisible();
  await expect(learned.getByRole("heading", { name: "Less of" })).toBeVisible();
  await expect(learned.getByRole("heading", { name: "Never" })).toBeVisible();
  await checkState(page, "meal ideas in preferences: with tastes");

  await learned.getByRole("list", { name: "More of: ingredients" }).getByRole("button").first().click();
  await expect(learned.getByRole("button", { name: "Undo" })).toBeVisible();
  await checkState(page, "meal ideas in preferences: after a change");
});

test("member: the Kroger store section and its picker", async ({ freshMember: { page } }) => {
  await page.goto("/");
  await openMenu(page);
  await page.getByRole("button", { name: "Preferences" }).click();
  const section = page.getByRole("region", { name: "Your Kroger store" });
  await expect(section.getByRole("button", { name: "Choose a store" })).toBeVisible();
  await checkState(page, "kroger store: none chosen");

  await section.getByRole("button", { name: "Choose a store" }).click();
  const dialog = page.getByRole("dialog", { name: "Choose your Kroger store" });
  const zip = dialog.getByRole("textbox", { name: "ZIP code" });
  await expect(zip).toBeFocused();
  await checkState(page, "store picker: empty");

  await zip.fill("123");
  await dialog.getByRole("button", { name: "Search" }).click();
  await expect(zip).toHaveAttribute("aria-invalid", "true");
  await checkState(page, "store picker: ZIP error");

  // The fake's stores are at 00001-00003: none is within 5 of 99999.
  await zip.fill("99999");
  await dialog.getByRole("button", { name: "Search" }).click();
  await expect(dialog.getByText("No Kroger stores found near 99999")).toBeVisible();
  await checkState(page, "store picker: no results");

  await zip.fill("00001");
  await dialog.getByRole("button", { name: "Search" }).click();
  await expect(dialog.getByRole("region", { name: "Stores near 00001" })).toBeVisible();
  await checkState(page, "store picker: results, one that can't be chosen");

  await dialog.getByRole("button", { name: "Use this store Example Market Sampleville" }).click();
  await expect(dialog).toBeHidden();
  await expect(section).toContainText("Example Market Sampleville");
  await checkState(page, "kroger store: chosen, no pickup");
});

test.describe(() => {
  // The loading and partial states hold or rewrite the deals reply with
  // page.route, which doesn't see requests a service worker handles.
  test.use({ serviceWorkers: "block" });

  test("member: sales on Meal planning, in each state", async ({ freshMember: { page, api } }) => {
    const band = page.getByRole("region", { name: "Good this week" });
    const goToMealPlanning = async () => {
      await openMenu(page);
      await page.getByRole("button", { name: "Meal planning" }).click();
    };
    const goToPriorities = async () => {
      await openMenu(page);
      await page.getByRole("button", { name: "Priorities" }).click();
      await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
    };

    await page.goto("/");
    await goToMealPlanning();
    await expect(page.getByRole("button", { name: "Choose your Kroger store in Preferences" })).toBeVisible();
    await checkState(page, "meal planning sales: no store");

    await api.setKrogerStore("00000001");
    await goToPriorities();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(
      "**/api/recipe-deals",
      async (route) => {
        await held;
        await route.continue();
      },
      { times: 1 },
    );
    try {
      await goToMealPlanning();
      await expect(page.locator(".deals-note")).toHaveText("Checking sales at your store…");
      await checkState(page, "meal planning sales: checking");
    } finally {
      release();
    }

    await expect(band.getByRole("button", { name: new RegExp(SEEDED_RECIPE) })).toBeVisible();
    await checkState(page, "meal planning sales: marks shown");

    await band.getByRole("button", { name: new RegExp(SEEDED_RECIPE) }).click();
    const dialog = page.getByRole("dialog", { name: SEEDED_RECIPE });
    await dialog.getByRole("button", { name: new RegExp(`deals? for ${SEEDED_INGREDIENT}$`) }).click();
    await expect(dialog.locator(".deal").first()).toBeVisible();
    await checkState(page, "meal planning sales: details with a deal expanded");
    await dialog.getByRole("button", { name: "Close" }).click();

    // Partial: the real answer, marked as if some searches hadn't finished.
    await goToPriorities();
    await page.route(
      "**/api/recipe-deals",
      async (route) => {
        const answer = (await (await route.fetch()).json()) as Record<string, unknown>;
        await route.fulfill({ json: { ...answer, partial: true, termsSkipped: 2 } });
      },
      { times: 1 },
    );
    await goToMealPlanning();
    await expect(band).toContainText("Some ingredients couldn't be checked.");
    await checkState(page, "meal planning sales: partial");
  });
});

test.describe(() => {
  // Writing, and the states read from a rewritten answer, hold or rewrite the ideas' reply with page.route,
  // which doesn't see requests a service worker handles.
  test.use({ serviceWorkers: "block" });

  test("member: meal ideas, in each state", async ({ freshMember: { page, api } }) => {
    const row = page.getByRole("region", { name: "Ideas for this week" });
    const cards = row.locator(".idea-card:not(.idea-placeholder)");
    const goToMealPlanning = async () => {
      await openMenu(page);
      await page.getByRole("button", { name: "Meal planning" }).click();
      await expect(page.getByRole("heading", { level: 3, name: "Recipes" })).toBeVisible();
    };
    const goToPriorities = async () => {
      await openMenu(page);
      await page.getByRole("button", { name: "Priorities" }).click();
      await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
    };
    /** Shows Meal planning with the ideas' answer rewritten by `change`. */
    const showRewritten = async (change: (answer: Record<string, unknown>) => Record<string, unknown>) => {
      await goToPriorities();
      await page.route("**/api/meal-ideas", async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        const answer = (await (await route.fetch()).json()) as Record<string, unknown>;
        await route.fulfill({ json: change(answer) });
      });
      await goToMealPlanning();
    };

    await api.setKrogerStore("00000001");
    await page.goto("/");
    await goToMealPlanning();
    await expect(row.getByRole("button", { name: "Suggest meals" })).toBeVisible();
    await checkState(page, "meal ideas: none yet");

    // Writing: the polls are held, so the batch stays as the POST answered it.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/meal-ideas", async (route) => {
      if (route.request().method() === "GET") await held;
      await route.continue();
    });
    try {
      await row.getByRole("button", { name: "Suggest meals" }).click();
      await expect(row).toContainText("Writing ideas… this can take up to a minute.");
      await checkState(page, "meal ideas: writing");
    } finally {
      release();
      await page.unrouteAll({ behavior: "wait" });
    }

    await expect(cards).toHaveCount(3);
    await expect(row.locator(".sale-chip").first()).toBeVisible();
    await checkState(page, "meal ideas: ready with marks");

    const title = (await cards.first().getByRole("heading").textContent())!;
    await cards.first().getByRole("button", { name: title, exact: true }).click();
    const details = page.getByRole("dialog", { name: title });
    await expect(details).toBeVisible();
    await checkState(page, "meal ideas: details");
    await details.getByRole("button", { name: "Close" }).click();

    await cards
      .first()
      .getByRole("button", { name: `Not for me: ${title}` })
      .click();
    const notForMe = page.getByRole("dialog", { name: "What's not for you?" });
    await notForMe.getByRole("radio", { name: "An ingredient" }).check();
    await notForMe.getByRole("group", { name: "Which one?" }).getByRole("radio").first().check();
    await checkState(page, "meal ideas: not for me");
    await notForMe.getByRole("button", { name: "Cancel" }).click();

    const batchOf = (answer: Record<string, unknown>) => answer.batch as Record<string, unknown>;
    await showRewritten((answer) => ({
      ...answer,
      batch: { ...batchOf(answer), refreshesLeft: 0, nextAllowedAt: "2030-01-07T00:00:00.000Z" },
    }));
    await expect(row.getByRole("button", { name: "New ideas" })).toHaveAttribute("aria-disabled", "true");
    await checkState(page, "meal ideas: no refreshes left");
    await page.unrouteAll({ behavior: "wait" });

    await showRewritten((answer) => ({
      ...answer,
      batch: { ...batchOf(answer), status: "failed", ideas: [], failure: "Ideas couldn't be written right now" },
    }));
    await expect(row.getByRole("button", { name: "Try again" })).toBeVisible();
    await checkState(page, "meal ideas: failed");
    await page.unrouteAll({ behavior: "wait" });

    await showRewritten((answer) => ({ ...answer, batch: null, budget: { exhausted: true, resetsOn: "2030-02-01" } }));
    await expect(row).toContainText("This month's meal ideas are used up.");
    await checkState(page, "meal ideas: budget spent");
    await page.unrouteAll({ behavior: "wait" });
  });
});

test("member: Kroger turned off, on Meal planning and in Preferences", async ({ freshMember: { page } }) => {
  await page.goto("/");
  await openMenu(page);
  await page.getByRole("button", { name: "Meal planning" }).click();
  await page.getByRole("button", { name: "Turn Kroger off" }).click();
  await expect(page.locator(".deals-note")).toHaveText("Kroger is off. You can turn it back on in Preferences.");
  await checkState(page, "meal planning sales: Kroger turned off");

  await page.locator(".deals-note").getByRole("button", { name: "Preferences" }).click();
  await expect(page.getByRole("button", { name: "Turn Kroger on" })).toBeVisible();
  await checkState(page, "preferences, Kroger off");
});

/** An abbreviated paper receipt (invented): a header, item lines with prices and tax flags, a weighed item, totals. */
const PAPER_RECEIPT = [
  "KROGER",
  "Store #000",
  "123 EXAMPLE AVE",
  "KROGER 2% RF MILK 3.49 F",
  "KRO VITAMIN D MILK 3.79 F",
  "SIMPLE TRUTH MILK 8.58 F",
  "  2 @ 4.29",
  "BANANAS",
  "  2.31 lb @ 0.59 /lb 1.36 F",
  "GRND BEEF 80/20 5.99 F",
  "SUBTOTAL 23.21",
  "TAX 0.00",
  "VISA 23.21",
].join("\n");

test("member: purchase history, empty and with items, and its dialogs", async ({ freshMember: { page, api } }) => {
  await page.goto("/");
  await openMenu(page);
  await page.getByRole("button", { name: "Purchase history" }).click();
  await expect(page.getByRole("heading", { name: "Nothing bought yet" })).toBeVisible();
  await checkState(page, "purchase history, empty");

  await page.getByRole("button", { name: "Start from common items" }).click();
  const list = page.getByRole("dialog", { name: "Add several" });
  await list.getByRole("checkbox", { name: "Eggs", exact: true }).check();
  await list.getByRole("textbox", { name: "Brand of Eggs (optional)" }).fill("Simple Truth");
  await list.getByRole("checkbox", { name: "Bananas", exact: true }).check();
  await checkState(page, "add from a list, common items ticked");
  await list.getByRole("tab", { name: "Paste a receipt" }).click();
  await list.getByRole("textbox", { name: "Receipt text" }).fill(PAPER_RECEIPT);
  await list.getByRole("button", { name: "Read the receipt" }).click();
  const firstName = list.getByRole("textbox", { name: /^Name for / }).first();
  await firstName.fill("2 lbs");
  await list.getByRole("button", { name: /^Add \d+ purchases$/ }).click();
  await expect(firstName).toHaveAttribute("aria-invalid", "true");
  await checkState(page, "add from a list, receipt preview with an error");
  await list.getByRole("button", { name: "Cancel" }).click();

  await page.getByRole("button", { name: "Add a purchase" }).click();
  const add = page.getByRole("dialog", { name: "Add a purchase" });
  await add.getByRole("button", { name: "Add purchase" }).click();
  await expect(add.getByText("Name what you bought")).toBeVisible();
  await checkState(page, "add a purchase dialog, with an error");
  await add.getByRole("button", { name: "Cancel" }).click();

  // Invented purchases: one item bought often, one with a store, and two to combine.
  for (const days of [40, 26, 12, 3]) {
    await api.addPurchase("Chicken thighs", {
      brand: "Simple Truth",
      at: new Date(Date.now() - days * 86_400_000).toISOString(),
    });
  }
  await api.addPurchase("Hot sauce");
  await api.addPurchase("Sriracha");
  await page.reload();
  await openMenu(page);
  await page.getByRole("button", { name: "Purchase history" }).click();
  await expect(page.getByRole("button", { name: /^Chicken thighs/ })).toContainText("Bought 4×");
  await checkState(page, "purchase history with items");

  await page.getByRole("button", { name: /^Chicken thighs/ }).click();
  const details = page.getByRole("dialog", { name: "Chicken thighs" });
  await expect(details.getByRole("button", { name: /^Remove the purchase on / })).toHaveCount(4);
  await checkState(page, "purchase details dialog");
  await details.getByRole("button", { name: "Cancel" }).click();

  await page.getByRole("button", { name: /^Sriracha/ }).click();
  const sriracha = page.getByRole("dialog", { name: "Sriracha" });
  await sriracha.getByRole("textbox", { name: "Name" }).fill("Hot sauce");
  await expect(sriracha.getByRole("status")).toBeVisible();
  await checkState(page, "purchase details dialog, combine warning");
  await sriracha.getByRole("button", { name: "Cancel" }).click();

  // Products with codes (Phase 7 T3): the fake catalog's two milks, one approved and one not rated.
  // Chicken thighs' product above has a brand and no code, so it showed with nothing to rate.
  await api.addPurchaseOf("Milk", "0000000000052", { brand: "Kroger", rawText: "Kroger® 2% Reduced Fat Milk" });
  await api.addPurchaseOf("Milk", "0000000000053", {
    brand: "Simple Truth Organic",
    rawText: "Simple Truth Organic® Whole Milk",
  });
  await page.reload();
  await openMenu(page);
  await page.getByRole("button", { name: "Purchase history" }).click();
  await page.getByRole("button", { name: /^Milk/ }).click();
  const milk = page.getByRole("dialog", { name: "Milk" });
  const pick = milk.getByRole("button", { name: "Pick Kroger® 2% Reduced Fat Milk for my cart", exact: true });
  await pick.click();
  await expect(pick).toHaveAttribute("aria-pressed", "true");
  await expect(
    milk.getByRole("button", { name: "Pick Simple Truth Organic® Whole Milk for my cart", exact: true }),
  ).toHaveAttribute("aria-pressed", "false");
  await checkState(page, "purchase details dialog, products rated and not");
});

test.describe(() => {
  // Reading and a failed reading hold or answer the photo request with page.route, which doesn't see
  // requests a service worker handles.
  test.use({ serviceWorkers: "block" });

  test("member: a receipt's photos, in each state", async ({ freshMember: { page } }) => {
    await page.goto("/");
    await openMenu(page);
    await page.getByRole("button", { name: "Purchase history" }).click();
    await page.getByRole("button", { name: "Start from common items" }).click();
    const list = page.getByRole("dialog", { name: "Add several" });
    await list.getByRole("tab", { name: "Photo" }).click();
    await expect(list.getByText("Choose photos")).toBeVisible();
    await checkState(page, "add from a list, photo tab empty");

    // A file that isn't an image: the browser can't decode it.
    await list.getByLabel("Choose photos").setInputFiles({
      name: "receipt.jpg",
      mimeType: "image/jpeg",
      buffer: Buffer.from("not an image"),
    });
    await expect(list.getByRole("alert")).toHaveText(/can't be read here/);
    await checkState(page, "add from a list, a photo that can't be read");

    await list.getByLabel("Choose photos").setInputFiles([RECEIPT_IMAGES.paper, RECEIPT_IMAGES.order]);
    await expect(list.getByRole("list", { name: "Chosen photos" }).getByRole("img")).toHaveCount(2);
    await checkState(page, "add from a list, photos chosen");

    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(
      "**/api/purchases/receipt-photo",
      async (route) => {
        await held;
        await route.continue();
      },
      { times: 1 },
    );
    try {
      await list.getByRole("button", { name: "Read receipt" }).click();
      await expect(list.getByRole("status")).toHaveText("Reading your receipt…");
      await checkState(page, "add from a list, reading the photos");
    } finally {
      release();
    }
    await expect(list.getByRole("group", { name: /^Found 4 items/ })).toBeVisible();
    await checkState(page, "add from a list, the photos' rows");

    await list.getByRole("button", { name: "← Change the photos" }).click();
    await page.route(
      "**/api/purchases/receipt-photo",
      (route) =>
        route.fulfill({
          status: 429,
          json: { message: "This month's budget for reading receipts is used up. It comes back on January 1." },
        }),
      { times: 1 },
    );
    await list.getByRole("button", { name: "Read receipt" }).click();
    await expect(list.getByRole("alert")).toHaveText(/budget for reading receipts is used up/);
    await checkState(page, "add from a list, photos not read");
  });

  test("member: items to combine, in each state", async ({ freshMember: { page, api } }) => {
    // Invented purchases, none alike yet.
    await api.addPurchase("Milk");
    await api.addPurchase("Sourdough bread");
    await page.goto("/");
    await openMenu(page);
    await page.getByRole("button", { name: "Purchase history" }).click();
    const dialog = page.getByRole("dialog", { name: "Items to combine" });
    const status = dialog.getByRole("status").first();

    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(
      "**/api/items/combine-suggestions",
      async (route) => {
        await held;
        await route.continue();
      },
      { times: 1 },
    );
    try {
      await page.getByRole("button", { name: "Find items to combine" }).click();
      await expect(status).toHaveText("Looking for items that may be the same…");
      await checkState(page, "items to combine, looking");
    } finally {
      release();
    }
    await expect(status).toHaveText("No items look alike.");
    await checkState(page, "items to combine, nothing found");
    await dialog.getByRole("button", { name: "Done" }).click();

    await page.route(
      "**/api/items/combine-suggestions",
      (route) =>
        route.fulfill({
          status: 429,
          json: { message: "You can look for items to combine 5 times an hour. Try again in 12 minutes." },
        }),
      { times: 1 },
    );
    await page.getByRole("button", { name: "Find items to combine" }).click();
    await expect(dialog.getByRole("alert")).toHaveText(/5 times an hour/);
    await checkState(page, "items to combine, not found");
    await dialog.getByRole("button", { name: "Done" }).click();

    for (const name of ["Chicken breast", "Chix breast bnls", "Brown eggs", "Example Farms brown eggs"]) {
      await api.addPurchase(name);
    }
    await page.getByRole("button", { name: "Find items to combine" }).click();
    const pairs = dialog.getByRole("list", { name: "Items that may be the same" });
    await expect(pairs.getByRole("listitem")).toHaveCount(2);
    await checkState(page, "items to combine, the list");

    await pairs.getByRole("button", { name: /^Combine Chix/ }).click();
    await pairs.getByRole("button", { name: /^Not the same: Example/ }).click();
    await expect(status).toHaveText("That's every suggestion.");
    await checkState(page, "items to combine, all handled");
  });
});

test.describe(() => {
  // The states read from a rewritten answer, and building and searching held, use page.route, which doesn't see
  // requests a service worker handles.
  test.use({ serviceWorkers: "block" });

  test("member: the Kroger cart, in each state", async ({ freshMember: { page, api } }) => {
    const openCart = async () => {
      await openMenu(page);
      await page.getByRole("button", { name: "Kroger cart" }).click();
      await expect(page.getByRole("heading", { level: 2, name: "Kroger cart" })).toBeVisible();
    };
    /** Shows the cart again with the current run's answer rewritten by `change`. */
    const showRewritten = async (change: (run: Record<string, unknown>) => Record<string, unknown>) => {
      await openMenu(page);
      await page.getByRole("button", { name: "Priorities" }).click();
      await page.route("**/api/cart-runs/current", async (route) => {
        const answer = (await (await route.fetch()).json()) as { run: Record<string, unknown> };
        await route.fulfill({ json: { run: change(answer.run) } });
      });
      await openCart();
    };

    await planCartWeek(api);
    await generateCartWeek(api);
    const groceries = (await api.listBuckets()).find((bucket) => bucket.name === "Groceries")!;
    // Nothing in the fake catalog matches it: a line that needs a look, with a search.
    await api.createTodo({ title: "Paper towels", bucketId: groceries.id });

    await page.goto("/");
    await openCart();
    await expect(page.getByText("Nothing to review. Build a cart from your Groceries list.")).toBeVisible();
    await checkState(page, "Kroger cart: nothing to review");

    // Building: the polls are held, so the run stays as the build's answer left it.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(/\/api\/cart-runs\/[0-9a-f]{24}$/, async (route) => {
      await held;
      await route.continue();
    });
    try {
      await page.getByRole("button", { name: "Build Kroger cart" }).click();
      await expect(page.getByText("Searching Example Market Exampleton for your Groceries list.")).toBeVisible();
      await checkState(page, "Kroger cart: building");
    } finally {
      release();
      await page.unrouteAll({ behavior: "wait" });
    }
    await expectReview(page);

    // Every group: needs a look (Paper towels), a question, in the cart, skipped and done; and the list changed.
    const butter = cartRow(page, "Butter");
    await butter.getByRole("button", { name: "Change Butter" }).click();
    await butter.getByRole("button", { name: "Skip Butter", exact: true }).click();
    await expect(page.getByTestId("announcer")).toContainText("Skipped Butter.");
    const milk = (await api.listTodos()).find((todo) => todo.title === "Milk")!;
    await api.completeTodo(milk.id);
    await openMenu(page);
    await page.getByRole("button", { name: "Priorities" }).click();
    await openCart();
    await expect(page.getByRole("heading", { level: 3, name: /^Done on your list/ })).toBeVisible();
    await expect(page.getByText("Your Groceries list changed.")).toBeVisible();
    await checkState(page, "Kroger cart: review with every group, and the list changed");

    // A search out, then nothing matched.
    const towels = cartRow(page, "Paper towels");
    let releaseSearch!: () => void;
    const searching = new Promise<void>((resolve) => (releaseSearch = resolve));
    await page.route("**/api/cart-runs/*/lines/*/search", async (route) => {
      await searching;
      await route.continue();
    });
    try {
      await towels.getByRole("textbox", { name: "Search Kroger for Paper towels" }).fill("kitchen roll");
      await towels.getByRole("button", { name: "Search", exact: true }).click();
      await expect(towels.getByRole("button", { name: "Searching…" })).toHaveAttribute("aria-disabled", "true");
      await checkState(page, "Kroger cart: searching");
    } finally {
      releaseSearch();
      await page.unrouteAll({ behavior: "wait" });
    }
    await expect(towels).toContainText("Nothing matched “kitchen roll”. Try other words.");
    await checkState(page, "Kroger cart: nothing matched");

    // Swap: the products picked as usual, then one turned down, with Pick this time.
    const thighs = cartRow(page, "Chicken thighs");
    await thighs.getByRole("button", { name: "Change Chicken thighs" }).click();
    await thighs.getByRole("button", { name: "Swap Chicken thighs" }).click();
    const swap = page.getByRole("dialog", { name: "Swap Chicken thighs" });
    await expect(swap.getByText("You turned this down.")).toBeVisible();
    await expect(swap.getByRole("button", { name: /^Pick this time: Valuemax/ })).toBeVisible();
    await checkState(page, "Kroger cart: swap");
    await swap.getByRole("button", { name: "Close" }).click();

    // Buy elsewhere, refusing Kroger.
    const spaghetti = cartRow(page, "Spaghetti");
    await spaghetti.getByRole("button", { name: "Change Spaghetti" }).click();
    await spaghetti.getByRole("button", { name: "Buy elsewhere: Spaghetti" }).click();
    const elsewhere = page.getByRole("dialog", { name: "Buy Spaghetti elsewhere" });
    await elsewhere.getByRole("combobox", { name: "Store" }).fill("Kroger");
    await elsewhere.getByRole("button", { name: "Buy elsewhere" }).click();
    await expect(elsewhere.getByText("Name a store other than Kroger")).toBeVisible();
    await checkState(page, "Kroger cart: buy elsewhere, with an error");
    await elsewhere.getByRole("button", { name: "Cancel" }).click();

    type Line = Record<string, unknown> & { title: string; candidates: Array<Record<string, unknown>> };
    const lines = (run: Record<string, unknown>) => run.lines as Line[];

    // A product tried and not rated: its question, and its note in Swap.
    await showRewritten((run) => ({
      ...run,
      lines: lines(run).map((line) => {
        if (line.title !== "Chicken thighs") return line;
        const tried = line.candidates.find((candidate) => candidate.brand === "Kroger")!;
        return {
          ...line,
          rate: { upc: tried.upc, brand: tried.brand, description: tried.description },
          candidates: line.candidates.map((candidate) =>
            candidate === tried ? { ...candidate, approval: "tried" } : candidate,
          ),
        };
      }),
    }));
    await expect(page.getByText(/^You tried Kroger® Boneless Skinless Chicken Thighs last time/)).toBeVisible();
    await checkState(page, "Kroger cart: a product tried and not rated");
    await page.unrouteAll({ behavior: "wait" });

    await showRewritten((run) => ({ ...run, stale: false, pricesStale: true }));
    await expect(page.getByText("Prices may have changed.")).toBeVisible();
    await checkState(page, "Kroger cart: prices old");
    await page.unrouteAll({ behavior: "wait" });

    await showRewritten((run) => ({ ...run, stale: false, failure: "unavailable" }));
    await expect(page.getByText(/^Couldn't rebuild: Kroger isn't answering/)).toBeVisible();
    await checkState(page, "Kroger cart: a failed rebuild");
    await page.unrouteAll({ behavior: "wait" });

    await showRewritten((run) => ({ ...run, status: "failed", lines: [], failure: "rateLimited" }));
    await expect(page.getByRole("heading", { level: 3, name: "Your cart couldn't be built" })).toBeVisible();
    await checkState(page, "Kroger cart: failed");
    await page.unrouteAll({ behavior: "wait" });
  });

  test("member: the Kroger account, and sending the cart, in each state", async ({ freshMember: { page, api } }) => {
    const openCart = async () => {
      await openMenu(page);
      await page.getByRole("button", { name: "Kroger cart" }).click();
      await expect(page.getByRole("heading", { level: 2, name: "Kroger cart" })).toBeVisible();
    };
    const leave = async () => {
      await openMenu(page);
      await page.getByRole("button", { name: "Priorities" }).click();
    };
    /** From now on, the connection is asked about and answers `status`, whatever the account's is. */
    const answerConnection = (status: string, linkedAt: string | null) =>
      page.route("**/api/kroger/connection", (route) => route.fulfill({ json: { status, linkedAt } }));

    await planCartWeek(api);
    await generateCartWeek(api);
    const groceries = (await api.listBuckets()).find((bucket) => bucket.name === "Groceries")!;
    // Nothing in the fake catalog matches it, so it stays behind when the cart is sent.
    await api.createTodo({ title: "Paper towels", bucketId: groceries.id });
    await page.goto("/");

    await test.step("Preferences: Kroger account", async () => {
      const account = page.getByRole("region", { name: "Kroger account" });
      await openPreferences(page);
      await expect(account.getByText("Not connected")).toBeVisible();
      await checkState(page, "Kroger account: not connected");
      await signInToKroger(page, account.getByRole("button", { name: "Connect Kroger" }), "Allow");
      await expect(account.getByText(/Connected on/)).toBeVisible();
      await checkState(page, "Kroger account: connected");
      await account.getByRole("button", { name: "Disconnect" }).click();
      await expect(page.getByRole("dialog", { name: "Disconnect Kroger?" })).toBeVisible();
      await checkState(page, "Kroger account: disconnect");
      await page.keyboard.press("Escape");
      await leave();

      await answerConnection("needsRelink", new Date().toISOString());
      await openPreferences(page);
      await expect(account.getByText("Kroger needs you to sign in again")).toBeVisible();
      await checkState(page, "Kroger account: sign in again");
      await page.unrouteAll({ behavior: "wait" });
      await leave();
    });

    await test.step("review: Send, by the account's state", async () => {
      await openCart();
      await page.getByRole("button", { name: "Build Kroger cart" }).click();
      await expectReview(page);
      await leave();
      await answerConnection("none", null);
      await openCart();
      await expect(page.getByRole("button", { name: "Connect Kroger to send" })).toBeVisible();
      await checkState(page, "Kroger cart: connect to send");
      await page.unrouteAll({ behavior: "wait" });
      await leave();
    });

    const send = page.getByRole("button", { name: /^Send to Kroger cart/ });
    const confirm = page.getByRole("dialog", { name: /^Send \d+ items? to your Kroger cart\?$/ });

    await test.step("review: a send that couldn't start, and the dialogs before one", async () => {
      await page.route("**/api/cart-runs/current", async (route) => {
        const answer = (await (await route.fetch()).json()) as { run: Record<string, unknown> };
        const sentBefore = { count: 2, lastSentAt: new Date().toISOString() };
        await route.fulfill({ json: { run: { ...answer.run, sentBefore } } });
      });
      await openCart();
      await send.click();
      await expect(confirm).toContainText("1 item needs a look and won't be sent.");
      await checkState(page, "Kroger cart: before sending");

      // Whether the items going were sent before is the server's to say.
      await page.route("**/api/cart-runs/*/send", (route) =>
        route.fulfill({ status: 409, json: { message: "2 were sent.", code: "sentBefore", count: 2 } }),
      );
      await confirm.getByRole("button", { name: /^Send \d/ }).click();
      await expect(confirm).toContainText("You sent 2 of these on");
      await checkState(page, "Kroger cart: before sending items sent before");

      await page.route("**/api/cart-runs/*/send", (route) =>
        route.fulfill({ status: 503, json: { message: "Chexter is restarting. Try again in a moment." } }),
      );
      await confirm.getByRole("button", { name: /^Send \d/ }).click();
      await expect(page.getByText("Chexter is restarting. Try again in a moment.")).toBeVisible();
      await checkState(page, "Kroger cart: a send that couldn't start");
      // The problem makes the bar taller: what's tabbed to still scrolls clear of all of it.
      const { bar, clear } = await page.evaluate(() => ({
        bar: document.querySelector<HTMLElement>(".cart-footer.bar")!.offsetHeight,
        clear: parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom),
      }));
      expect(clear).toBeGreaterThan(bar);
      await page.unrouteAll({ behavior: "wait" });
    });

    await test.step("sending, then success and Mark these done", async () => {
      // The polls are held, so the run stays as the send's answer left it.
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      await page.route(/\/api\/cart-runs\/[0-9a-f]{24}$/, async (route) => {
        await held;
        await route.continue();
      });
      try {
        await send.click();
        await confirm.getByRole("button", { name: /^Send \d/ }).click();
        await expect(page.getByRole("heading", { level: 3, name: "Adding to your Kroger cart…" })).toBeVisible();
        await checkState(page, "Kroger cart: sending");
      } finally {
        release();
        await page.unrouteAll({ behavior: "wait" });
      }
      await expect(page.getByRole("heading", { level: 3, name: /^Added \d+ items to your/ })).toBeVisible({
        timeout: 30_000,
      });
      await checkState(page, "Kroger cart: sent");
      await leave();
    });

    type Line = Record<string, unknown> & { title: string; sendResult: string | null };
    /** Shows the sent cart again as a stopped one, its lines' results rewritten by title. */
    const showStopped = async (failure: string, results: Record<string, string | null>) => {
      await page.route("**/api/cart-runs/current", async (route) => {
        const { run } = (await (await route.fetch()).json()) as { run: { lines: Line[] } };
        const lines = run.lines.map((line) =>
          line.title in results ? { ...line, sendResult: results[line.title] } : line,
        );
        await route.fulfill({ json: { run: { ...run, status: "sendStopped", failure, lines } } });
      });
      await openCart();
    };

    await test.step("stopped, for each reason", async () => {
      await showStopped("uncertain", { Milk: "unknown", Butter: "unknown", Spaghetti: null });
      await expect(page.getByRole("heading", { level: 3, name: "Kroger didn't confirm these 2 items" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Send the rest (1)" })).toBeVisible();
      await checkState(page, "Kroger cart: stopped, items not confirmed");
      await page.getByRole("button", { name: "Send these again" }).click();
      await expect(page.getByRole("dialog", { name: "Send these 2 items again?" })).toBeVisible();
      await checkState(page, "Kroger cart: before sending again");
      await page.keyboard.press("Escape");
      await page.unrouteAll({ behavior: "wait" });
      await leave();

      await showStopped("rateLimited", { Butter: null, Milk: "rejected" });
      await expect(page.getByRole("heading", { level: 3, name: "Kroger is busy. Send the rest later." })).toBeVisible();
      await expect(page.getByRole("heading", { level: 3, name: /^Kroger didn't accept/ })).toBeVisible();
      await checkState(page, "Kroger cart: stopped, Kroger busy");
      await page.unrouteAll({ behavior: "wait" });
      await leave();

      await answerConnection("needsRelink", new Date().toISOString());
      await showStopped("needsRelink", { Butter: null });
      await expect(page.getByRole("button", { name: "Reconnect Kroger" })).toBeVisible();
      await checkState(page, "Kroger cart: stopped, sign in again");
      await page.unrouteAll({ behavior: "wait" });
      await leave();
    });

    await openCart();
    await page.getByRole("button", { name: "Mark these done" }).click();
    await expect(page.getByText(/^✓ Marked \d+ items done/)).toBeVisible();
    await checkState(page, "Kroger cart: sent, marked done");
  });
});
