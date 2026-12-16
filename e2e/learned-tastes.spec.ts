import { expect, openMenu, test } from "./fixtures";

/**
 * What Chexter has learned (Phase 6 T9), from the real routes on the fake
 * model and the fake Kroger catalog (e2e/env.ts). At store 00000001 chicken
 * thighs are on sale, so the fake writes a close idea on them ("Example
 * Chicken Thigh …"), which is passed on here for good.
 */

// The ideas are polled while Meal planning is open, and Preferences' GET would be answered from the service worker's
// cache between visits; this spec doesn't need either.
test.use({ serviceWorkers: "block" });

test("passed on for good in Meal planning, listed in Preferences, and taken off the list", async ({
  freshMember: { page, api },
}) => {
  await api.setKrogerStore("00000001");
  await page.goto("/");

  await test.step("Not for me in Meal planning: chicken thighs, never", async () => {
    await openMenu(page);
    await page.getByRole("button", { name: "Meal planning" }).click();
    const row = page.getByRole("region", { name: "Ideas for this week" });
    await row.getByRole("button", { name: "Suggest meals" }).click();
    const thighs = row
      .locator(".idea-card:not(.idea-placeholder)")
      .filter({ has: page.getByRole("heading", { name: /^Example Chicken Thigh / }) });
    await thighs.getByRole("button", { name: /^Not for me/ }).click();
    const dialog = page.getByRole("dialog", { name: "What's not for you?" });
    await dialog.getByRole("radio", { name: "An ingredient" }).check();
    await dialog.getByRole("radio", { name: "Chicken thighs" }).check();
    await dialog.getByRole("checkbox", { name: "Never suggest chicken thighs again" }).check();
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toBeHidden();
  });

  const section = page.getByRole("region", { name: "Meal ideas" });
  const never = section.getByRole("list", { name: "Never: ingredients" });
  const likes = section.getByRole("list", { name: "More of: ingredients" });
  const announcer = page.getByTestId("announcer");

  await test.step("Preferences' Meal ideas lists it under Never, beside what the seeded meals taught", async () => {
    await openMenu(page);
    await page.getByRole("button", { name: "Preferences" }).click();
    await expect(never).toHaveText(/^Chicken thighs/);
    await expect(section).toContainText(
      "Learned from the meals you plan, the recipes you save, and what you say about ideas.",
    );
    // Every new account is seeded with recipes on its meal plan: saved and planned, each of their ingredients is a like.
    await expect(likes).toContainText("Rosemary");
  });

  await test.step("× allows it again, and Undo puts it back", async () => {
    await never.getByRole("button", { name: "Allow chicken thighs again" }).click();
    await expect(announcer).toHaveText("Chicken thighs can be suggested again.");
    await expect(never).toBeHidden();
    await section.getByRole("button", { name: "Undo" }).click();
    await expect(announcer).toHaveText("Undone.");
    await expect(never).toHaveText(/^Chicken thighs/);
    await never.getByRole("button", { name: "Allow chicken thighs again" }).click();
    await expect(never).toBeHidden();
  });

  await test.step("× forgets a like, and the line under More of says so", async () => {
    await likes.getByRole("button", { name: "Forget rosemary" }).click();
    await expect(announcer).toHaveText("Chexter forgot rosemary.");
    await expect(likes).not.toContainText("Rosemary");
    await expect(section.locator(".learned-change")).toHaveText("Chexter forgot rosemary. Undo");
  });

  await test.step("both kept across a reload", async () => {
    await page.reload();
    await openMenu(page);
    await page.getByRole("button", { name: "Preferences" }).click();
    await expect(likes).toContainText("Lemon");
    await expect(likes).not.toContainText("Rosemary");
    await expect(never).toBeHidden();
  });
});
