import { createHash } from "node:crypto";

import {
  test as base,
  expect,
  type APIRequestContext,
  type APIResponse,
  type BrowserContext,
  type BrowserContextOptions,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";

import { taskTitleKey } from "../packages/shared/src/cadence";
import { addDays, dayToIso, localDay, mondayOf } from "../packages/shared/src/calendar";
import { ADMIN_STORAGE_STATE, ORIGIN } from "./env";

export { expect };

/** The password every e2e-made member signs up with. */
export const MEMBER_PASSWORD = "correct horse battery staple";

/**
 * A recipe every new account is seeded with (apps/backend/src/db/seed.ts), and
 * one of its ingredients, which becomes a Groceries task.
 */
export const SEEDED_RECIPE = "Sheet-Pan Chicken Thighs";
export const SEEDED_INGREDIENT = "Chicken thighs";

/**
 * Invented receipt images (Phase 6 T5), drawn by `pnpm receipts:render` from
 * the text beside them, to choose on "Add several"'s Photo tab. The fake
 * model answers the same items whatever the photos show.
 */
export const RECEIPT_IMAGES = {
  paper: "apps/backend/test/fixtures/receipt-images/paper-receipt.jpg",
  order: "apps/backend/test/fixtures/receipt-images/order-screenshot-1.jpg",
} as const;

/** A JPEG's size in pixels, from its frame header, or null when it has none. */
export function jpegSize(base64: string): { width: number; height: number } | null {
  const bytes = Buffer.from(base64, "base64");
  let at = 2;
  while (at + 9 < bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1] ?? 0;
    // A start-of-frame marker (C0–CF, but for C4, C8 and CC) holds the height, then the width.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
    }
    at += 2 + bytes.readUInt16BE(at + 2);
  }
  return null;
}

/** What the fake model reads off any receipt's photos (FAKE_RECEIPT_ITEMS), as the preview names the rows. */
export const FAKE_RECEIPT_ROWS = [
  "KRO 2% RF MLK GAL",
  "BANANAS",
  "Example Farms Large Brown Eggs 12 ct",
  "GRND BEEF 80/20",
];

/** The fields of the API's responses the specs use. */
export type Bucket = { id: string; name: string; color: string };
export type Todo = {
  id: string;
  title: string;
  notes: string | null;
  bucketId: string | null;
  isFlagged: boolean;
  status: string;
  dueDate: string | null;
  recurrence: { freq: string; interval: number; byWeekday: number[] | null; anchor: string; slot: string } | null;
};
export type CreatedInvite = { id: string; url: string; expiresAt: string };

/**
 * Sends a request; on a 429 waits out the window the server reports
 * (Retry-After, in seconds) and sends it once more, adding the wait to the
 * test's timeout. Invite creation and signup are limited to 10 a minute per
 * IP, in a fixed window from the first request. Each project makes about ten
 * of each and both projects share one server, so a fast run can put the
 * eleventh inside one window.
 */
export async function sendPastRateLimit(testInfo: TestInfo, send: () => Promise<APIResponse>): Promise<APIResponse> {
  const response = await send();
  if (response.status() !== 429) {
    return response;
  }
  const waitMs = (Number(response.headers()["retry-after"] ?? 60) + 1) * 1000;
  testInfo.setTimeout(testInfo.timeout + waitMs);
  await new Promise((resolve) => setTimeout(resolve, waitMs));
  return send();
}

/**
 * The UI's half of `sendPastRateLimit`: clicks `button`, and if the page
 * reports a 429 ("Rate limit exceeded, retry in 7 seconds", in the error
 * banner or a form's error) rather than `done` showing, waits out that window
 * and clicks once more, adding the wait to the test's timeout. For a
 * rate-limited action a spec takes through the page (the smoke's Create
 * invite and signup).
 */
