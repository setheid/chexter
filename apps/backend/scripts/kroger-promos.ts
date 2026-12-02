/**
 * Lists current promo-priced products at a store, for spot-checking against the Kroger app
 * (deep-dive checklist item 6, the loyalty-card comparison).
 *
 *   pnpm kroger:promos -- --location 01400376 [--terms "chicken thighs,eggs,pasta"]
 *   pnpm kroger:promos -- --location <id> --terms "<about 15 items you buy>" --csv [--per-term 5]
 *
 * --csv writes C2's comparison sheet to test/fixtures/kroger/ (gitignored): the first results for each term,
 * on sale or not, with the API's prices and empty columns to fill in from the Kroger app, signed in with your
 * card at the same store. Delete the sheet once C2's outcome is recorded (Phase 5 plan, "The owner's checks").
 *
 * Client-credentials only; reads KROGER_CLIENT_ID / KROGER_CLIENT_SECRET from apps/backend/.env.
 * Prints public product data only; never prints credentials or tokens.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { KrogerList, KrogerLocation, KrogerProduct, KrogerTokenResponse } from "./kroger-types";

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

function arg(name: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const locationId = arg("location");
// Letters and digits only: the id goes into a URL and the C2 sheet's file name.
if (!locationId || !/^[0-9A-Za-z]+$/.test(locationId)) {
  console.error("Pass --location <locationId> (e.g. 01400376)");
  process.exit(1);
}
const terms = (
  arg("terms") ??
  "chicken breast,chicken thighs,ground beef,pork chops,bacon,salmon,shrimp,eggs,milk,butter,cheese,yogurt,pasta,rice,bread,tortillas,broccoli,spinach,tomatoes,potatoes,onions,apples,bananas,strawberries,olive oil,cereal,coffee,frozen pizza"
)
  .split(",")
  .map((t) => t.trim())
  .filter(Boolean);

const BASE = "https://api.kroger.com/v1";
const csv = process.argv.includes("--csv");
const perTerm = Number(arg("per-term") ?? 5);
if (!Number.isInteger(perTerm) || perTerm < 1 || perTerm > 50) {
  console.error("--per-term must be a whole number from 1 to 50");
  process.exit(1);
}

/**
 * One CSV field: quoted when it holds a comma, quote or line break. Text that a spreadsheet would read as a
 * formula (starting with =, +, -, @, tab or carriage return) gets a leading ' so it shows as typed.
 */
function csvField(value: string | number | null | undefined): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** The item a row describes: the first with a price, else the first. Size and price both come from it. */
function rowItem(p: KrogerProduct) {
  return p.items?.find((i) => i.price) ?? p.items?.[0];
}

const SHEET_COLUMNS = [
  "term",
  "brand",
  "description",
  "size",
  "upc",
  "api_regular",
  "api_promo",
  "api_last_day",
  "app_shelf_price",
  "app_card_price",
  "app_digital_coupon",
  "notes",
];

