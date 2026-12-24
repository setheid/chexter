import {
  cartGroupOf as groupOf,
  cartRow as row,
  expectReview,
  generateCartWeek,
  planCartWeek,
  planUnconfirmedWeek,
  sendCart,
  signInToKroger,
  UNCONFIRMED,
} from "./cart";
import { expect, openMenu, openPreferences, test } from "./fixtures";

/**
 * Connecting Kroger, sending the cart, and what follows (Phase 7 T7), on the
 * fakes: Kroger's sign-in is a page of two links, and its cart lives in the
 * server's memory. No spec reaches Kroger.
 */

test("connect Kroger from Preferences: denied, then allowed, then disconnected", async ({ freshMember: { page } }) => {
  const account = page.getByRole("region", { name: "Kroger account" });
  const announcer = page.getByTestId("announcer");
  await page.goto("/");
  await openPreferences(page);
  await expect(account.getByText("Not connected")).toBeVisible();

  await test.step("Deny: back in Preferences, still not connected", async () => {
    await signInToKroger(page, account.getByRole("button", { name: "Connect Kroger" }), "Deny");
    await expect(page.getByRole("heading", { level: 2, name: "Preferences" })).toBeVisible();
    await expect(announcer).toHaveText("You didn't connect Kroger.");
    await expect(account.getByText("Not connected")).toBeVisible();
  });

  await test.step("Allow: connected, and said once", async () => {
    await signInToKroger(page, account.getByRole("button", { name: "Connect Kroger" }), "Allow");
    await expect(page.getByRole("heading", { level: 2, name: "Preferences" })).toBeVisible();
    await expect(announcer).toHaveText("Kroger connected.");
    await expect(account.getByText(/Connected on \w+ \d+$/)).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { level: 2, name: "Priorities" })).toBeVisible();
    await expect(announcer).not.toContainText("Kroger");
  });

  await test.step("Disconnect, once confirmed", async () => {
    await openPreferences(page);
    // From the keyboard: Safari doesn't focus a button on click, so there'd be nothing to return to.
    await account.getByRole("button", { name: "Disconnect" }).press("Enter");
    const dialog = page.getByRole("dialog", { name: "Disconnect Kroger?" });
    await dialog.getByRole("button", { name: "Disconnect" }).click();
    await expect(dialog).toBeHidden();
    await expect(announcer).toHaveText("Kroger disconnected.");
    await expect(account.getByText("Not connected")).toBeVisible();
    await expect(account.getByRole("button", { name: "Connect Kroger" })).toBeFocused();
  });
});