export async function clickPastRateLimit(testInfo: TestInfo, button: Locator, done: Locator): Promise<void> {
  await button.click();
  const limited = button.page().getByText(/Rate limit exceeded, retry in \d+ seconds?/);
  await expect(done.or(limited).first()).toBeVisible();
  if (!(await limited.isVisible())) {
    return;
  }
  const seconds = Number(/retry in (\d+)/.exec(await limited.innerText())?.[1] ?? 60);
  const waitMs = (seconds + 1) * 1000;
  testInfo.setTimeout(testInfo.timeout + waitMs);
  await button.page().waitForTimeout(waitMs);
  await button.click();
}

/** A batch of meal ideas, as much of it as the specs read. */
export type MealIdeasBatch = {
  id: string;
  status: "writing" | "ready" | "failed";
  ideas: Array<{
    id: string;
    title: string;
    cuisine: string | null;
    mainIngredients: { itemKey: string; name: string }[];
  }>;
};

/** An item's settings, as far as the specs read them: where it's bought, and its product ratings (Phase 7 T3). */
type ItemSettingSummary = {
  itemKey: string;
  store: string | null;
  products: Array<{ upc: string; status: "approved" | "tried" | "rejected" }>;
};

/**
 * Arrange data through the real API instead of the UI. Wraps a request
 * context that carries a session (a browser context's `request`, or the admin
 * one from the `api` fixture) and adds the Origin header the backend's CSRF
 * check requires on every non-GET request. A rate-limited request is retried
 * once (`sendPastRateLimit`).
 */
export class Api {
  constructor(
    readonly request: APIRequestContext,
    private readonly testInfo: TestInfo,
  ) {}

  private async send<T>(method: string, url: string, data?: unknown): Promise<T> {
    const response = await sendPastRateLimit(this.testInfo, () =>
      this.request.fetch(url, { method, data, headers: { Origin: ORIGIN } }),
    );
    if (!response.ok()) {
      throw new Error(`${method} ${url} failed: ${response.status()} ${await response.text()}`);
    }
    return (response.status() === 204 ? undefined : await response.json()) as T;
  }

  createBucket(name: string, color = "#06B6D4"): Promise<Bucket> {
    return this.send("POST", "/api/buckets", { name, color });
  }

  async listBuckets(): Promise<Bucket[]> {
    return (await this.send<{ buckets: Bucket[] }>("GET", "/api/buckets")).buckets;
  }

  createTodo(input: {
    title: string;
    notes?: string | null;
    bucketId?: string | null;
    /** ISO datetime. */
    dueDate?: string | null;
    isFlagged?: boolean;
    /** A repeating task needs a due date. */
    recurrence?: { freq: "daily" | "weekly" | "monthly"; interval: number; byWeekday: number[] | null } | null;
  }): Promise<Todo> {
    return this.send("POST", "/api/todos", { bucketId: null, dueDate: null, ...input });
  }

  flagTodo(id: string, isFlagged = true): Promise<Todo> {
    return this.send("PATCH", `/api/todos/${id}`, { isFlagged });
  }

  async completeTodo(id: string): Promise<Todo> {
    const result = await this.send<{ todo: Todo }>("POST", `/api/todos/${id}/complete`, { today: localDay() });
    return result.todo;
  }

  async listTodos(): Promise<Todo[]> {
    return (await this.send<{ todos: Todo[] }>("GET", "/api/todos")).todos;
  }

  reorderTodos(orderedIds: string[]): Promise<void> {
    return this.send("POST", "/api/todos/reorder", { orderedIds });
  }

  /**
   * A recipe with these ingredients (none by default) and no steps. Each is
   * one, unless it comes with its own amount ("2 lb").
   */
  createRecipe(
    name: string,
    ingredients: Array<string | { name: string; quantity: string }> = [],
  ): Promise<{ id: string; name: string }> {
    return this.send("POST", "/api/recipes", {
      name,
      servings: 2,
      instructions: [],
      ingredients: ingredients.map((ingredient) =>
        typeof ingredient === "string"
          ? { name: ingredient, quantity: "1", storeQuantity: "1" }
          : { name: ingredient.name, quantity: ingredient.quantity, storeQuantity: ingredient.quantity },
      ),
    });
  }

  async listRecipes(): Promise<Array<{ id: string; name: string }>> {
    return (await this.send<{ recipes: Array<{ id: string; name: string }> }>("GET", "/api/recipes")).recipes;
  }

