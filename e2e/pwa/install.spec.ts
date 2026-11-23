import { expect, openMenu, pressEnterOn, test } from "../fixtures";
import { pretendIosSafari } from "./install";

/**
 * The sidebar's Install app button (Phase 3 T5). Which state each browser is
 * in is unit-tested (apps/frontend/test/installPrompt.test.tsx); these check
 * what only a browser does: the dialog's focus return, and handing the button
 * press to Chromium's prompt.
 */

test("on iOS, Install app opens the steps, and closing them returns focus to the button", async ({
  adminPage: page,
}) => {
  await pretendIosSafari(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
  const install = page.getByRole("button", { name: "Install app" });
  const dialog = page.getByRole("dialog", { name: "Install Chexter" });

  await test.step("Esc", async () => {
    // From the keyboard: Safari doesn't focus a button on click, so there'd be nothing to return to.
    await openMenu(page, { keyboard: true });
    await pressEnterOn(page, install);
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Add to Home Screen");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    // The dialog's Esc, not the drawer's: in the narrow layout, the drawer stays open.
    await expect(install).toBeFocused();
  });

  await test.step("Got it", async () => {
    await page.keyboard.press("Enter");
    await expect(dialog).toBeVisible();
    await pressEnterOn(page, dialog.getByRole("button", { name: "Got it" }));
    await expect(dialog).toBeHidden();
    await expect(install).toBeFocused();
  });
});

test("in Chromium, Install app shows the browser's install prompt", async ({ adminPage: page, browserName }) => {
  test.skip(browserName !== "chromium", "beforeinstallprompt is Chromium's");

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
  // The offer Chromium makes when the app is installable, with prompt() stubbed:
  // a real prompt is browser UI a test can't answer.
  await page.evaluate(() => {
    const offer = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
      prompt: () => {
        (window as unknown as { installPrompted: number }).installPrompted = 1;
        return Promise.resolve();
      },
      userChoice: Promise.resolve({ outcome: "dismissed", platform: "web" }),
    });
    window.dispatchEvent(offer);
  });

  await pressEnterOn(page, page.getByRole("button", { name: "Install app" }));

  await expect
    .poll(() => page.evaluate(() => (window as unknown as { installPrompted?: number }).installPrompted))
    .toBe(1);
  // A prompt can be used once, so the button goes, and focus moves to the next control.
  await expect(page.getByRole("button", { name: "Install app" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Log out" })).toBeFocused();
});
