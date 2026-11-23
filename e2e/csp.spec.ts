import { BASE_URL } from "./env";
import { expect, openMenu, test } from "./fixtures";

/** The faces main.tsx imports from @fontsource. */
const SELF_HOSTED_FONTS: [family: string, weight: number][] = [
  ["Bricolage Grotesque", 400],
  ["Bricolage Grotesque", 600],
  ["Bricolage Grotesque", 700],
  ["Bricolage Grotesque", 800],
  ["DM Sans", 400],
  ["DM Sans", 700],
];

/**
 * The backend's Content-Security-Policy (apps/backend/src/app.ts) allows only
 * the app's own origin, and must allow everything the real build loads: its
 * bundle, the self-hosted font files, and React's style props. A violation
 * fails here rather than silently dropping a script, a style or a font in
 * production. Every request the page makes must also stay on the origin, so
 * the service worker can cache the whole shell.
 */
test("the app loads without a Content-Security-Policy violation", async ({ adminPage }) => {
  const offOrigin: string[] = [];
  adminPage.on("request", (request) => {
    const url = new URL(request.url());
    // A data: or blob: URL never leaves the page (and its origin is "null").
    if (url.protocol === "data:" || url.protocol === "blob:") return;
    if (url.origin !== BASE_URL) offOrigin.push(request.url());
  });
  await adminPage.addInitScript(() => {
    const violations: string[] = [];
    (window as unknown as { cspViolations: string[] }).cspViolations = violations;
    document.addEventListener("securitypolicyviolation", (event) => {
      violations.push(`${event.violatedDirective} blocked ${event.blockedURI}`);
    });
  });

  const response = await adminPage.goto("/");
  expect(response?.headers()["content-security-policy"]).toContain("default-src 'self'");
  // The logo is an image from the bundle, which img-src must allow.
  await expect(adminPage.getByRole("heading", { level: 1, name: "Chexter" })).toBeVisible();
  // Bucket colors and recipe accents are React style props.
  await openMenu(adminPage);
  await adminPage.getByRole("button", { name: "Meal planning" }).click();
  await adminPage.evaluate(() => document.fonts.ready);

  const violations = await adminPage.evaluate(() => (window as unknown as { cspViolations: string[] }).cspViolations);
  expect(violations).toEqual([]);
  expect(offOrigin).toEqual([]);
  // Every weight main.tsx imports loads from the bundle. Matching the weight
  // exactly matters: a missing 800 would otherwise be served by the 700 face.
  const fontFailures = await adminPage.evaluate(async (expected) => {
    const failures: string[] = [];
    for (const [family, weight] of expected) {
      const font = `${weight} 16px "${family}"`;
      try {
        const faces = await document.fonts.load(font, "Aa");
        if (!faces.some((face) => face.status === "loaded" && face.weight === String(weight))) {
          failures.push(`${font}: no face`);
        }
      } catch (error) {
        failures.push(`${font}: ${String(error)}`);
      }
    }
    return failures;
  }, SELF_HOSTED_FONTS);
  expect(fontFailures).toEqual([]);
});