  deleteRecipe(id: string): Promise<void> {
    return this.send("DELETE", `/api/recipes/${id}`);
  }

  /** Saves the Kroger store (Phase 5 T3); in fake mode, 00000001 is Example Market Exampleton. */
  setKrogerStore(locationId: string): Promise<unknown> {
    return this.send("PUT", "/api/kroger/store", { locationId });
  }

  /** The recipes with ingredients on sale, and their deals by item (Phase 5 T6). */
  recipeDeals(): Promise<{ deals: Record<string, Array<{ productId: string; description: string }>> }> {
    return this.send("GET", "/api/recipe-deals");
  }

  /**
   * Records that the user bought this product as this item: the deals then
   * mark it "Your usual". `rawText` is a receipt's words for it, saved as the
   * product's description.
   */
  addPurchaseOf(name: string, upc: string, product: { brand?: string; rawText?: string } = {}): Promise<unknown> {
    return this.send("POST", "/api/purchases/bulk", {
      requestId: crypto.randomUUID(),
      entries: [{ name, upc, ...product }],
    });
  }

  /** A thumbs up or down on a product (Phase 7 T3), as Purchase history's thumbs send it. */
  rateProduct(
    itemKey: string,
    product: { upc: string; brand: string | null; description: string },
    rating: "up" | "down",
  ): Promise<unknown> {
    return this.send("PATCH", "/api/items", { itemKey, productRating: { ...product, rating } });
  }

  /** Replaces the profile's product rules, e.g. `[{ productTypeKey: "produce", preferTags: ["organic"] }]`. */
  setProductRules(rules: Array<{ productTypeKey: string; preferTags?: string[] }>): Promise<unknown> {
    return this.send("PATCH", "/api/profile", { productTypeRules: rules });
  }

  /** Plans a recipe for dinner this week (the local week's Monday), on `dayOfWeek`. */
  planMeal(recipeId: string, dayOfWeek = "monday"): Promise<unknown> {
    return this.send("POST", "/api/meal-plans", {
      recipeId,
      weekOf: dayToIso(mondayOf(localDay())),
      dayOfWeek,
      slot: "dinner",
      servingsPlanned: 2,
    });
  }

