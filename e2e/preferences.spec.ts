import { expect, openMenu, test } from "./fixtures";

/**
 * The Preferences screen (Phase 4 T8) round-trips a product rule through the
 * profile API: added, still there after a reload, edited, removed.
 */
test("a product rule is added, kept across a reload, edited and removed", async ({ freshMember: { page, api } }) => {
  await page.goto("/");
  await openMenu(page);
  await page.getByRole("button", { name: "Preferences" }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Preferences" })).toBeVisible();
  await expect(page.getByText(/No rules yet/)).toBeVisible();

  await test.step("add Pasta: always gluten-free, avoid Kraft", async () => {
    await page.getByRole("button", { name: "Add a rule" }).click();
    const dialog = page.getByRole("dialog", { name: "Add a rule" });
    await dialog.getByRole("combobox", { name: "Product type" }).fill("Pasta");
    await dialog.getByRole("group", { name: "Always" }).getByRole("checkbox", { name: "gluten-free" }).check();
    await dialog.getByRole("textbox", { name: "Brands to avoid" }).fill("Kraft");
    await dialog.getByRole("button", { name: "Save rule" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("announcer")).toHaveText("Rule for Pasta saved");
  });

  const rule = page.getByRole("listitem").filter({ hasText: "Pasta:" });
  await test.step("it's there after a reload", async () => {
    await page.reload();
    await openMenu(page);
    await page.getByRole("button", { name: "Preferences" }).click();
    await expect(rule).toHaveText(/Pasta: always gluten-free · never auto-pick Kraft/);
  });

  await test.step("edit it", async () => {
    await rule.getByRole("button", { name: "Edit the rule for Pasta" }).click();
    const dialog = page.getByRole("dialog", { name: "Edit a rule" });
    await dialog.getByRole("group", { name: "Prefer" }).getByRole("checkbox", { name: "organic" }).check();
    await dialog.getByRole("button", { name: "Save rule" }).click();
    await expect(dialog).toBeHidden();
    await expect(rule).toHaveText(/Pasta: always gluten-free · prefer organic · never auto-pick Kraft/);
  });

  await test.step("remove it", async () => {
    await rule.getByRole("button", { name: "Remove the rule for Pasta" }).click();
    await expect(page.getByTestId("announcer")).toHaveText("Rule for Pasta removed");
    await expect(page.getByText(/No rules yet/)).toBeVisible();
  });

  const profile = (await (await api.request.get("/api/profile")).json()) as { productTypeRules: unknown[] };
  expect(profile.productTypeRules).toEqual([]);
});
