import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

/**
 * The manifest and the theme-color meta repeat the page color as a literal,
 * because neither can read a CSS custom property. This ties each copy to the
 * `--page` token in styles.css, checked from source with no browser, so
 * changing the token without them fails `pnpm test` instead of leaving the
 * install splash and the browser chrome on the old color.
 */

const read = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

const css = read("../../apps/frontend/src/styles.css");
const html = read("../../apps/frontend/index.html");
const manifest = JSON.parse(read("../../apps/frontend/public/manifest.webmanifest")) as Record<string, unknown>;

function pageToken(): string {
  const root = /:root\s*{([^}]*)}/.exec(css);
  if (!root) throw new Error("No :root block in styles.css");
  const page = /--page\s*:\s*([^;]+);/.exec(root[1]!);
  if (!page) throw new Error("No --page token in :root");
  return page[1]!.trim().toLowerCase();
}

describe("the page color outside the stylesheet", () => {
  const page = pageToken();

  it("is a hex color, which is what the manifest and meta tag hold", () => {
    expect(page).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("matches the manifest's background_color and theme_color", () => {
    expect(String(manifest.background_color).toLowerCase()).toBe(page);
    expect(String(manifest.theme_color).toLowerCase()).toBe(page);
  });

  it("matches the theme-color meta in index.html", () => {
    const meta = /<meta\s+name="theme-color"\s+content="([^"]+)"/.exec(html);
    expect(meta, "theme-color meta in index.html").not.toBeNull();
    expect(meta![1]!.toLowerCase()).toBe(page);
  });
});
