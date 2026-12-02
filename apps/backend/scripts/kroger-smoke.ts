/**
 * The real Kroger adapter end to end, against the live API (Phase 5 T2):
 * finds stores near a ZIP, gets the first with a time zone, runs three
 * searches there, then repeats one through the cache, which should make no call.
 *
 *   pnpm kroger:smoke -- --zip <zip>
 *
 * Opt-in and never in CI. Reads KROGER_CLIENT_ID / KROGER_CLIENT_SECRET from
 * apps/backend/.env. Prints counts, skipped-record counts and timings only:
 * no store, product, price, credential or token. Counts calls in memory and
 * writes nothing to the database.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { withKrogerCache } from "../src/lib/adapters/kroger/cache";
import type { KrogerLog } from "../src/lib/adapters/kroger/client";
import { createRealKrogerClient } from "../src/lib/adapters/kroger/real";
import { createMemoryKrogerUsage } from "../src/lib/adapters/kroger/usage";

const backendRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
try {
  process.loadEnvFile(join(backendRoot, ".env"));
} catch {
  /* checked below */
}

const clientId = process.env.KROGER_CLIENT_ID;
const clientSecret = process.env.KROGER_CLIENT_SECRET;
if (!clientId || !clientSecret) {
  console.error("Set KROGER_CLIENT_ID / KROGER_CLIENT_SECRET in apps/backend/.env");
  process.exit(1);
}

const zipIndex = process.argv.indexOf("--zip");
const zip = zipIndex >= 0 ? process.argv[zipIndex + 1] : undefined;
if (!zip || !/^\d{5}$/.test(zip)) {
  console.error("Pass --zip <5-digit ZIP code>");
  process.exit(1);
}

const TERMS = ["chicken thighs", "yellow onions", "spaghetti"];

let skipped = 0;
// The adapter logs endpoint, status and duration only; the smoke keeps the skip counts and drops the rest.
const log: KrogerLog = {
  info: () => {},
  warn: (fields) => {
    if (typeof fields.skipped === "number") skipped += fields.skipped;
    else console.log(`  adapter warning: ${JSON.stringify(fields)}`);
  },
};

async function timed<T>(label: string, work: () => Promise<T>, describe: (result: T) => string): Promise<T> {
  const started = performance.now();
  const result = await work();
  console.log(`✔ ${label}: ${describe(result)} in ${Math.round(performance.now() - started)} ms`);
  return result;
}

async function main() {
  const usage = createMemoryKrogerUsage();
  const kroger = withKrogerCache(
    createRealKrogerClient({ clientId: clientId!, clientSecret: clientSecret!, usage, log }),
  );

  const stores = await timed(
    "findStores",
    () => kroger.findStores({ zip: zip! }),
    (s) => `${s.length} stores`,
  );
  const withZone = stores.filter((s) => s.timezone !== null);
  console.log(`  ${withZone.length} of ${stores.length} have a usable time zone`);
  const chosen = withZone[0];
  if (!chosen) {
    console.error("No store with a time zone near that ZIP; try another.");
    process.exit(1);
  }

  const callsBefore = usage.counts.locations;
  await timed(
    "getStore",
    () => kroger.getStore(chosen.locationId),
    (s) => (s ? "found" : "not found"),
  );
  console.log(`  ${usage.counts.locations - callsBefore} Locations calls (0: filled by findStores)`);

  for (const term of TERMS) {
    await timed(
      `searchProducts #${TERMS.indexOf(term) + 1}`,
      () => kroger.searchProducts({ term, locationId: chosen.locationId }),
      (products) => {
        const priced = products.filter((p) => p.price).length;
        const onSale = products.filter((p) => p.price?.promo).length;
        return `${products.length} products, ${priced} priced, ${onSale} with a promo`;
      },
    );
  }

  const productCalls = usage.counts.products;
  await timed(
    "searchProducts #1 again",
    () => kroger.searchProducts({ term: TERMS[0], locationId: chosen.locationId }),
    (products) => `${products.length} products`,
  );
  console.log(`  ${usage.counts.products - productCalls} Products calls (0: served by the cache)`);

  console.log(`\nCalls: ${JSON.stringify(usage.counts)}; records skipped: ${skipped}`);
}

main().catch((error: unknown) => {
  // A KrogerError's message names its kind only; anything else prints its message, never a response body.
  console.error("Smoke failed:", error instanceof Error ? error.message : error);
  process.exit(1);
});
