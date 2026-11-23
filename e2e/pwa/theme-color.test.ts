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

/**
 * Under the narrow layout's breakpoint, the browser's bar takes the white of
 * the page header, at the top of the screen there, instead (a second
 * theme-color meta, with a media query). The query is written in three
 * places, none of which can read the others: the stylesheet, useNavMenu
 * (which closes the drawer past it) and that meta.
 */
describe("the narrow layout's breakpoint and header color", () => {
  const navMenu = read("../../apps/frontend/src/hooks/useNavMenu.ts");
  const query = /NARROW_LAYOUT_QUERY = "([^"]+)"/.exec(navMenu)?.[1];
  const meta = /<meta\s+name="theme-color"\s+media="([^"]+)"\s+content="([^"]+)"/.exec(html);

  /** The query of the @media block `selector`'s rule sits in, if any: the blocks still open where it starts. */
  function mediaAround(selector: string): string | undefined {
    const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const at = source.indexOf(`${selector} {`);
    if (at === -1) throw new Error(`No ${selector} rule in styles.css`);
    const open: string[] = [];
    for (const [token, header] of source.slice(0, at).matchAll(/([^{}]*){|}/g)) {
      if (token === "}") open.pop();
      else open.push(header!.trim());
    }
    const media = open.filter((header) => header.startsWith("@media ")).at(-1);
    return media?.slice("@media ".length);
  }

  it("is the same query in useNavMenu, styles.css and the theme-color meta", () => {
    expect(query, "NARROW_LAYOUT_QUERY in useNavMenu.ts").toBeDefined();
    // Each of the narrow layout's blocks, by a rule only it has: the drawer
    // and Menu button, and the update bar pinned to the bottom.
    for (const selector of [".app-shell.nav-open .sidebar", ".mobile-bar", ".content-shell > .update-banner"]) {
      expect(mediaAround(selector), `the @media block around ${selector}`).toBe(query);
    }
    expect(meta, "theme-color meta with a media query in index.html").not.toBeNull();
    expect(meta![1]).toBe(query);
    // Comes first: a browser takes the first theme-color whose media matches.
    expect(html.indexOf(meta![0])).toBeLessThan(html.search(/<meta\s+name="theme-color"\s+content=/));
  });

  it("is the page header's background", () => {
    const header = /\.desk-header\s*{[^}]*background:\s*([^;]+);/.exec(css);
    expect(header, ".desk-header's background in styles.css").not.toBeNull();
    const hex = header![1]!.trim().toLowerCase();
    const long = hex.length === 4 ? `#${[...hex.slice(1)].map((digit) => digit + digit).join("")}` : hex;
    expect(meta![2]!.toLowerCase()).toBe(long);
  });
});
