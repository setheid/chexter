import { expect, test } from "../fixtures";

/**
 * The web app manifest and the head tags that make Chexter installable
 * (Phase 3 T2). Chromium reads the manifest the way it would before an
 * install; both projects check the tags iOS and the tab bar use.
 */

type ManifestIcon = { src: string; sizes: string; type: string; purpose: string };

/** Width and height from a PNG's IHDR chunk, which always starts at byte 16. */
function pngSize(body: Buffer): { width: number; height: number } {
  expect(body.subarray(1, 4).toString("ascii")).toBe("PNG");
  return { width: body.readUInt32BE(16), height: body.readUInt32BE(20) };
}

test("Chromium reads the manifest with no errors, and every icon is the size it says", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "Page.getAppManifest is a Chrome DevTools Protocol command");

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();

  const cdp = await page.context().newCDPSession(page);
  const { url, errors, data } = await cdp.send("Page.getAppManifest");
  expect(new URL(url).pathname).toBe("/manifest.webmanifest");
  expect(errors).toEqual([]);

  const manifest = JSON.parse(data ?? "") as Record<string, unknown> & { icons: ManifestIcon[] };
  expect(manifest).toMatchObject({
    id: "/",
    name: "Chexter",
    short_name: "Chexter",
    lang: "en",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#efe9df",
    theme_color: "#efe9df",
  });
  expect(manifest.description).toEqual(expect.any(String));
  expect(manifest.icons.map(({ sizes, purpose }) => `${sizes} ${purpose}`)).toEqual([
    "192x192 any",
    "512x512 any",
    "512x512 maskable",
  ]);

  for (const icon of manifest.icons) {
    const response = await page.request.get(icon.src);
    expect(response.status(), icon.src).toBe(200);
    expect(response.headers()["content-type"], icon.src).toBe("image/png");
    expect(icon.type).toBe("image/png");
    const [width, height] = icon.sizes.split("x").map(Number);
    expect(pngSize(await response.body()), icon.src).toEqual({ width, height });
  }
});

test("the head links the touch icon, both favicons and the theme color", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle("Sign in · Chexter");

  await expect(page.locator('meta[name="theme-color"]:not([media])')).toHaveAttribute("content", "#efe9df");
  const narrow = page.locator('meta[name="theme-color"][media]');
  await expect(narrow).toHaveAttribute("media", "(max-width: 1100px)");
  await expect(narrow).toHaveAttribute("content", "#ffffff");
  await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute("content", "Chexter");

  const links = [
    { selector: 'link[rel="apple-touch-icon"]', type: "image/png", size: { width: 180, height: 180 } },
    { selector: 'link[rel="icon"][sizes="any"][type="image/svg+xml"]', type: "image/svg+xml" },
    { selector: 'link[rel="icon"][sizes="48x48"]', type: "image/vnd.microsoft.icon" },
    { selector: 'link[rel="manifest"]', type: "application/manifest+json" },
  ];
  for (const { selector, type, size } of links) {
    const href = await page.locator(selector).getAttribute("href");
    expect(href, selector).toBeTruthy();
    const response = await page.request.get(href ?? "");
    expect(response.status(), href ?? "").toBe(200);
    expect(response.headers()["content-type"], href ?? "").toContain(type);
    if (size) expect(pngSize(await response.body())).toEqual(size);
  }
});
