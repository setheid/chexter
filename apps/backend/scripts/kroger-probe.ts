/**
 * Kroger API verification probe (deep-dive checklist items 2–3).
 *
 * Usage (from apps/backend):
 *   pnpm kroger:probe                  # auth + location-less product search
 *   pnpm kroger:probe -- --zip 45202   # also finds stores and runs location-aware probes
 *   pnpm kroger:probe -- --zip 45202 --location 01400376   # skip store lookup, use this store
 *   pnpm kroger:probe -- --locations-survey --zips <zip,zip,…>          # Phase 5 T1, see kroger-survey.ts
 *   pnpm kroger:probe -- --catalog-survey --location <id> [--terms "a,b,…"]
 *
 * Reads KROGER_CLIENT_ID / KROGER_CLIENT_SECRET from apps/backend/.env via process.loadEnvFile.
 * Never prints or saves credentials or tokens. Saves raw public API responses to test/fixtures/kroger/
 * (gitignored: recorded Kroger data stays out of the repo) and prints a shape summary to stdout. The surveys
 * save only their tallies, never raw responses.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { DEFAULT_CATALOG_TERMS, runCatalogSurvey, runLocationsSurvey, type SurveyContext } from "./kroger-survey";
import type { KrogerList, KrogerLocation, KrogerProduct, KrogerTokenResponse } from "./kroger-types";

const here = dirname(fileURLToPath(import.meta.url));
const backendRoot = join(here, "..");
const fixtureDir = join(backendRoot, "test", "fixtures", "kroger");
const BASE = "https://api.kroger.com/v1";

try {
  process.loadEnvFile(join(backendRoot, ".env"));
} catch {
  // .env missing: fall through to the explicit check below
}

const clientId = process.env.KROGER_CLIENT_ID;
const clientSecret = process.env.KROGER_CLIENT_SECRET;
if (!clientId || !clientSecret) {
  console.error("KROGER_CLIENT_ID / KROGER_CLIENT_SECRET are not set in apps/backend/.env");
  process.exit(1);
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function save(name: string, body: unknown): string {
  mkdirSync(fixtureDir, { recursive: true });
  const file = join(fixtureDir, `${name}.json`);
  writeFileSync(file, JSON.stringify(body, null, 2) + "\n");
  return file;
}

function list(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
}

/** A short name for a failed fetch: "TimeoutError", "ECONNRESET", … (Node wraps socket errors in `cause`). */
function errorName(err: unknown): string {
  const cause = (err as { cause?: { code?: unknown } } | null)?.cause;
  if (typeof cause?.code === "string") return cause.code;
  return err instanceof Error ? err.name : "unknown error";
}

/** How long one survey request may take, body included, before it counts as failed. */
const SURVEY_TIMEOUT_MS = 30_000;

/**
 * The surveys' view of the API: a timed GET that keeps the body only on success, and never prints it. It never
 * throws: a network error or timeout comes back as status 0, so one bad request doesn't lose a whole survey.
 */
function surveyContext(token: string): SurveyContext {
  return {
    async get<T>(path: string) {
      const started = performance.now();
      let res: Response;
      try {
        res = await fetch(`${BASE}${path}`, {
          headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
          signal: AbortSignal.timeout(SURVEY_TIMEOUT_MS),
        });
      } catch (err) {
        return { status: 0, ms: performance.now() - started, body: null, error: errorName(err) };
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return { status: res.status, ms: performance.now() - started, body: null };
      }
      const body = (await res.json().catch(() => null)) as T | null;
      return { status: res.status, ms: performance.now() - started, body };
    },
    save,
  };
}

/** Describe an object's shape (keys, array lengths) without dumping values. */
function shape(value: unknown, depth = 0): unknown {
  if (Array.isArray(value)) return value.length ? [`${value.length}×`, shape(value[0], depth + 1)] : [];
  if (value && typeof value === "object") {
    if (depth > 3) return "{…}";
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shape(v, depth + 1)]));
  }
  return typeof value;
}

async function getToken(): Promise<string> {
  const res = await fetch(`${BASE}/connect/oauth2/token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
    },
    body: new URLSearchParams({ grant_type: "client_credentials", scope: "product.compact" }),
  });
  const json = (await res.json().catch(() => ({}))) as KrogerTokenResponse;
  if (!res.ok || !json.access_token) {
    console.error(`Token request failed: HTTP ${res.status}`, {
      error: json.error,
      error_description: json.error_description,
    });
    process.exit(1);
  }
  console.log(
    `✔ token: HTTP ${res.status}, expires_in=${json.expires_in ?? "?"}s, scope=${json.scope ?? "(none echoed)"}`,
  );
  return json.access_token;
}

async function call<T = KrogerList<KrogerProduct>>(token: string, label: string, path: string, fixture?: string) {
  const res = await fetch(`${BASE}${path}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* non-JSON error body */
  }
  console.log(`\n▸ ${label}\n  GET ${path}\n  → HTTP ${res.status}`);
  if (res.ok) {
    if (fixture) save(fixture, body);
    console.log("  shape:", JSON.stringify(shape(body)));
  } else {
    console.log("  error body:", typeof body === "string" ? body.slice(0, 300) : JSON.stringify(body).slice(0, 300));
  }
  // Only read when ok; an error body is reported above and never used.
  return { ok: res.ok, status: res.status, body: (res.ok ? body : null) as T | null };
}

