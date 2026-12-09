import type { Plugin } from "vite";

/**
 * The oldest browsers the build supports: build.target and cssTarget. Each is
 * the first version with everything the app needs:
 * - `:has()`: Chrome 105, Firefox 121, Safari 15.4;
 * - `dvh`: Chrome 108, Firefox 101, Safari 15.4;
 * - the `inert` attribute, which keeps focus in the narrow layout's drawer:
 *   Chrome 102, Firefox 112, Safari 15.5.
 *
 * Vite's default, "baseline-widely-available", means Safari 16.4: built for
 * it, the minifier rewrites `max-width: 1100px` as `width<=1100px`, which
 * Safari before 16.4 can't parse, so an iPhone on an older iOS got the desktop
 * layout. `noSyntaxNewerThanTargets` checks that the build still reaches them.
 */
export const SUPPORTED_BROWSERS = ["chrome108", "edge108", "firefox121", "safari15.5"];

/** Where a media query is written: `@media …{`, `@import url(…) …;`, `@custom-media …;`. */
const MEDIA_PRELUDE = /@(?:media|import|custom-media)\b[^{;]*/g;
/** Text in a prelude that isn't a media query, and may have `=` in it. */
const URL_OR_STRING = /url\([^)]*\)|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g;
/** A media feature in range syntax: `(width<=1100px)`, `(width=600px)`, `(400px<width<700px)`. */
const RANGE_FEATURE = /\([^()]*[<>=][^()]*\)/;
/** A lookbehind, `(?<=…)` or `(?<!…)`, in a regex literal or a pattern string. */
const LOOKBEHIND = /\(\?<[=!]/;

const SAFARI_16_4 = "which Safari before 16.4 can't parse";

/**
 * Why a built file won't run in the oldest Safari the build supports, or
 * undefined if it will. In a stylesheet: a media query in range syntax, which
 * Safari before 16.4 skips whole. In a script: a lookbehind, which it can't
 * parse; the transpiler can't rewrite one, least of all in a pattern built at
 * runtime with `new RegExp`.
 */
export function unsupportedSyntax(fileName: string, source: string | Uint8Array): string | undefined {
  const text = typeof source === "string" ? source : new TextDecoder().decode(source);
  if (fileName.endsWith(".css")) {
    for (const [prelude] of text.matchAll(MEDIA_PRELUDE)) {
      if (RANGE_FEATURE.test(prelude.replace(URL_OR_STRING, ""))) {
        return `${fileName} has "${prelude.trim()}", a media query in range syntax, ${SAFARI_16_4}. Check build.target.`;
      }
    }
  } else if (/\.m?js$/.test(fileName)) {
    const match = LOOKBEHIND.exec(text);
    if (match) {
      const near = text.slice(Math.max(0, match.index - 40), match.index + 40);
      return `${fileName} has a regex lookbehind ("…${near}…"), ${SAFARI_16_4}. Write the pattern without one.`;
    }
  }
  return undefined;
}

/**
 * Fails the build if a built file has syntax the oldest supported Safari can't
 * parse (see `unsupportedSyntax`). It checks in generateBundle, so a failed
 * build writes nothing to dist.
 */
export function noSyntaxNewerThanTargets(): Plugin {
  return {
    name: "chexter:no-syntax-newer-than-targets",
    apply: "build",
    // After every other plugin's generateBundle, so the files are final.
    enforce: "post",
    generateBundle(_options, bundle) {
      for (const file of Object.values(bundle)) {
        const problem = unsupportedSyntax(file.fileName, file.type === "chunk" ? file.code : file.source);
        if (problem) {
          this.error(problem);
        }
      }
    },
  };
}
