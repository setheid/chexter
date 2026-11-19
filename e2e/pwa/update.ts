import { expect, type Page } from "@playwright/test";

export const UPDATE_MESSAGE = "A new version of Chexter is ready.";

/**
 * Waits for the service worker to be active and in control of `page`. Not by
 * `controller.state`: in WebKit, a page that reloaded while its new worker was
 * activating can keep reading "activating" from that object long after the
 * worker activated (a new tab reads "activated", and the worker serves fetches).
 */
export async function expectControlled(page: Page): Promise<void> {
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
}

/** Whether the page's registration has a new worker installed and waiting. */
export function hasWaitingWorker(page: Page): Promise<boolean> {
  return page.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration())?.waiting));
}

/**
 * Opens `path` in `page` (in a context with no worker yet) and leaves it the
 * way a deploy leaves an open tab: controlled by one worker, with a newer one
 * installed and waiting, so the update bar shows. No test-only code in the app.
 *
 * Playwright's routing sees a worker script's first fetch, but not the fetches
 * of later update checks, in both Chromium and WebKit (Phase 3 T3 Findings).
 * So the first install gets the built sw.js plus one comment, playing the old
 * version. With the route gone, the update check gets the real sw.js, which
 * differs by that comment, and the browser installs it as a new version.
 */
export async function openWithUpdateWaiting(page: Page, path: string): Promise<void> {
  const context = page.context();
  await context.route("**/sw.js", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `${await response.text()}\n// the previous build\n` });
  });
  await page.goto(path);
  await expectControlled(page);
  await context.unroute("**/sw.js");

  await page.evaluate(async () => {
    await (await navigator.serviceWorker.getRegistration())?.update();
  });
  await expect(page.getByText(UPDATE_MESSAGE)).toBeVisible();
}
