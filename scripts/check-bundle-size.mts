// Fails when the JavaScript or CSS a first page load needs grows past its
// budget (Phase 3 T7). Run by `pnpm size`, and by CI's build job after the
// build artifact is uploaded, so going over the budget doesn't also skip e2e.
//
// What counts is everything the browser fetches before the app can start (see
// bundle-size.mts for how it's found), gzipped at the default level: the same
// numbers Vite prints. A lazy chunk isn't counted, so splitting code out of
// the entry is how to get under the budget, and moving it into a preloaded
// chunk or a script in public/ isn't.
//
// Each budget is the size measured on 2026-11-19 plus 10%, or plus 2 kB where
// 10% is less than that, so a small stylesheet change doesn't need a budget PR:
//   JS  116,089 bytes gzipped -> 127,700 (+10%)
//   CSS   5,885 bytes gzipped ->   7,885 (+2 kB)
// Raising one is a one-line change here, in a PR that says why.
//
// Raised 2026-11-24 (Phase 4 T6): JS 127,700 -> 130,000. Phase 4 decided the
// item normalizer (T3, +2.37 kB) and the edit dialog with its repeat control
// (T6, +1.9 kB) belong in the entry chunk, since both are used from the task
// list on first load and offline. That left no room for T13's store labels.
// See docs/specs/phase-4-tasks.md, T6's findings.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import { firstLoadFiles, type Kind, type ViteManifest } from "./bundle-size.mts";

const BUDGET_BYTES: Record<Kind, number> = { js: 130_000, css: 7_885 };

const dist = join(dirname(fileURLToPath(import.meta.url)), "..", "apps", "frontend", "dist");

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

/** Reads a file in dist, with a message saying what to do when it's missing. */
function read(path: string, ifMissing: string): Buffer {
  try {
    return readFileSync(join(dist, path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") fail(ifMissing);
    fail(`Couldn't read ${join(dist, path)}: ${(error as Error).message}`);
  }
}

const html = read("index.html", `No build at ${dist}. Run \`pnpm build\` first.`).toString("utf8");
const manifest = JSON.parse(
  read(
    ".vite/manifest.json",
    `No build manifest at ${join(dist, ".vite/manifest.json")}. Is \`build.manifest\` still on in apps/frontend/vite.config.ts?`,
  ).toString("utf8"),
) as ViteManifest;

let files;
try {
  files = firstLoadFiles(manifest, html);
} catch (error) {
  fail((error as Error).message);
}

const kb = (bytes: number) => `${(bytes / 1000).toFixed(2)} kB`;
let failed = false;
for (const kind of ["js", "css"] as const) {
  let total = 0;
  for (const path of files[kind]) {
    const gzipped = gzipSync(
      read(path, `index.html or the build manifest names ${path}, which isn't in ${dist}.`),
    ).length;
    total += gzipped;
    console.log(`  ${path}  ${kb(gzipped)} gzipped`);
  }
  const budget = BUDGET_BYTES[kind];
  const over = total > budget;
  failed ||= over;
  console.log(`${over ? "FAIL" : "ok  "} ${kind.toUpperCase()} ${kb(total)} of ${kb(budget)} budget`);
}

if (failed) fail("\nOver the bundle-size budget. See scripts/check-bundle-size.mts for how the budget is set.");
