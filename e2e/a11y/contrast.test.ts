import { readdirSync, readFileSync } from "node:fs";
import { sep } from "node:path";

import { describe, expect, it } from "vitest";

import { INK, bucketTextColor } from "../../apps/frontend/src/lib/bucketColor";
import { PRESET_BUCKET_COLORS } from "../../apps/frontend/src/lib/constants";
import { GROCERIES_BUCKET } from "../../packages/shared/src/buckets";

/**
 * Contrast of the stylesheets' colors, checked from source with no browser
 * (SC 1.4.3 text, SC 1.4.11 focus indicator). axe only sees the pairs a
 * scanned state happens to render; this sees every token, so a token change
 * that breaks a pair no e2e state shows (an error message, a bucket color)
 * still fails. Run with `pnpm test` at the root.
 */

const SRC = new URL("../../apps/frontend/src/", import.meta.url);
/** styles.css, whose :root holds the tokens. */
const globalCss = readFileSync(new URL("styles.css", SRC), "utf8");
/**
 * Every stylesheet the app loads: styles.css and the ones a lazy chunk brings
 * (components/MealPlanning.css, AddFromListForm.css), so a color in either is
 * checked the same way.
 */
const STYLESHEETS = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .filter((path) => path.endsWith(".css"))
  // Recursive readdir gives backslash paths on Windows; URLs and the coverage
  // check want forward slashes.
  .map((path) => path.split(sep).join("/"))
  .sort();
const css = [
  globalCss,
  ...STYLESHEETS.filter((path) => path !== "styles.css").map((path) => readFileSync(new URL(path, SRC), "utf8")),
].join("\n");

type Rgba = { r: number; g: number; b: number; a: number };

function parseColor(value: string): Rgba {
  const v = value.trim().toLowerCase();
  if (v === "white") return { r: 255, g: 255, b: 255, a: 1 };
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(v);
  if (hex) {
    const digits = hex[1]!.length === 3 ? [...hex[1]!].map((d) => d + d).join("") : hex[1]!;
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16)) as [number, number, number];
    return { r, g, b, a: 1 };
  }
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(v);
  if (rgb) {
    return { r: Number(rgb[1]), g: Number(rgb[2]), b: Number(rgb[3]), a: rgb[4] === undefined ? 1 : Number(rgb[4]) };
  }
  throw new Error(`Unrecognized color: ${value}`);
}

/** A translucent color as it renders over an opaque one. */
function over(top: Rgba, bottom: Rgba): Rgba {
  const mix = (t: number, b: number) => Math.round(t * top.a + b * (1 - top.a));
  return { r: mix(top.r, bottom.r), g: mix(top.g, bottom.g), b: mix(top.b, bottom.b), a: 1 };
}

