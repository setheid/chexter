import type { Page } from "@playwright/test";

import { expect, openMenu, signInThroughForm, signUp, test, type Api } from "./fixtures";

/**
 * The Kroger store picker (Phase 5 T5) on the fake adapter's invented stores
 * (KROGER_MODE=fake, e2e/env.ts): a ZIP of 00001 finds all three, one of
 * which lists no pickup and one no time zone. The store is saved on the
 * profile, so it survives a reload, and each user has their own: in one
 * browser, after A signs out, B sees no store, and A's is back when A
 * signs in again.
 */

const EXAMPLETON = "Example Market Exampleton";
const SAMPLEVILLE = "Example Market Sampleville";
const TESTBURG = "Example Market Testburg";

async function openPreferences(page: Page): Promise<void> {
  await openMenu(page);
  await page.getByRole("button", { name: "Preferences" }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Preferences" })).toBeVisible();
}

/** Opens the picker, searches 00001, and saves `name` with its own button. */
async function chooseStore(page: Page, name: string): Promise<void> {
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

async function savedStoreId(api: Api): Promise<string | null> {
  const profile = (await (await api.request.get("/api/profile")).json()) as { krogerLocationId: string | null };
  return profile.krogerLocationId;
}

test("a Kroger store is chosen, kept across a reload, changed and removed, and is each user's own", async ({
  api,
  newContext,
  playwright,
  baseURL,
  unique,
}, testInfo) => {
  const context = await newContext();
  // A signs up in the browser context, so the browser holds A's session; B signs in through the form later.
  const a = await signUp(context.request, api, "Member A", unique, testInfo);
  const bRequest = await playwright.request.newContext({ baseURL });
  const b = await signUp(bRequest, api, "Member B", unique, testInfo);

  const page = await context.newPage();
  const section = page.getByRole("region", { name: "Your Kroger store" });
  await page.goto("/");
  await openPreferences(page);
  await expect(section.getByText("Choose the Kroger store you shop at to see its sales.")).toBeVisible();

  await test.step("search 00001: a store with no time zone can't be chosen, and says why", async () => {
    await section.getByRole("button", { name: "Choose a store" }).click();
    const dialog = page.getByRole("dialog", { name: "Choose your Kroger store" });
    await dialog.getByRole("textbox", { name: "ZIP code" }).fill("00001");
    await dialog.getByRole("button", { name: "Search" }).click();
    const results = dialog.getByRole("region", { name: "Stores near 00001" });
    await expect(page.getByTestId("announcer")).toHaveText("3 stores found");
    const testburg = results.getByRole("listitem").filter({ hasText: TESTBURG });
    await expect(testburg).toContainText("Kroger doesn't list this store's time zone");
    await expect(testburg.getByRole("button")).toHaveCount(0);
    await expect(results.getByRole("listitem").filter({ hasText: SAMPLEVILLE })).toContainText(
      "No pickup at this store",
    );
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toBeHidden();
  });

  await test.step("choose Exampleton", async () => {
    await chooseStore(page, EXAMPLETON);
    await expect(section).toContainText(EXAMPLETON);
    await expect(section).toContainText("100 Example St");
    expect(await savedStoreId(a.api)).toBe("00000001");
  });

  await test.step("it's there after a reload", async () => {
    await page.reload();
    await openPreferences(page);
    await expect(section).toContainText(EXAMPLETON);
    await expect(section.getByRole("button", { name: "Change store" })).toBeVisible();
  });

  await test.step("change it to Sampleville", async () => {
    await chooseStore(page, SAMPLEVILLE);
    await expect(section).toContainText(SAMPLEVILLE);
    await expect(section).toContainText("No pickup at this store");
    expect(await savedStoreId(a.api)).toBe("00000002");
  });

  await test.step("remove it", async () => {
    await section.getByRole("button", { name: "Remove" }).click();
    await expect(page.getByTestId("announcer")).toHaveText("Store removed");
    await expect(section.getByText("Choose the Kroger store you shop at to see its sales.")).toBeVisible();
    await expect(section).not.toContainText(SAMPLEVILLE);
    expect(await savedStoreId(a.api)).toBeNull();
  });

  await test.step("choose Exampleton again, then sign out", async () => {
    await chooseStore(page, EXAMPLETON);
    await openMenu(page);
    await page.getByRole("button", { name: "Log out" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  });

  await test.step("B signs in and has no store", async () => {
    await signInThroughForm(page, b.email, testInfo);
    await openPreferences(page);
    await expect(section.getByText("Choose the Kroger store you shop at to see its sales.")).toBeVisible();
    await expect(section).not.toContainText(EXAMPLETON);
    expect(await savedStoreId(b.api)).toBeNull();
    await openMenu(page);
    await page.getByRole("button", { name: "Log out" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  });

  await test.step("A signs back in, and the store is there", async () => {
    await signInThroughForm(page, a.email, testInfo);
    await openPreferences(page);
    await expect(section).toContainText(EXAMPLETON);
  });

  await bRequest.dispose();
});
