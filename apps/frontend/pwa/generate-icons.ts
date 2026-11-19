/// <reference types="node" />
/**
 * Regenerates the app icons in public/ from the two sources next to this file:
 *
 *   pnpm --filter @todo-app/frontend icons
 *
 * icon.svg (the card, on transparent) makes the `any` icons, favicon.ico and
 * favicon.svg. icon-maskable.svg (full-bleed, the mark inside the safe zone)
 * makes the maskable icon and the apple-touch-icon, which iOS needs opaque and
 * rounds itself. Sizes and file names are the `minimal-2023` preset's. The
 * outputs are committed, so the build never runs this.
 *
 * Uses the generator's API rather than its CLI: the CLI makes every icon from
 * one source image and writes them next to it.
 */
import { copyFile, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { ImageAssets } from "@vite-pwa/assets-generator/api";
import { generateAssets } from "@vite-pwa/assets-generator/api/generate-assets";
import { instructions } from "@vite-pwa/assets-generator/api/instructions";
import { minimal2023Preset } from "@vite-pwa/assets-generator/presets/minimal-2023";

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(here, "../public");
const none = { sizes: [] };

async function generate(source: string, preset: ImageAssets["preset"]) {
  const imageName = path.join(here, source);
  const assets = await instructions({
    imageResolver: () => readFile(imageName),
    imageName,
    preset,
    faviconPreset: "2023",
    htmlLinks: { xhtml: false, includeId: false },
    basePath: "/",
    // Only names the svg in the head links this API can print; the copy is below.
    resolveSvgName: () => "favicon.svg",
  });
  await generateAssets(assets, true, publicDir, (message) => console.log(message));
}

// pwa-192x192, pwa-512x512 and favicon.ico. The preset's 64px icon is left
// out: neither the manifest nor index.html links it.
await generate("icon.svg", {
  ...minimal2023Preset,
  transparent: { ...minimal2023Preset.transparent, sizes: [192, 512] },
  maskable: none,
  apple: none,
});

// maskable-icon-512x512 and apple-touch-icon-180x180. The source already has
// its own margin and background, so no padding; the background only shows if
// the source ever stops covering the square. resizeOptions replaces the
// preset's whole default, so `fit: "contain"` has to be restated: without it
// sharp uses "cover" and would crop a non-square source instead of
// letterboxing it.
const fullBleed = { padding: 0, resizeOptions: { fit: "contain", background: "#ffc23d" } } as const;
await generate("icon-maskable.svg", {
  ...minimal2023Preset,
  transparent: { sizes: [], favicons: [] },
  maskable: { ...minimal2023Preset.maskable, ...fullBleed },
  apple: { ...minimal2023Preset.apple, ...fullBleed },
});

await copyFile(path.join(here, "icon.svg"), path.join(publicDir, "favicon.svg"));
console.log(`Copied icon.svg to ${path.join(publicDir, "favicon.svg")}`);