async function main() {
  const surveys = process.argv.includes("--locations-survey") || process.argv.includes("--catalog-survey");
  if (surveys && process.argv.includes("--locations-survey") && list(arg("zips")).length === 0) {
    console.error("Pass --zips <zip,zip,…>: one ZIP per banner region.");
    process.exit(1);
  }
  if (surveys && process.argv.includes("--catalog-survey") && !arg("location")) {
    console.error("Pass --location <locationId> for the catalog survey.");
    process.exit(1);
  }

  const token = await getToken();

  if (surveys) {
    const ctx = surveyContext(token);
    if (process.argv.includes("--locations-survey")) await runLocationsSurvey(ctx, list(arg("zips")));
    if (process.argv.includes("--catalog-survey")) {
      const terms = list(arg("terms"));
      await runCatalogSurvey(ctx, arg("location")!, terms.length > 0 ? terms : DEFAULT_CATALOG_TERMS);
    }
    return;
  }

  // --- Locations ---------------------------------------------------------
  let locationId = arg("location");
  const zip = arg("zip");
  if (!locationId && zip) {
    const loc = await call<KrogerList<KrogerLocation>>(
      token,
      "Locations near zip",
      `/locations?filter.zipCode.near=${zip}&filter.limit=5`,
      "locations-by-zip",
    );
    const first = loc.body?.data?.[0];
    if (first) {
      locationId = first.locationId;
      console.log(`  using store ${first.locationId} (${first.name}, ${first.address?.city}, ${first.address?.state})`);
    }
  }

  // --- Products without a location: does price/promo appear? -----------------
  const noLoc = await call(
    token,
    "Product search, NO locationId",
    "/products?filter.term=milk&filter.limit=5",
    "products-milk-no-location",
  );
  const sampleNoLoc = noLoc.body?.data?.[0];
  if (sampleNoLoc) {
    console.log("  item keys:", Object.keys(sampleNoLoc).join(", "));
    console.log("  has items[].price without location?", Boolean(sampleNoLoc.items?.[0]?.price));
  }

  if (!locationId) {
    console.log("\n(no --zip/--location given: skipping location-aware probes)");
    return;
  }

  // --- Products with a location: price shape, promo presence -----------------
  const withLoc = await call(
    token,
    "Product search WITH locationId",
    `/products?filter.term=milk&filter.locationId=${locationId}&filter.limit=10`,
    "products-milk-with-location",
  );
  for (const p of withLoc.body?.data ?? []) {
    const price = p.items?.[0]?.price;
    console.log(
      `  ${String(p.brand ?? "").padEnd(18)} ${String(p.description ?? "")
        .slice(0, 40)
        .padEnd(40)} regular=${price?.regular} promo=${price?.promo}`,
    );
  }
  const first = withLoc.body?.data?.[0];
  if (first?.items?.[0]) console.log("  item[0] keys:", Object.keys(first.items[0]).join(", "));
  console.log("  product keys:", first ? Object.keys(first).join(", ") : "(none)");

  // --- Pagination / limit caps ---------------------------------------------------
  for (const limit of [50, 51, 100]) {
    const r = await call(
      token,
      `limit=${limit}`,
      `/products?filter.term=chicken&filter.locationId=${locationId}&filter.limit=${limit}`,
    );
    if (r.ok) console.log(`  returned ${r.body?.data?.length} items; meta=${JSON.stringify(r.body?.meta)}`);
  }
  for (const start of [100, 250, 251, 1000]) {
    const r = await call(
      token,
      `start=${start}`,
      `/products?filter.term=chicken&filter.locationId=${locationId}&filter.limit=5&filter.start=${start}`,
    );
    if (r.ok) console.log(`  returned ${r.body?.data?.length} items`);
  }

  // --- Term-length minimum ------------------------------------------------------
  for (const term of ["a", "ab", "abc"]) {
    await call(
      token,
      `term length ${term.length}`,
      `/products?filter.term=${term}&filter.locationId=${locationId}&filter.limit=1`,
    );
  }

  // --- Single product by id --------------------------------------------------------
  const id = first?.productId;
  if (id) await call(token, "Product by id", `/products/${id}?filter.locationId=${locationId}`, "product-by-id");

  console.log(`\nFixtures written to ${fixtureDir}`);
}

main().catch((err) => {
  console.error("Probe failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
