/// <reference types="node" />
/**
 * Regenerates the logo the app shows, from the source art in the repo's
 * assets/ folder:
 *
 *   pnpm --filter @todo-app/frontend logos
 *
 * "Chexter Logo with text.png" (the mascot over the name) makes
 * src/assets/chexter-logo.png, for the sidebar and the sign-in and signup
 * cards. The source is already cropped to its art. It's sized for the largest
 * place it's shown at 2x, and stored as a palette PNG: about 32 kB, against
 * the source's 240. PNG, not WebP: the service worker precaches *.png
 * (vite.config.ts), so the logo shows offline. The output is committed, so
 * the build never runs this; it prints its size for the width/height in
 * BrandLogo.tsx.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

import sharp from "sharp";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = path.resolve(here, "../../../assets/Chexter Logo with text.png");
const output = path.resolve(here, "../src/assets/chexter-logo.png");

// Shown up to 168px wide (the sidebar).
const info = await sharp(source).resize({ width: 336 }).png({ palette: true, quality: 90, effort: 10 }).toFile(output);
console.log(`${output}: ${info.width}x${info.height}, ${info.size} bytes`);
