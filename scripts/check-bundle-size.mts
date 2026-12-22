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
//
// Raised 2026-11-25 (Phase 4 T13): JS 130,000 -> 132,000. T8's Preferences
// screen took 1.13 kB of what T6 left (most of it Vite's preload helper, which
// comes with the first lazy chunk), and T13 adds 1.11 kB (129.15 -> 130.26):
// store labels on every Groceries card and pending line, the item settings
// loaded with the tasks, and the edit dialog's "Where you buy it". The labels
// show on first load and offline, and the edit dialog is in the entry chunk
// by Phase 4's decision, so none of it can be a lazy chunk. The 1.74 kB left
// is for T9's nav item and T10's suggestion bar. See T13's findings.
//
// "Add from a list" (Phase 4 T11) keeps its styles in the lazy Purchase
// history chunk (AddFromListForm.css), so the entry CSS stays 7.61 kB. A
// lazy screen's stylesheet can hold its own styles: useFocusOnChange moves
// focus to the page title again once it has loaded, which mobile WebKit
// needs. See T11's findings.
//
// Lowered 2026-12-02 (Phase 5 T0): JS 132,000 -> 128,000. Meal planning is
// now a lazy chunk with its own stylesheet (components/MealPlanning.css) and
// the shopping-list math (@todo-app/shared/shopping-list), so the entry's JS
// went from 130.40 to 125.79 kB and its CSS from 7.59 to 6.33 kB. The JS
// budget is the new size plus the 2 kB floor above, rounded up to the half kB
// (plus 10% would raise it). The CSS budget stays: 6.33 kB plus 2 kB would be
// above it. Phase 5's on-sale marks land in the Meal planning chunk, not
// here. See docs/specs/phase-5-tasks.md, T0's findings.
//
// 2026-12-13: the Invites screen, which only admins open, became a lazy chunk,
// to make room for the app's own confirmation dialog (ConfirmDialog, in place
// of window.confirm). With both, the entry's JS went from 127.60 to 126.74 kB.
//
// Raised 2026-12-14 (list completed): JS 128,000 -> 129,000. A list's
// Completed divider, Clear and its confirmation, the cards' glide
// (useReorderAnimation) and keeping focus in place as cards move add 1.46 kB
// (126.74 -> 128.20). All of it is the list view, shown on first load and
// offline, so none of it can be a lazy chunk.
//
// Raised 2026-12-22 (Phase 7 T6): JS 129,000 -> 130,000. The Kroger cart is a
// lazy chunk (13.9 kB with its contract, API and styles), but its way in is
// on first load: the nav item with its icon, Build Kroger cart on the
// Groceries list, the view's loader, and whether the user chose a store (one
// more profile field). And the cart's Like, Dislike and check icons share
// Solar's icon base with the nav, so the build splits that base into a chunk
// of its own, which the first load fetches as a separate file. Together
// 128.57 -> 129.65 kB. See docs/specs/phase-7-tasks.md, T6's findings.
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