test("connect from the cart, send it, build again with a warning, then mark the items done", async ({
  freshMember: { page, api },
}) => {
  const announcer = page.getByTestId("announcer");
  const added = page.getByRole("heading", { level: 3, name: /^Added \d+ items? to your Kroger cart$/ });
  await planCartWeek(api);
  await generateCartWeek(api);
  await page.goto("/");

  await test.step("build from the Groceries list, and connect from Send", async () => {
    await openMenu(page);
    await page.getByRole("button", { name: /^Groceries/ }).click();
    await page.getByRole("button", { name: "Build Kroger cart" }).click();
    await expectReview(page);
    await signInToKroger(page, page.getByRole("button", { name: "Connect Kroger to send" }), "Allow");
    await expect(page.getByRole("heading", { level: 2, name: "Kroger cart" })).toBeVisible();
    await expect(announcer).toHaveText("Kroger connected.");
    // The cart as it was, not built again.
    await expectReview(page);
    await expect(page.getByRole("button", { name: /^Send to Kroger cart/ })).toBeVisible();
  });

  await test.step("switch the spaghetti to the cheaper option, and send", async () => {
    await row(page, "Spaghetti").getByRole("button", { name: "Switch this time: Spaghetti" }).click();
    await expect.poll(() => groupOf(page, "Spaghetti")).toBe("In your cart");
    await sendCart(page);
    await expect(added).toBeVisible({ timeout: 30_000 });
    await expect(announcer).toContainText(/Added \d+ items? to your Kroger cart\./);
    await expect(page.getByRole("link", { name: /^Open Kroger/ })).toHaveAttribute(
      "href",
      "https://www.kroger.com/cart",
    );
    expect(await groupOf(page, "Spaghetti")).toBe("Added");
    await expect(row(page, "Spaghetti")).toContainText("Pasta Nonna Spaghetti");
  });

  await test.step("build again: the product tried asks to be kept", async () => {
    await page.getByRole("button", { name: "Build a new cart" }).click();
    await expectReview(page);
    const question = row(page, "Spaghetti").getByText("You tried Pasta Nonna Spaghetti last time. Keep it?");
    await expect(question).toBeVisible();
    await row(page, "Spaghetti")
      .getByRole("button", { name: /^Yes, pick Pasta Nonna/ })
      .click();
    await expect(announcer).toContainText("will be picked for your cart.");
    await expect(question).toHaveCount(0);
  });

  await test.step("send again: the dialog says they were sent before", async () => {
    const said = await sendCart(page);
    expect(said).toMatch(/^You sent \d+ of these (on \w+, \w+ \d+|in the last two weeks)\./m);
    expect(said).toContain("Your Kroger cart doesn't sync with Chexter, so sending adds them again.");
    await expect(added).toBeVisible({ timeout: 30_000 });
  });

  await test.step("Mark these done: the tasks are done on the Groceries list", async () => {
    const sent = await page
      .getByRole("region", { name: /^Added \d+$/ })
      .getByRole("heading", { level: 4 })
      .allInnerTexts();
    expect(sent).toContain("Spaghetti");
    await page.getByRole("button", { name: "Mark these done" }).click();
    await expect(page.getByText(/^✓ Marked \d+ items? done on your Groceries list\.$/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Mark these done" })).toHaveCount(0);
    // What was sent stays on the page, as sent.
    expect(await groupOf(page, "Spaghetti")).toBe("Added");

    // The app's own lists, without a reload.
    await openMenu(page);
    await page.getByRole("button", { name: /^Groceries/ }).click();
    for (const title of sent) {
      await expect(page.locator(".todo-card").filter({ hasText: title }).getByRole("checkbox")).toBeChecked();
    }
    const todos = await api.listTodos();
    for (const title of sent) {
      expect(todos.find((todo) => todo.title === title)?.status).toBe("completed");
    }
  });
});

test("items Kroger doesn't confirm are shown to check, and sent again only once confirmed", async ({
  freshMember: { page, api },
}) => {
  await planUnconfirmedWeek(api);
  await page.goto("/");
  await openMenu(page);
  await page.getByRole("button", { name: /^Groceries/ }).click();
  await page.getByRole("button", { name: "Build Kroger cart" }).click();
  await expectReview(page);
  await signInToKroger(page, page.getByRole("button", { name: "Connect Kroger to send" }), "Allow");
  await expectReview(page);

  const stopped = page.getByRole("heading", { level: 3, name: "Kroger didn't confirm these 2 items" });
  const check = page.getByRole("region", { name: "Check these in your Kroger cart 2" });

  await test.step("send: the whole call is unconfirmed", async () => {
    await sendCart(page);
    await expect(stopped).toBeVisible({ timeout: 30_000 });
    await expect(check.getByRole("heading", { level: 4 })).toHaveText(["Milk", UNCONFIRMED], { useInnerText: true });
  });

  await test.step("Send these again asks first, and sends nothing when cancelled", async () => {
    await page.getByRole("button", { name: "Send these again" }).click();
    const dialog = page.getByRole("dialog", { name: "Send these 2 items again?" });
    await expect(dialog).toContainText("sending again adds them a second time");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    await expect(stopped).toBeVisible();

    const sends = page.waitForRequest(/\/api\/cart-runs\/\w+\/send$/);
    await page.getByRole("button", { name: "Send these again" }).click();
    await dialog.getByRole("button", { name: "Send again" }).click();
    expect((await sends).postDataJSON()).toMatchObject({
      again: true,
      lineIds: [expect.any(String), expect.any(String)],
    });
    // The crackers' call is never confirmed, so it stops the same way.
    await expect(page.getByTestId("announcer")).toContainText("Kroger didn't confirm these 2 items.", {
      timeout: 30_000,
    });
    await expect(stopped).toBeVisible();
  });
});