function luminance({ r, g, b }: Rgba): number {
  const channel = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function ratio(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** The custom properties declared in `:root`. */
function rootTokens(): Map<string, string> {
  const root = /:root\s*{([^}]*)}/.exec(globalCss);
  if (!root) throw new Error("No :root block in styles.css");
  return new Map([...root[1]!.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}

const tokens = rootTokens();

function token(name: string): Rgba {
  const value = tokens.get(name);
  if (value === undefined) throw new Error(`styles.css has no ${name} token`);
  return parseColor(value);
}

/** A declaration's value with var(--token) replaced by the token's value. */
function resolve(value: string): string {
  return value.replace(/var\((--[\w-]+)\)/g, (_, name: string) => tokens.get(name) ?? name);
}

const WHITE = parseColor("#ffffff");

// Opaque surfaces text sits on, by where they appear.
const SURFACES: Record<string, Rgba> = {
  "page (--page)": token("--page"),
  "app shell (--paper)": token("--paper"),
  "content area (--cream)": token("--cream"),
  "cards, sidebar, inputs (white)": WHITE,
  "active controls (--accent)": token("--accent"),
  "auth card (white 88% over --page)": over(parseColor("rgba(255, 255, 255, 0.88)"), token("--page")),
  "bucket builder (cream 90% over white)": over(parseColor("rgba(255, 247, 237, 0.9)"), WHITE),
  "meta chip (accent 18% over white)": over(parseColor("rgba(255, 194, 61, 0.18)"), WHITE),
  "servings stepper (#fffdf8)": parseColor("#fffdf8"),
  "form error (#fff1f2)": parseColor("#fff1f2"),
  "used invite (#d9f99d)": parseColor("#d9f99d"),
  "offline banner (--offline)": token("--offline"),
  "Kroger cart's found strip (--success-tint)": token("--success-tint"),
};

// Dark surfaces only white text sits on.
const WHITE_TEXT_SURFACES: Record<string, Rgba> = {
  // .new-todo-button
  "--line": token("--line"),
  "on-sale chip (#9b1c2c)": parseColor("#9b1c2c"),
};

// Surfaces only --ink text sits on: bucket pills in the preset colors (any
// other color gets its text from bucketTextColor; see "bucket pills" below).
const INK_ONLY_SURFACES = Object.fromEntries(
  [...PRESET_BUCKET_COLORS.map(({ hex }) => hex), GROCERIES_BUCKET.color].map((color) => [
    `bucket color ${color}`,
    parseColor(color),
  ]),
) as Record<string, Rgba>;

// The light surfaces secondary and error text appear on.
const NEUTRAL_SURFACES = Object.entries(SURFACES).filter(
  ([name]) => !name.startsWith("active controls") && !name.startsWith("used invite"),
);

type Pair = { text: string; fg: Rgba; surface: string; bg: Rgba };

const TEXT_PAIRS: Pair[] = [
  ...Object.entries({ ...SURFACES, ...INK_ONLY_SURFACES }).map(([surface, bg]) => ({
    text: "--ink",
    fg: token("--ink"),
    surface,
    bg,
  })),
  ...Object.entries({ ...SURFACES, ...INK_ONLY_SURFACES }).map(([surface, bg]) => ({
    text: "--line",
    fg: token("--line"),
    surface,
    bg,
  })),
  ...NEUTRAL_SURFACES.map(([surface, bg]) => ({ text: "--muted", fg: token("--muted"), surface, bg })),
  ...NEUTRAL_SURFACES.map(([surface, bg]) => ({ text: "--danger", fg: token("--danger"), surface, bg })),
  ...Object.entries(WHITE_TEXT_SURFACES).map(([surface, bg]) => ({ text: "white", fg: WHITE, surface, bg })),
  // .recipe-card-ingredients
  { text: "#6b6258", fg: parseColor("#6b6258"), surface: "white", bg: WHITE },
  // The Kroger cart's green check (.cart-found-mark), on its strip, and the white rows it sits in.
  ...[
    ["--success-tint", token("--success-tint")],
    ["white", WHITE],
  ].map(([surface, bg]) => ({ text: "--success", fg: token("--success"), surface: surface as string, bg: bg as Rgba })),
];

describe("text contrast (SC 1.4.3, 4.5:1)", () => {
  it.each(TEXT_PAIRS.map((pair) => [pair.text, pair.surface, pair] as const))("%s on %s", (_t, _s, pair) => {
    expect(ratio(pair.fg, pair.bg)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("bucket pills (SC 1.4.3, 4.5:1)", () => {
  it("bucketColor.ts's INK is the --ink token", () => {
    expect(tokens.get("--ink")?.toLowerCase()).toBe(INK);
  });

  it.each(Object.keys(INK_ONLY_SURFACES).map((name) => name.replace("bucket color ", "")))(
    "%s keeps --ink text",
    (color) => {
      expect(bucketTextColor(color)).toBe(INK);
    },
  );

  // The API takes any #rrggbb; every 17th step of each channel covers the range.
  const SWEEP = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map((n) =>
    (n * 17).toString(16).padStart(2, "0"),
  );
  it("reads on any bucket color", () => {
    const failing = SWEEP.flatMap((r) => SWEEP.flatMap((g) => SWEEP.map((b) => `#${r}${g}${b}`))).filter(
      (color) => ratio(parseColor(bucketTextColor(color)), parseColor(color)) < 4.5,
    );
    expect(failing).toEqual([]);
  });
});

/**
 * Rules that dim an enabled control with `opacity`, and the text color each
 * declares. Opacity blends the text into whatever is behind it, so each is
 * checked on every light surface. Disabled controls are exempt (SC 1.4.3).
 */
const DIMMED: Record<string, string> = {
  ".dashed-add-line": "--line",
  ".add-slot-button": "--line",
};

/**
 * Rules that fade content out on its way off the screen. It's inert while it
 * goes, so, like a disabled control, it isn't text anyone reads: a Kroger cart
 * line folding away into its new group (Phase 7 T6).
 */
const LEAVING: readonly string[] = [".cart-row.leaving"];

/** Each innermost `selector { declarations }` block in the stylesheet. */
function cssRules(): Array<{ selector: string; body: string }> {
  return [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+){([^{}]*)}/g)].map((m) => ({
    selector: m[1]!.trim(),
    body: m[2]!,
  }));
}

function opacityOf(body: string): number | undefined {
  const match = /(?:^|[\s;])opacity:\s*([\d.]+)/.exec(body);
  return match ? Number(match[1]) : undefined;
}

describe("dimmed text (SC 1.4.3, 4.5:1)", () => {
  const dimmed = cssRules().flatMap(({ selector, body }) => {
    const opacity = opacityOf(body);
    return opacity !== undefined && opacity < 1 ? [{ selector, opacity }] : [];
  });

  it("lists every enabled rule with opacity in DIMMED", () => {
    const unlisted = dimmed
      .filter(({ selector }) => !selector.includes(":disabled") && !LEAVING.includes(selector) && !(selector in DIMMED))
      .map(({ selector }) => selector);
    expect(unlisted, "Add each of these to DIMMED, or drop the opacity").toEqual([]);
  });

  const pairs = dimmed
    .filter(({ selector }) => selector in DIMMED)
    .flatMap(({ selector, opacity }) =>
      NEUTRAL_SURFACES.map(([surface, bg]) => {
        const text = token(DIMMED[selector]!);
        return { selector, opacity, surface, fg: over({ ...text, a: opacity }, bg), bg };
      }),
    );

  it("finds every DIMMED rule", () => {
    expect(new Set(pairs.map(({ selector }) => selector))).toEqual(new Set(Object.keys(DIMMED)));
  });

  it.each(pairs.map((pair) => [pair.selector, pair.opacity, pair.surface, pair] as const))(
    "%s at opacity %s on %s",
    (_selector, _opacity, _surface, pair) => {
      expect(ratio(pair.fg, pair.bg)).toBeGreaterThanOrEqual(4.5);
    },
  );
});

describe("focus ring (SC 1.4.11, 3:1)", () => {
  const ring = token("--accent-focus");
  const against: Record<string, Rgba> = { ...SURFACES, "control borders (--line)": token("--line") };

  it("is the outline of the global :focus-visible rule", () => {
    expect(globalCss).toMatch(/:focus-visible\s*{[^}]*outline:\s*3px solid var\(--accent-focus\)/);
  });

  it.each(Object.entries(against))("against %s", (_name, bg) => {
    expect(ratio(ring, bg)).toBeGreaterThanOrEqual(3);
  });
});

describe("coverage", () => {
  it("reads every stylesheet, the lazy chunks' included", () => {
    expect(STYLESHEETS).toEqual(
      expect.arrayContaining([
        "styles.css",
        "components/AddFromListForm.css",
        "components/MealPlanning.css",
        "components/KrogerCart.css",
      ]),
    );
  });

  // Values that aren't colors, or render nothing on their own.
  const IGNORED = new Set(["inherit", "transparent", "currentcolor", "none"]);
  const declarations = (property: RegExp) =>
    [...css.matchAll(property)]
      .map((m) => resolve(m[1]!).trim())
      .filter((value) => !IGNORED.has(value.toLowerCase()) && !value.startsWith("var("));
  const key = (c: Rgba) => `${c.r},${c.g},${c.b},${c.a}`;

  it("tests every text color the stylesheet uses", () => {
    const tested = new Set(TEXT_PAIRS.map((pair) => key(pair.fg)));
    const untested = declarations(/[\s;{]color:\s*([^;]+);/g).filter((value) => !tested.has(key(parseColor(value))));
    expect(untested, "Add a pair for each of these to TEXT_PAIRS").toEqual([]);
  });

  it("tests every opaque background the stylesheet uses", () => {
    const tested = new Set(
      [...Object.values(SURFACES), ...Object.values(INK_ONLY_SURFACES), ...Object.values(WHITE_TEXT_SURFACES)].map(key),
    );
    const untested = declarations(/[\s;{]background(?:-color)?:\s*([^;]+);/g).filter((value) => {
      const color = parseColor(value);
      // Translucent fills are tints over a listed surface; SURFACES lists the ones text sits on.
      return color.a === 1 && !tested.has(key(color));
    });
    expect(untested, "Add each of these to SURFACES").toEqual([]);
  });
});
