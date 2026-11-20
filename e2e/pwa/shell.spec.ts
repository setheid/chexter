import { expect, test } from "../fixtures";
import { UPDATE_MESSAGE, expectControlled, hasWaitingWorker, openWithUpdateWaiting } from "./update";

/**
 * The service worker (Phase 3 T3): the app shell is precached, opens offline,
 * and a new version waits for the user's Reload. Both projects, each test in
 * a fresh context, so each starts with no worker installed.
 *
 * `context.setOffline` takes the worker's own fetches offline too, in both
 * Chromium and WebKit: an /api navigation fails rather than reaching the
 * server, so the pages below come from the precache.
 */

test("the first load installs the service worker, which then controls the page", async ({ newContext }) => {
  const page = await (await newContext()).newPage();
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expectControlled(page);
  // Signed out, the precache is the only cache: the API cache (T4) holds nothing without a signed-in user.
  expect(await page.evaluate(() => caches.keys())).toEqual([expect.stringMatching(/^workbox-precache-v2-/)]);
});

test("offline, the app still opens, and a path that isn't a page doesn't get the shell", async ({ newContext }) => {
  const context = await newContext();
  const page = await context.newPage();
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expectControlled(page);

  await context.setOffline(true);

  await test.step("a reload of / renders the sign-in page", async () => {
    await page.reload();
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await expect(page).toHaveTitle("Sign in · Chexter");
  });

  await test.step("an invite link renders the signup shell", async () => {
    await page.goto("/signup#invite=x");
    // The shell loaded; checking the invite needs the network.
    await expect(page.getByRole("heading", { name: "We couldn't check your invite" })).toBeVisible();
  });

  await test.step("an API path and a missing file go to the network, and fail", async () => {
    await expect(page.goto("/api/nope")).rejects.toThrow();
    await expect(page.goto("/robots.txt")).rejects.toThrow();
  });
});

test("Chromium reports the app installable", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Page.getInstallabilityErrors is a Chrome DevTools Protocol command");

  await page.goto("/");
  await expectControlled(page);
  const cdp = await page.context().newCDPSession(page);
  const { installabilityErrors } = await cdp.send("Page.getInstallabilityErrors");
  expect(installabilityErrors).toEqual([]);
});

test("a new version waits for Reload, then takes over the page", async ({ newContext }) => {
  const page = await (await newContext()).newPage();
  await openWithUpdateWaiting(page, "/");

  await test.step("the bar shows, and says so once", async () => {
    await expect(page.getByRole("button", { name: "Reload" })).toBeVisible();
    await expect(page.getByTestId("announcer")).toHaveText("Update available");
  });

  await test.step("the new version doesn't take over by itself", async () => {
    // Long enough for a worker that skipped waiting to have activated.
    await page.waitForTimeout(1000);
    expect(await hasWaitingWorker(page)).toBe(true);
    await expect(page.getByText(UPDATE_MESSAGE)).toBeVisible();
  });

  await test.step("Reload loads the page under the new version", async () => {
    await Promise.all([page.waitForEvent("load"), page.getByRole("button", { name: "Reload" }).click()]);
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await expectControlled(page);
    expect(await hasWaitingWorker(page)).toBe(false);
    await expect(page.getByText(UPDATE_MESSAGE)).toHaveCount(0);
  });
});
