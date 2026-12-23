import type { Page } from "@playwright/test";

import { cartGroupOf as groupOf, cartRow as row, CART_STORE as STORE, expectReview, planCartWeek } from "./cart";
import { expect, openMenu, test } from "./fixtures";

/**
 * The Kroger cart's build and review (Phase 7 T6) on the fake adapter
 * (KROGER_MODE=fake, e2e/env.ts; see cart.ts for the week planned): its list
 * generated, built into a cart from the Shopping List tab, and reviewed.
 * Sending it is kroger-send.spec.ts.
 */

async function openMealPlanning(page: Page): Promise<void> {
  await openMenu(page);
  await page.getByRole("button", { name: "Meal planning" }).click();
  await expect(page.getByRole("heading", { level: 3, name: "Recipes" })).toBeVisible();
}

test("a planned week is built into a Kroger cart and reviewed: offer, rating, swap, skip, buy elsewhere", async ({
  freshMember: { page, api },
}) => {
  await test.step("a week with chicken thighs, milk, spaghetti and butter, and store 00000001", async () => {
    await planCartWeek(api);
  });

  await test.step("generate the list, then Build Kroger cart from the Shopping List tab", async () => {
    await page.goto("/");
    await openMealPlanning(page);
    await page.getByRole("button", { name: "Shopping List" }).click();
    await page.getByRole("button", { name: "Generate shopping list →" }).click();
    await expect(page.getByTestId("announcer")).toContainText("Shopping list generated");
    await page.getByRole("button", { name: "Build Kroger cart →" }).click();
    await expect(page.getByRole("heading", { level: 2, name: "Kroger cart" })).toBeVisible();
    await expectReview(page);
    await expect(page.getByRole("heading", { level: 3, name: STORE })).toBeVisible();
    await expect(page.getByText("Kroger's total may differ. Digital coupons aren't included.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Connect Kroger to send" })).toBeVisible();
  });

  await test.step("the review shows the groups", async () => {
    await page.screenshot({ path: "test-results/kroger-cart-review.png", fullPage: true });
    expect(await groupOf(page, "Spaghetti")).toBe("Quick questions");
    expect(await groupOf(page, "Chicken thighs")).toBe("Quick questions");
    await expect(row(page, "Milk")).toBeVisible();
    await expect(row(page, "Butter")).toBeVisible();
  });

  await test.step("switch to the cheaper option this time", async () => {
    await row(page, "Spaghetti").getByRole("button", { name: "Switch this time: Spaghetti" }).click();
    await expect(page.getByTestId("announcer")).toContainText("Switched Spaghetti this time.");
    await expect.poll(() => groupOf(page, "Spaghetti")).toBe("In your cart");
    await expect(row(page, "Spaghetti")).toContainText("Pasta Nonna Spaghetti");
    await expect(row(page, "Spaghetti")).toContainText("Cheaper option, this time");
  });

  await test.step("rate a product: yes, Meadowbrook is the usual", async () => {
    await row(page, "Chicken thighs")
      .getByRole("button", { name: /^Yes, pick Meadowbrook/ })
      .click();
    await expect(page.getByTestId("announcer")).toContainText("will be picked for your cart.");
    await expect.poll(() => groupOf(page, "Chicken thighs")).toBe("In your cart");
  });

  await test.step("swap the milk", async () => {
    const milk = row(page, "Milk");
    await milk.getByRole("button", { name: "Change Milk" }).click();
    await milk.getByRole("button", { name: "Swap Milk" }).click();
    const dialog = page.getByRole("dialog", { name: "Swap Milk" });
    await dialog.getByRole("button", { name: "Choose Simple Truth Organic® Whole Milk, 1/2 gal" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("announcer")).toContainText("Simple Truth Organic® Whole Milk chosen for Milk.");
    await expect(milk.locator(".cart-row-description")).toHaveText("Simple Truth Organic® Whole Milk");
  });

  await test.step("skip the butter", async () => {
    const butter = row(page, "Butter");
    if (await butter.getByRole("button", { name: "Skip Butter", exact: true }).isHidden()) {
      await butter.getByRole("button", { name: "Change Butter" }).click();
    }
    await butter.getByRole("button", { name: "Skip Butter", exact: true }).click();
    await expect(page.getByTestId("announcer")).toContainText("Skipped Butter.");
    await expect.poll(() => groupOf(page, "Butter")).toBe("Skipped");
  });

  await test.step("buy the milk elsewhere: it's skipped, and the Groceries task gets the store", async () => {
    const milk = row(page, "Milk");
    if (await milk.getByRole("button", { name: "Buy elsewhere: Milk" }).isHidden()) {
      await milk.getByRole("button", { name: "Change Milk" }).click();
    }
    await milk.getByRole("button", { name: "Buy elsewhere: Milk" }).click();
    const dialog = page.getByRole("dialog", { name: "Buy Milk elsewhere" });
    await dialog.getByRole("combobox", { name: "Store" }).fill("Corner Market");
    await dialog.getByRole("button", { name: "Buy elsewhere" }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(() => groupOf(page, "Milk")).toBe("Skipped");
    await expect(row(page, "Milk")).toContainText("Buying it at Corner Market");
    await page.screenshot({ path: "test-results/kroger-cart-reviewed.png", fullPage: true });

    await openMenu(page);
    await page.getByRole("button", { name: /^Groceries/ }).click();
    await expect(page.locator(".todo-card").filter({ hasText: "Milk" })).toContainText("Corner Market");
  });

  await test.step("the next build leaves the milk out", async () => {
    await page.getByRole("button", { name: "Build Kroger cart" }).click();
    await expect(page.getByRole("heading", { level: 2, name: "Kroger cart" })).toBeVisible();
    await expect(row(page, "Spaghetti")).toBeVisible({ timeout: 30_000 });
    // The notice, not the announcer, which may still say it.
    await expect(page.locator(".cart-notice.rebuilding")).toBeHidden({ timeout: 30_000 });
    await expect(row(page, "Milk")).toHaveCount(0);
    // The choices carry over.
    expect(await groupOf(page, "Butter")).toBe("Skipped");
    await expect(row(page, "Spaghetti")).toContainText("Pasta Nonna Spaghetti");
  });
});
