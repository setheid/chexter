/// <reference types="node" />
/**
 * Regenerates the app icons in public/:
 *
 *   pnpm --filter @todo-app/frontend icons
 *
 * The installed app's icons are the Chexter character, from
 * assets/ChexterAppLogo.jpeg at the repo's root (the art on white):
 *
 * - pwa-192x192 and pwa-512x512 (`any`, for desktop installs): the art on a
 *   white rounded square, with transparent corners.
 * - maskable-icon-512x512 (Android, which cuts it to its own shape) and
 *   apple-touch-icon-180x180 (iOS, which needs it opaque and rounds it
 *   itself): the art on full-bleed white.
 *
 * Each is scaled by how far the art reaches from its centre rather than by its
 * bounding box: its corners are empty, and the maskable icon must keep every
 * pixel inside the safe zone, the central circle of radius 40%. The service
 * worker precaches the two smaller ones only (vite.config.ts).
 *
 * The browser tab's favicons stay the check card, which still reads at 16px
 * where the character wouldn't: icon.svg makes favicon.ico through the
 * generator, and is copied to favicon.svg. Sizes and file names are the
 * generator's `minimal-2023` preset's. The outputs are committed, so the build
 * never runs this.
 */
import { copyFile, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { ImageAssets } from "@vite-pwa/assets-generator/api";
import { generateAssets } from "@vite-pwa/assets-generator/api/generate-assets";
import { instructions } from "@vite-pwa/assets-generator/api/instructions";
import { minimal2023Preset } from "@vite-pwa/assets-generator/presets/minimal-2023";
import sharp, { type OverlayOptions } from "sharp";

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(here, "../public");
const artSource = path.resolve(here, "../../../assets/ChexterAppLogo.jpeg");

/** A pixel whose darkest channel is at least this is the JPEG's white background (it isn't quite 255). */
const BACKGROUND_MIN = 235;

/**
 * The art cropped to its bounding box, with how far it reaches from the box's
 * centre: the distance to its furthest non-background pixel, in its own pixels.
 */
async function loadArt() {
  const { data, info } = await sharp(artSource).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const isArt = (x: number, y: number) => {
    const i = (y * info.width + x) * 3;
    return Math.min(data[i], data[i + 1], data[i + 2]) < BACKGROUND_MIN;
  };

  let left = info.width;
  let top = info.height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      if (isArt(x, y)) {
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
    }
  }

  const width = right - left + 1;
  const height = bottom - top + 1;
  let reach = 0;
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) {
      if (isArt(x, y)) {
        reach = Math.max(reach, Math.hypot(x - left - (width - 1) / 2, y - top - (height - 1) / 2));
      }
    }
  }

  // Lossless from here on: a plain toBuffer() would keep the source's format and re-encode it as JPEG.
  const image = await sharp(artSource).extract({ left, top, width, height }).png().toBuffer();
  return { image, width, height, reach };
}

const art = await loadArt();

/**
 * Writes the art centred on a `size` square of white, scaled so it reaches
 * `radius` (a fraction of `size`) from the centre. `rounded` cuts the square's
 * corners to transparent.
 */
async function writeIcon(name: string, size: number, radius: number, { rounded = false } = {}) {
  const scale = (radius * size) / art.reach;
  const width = Math.round(art.width * scale);
  const height = Math.round(art.height * scale);
  const resized = await sharp(art.image).resize(width, height).png().toBuffer();

  const layers: OverlayOptions[] = [
    { input: resized, left: Math.round((size - width) / 2), top: Math.round((size - height) / 2) },
  ];
  if (rounded) {
    // iOS's corner radius, near enough: 22.5% of the side.
    const corner = Math.round(size * 0.225);
    const mask = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${corner}"/></svg>`;
    layers.push({ input: Buffer.from(mask), blend: "dest-in" });
  }

  const canvas = sharp({ create: { width: size, height: size, channels: 4, background: "#ffffff" } }).composite(layers);
  // Composite first, then drop the alpha channel: in one pipeline sharp would drop it before compositing.
  const flat = rounded ? canvas : sharp(await canvas.png().toBuffer()).removeAlpha();
  const outPath = path.join(publicDir, name);
  const info = await flat.png({ palette: true, quality: 90, effort: 10 }).toFile(outPath);
  console.log(`${outPath}: ${info.width}x${info.height}, ${info.size} bytes`);
}

// Every pixel of the art within the central 40% circle, as the maskable spec
// requires: 39.5%, since rounding the size and offset and the resize kernel's
// anti-aliased edge each reach a little further out.
await writeIcon("maskable-icon-512x512.png", 512, 0.395);
// iOS and desktop cut only the corners, so the art can come further out.
await writeIcon("apple-touch-icon-180x180.png", 180, 0.46);
await writeIcon("pwa-192x192.png", 192, 0.46, { rounded: true });
await writeIcon("pwa-512x512.png", 512, 0.46, { rounded: true });

// favicon.ico, the preset's only favicon. Its `transparent` sizes (the pwa-*
// icons) are made above instead, and its maskable and apple icons likewise.
const iconSvg = path.join(here, "icon.svg");
const none = { sizes: [] };
const faviconOnly: ImageAssets["preset"] = {
  ...minimal2023Preset,
  transparent: { ...minimal2023Preset.transparent, sizes: [] },
  maskable: none,
  apple: none,
};
const assets = await instructions({
  imageResolver: () => readFile(iconSvg),
  imageName: iconSvg,
  preset: faviconOnly,
  faviconPreset: "2023",
  htmlLinks: { xhtml: false, includeId: false },
  basePath: "/",
  // Only names the svg in the head links this API can print; the copy is below.
  resolveSvgName: () => "favicon.svg",
});
await generateAssets(assets, true, publicDir, (message) => console.log(message));

await copyFile(iconSvg, path.join(publicDir, "favicon.svg"));
console.log(`Copied icon.svg to ${path.join(publicDir, "favicon.svg")}`);
