import { expect, test } from "./fixtures";

/**
 * The backend's Content-Security-Policy (apps/backend/src/app.ts) must allow
 * everything the real build loads: its bundle, the Google Fonts stylesheet and
 * font files, and React's style props. A violation fails here rather than
 * silently dropping a script, a style or a font in production.
 */
test("the app loads without a Content-Security-Policy violation", async ({ adminPage }) => {
  await adminPage.addInitScript(() => {
    const violations: string[] = [];
    (window as unknown as { cspViolations: string[] }).cspViolations = violations;
    document.addEventListener("securitypolicyviolation", (event) => {
      violations.push(`${event.violatedDirective} blocked ${event.blockedURI}`);
    });
  });

  const response = await adminPage.goto("/");
  expect(response?.headers()["content-security-policy"]).toContain("default-src 'self'");
  await expect(adminPage.getByRole("heading", { name: "My to-dos" })).toBeVisible();
  // Bucket colors and recipe accents are React style props.
  await adminPage.getByRole("button", { name: "Meal planning" }).click();
  await adminPage.evaluate(() => document.fonts.ready);

  const violations = await adminPage.evaluate(() => (window as unknown as { cspViolations: string[] }).cspViolations);
  expect(violations).toEqual([]);
});
