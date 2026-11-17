/**
 * Lists current promo-priced products at a store, for spot-checking against the Kroger app
 * (deep-dive checklist item 6, the loyalty-card comparison).
 *
 *   pnpm kroger:promos -- --location 01400376 [--terms "chicken thighs,eggs,pasta"]
 *
 * Client-credentials only; reads KROGER_CLIENT_ID / KROGER_CLIENT_SECRET from apps/backend/.env.
 * Prints public product data only; never prints credentials or tokens.
 */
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
if (!locationId) {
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
  let calls = 0;

  for (const term of terms) {
    const url = `${BASE}/products?filter.term=${encodeURIComponent(term)}&filter.locationId=${locationId}&filter.limit=50`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${tokenJson.access_token}`, Accept: "application/json" },
    });
    calls++;
    if (!res.ok) {
      console.error(`  "${term}": HTTP ${res.status}`);
      continue;
    }
    const body = (await res.json()) as KrogerList<KrogerProduct>;
    for (const p of body.data ?? []) {
      const item = p.items?.[0];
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
