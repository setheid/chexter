import type { APIRequestContext, Page, TestInfo } from "@playwright/test";

import { ORIGIN } from "../env";
import { Api, MEMBER_PASSWORD, expect, inviteTokenFrom, openMenu, sendPastRateLimit, test } from "../fixtures";
import { expectControlled } from "./update";

/**
 * The per-user API cache (Phase 3 T4) in real browsers: two members in one
 * browser context share one service worker and one Cache Storage, as two
 * people on one shared browser would. After A signs out and B signs in, an
 * offline reload shows B's data and nothing of A's, and only B's cache
 * exists. The rules themselves are unit-tested in
 * apps/frontend/test/sw/apiCache.test.ts.
 */

type SignedUp = { email: string; displayName: string; userId: string; api: Api };

/**
 * Signs a new member up through `request`: the browser context's own (the
 * member is then signed in there) or a separate one (the browser has no
 * session for them yet). Costs an invite and a signup (see `freshMember`).
 */
async function signUp(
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
async function signInThroughForm(page: Page, email: string, testInfo: TestInfo): Promise<void> {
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

/** The page's per-user API cache names. */
function apiCacheNames(page: Page): Promise<string[]> {
  return page.evaluate(async () => (await caches.keys()).filter((name) => name.startsWith("api-")));
}

test("offline after A signs out and B signs in, the page has only B's data, and only B's cache exists", async ({
  api,
  newContext,
  playwright,
  baseURL,
  unique,
}, testInfo) => {
  const context = await newContext();
  // A signs up in the browser context, so the browser holds A's session.
  const a = await signUp(context.request, api, "Member A", unique, testInfo);
  // B signs up elsewhere, and signs in through the form below.
  const bRequest = await playwright.request.newContext({ baseURL });
  const b = await signUp(bRequest, api, "Member B", unique, testInfo);

  const aBucket = await a.api.createBucket(unique("A's bucket"));
  const aTask = await a.api.createTodo({ title: unique("A's task"), bucketId: aBucket.id, isFlagged: true });
  const aRecipe = await a.api.createRecipe(unique("A's recipe"));
  const bTask = await b.api.createTodo({ title: unique("B's task"), isFlagged: true });
  await bRequest.dispose();

  const page = await context.newPage();
  await page.goto("/");
  await openMenu(page);
  await expect(page.getByText(`Signed in as ${a.displayName}`)).toBeVisible();
  // The first load installs the worker; the reload is the first load it sees.
  await expectControlled(page);

  await test.step("A opens Priorities, a bucket and Meal planning, then signs out", async () => {
    await page.reload();
    await expect(page.getByText(aTask.title)).toBeVisible();
    await openMenu(page);
    await page.getByRole("navigation", { name: "Buckets" }).getByRole("button", { name: aBucket.name }).click();
    await expect(page.getByRole("heading", { level: 2, name: aBucket.name })).toBeVisible();
    await openMenu(page);
    await page.getByRole("button", { name: "Meal planning" }).click();
    await expect(page.getByText(aRecipe.name).first()).toBeVisible();
    expect(await apiCacheNames(page)).toEqual([`api-${a.userId}`]);

    await openMenu(page);
    await page.getByRole("button", { name: "Log out" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  });

  await test.step("B signs in through the form and opens Priorities", async () => {
    await signInThroughForm(page, b.email, testInfo);
    await expect(page.getByText(bTask.title)).toBeVisible();
    await openMenu(page);
    await expect(page.getByText(`Signed in as ${b.displayName}`)).toBeVisible();
  });

  await test.step("offline, a reload shows B's name and task, and nothing of A's", async () => {
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByText(bTask.title)).toBeVisible();
    // Open in the narrow layout, so the text below has the drawer's names in it too.
    await openMenu(page);
    await expect(page.getByText(`Signed in as ${b.displayName}`)).toBeVisible();

    const text = await page.evaluate(() => document.body.innerText);
    for (const name of [a.displayName, aBucket.name, aTask.title, aRecipe.name]) {
      expect(text).not.toContain(name);
    }
    expect(await apiCacheNames(page)).toEqual([`api-${b.userId}`]);
  });
});

test("offline after a sign-out, a reload shows the sign-in page, and no API cache is left", async ({
  api,
  newContext,
  unique,
}, testInfo) => {
  const context = await newContext();
  const a = await signUp(context.request, api, "Member A", unique, testInfo);
  const aTask = await a.api.createTodo({ title: unique("A's task"), isFlagged: true });

  const page = await context.newPage();
  await page.goto("/");
  await expectControlled(page);
  await page.reload();
  await expect(page.getByText(aTask.title)).toBeVisible();
  expect(await apiCacheNames(page)).toEqual([`api-${a.userId}`]);

  await openMenu(page);
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  expect(await apiCacheNames(page)).toEqual([]);

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  await expect(page.getByText(aTask.title)).toHaveCount(0);
  expect(await apiCacheNames(page)).toEqual([]);
});