async function main() {
  const tokenRes = await fetch(`${BASE}/connect/oauth2/token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
    },
    body: new URLSearchParams({ grant_type: "client_credentials", scope: "product.compact" }),
  });
  const tokenJson = (await tokenRes.json()) as KrogerTokenResponse;
  if (!tokenRes.ok || !tokenJson.access_token) {
    console.error(`Token request failed: HTTP ${tokenRes.status}`);
    process.exit(1);
  }

  // Promo expirations are UTC instants (e.g. 04:59:59Z = 11:59 PM the previous evening in New York),
  // so convert to the store's own timezone before taking the date.
  const locRes = await fetch(`${BASE}/locations/${locationId}`, {
    headers: { Authorization: `Bearer ${tokenJson.access_token}`, Accept: "application/json" },
  });
  const locBody = locRes.ok ? ((await locRes.json().catch(() => ({}))) as { data?: KrogerLocation }) : null;
  const tzCandidate: unknown = locBody?.data?.hours?.timezone;
  // Never assume a timezone: the same UTC instant is a different calendar day in different zones
  // (2026-12-02T07:59:59Z is Dec 1 in Los Angeles but Dec 2 in New York), so a guess can mislabel sale end dates.
  let storeTz = "";
  if (typeof tzCandidate === "string" && tzCandidate) {
    try {
      new Intl.DateTimeFormat("en-CA", { timeZone: tzCandidate });
      storeTz = tzCandidate;
    } catch {
      /* invalid zone name: handled below */
    }
  }
  if (!storeTz) {
    console.error(
      `Could not determine the timezone for location ${locationId} (Locations HTTP ${locRes.status}); refusing to print sale end dates.`,
    );
    process.exit(1);
  }
  // Far-future expirations (e.g. 2099-12-11) are a "no end date" sentinel, not a real sale end.
  const SENTINEL_YEARS_OUT = 2;
  const endDate = (iso: unknown) => {
    if (typeof iso !== "string" || !iso) return "no stated end";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "no stated end";
    const yearsOut = (d.getTime() - Date.now()) / (365 * 24 * 60 * 60 * 1000);
    return yearsOut > SENTINEL_YEARS_OUT ? "no stated end" : d.toLocaleDateString("en-CA", { timeZone: storeTz });
  };
  console.log(`Store timezone: ${storeTz} (sale end dates are the last day of the sale, in store-local time)`);

  type Row = { term: string; brand: string; desc: string; size: string; regular: number; promo: number; ends: string };
  const rows: Row[] = [];
  const seen = new Set<string>();
  const sheet: string[] = [SHEET_COLUMNS.join(",")];
  const failedTerms: string[] = [];
  let calls = 0;

  for (const term of terms) {
    const url = `${BASE}/products?filter.term=${encodeURIComponent(term)}&filter.locationId=${locationId}&filter.limit=50`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${tokenJson.access_token}`, Accept: "application/json" },
    });
    calls++;
    if (!res.ok) {
      console.error(`  "${term}": HTTP ${res.status}`);
      failedTerms.push(term);
      continue;
    }
    const body = (await res.json()) as KrogerList<KrogerProduct>;
    for (const p of (body.data ?? []).slice(0, perTerm)) {
      const item = rowItem(p);
      const price = item?.price;
      const promo = price?.promo && price.promo > 0 ? price.promo : null;
      sheet.push(
        [
          term,
          p.brand,
          p.description,
          item?.size,
          p.upc,
          price?.regular,
          promo,
          promo ? endDate(price?.expirationDate?.value) : "",
          "",
          "",
          "",
          "",
        ]
          .map(csvField)
          .join(","),
      );
    }
    for (const p of body.data ?? []) {
      const item = rowItem(p);
      const price = item?.price;
      if (!item || !price?.promo || !price.regular || price.promo >= price.regular) continue;
      const upc = p.upc ?? "";
      if (seen.has(upc)) continue;
      seen.add(upc);
      rows.push({
        term,
        brand: String(p.brand ?? ""),
        desc: String(p.description ?? ""),
        size: String(item.size ?? ""),
        regular: price.regular,
        promo: price.promo,
        ends: endDate(price.expirationDate?.value),
      });
    }
  }

  if (csv) {
    // A sheet missing terms would take the day's file name and block the retry, so write all terms or none.
    if (failedTerms.length > 0) {
      console.error(
        `\n${failedTerms.length} of ${terms.length} term searches failed; no sheet written. Rerun to retry.`,
      );
      process.exit(1);
    }
    const fixtureDir = join(backendRoot, "test", "fixtures", "kroger");
    mkdirSync(fixtureDir, { recursive: true });
    const today = new Date().toLocaleDateString("en-CA", { timeZone: storeTz });
    const file = join(fixtureDir, `c2-sheet-${locationId}-${today}.csv`);
    // The sheet collects hand-entered app prices, so a rerun must never overwrite one ("wx" fails if it exists).
    try {
      writeFileSync(file, sheet.join("\n") + "\n", { flag: "wx" });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      console.error(`${file} already exists and may hold entered prices; move or rename it to write a new sheet.`);
      process.exit(1);
    }
    console.log(`\nC2 sheet: ${sheet.length - 1} rows (${perTerm} per term) written to ${file}`);
    console.log("Fill the app_* columns from the Kroger app, signed in with your card, set to this store.");
    return;
  }

  rows.sort((a, b) => 1 - b.promo / b.regular - (1 - a.promo / a.regular));
  console.log(
    `\n${rows.length} promo items across ${terms.length} terms (${calls} API calls), biggest discount first:\n`,
  );
  console.log("DISC  REG    PROMO  LAST DAY      SIZE          PRODUCT");
  for (const r of rows.slice(0, 40)) {
    const disc = `${Math.round((1 - r.promo / r.regular) * 100)}%`.padEnd(5);
    console.log(
      `${disc} ${r.regular.toFixed(2).padEnd(6)} ${r.promo.toFixed(2).padEnd(6)} ${r.ends.padEnd(13)} ${r.size.slice(0, 13).padEnd(13)} ${r.brand} — ${r.desc}`.slice(
        0,
        170,
      ),
    );
  }
}

main().catch((e) => {
  console.error("Failed:", e instanceof Error ? e.message : e);
  process.exit(1);
});
