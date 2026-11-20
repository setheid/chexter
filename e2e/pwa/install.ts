import type { Page } from "@playwright/test";

/** Safari's own user agent on an iPhone, which the app checks for (src/lib/installPrompt.ts). */
const IPHONE_SAFARI_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";

/**
 * Makes `page` look like Safari on an iPhone to the install button (Phase 3
 * T5), on either project: the user agent the page reads is iPhone Safari's,
 * and `navigator.standalone` is `false`, so the state is "ios". Playwright's
 * WebKit is a desktop build with an iPhone user agent, and whether it has
 * `navigator.standalone` depends on the platform it was built for, so the
 * spec sets it rather than relying on it. A real `beforeinstallprompt` from
 * Chromium is already stopped for every spec (e2e/fixtures.ts). Call before
 * the first `goto`.
 */
export async function pretendIosSafari(page: Page): Promise<void> {
  await page.addInitScript((userAgent) => {
    Object.defineProperty(Navigator.prototype, "userAgent", { configurable: true, get: () => userAgent });
    try {
      Object.defineProperty(Navigator.prototype, "standalone", { configurable: true, get: () => false });
    } catch {
      // Already there and fixed: WebKit's own, which is false in a browser tab.
    }
  }, IPHONE_SAFARI_UA);
}