  /** Asks for a batch of meal ideas (Phase 6 T6, on the fake model) and waits until it's written. */
  async suggestMeals(): Promise<MealIdeasBatch> {
    await this.send("POST", "/api/meal-ideas");
    for (let tries = 0; tries < 50; tries++) {
      const { batch } = await this.send<{ batch: MealIdeasBatch | null }>("GET", "/api/meal-ideas");
      if (batch?.status === "ready") return batch;
      if (batch?.status === "failed") throw new Error("The meal ideas batch failed");
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error("The meal ideas batch wasn't written in time");
  }

  /** Feedback on one idea, as its card's buttons send it: `{ kind: "notForMe", reason, trait, never }`. */
  ideaFeedback(batchId: string, ideaId: string, feedback: Record<string, unknown>): Promise<unknown> {
    return this.send("POST", `/api/meal-ideas/${batchId}/ideas/${ideaId}/feedback`, feedback);
  }

  /** Generates `weekOf`'s shopping list (an ISO datetime); a week with no meals only makes the Groceries bucket. */
  generateShoppingList(weekOf: string): Promise<{ bucketId: string; todos: Todo[] }> {
    return this.send("POST", "/api/meal-plans/generate-shopping-list", { weekOf });
  }

  /** What the user has said about each item (Phase 4 T7): where it is bought, among other things. */
  async listItemSettings(): Promise<ItemSettingSummary[]> {
    return (await this.send<{ settings: ItemSettingSummary[] }>("GET", "/api/items")).settings;
  }

  /** A purchase added by hand (Phase 4 T7): `at` is an ISO datetime, now if left out. */
  addPurchase(name: string, { brand, at }: { brand?: string; at?: string } = {}): Promise<{ itemKey: string }> {
    return this.send("POST", "/api/purchases", { name, brand, at });
  }

  /** Every item's purchase history, staples first. */
  async listPurchaseItems(): Promise<Array<{ itemKey: string; displayName: string; totalPurchases: number }>> {
    return (
      await this.send<{ items: Array<{ itemKey: string; displayName: string; totalPurchases: number }> }>(
        "GET",
        "/api/purchases",
      )
    ).items;
  }

  createInvite(): Promise<CreatedInvite> {
    return this.send("POST", "/api/invites");
  }
}

/**
 * The key that moves focus to the next control, every control included.
 * WebKit's Tab, like Safari's by default, skips buttons and links and stops
 * only on text fields; Option+Tab stops on everything. Pass `shift` for the
 * previous control.
 */
export function tabKey(page: Page, { shift = false } = {}): string {
  const tab = shift ? "Shift+Tab" : "Tab";
  return page.context().browser()?.browserType().name() === "webkit" ? `Alt+${tab}` : tab;
}

/**
 * Presses Tab until `target` has focus. Pass `shift` to go backwards, for a
 * target earlier in the page than the focused control, rather than relying on
 * focus wrapping round the end of the document.
 */
export async function tabTo(page: Page, target: Locator, { shift = false } = {}): Promise<void> {
  const key = tabKey(page, { shift });
  // A guard against a target Tab can't reach. A seeded member's generated Groceries list is about 20 cards of 4 stops
  // each, below the header's buttons (Build Kroger cart among them since Phase 7 T6).
  for (let presses = 0; presses < 120; presses++) {
    if (await target.evaluate((element) => element === document.activeElement)) {
      return;
    }
    await page.keyboard.press(key);
  }
  throw new Error(`Tab never reached ${target.toString()}`);
}

/** Tabs to `target` (backwards with `shift`), presses Enter. */
export async function pressEnterOn(page: Page, target: Locator, { shift = false } = {}): Promise<void> {
  await tabTo(page, target, { shift });
  await page.keyboard.press("Enter");
}

/** Tabs to `target`, types `text`. */
export async function typeInto(page: Page, target: Locator, text: string): Promise<void> {
  await tabTo(page, target);
  await page.keyboard.type(text);
}

/**
 * Adds a weekly repeat suggestion for `title` (T10) to the server's own answer
 * to every complete request from now on, as a regular task's third weekly
 * completion would get: the completion is real, only the offer is added.
 * Block service workers in a spec that uses it: in WebKit the route misses
 * requests from a page the worker controls, POSTs included.
 */
export async function offerRepeatOnComplete(page: Page, title: string): Promise<void> {
  await page.route("**/api/todos/*/complete", async (route) => {
    const response = await route.fetch();
    const answer = (await response.json()) as Record<string, unknown>;
    const recurrenceSuggestion = {
      titleKey: taskTitleKey(title),
      freq: "weekly",
      interval: 1,
      nextDueDate: dayToIso(addDays(localDay(), 7)),
    };
    await route.fulfill({ response, json: { ...answer, recurrenceSuggestion } });
  });
}

/**
 * Presses `target` as the project's user would: a tap on the phone, a click
 * on the desk. In WebKit's phone emulation a mouse click on a Priorities card
 * (draggable) never lands, nor does one after a tap; a tap does.
 */
export async function tapOrClick(target: Locator): Promise<void> {
  await (test.info().project.use.hasTouch ? target.tap() : target.click());
}

/**
 * Makes the sidebar reachable. In the narrow layout (the mobile-webkit
 * project) it's a drawer behind the top bar's Menu button: this opens it,
 * with a click, or with `keyboard` by Tabbing to Menu (backwards with
 * `shift`) and pressing Enter, and waits for focus on its Close button. Picking
 * a view or a bucket closes it again. Where the sidebar always shows, and when
 * the drawer is already open, does nothing. Returns whether it opened the
 * drawer. Call it once the signed-in app is up.
 */
export async function openMenu(page: Page, { keyboard = false, shift = false } = {}): Promise<boolean> {
  // The signed-in app's <main> (the loading and sign-in pages' has no id): up means the layout is.
  await expect(page.locator("#main")).toBeVisible();
  const menu = page.getByRole("button", { name: "Menu", exact: true });
  if (!(await menu.isVisible()) || (await menu.getAttribute("aria-expanded")) === "true") {
    return false;
  }
  if (keyboard) {
    await pressEnterOn(page, menu, { shift });
  } else {
    await menu.click();
  }
  await expect(page.getByRole("button", { name: "Close menu" })).toBeFocused();
  return true;
}

/** Goes to Preferences from the sidebar and waits for its heading. */
export async function openPreferences(page: Page): Promise<void> {
  await openMenu(page);
  await page.getByRole("button", { name: "Preferences" }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Preferences" })).toBeVisible();
}

/**
 * From Preferences, opens the Kroger store picker, searches 00001 (where the
 * fake adapter, e2e's KROGER_MODE, has all three of its stores), and saves
 * `name` with its own button.
 */
export async function chooseStore(page: Page, name: string): Promise<void> {
  await page
    .getByRole("region", { name: "Your Kroger store" })
    .getByRole("button", { name: /Choose a store|Change store/ })
    .click();
  const dialog = page.getByRole("dialog", { name: "Choose your Kroger store" });
  await dialog.getByRole("textbox", { name: "ZIP code" }).fill("00001");
  await dialog.getByRole("button", { name: "Search" }).click();
  await expect(dialog.getByRole("region", { name: "Stores near 00001" })).toBeVisible();
  await dialog.getByRole("button", { name: `Use this store ${name}` }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("announcer")).toHaveText(`Your store is now ${name}`);
}

/** The token from an invite URL's `#invite=` fragment. */
export function inviteTokenFrom(url: string): string {
  const token = new URLSearchParams(new URL(url).hash.slice(1)).get("invite");
  if (!token) {
    throw new Error(`No invite token in ${url}`);
  }
  return token;
}

export type SignedUp = { email: string; displayName: string; userId: string; api: Api };

/**
 * Signs a new member up through `request`: the browser context's own (the
 * member is then signed in there) or a separate one (the browser has no
 * session for them yet). Costs an invite and a signup (see `freshMember`).
 */
export async function signUp(
  request: APIRequestContext,
  admin: Api,
  label: string,
  unique: (label: string) => string,
  testInfo: TestInfo,
): Promise<SignedUp> {
  const invite = await admin.createInvite();
  const email = `${unique(label).replace(/\W+/g, "-")}@example.com`;
  const displayName = unique(label);
  const response = await sendPastRateLimit(testInfo, () =>
    request.post("/api/auth/signup", {
      headers: { Origin: ORIGIN },
      data: { inviteToken: inviteTokenFrom(invite.url), email, displayName, password: MEMBER_PASSWORD },
    }),
  );
  if (!response.ok()) {
    throw new Error(`Signup failed: ${response.status()} ${await response.text()}`);
  }
  const { user } = (await response.json()) as { user: { id: string } };
  return { email, displayName, userId: user.id, api: new Api(request, testInfo) };
}

/**
 * Signs in through the sign-in form. Login is limited to 10 a minute per IP
 * and other specs log in too, so on a 429 it waits out the window and tries
 * once more (as `sendPastRateLimit` does for API calls).
 */
export async function signInThroughForm(page: Page, email: string, testInfo: TestInfo): Promise<void> {
  const submit = async () => {
    await page.getByRole("textbox", { name: "Email" }).fill(email);
    await page.getByLabel("Password").fill(MEMBER_PASSWORD);
    const [response] = await Promise.all([
      page.waitForResponse((candidate) => new URL(candidate.url()).pathname === "/api/auth/login"),
      page.getByRole("button", { name: "Sign in" }).click(),
    ]);
    return response;
  };
  const response = await submit();
  if (response.status() === 429) {
    const waitMs = (Number(response.headers()["retry-after"] ?? 60) + 1) * 1000;
    testInfo.setTimeout(testInfo.timeout + waitMs);
    await page.waitForTimeout(waitMs);
    await submit();
  }
}

export type Member = { page: Page; api: Api; email: string; displayName: string };

/**
 * An init script for every context: stops Chromium's own `beforeinstallprompt`
 * before the app hears it. The production build is installable, so headless
 * Chromium can make a real offer at any point, and the sidebar's Install app
 * button would appear mid-test (changing Tab order and what the scans see) or
 * replace a spec's synthetic offer. Only trusted events are stopped, so a
 * spec's own `dispatchEvent` still reaches the app.
 */
function ignoreRealInstallOffers(): void {
  window.addEventListener(
    "beforeinstallprompt",
    (event) => {
      if (event.isTrusted) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    { capture: true },
  );
}

type Fixtures = {
  /** Opens a browser context with the project's device settings; closed after the test. */
  newContext: (options?: BrowserContextOptions) => Promise<BrowserContext>;
  /** A page signed in as the seeded admin. */
  adminPage: Page;
  /** The API as the seeded admin. */
  api: Api;
  /**
   * A new member: the admin creates an invite through the API and the member
   * signs up through the API, in a fresh context. Each one costs an invite and
   * a signup against the 10-per-minute limits (a 429 costs a minute's wait;
   * see `sendPastRateLimit`), so use it only where a spec
   * needs a second account, or an account's seeded state (meal plan, Groceries
   * list, empty Priorities) that the shared admin's runs would have changed.
   */
  freshMember: Member;
  /** A name unique to this test and project, e.g. `unique("Bucket")` → "Bucket 3f9a1c2e-1". */
  unique: (label: string) => string;
};

export const test = base.extend<Fixtures>({
  context: async ({ context }, use) => {
    await context.addInitScript(ignoreRealInstallOffers);
    await use(context);
  },

  newContext: async (
    {
      browser,
      viewport,
      userAgent,
      deviceScaleFactor,
      isMobile,
      hasTouch,
      baseURL,
      locale,
      timezoneId,
      serviceWorkers,
    },
    use,
  ) => {
    const contexts: BrowserContext[] = [];
    await use(async (options = {}) => {
      const context = await browser.newContext({
        viewport,
        userAgent,
        deviceScaleFactor,
        isMobile,
        hasTouch,
        baseURL,
        locale,
        timezoneId,
        // So `test.use({ serviceWorkers: "block" })` reaches these contexts too.
        serviceWorkers,
        ...options,
      });
      await context.addInitScript(ignoreRealInstallOffers);
      contexts.push(context);
      return context;
    });
    await Promise.all(contexts.map((context) => context.close()));
  },

  adminPage: async ({ newContext }, use) => {
    const context = await newContext({ storageState: ADMIN_STORAGE_STATE });
    await use(await context.newPage());
  },

  api: async ({ playwright, baseURL }, use, testInfo) => {
    const request = await playwright.request.newContext({ baseURL, storageState: ADMIN_STORAGE_STATE });
    await use(new Api(request, testInfo));
    await request.dispose();
  },

  freshMember: async ({ api, newContext, unique }, use, testInfo) => {
    const invite = await api.createInvite();
    const context = await newContext();
    const email = `${unique("member").replace(/\W+/g, "-")}@example.com`;
    const displayName = unique("Member");
    const response = await sendPastRateLimit(testInfo, () =>
      context.request.post("/api/auth/signup", {
        headers: { Origin: ORIGIN },
        data: { inviteToken: inviteTokenFrom(invite.url), email, displayName, password: MEMBER_PASSWORD },
      }),
    );
    if (!response.ok()) {
      throw new Error(`Signup failed: ${response.status()} ${await response.text()}`);
    }
    await use({ page: await context.newPage(), api: new Api(context.request, testInfo), email, displayName });
  },

  // Playwright requires the first argument to be a destructuring pattern, even an empty one.
  unique: async ({}, use, testInfo) => {
    // testId is unique per test and project; hash it to keep names short.
    const id = createHash("sha1").update(`${testInfo.testId}:${testInfo.retry}`).digest("hex").slice(0, 8);
    let count = 0;
    await use((label) => `${label} ${id}-${++count}`);
  },
});
