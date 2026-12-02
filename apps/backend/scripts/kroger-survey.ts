/**
 * The two one-off surveys behind Phase 5 T1, run through `pnpm kroger:probe`:
 *
 *   --locations-survey --zips <zip,zip,…>      chains, time zones, departments, filters, result order
 *   --catalog-survey --location <id> [--terms "a,b,…"]   categories, labels, soldBy, prices, latency
 *
 * Each prints its tallies and writes them, as JSON, to the gitignored fixture directory. Raw responses are
 * never kept. The tallies hold store names and (for by-weight items) a few local samples, so they stay out of
 * the repo too: only the taxonomy strings and counts go into the docs.
 */
import type { KrogerList, KrogerLocation, KrogerPrice, KrogerProduct, KrogerProductItem } from "./kroger-types";

/** `status` is 0 when no reply came back (network error or timeout); `error` then names what went wrong. */
export type SurveyResponse<T> = { status: number; ms: number; body: T | null; error?: string };

export type SurveyContext = {
  /** GET a path under the API base with the app token. `body` is null unless the reply was a 2xx. Never throws. */
  get: <T>(path: string) => Promise<SurveyResponse<T>>;
  /** Write a tally to the fixture directory; returns the file's path. */
  save: (name: string, tally: unknown) => string;
};

/** Counts of string values, printed and saved most frequent first. */
class Tally {
  private counts = new Map<string, number>();
  add(key: string | undefined | null, by = 1) {
    const k = key === undefined ? "(missing)" : key === null ? "(null)" : key === "" ? "(empty)" : key;
    this.counts.set(k, (this.counts.get(k) ?? 0) + by);
  }
  get size() {
    return this.counts.size;
  }
  toJSON(): Record<string, number> {
    return Object.fromEntries([...this.counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));
  }
}

function print(title: string, value: unknown) {
  console.log(`\n${title}`);
  if (value instanceof Tally) {
    for (const [k, n] of Object.entries(value.toJSON())) console.log(`  ${String(n).padStart(5)}  ${k}`);
    if (value.size === 0) console.log("  (none)");
  } else {
    console.log(`  ${JSON.stringify(value)}`);
  }
}

/** "8 digits", "8 alnum", "13 digits": an identifier's shape without its value. */
export function idShape(id: unknown): string {
  if (typeof id !== "string") return `(${typeof id})`;
  const kind = /^\d+$/.test(id) ? "digits" : /^[0-9A-Za-z]+$/.test(id) ? "alnum" : "other";
  return `${id.length} ${kind}`;
}

export function isValidTimeZone(zone: unknown): boolean {
  if (typeof zone !== "string" || zone === "") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** How a failed request is tallied. */
function failureLabel(r: SurveyResponse<unknown>): string {
  return r.status === 0 ? `no reply (${r.error ?? "network error"})` : `HTTP ${r.status}`;
}

/** The `filter.limit` of every Locations call. */
const LOCATIONS_LIMIT = 10;

/**
 * Whether a radius-limited list holds the default list's nearest stores. This checks membership, not order
 * (`distanceOrder` checks order), and only when the radius list is non-empty and shorter than the limit: then it
 * must equal the default list's first k as a set. A full radius list is just some ten stores within the radius,
 * and a failed or empty one shows nothing.
 */
export function nearestFirstCheck(radiusIds: string[] | null, defaultIds: string[]): boolean | string {
  if (radiusIds === null) return "inconclusive: request failed";
  if (radiusIds.length === 0) return "inconclusive: no stores in radius";
  if (radiusIds.length >= LOCATIONS_LIMIT) return "inconclusive: radius list is full";
  const nearest = new Set(defaultIds.slice(0, radiusIds.length));
  return radiusIds.every((id) => nearest.has(id));
}

export type LatLng = { lat: number; lng: number };

/** A record's coordinates, or null when either is missing or not a finite number. */
export function latLngOf(loc: KrogerLocation): LatLng | null {
  const { latitude, longitude } = loc.geolocation ?? {};
  if (typeof latitude !== "number" || typeof longitude !== "number") return null;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return { lat: latitude, lng: longitude };
}

/** Great-circle distance in miles. */
export function milesBetween(a: LatLng, b: LatLng): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 3958.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** A step back this small counts as a tie: coordinates are rounded, and co-located records share a point. */
export const TIE_MILES = 0.05;

export type DistanceOrder = {
  result: "nearest first" | "out of order" | "inconclusive: fewer than 2 stores" | "inconclusive: no coordinates";
  /** The largest drop in distance from one record to the next, in miles; 0 when every step rises or ties. */
  largestStepBackMiles: number;
};

/**
 * Whether `stores` come back in rising distance from `from`, the point the search was made near. Ties (within
 * TIE_MILES) may come in any order. A record without coordinates makes the check inconclusive.
 */
export function distanceOrder(from: LatLng, stores: KrogerLocation[]): DistanceOrder {
  if (stores.length < 2) return { result: "inconclusive: fewer than 2 stores", largestStepBackMiles: 0 };
  const points = stores.map(latLngOf);
  if (points.some((p) => p === null)) return { result: "inconclusive: no coordinates", largestStepBackMiles: 0 };
  const miles = (points as LatLng[]).map((p) => milesBetween(from, p));
  let largestStepBackMiles = 0;
  for (let i = 1; i < miles.length; i++) largestStepBackMiles = Math.max(largestStepBackMiles, miles[i - 1] - miles[i]);
  return {
    result: largestStepBackMiles > TIE_MILES ? "out of order" : "nearest first",
    largestStepBackMiles: Math.round(largestStepBackMiles * 100) / 100,
  };
}

const PICKUP_DEPARTMENT = /pick\s*-?\s*up|curbside|click\s*list|drive\s*-?\s*up/i;

export async function runLocationsSurvey(ctx: SurveyContext, zips: string[]) {
  const chainNames = new Map<string, Tally>();
  const chains = new Tally();
  const idShapes = new Tally();
  const timezones = new Tally();
  const departments = new Tally();
  const pickupDepartments = new Tally();
  const missingAddressFields = new Tally();
  const perZip: { zip: string; status: number; error?: string; ms: number; stores: number; chains: string[] }[] = [];
  const harrisTeeterZips: string[] = [];
  const seen = new Set<string>();
  let distinctStores = 0;
  let recordsWithoutId = 0;
  let timezoneMissing = 0;
  let timezoneInvalid = 0;
  let storesWithPickupDepartment = 0;
  // Locations also lists facilities that aren't stores (warehouses, "forecast" records): they carry no departments.
  const withoutDepartmentsByChain = new Tally();
  const idShapesWithoutDepartments = new Tally();
  const withDepartmentsNoPickupByChain = new Tally();

  const listPath = (zip: string, extra = "") =>
    `/locations?filter.zipCode.near=${zip}&filter.limit=${LOCATIONS_LIMIT}${extra}`;
  const ids = (body: KrogerList<KrogerLocation>) => (body.data ?? []).map((l) => l.locationId ?? "?");

  // Order, checked per ZIP: search again near the first store's own coordinates, then measure from that point.
  const orderResults = new Tally();
  const orderByZip: { zip: string; status: number; result: string; largestStepBackMiles?: number }[] = [];
  let largestStepBackMiles = 0;

  let firstZipResults: { zip: string; body: KrogerList<KrogerLocation> } | null = null;
  for (const zip of zips) {
    const r = await ctx.get<KrogerList<KrogerLocation>>(listPath(zip));
    const data = r.body?.data ?? [];
    perZip.push({
      zip,
      status: r.status,
      ...(r.error ? { error: r.error } : {}),
      ms: r.ms,
      stores: data.length,
      chains: [...new Set(data.map((l) => l.chain ?? "?"))],
    });
    if (r.body && !firstZipResults) firstZipResults = { zip, body: r.body };
    const from = data[0] ? latLngOf(data[0]) : null;
    if (from) {
      const near = await ctx.get<KrogerList<KrogerLocation>>(
        `/locations?filter.latLong.near=${from.lat},${from.lng}&filter.limit=${LOCATIONS_LIMIT}`,
      );
      const order = near.body
        ? distanceOrder(from, near.body.data ?? [])
        : { result: `inconclusive: ${failureLabel(near)}`, largestStepBackMiles: 0 };
      orderResults.add(order.result);
      orderByZip.push({ zip, status: near.status, ...order });
      largestStepBackMiles = Math.max(largestStepBackMiles, order.largestStepBackMiles);
    } else {
      const result = r.body ? "inconclusive: no coordinates" : `inconclusive: ${failureLabel(r)}`;
      orderResults.add(result);
      orderByZip.push({ zip, status: r.status, result });
    }
    for (const loc of data) {
      if (/harris\s*teeter/i.test(`${loc.chain ?? ""} ${loc.name ?? ""}`)) harrisTeeterZips.push(zip);
      // A record without an id can't be matched across ZIPs, so each one is tallied (and counted on its own).
      if (loc.locationId) {
        if (seen.has(loc.locationId)) continue;
        seen.add(loc.locationId);
      } else {
        recordsWithoutId++;
      }
      distinctStores++;
      idShapes.add(idShape(loc.locationId));
      chains.add(loc.chain);
      const names = chainNames.get(loc.chain ?? "(missing)") ?? new Tally();
      names.add(loc.name);
      chainNames.set(loc.chain ?? "(missing)", names);
      const zone = loc.hours?.timezone;
      if (zone === undefined || zone === null || zone === "") timezoneMissing++;
      else if (!isValidTimeZone(zone)) timezoneInvalid++;
      timezones.add(typeof zone === "string" || zone === undefined || zone === null ? zone : `(${typeof zone})`);
      for (const field of ["addressLine1", "city", "state", "zipCode"] as const) {
        if (!loc.address?.[field]) missingAddressFields.add(field);
      }
      let hasPickup = false;
      for (const dept of loc.departments ?? []) {
        departments.add(dept.name);
        if (PICKUP_DEPARTMENT.test(dept.name ?? "")) {
          pickupDepartments.add(dept.name);
          hasPickup = true;
        }
      }
      if (hasPickup) storesWithPickupDepartment++;
      if ((loc.departments ?? []).length === 0) {
        withoutDepartmentsByChain.add(loc.chain);
        idShapesWithoutDepartments.add(idShape(loc.locationId));
      } else if (!hasPickup) {
        withDepartmentsNoPickupByChain.add(loc.chain);
      }
    }
  }

  // Filters and order, checked once, on the first ZIP that answered.
  const filters: Record<string, unknown> = {};
  if (firstZipResults) {
    const { zip, body } = firstZipResults;
    const defaultIds = ids(body);
    const chain = body.data?.[0]?.chain;
    if (chain) {
      const r = await ctx.get<KrogerList<KrogerLocation>>(listPath(zip, `&filter.chain=${encodeURIComponent(chain)}`));
      const data = r.body?.data ?? [];
      filters.chain = {
        status: r.status,
        returned: data.length,
        allMatch: data.length > 0 && data.every((l) => l.chain === chain),
      };
    }
    // Membership only: a short radius list should hold the default list's nearest stores. Order is checked above.
    const radiusMembership: Record<string, boolean | string> = {};
    for (const radius of [5, 50]) {
      const r = await ctx.get<KrogerList<KrogerLocation>>(listPath(zip, `&filter.radiusInMiles=${radius}`));
      filters[`radiusInMiles=${radius}`] = { status: r.status, returned: r.body?.data?.length ?? 0 };
      radiusMembership[`within${radius}AreDefaultsNearest`] = nearestFirstCheck(
        r.body ? ids(r.body) : null,
        defaultIds,
      );
    }
    filters.radiusMembership = radiusMembership;
  }

  const tally = {
    ranAt: new Date().toISOString(),
    zips: zips.length,
    distinctStores,
    recordsWithoutId,
    perZip,
    chains,
    namesByChain: Object.fromEntries([...chainNames].map(([c, t]) => [c, t])),
    locationIdShapes: idShapes,
    timezone: { missing: timezoneMissing, invalid: timezoneInvalid, values: timezones },
    missingAddressFields,
    departments,
    pickupDepartments,
    storesWithPickupDepartment,
    withoutDepartmentsByChain,
    idShapesWithoutDepartments,
    withDepartmentsNoPickupByChain,
    filters,
    order: { tieMiles: TIE_MILES, results: orderResults, largestStepBackMiles, byZip: orderByZip },
    harrisTeeterSeenNear: [...new Set(harrisTeeterZips)],
  };

  print("Requests per ZIP", perZip);
  print("Chains (distinct stores)", chains);
  for (const [chain, names] of chainNames) print(`Store names for chain ${chain}`, names);
  print("locationId shapes", idShapes);
  print("Time zones", tally.timezone);
  print("Missing address fields", missingAddressFields);
  print("Department names", departments);
  print(
    `Pickup-like departments (${storesWithPickupDepartment} of ${distinctStores} stores have one)`,
    pickupDepartments,
  );
  print("Records with no departments (not stores), by chain", withoutDepartmentsByChain);
  print("locationId shapes of records with no departments", idShapesWithoutDepartments);
  print("Stores with departments but no pickup, by chain", withDepartmentsNoPickupByChain);
  print("Filters", filters);
  print(`Order by distance (steps back up to ${TIE_MILES} mi count as ties)`, orderResults);
  print("Order per ZIP", orderByZip);
  print("Harris Teeter seen near", tally.harrisTeeterSeenNear);
  console.log(`\nTallies written to ${ctx.save("survey-locations", tally)}`);
}

export const DEFAULT_CATALOG_TERMS = [
  "chicken thighs",
  "chicken breast",
  "ground beef",
  "pork chops",
  "ground turkey",
  "salmon",
  "shrimp",
  "tofu",
  "bacon",
  "spaghetti",
  "penne",
  "gluten free pasta",
  "onions",
  "tomatoes",
  "bell peppers",
  "broccoli",
  "spinach",
  "potatoes",
  "carrots",
  "garlic",
  "avocado",
  "bananas",
  "apples",
  "lemons",
  "milk",
  "eggs",
  "cheddar cheese",
  "yogurt",
  "butter",
  "olive oil",
  "rice",
  "bread",
  "tortillas",
  "canned tomatoes",
];

const FAR_FUTURE_MS = 2 * 365 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Where an instant falls relative to now, in coarse buckets. */
export function ageBucket(iso: unknown, now: number): string {
  if (typeof iso !== "string") return "(missing)";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "(unparseable)";
  const days = (t - now) / DAY_MS;
  if (days > 730) return "over 2 years ahead";
  if (days > 7) return "over 7 days to 2 years ahead";
  if (days > 0) return "within 7 days ahead";
  if (days > -7) return "within 7 days ago";
  if (days > -30) return "7 to 30 days ago";
  return "over 30 days ago";
}

export function latencyStats(ms: number[]) {
  if (ms.length === 0) return { n: 0 };
  const sorted = [...ms].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return {
    n: sorted.length,
    p50: Math.round(at(0.5)),
    p90: Math.round(at(0.9)),
    max: Math.round(sorted[sorted.length - 1]),
    mean: Math.round(sorted.reduce((a, b) => a + b, 0) / sorted.length),
  };
}

/** Run `work` over `inputs` with at most `concurrency` in flight; results in input order. */
export async function pool<I, O>(inputs: I[], concurrency: number, work: (input: I) => Promise<O>): Promise<O[]> {
  const out = new Array<O>(inputs.length);
  let next = 0;
  const lanes = Array.from({ length: Math.min(concurrency, inputs.length) }, async () => {
    while (next < inputs.length) {
      const i = next++;
      out[i] = await work(inputs[i]);
    }
  });
  await Promise.all(lanes);
  return out;
}

export async function runCatalogSurvey(ctx: SurveyContext, locationId: string, terms: string[]) {
  const now = Date.now();
  const categories = new Tally();
  const declarations = new Tally();
  const organicClaims = new Tally();
  const nonGmoClaims = new Tally();
  const allergens = new Tally();
  const soldBy = new Tally();
  const itemsPerProduct = new Tally();
  const itemKeys = new Tally();
  const priceKeys = new Tally();
  const dateKeys = new Tally();
  const stockLevels = new Tally();
  const fulfillmentKeys = new Tally();
  const productIdShapes = new Tally();
  const upcShapes = new Tally();
  const effectiveWithPromo = new Tally();
  const effectiveWithoutPromo = new Tally();
  const expiryWithPromo = new Tally();
  const expiryWithoutPromo = new Tally();
  const byWeightSamples: unknown[] = [];
  const seen = new Set<string>();
  const counts = {
    products: 0,
    distinctProducts: 0,
    noProductId: 0,
    noBrand: 0,
    noDescription: 0,
    noPriceOnAnyItem: 0,
    priceOnlyOnLaterItem: 0,
    multiItem: 0,
    multiItemPricesDiffer: 0,
    withPromo: 0,
    promoNotBelowRegular: 0,
    promoFarFutureExpiry: 0,
    promoNotYetEffective: 0,
    effectiveDateEqualsAcrossPromoAndRegular: 0,
  };
  const failures = new Tally();

  const path = (term: string) =>
    `/products?filter.term=${encodeURIComponent(term)}&filter.locationId=${encodeURIComponent(locationId)}&filter.limit=50`;

  const tallyPrice = (price: KrogerPrice) => {
    for (const k of Object.keys(price)) priceKeys.add(k);
    for (const k of Object.keys(price.effectiveDate ?? {})) dateKeys.add(`effectiveDate.${k}`);
    for (const k of Object.keys(price.expirationDate ?? {})) dateKeys.add(`expirationDate.${k}`);
    const effective = price.effectiveDate?.value;
    const expires = price.expirationDate?.value;
    if (typeof price.promo === "number" && price.promo > 0) {
      counts.withPromo++;
      if (typeof price.regular === "number" && price.promo >= price.regular) counts.promoNotBelowRegular++;
      effectiveWithPromo.add(ageBucket(effective, now));
      expiryWithPromo.add(ageBucket(expires, now));
      if (typeof expires === "string" && Date.parse(expires) - now > FAR_FUTURE_MS) counts.promoFarFutureExpiry++;
      if (typeof effective === "string" && Date.parse(effective) > now) counts.promoNotYetEffective++;
    } else {
      effectiveWithoutPromo.add(ageBucket(effective, now));
      expiryWithoutPromo.add(ageBucket(expires, now));
    }
  };

  const tallyProduct = (term: string, p: KrogerProduct) => {
    counts.products++;
    // A product without an id can't be matched across terms, so each one is tallied (and counted on its own).
    if (p.productId) {
      if (seen.has(p.productId)) return;
      seen.add(p.productId);
    } else {
      counts.noProductId++;
    }
    counts.distinctProducts++;
    productIdShapes.add(idShape(p.productId));
    upcShapes.add(idShape(p.upc));
    if (!p.brand) counts.noBrand++;
    if (!p.description) counts.noDescription++;
    for (const c of p.categories ?? []) categories.add(c);
    for (const d of p.manufacturerDeclarations ?? []) declarations.add(d);
    organicClaims.add(p.organicClaimName);
    nonGmoClaims.add(p.nonGmoClaimName);
    for (const a of p.allergens ?? [])
      allergens.add(`${a.name ?? "(missing)"} | ${a.levelOfContainmentName ?? "(missing)"}`);

    const items: KrogerProductItem[] = p.items ?? [];
    itemsPerProduct.add(String(Math.min(items.length, 3)) + (items.length >= 3 ? "+" : ""));
    if (items.length > 1) {
      counts.multiItem++;
      const prices = new Set(items.map((i) => JSON.stringify([i.price?.regular, i.price?.promo])));
      if (prices.size > 1) counts.multiItemPricesDiffer++;
    }
    const firstPriced = items.findIndex((i) => i.price);
    if (firstPriced === -1) counts.noPriceOnAnyItem++;
    if (firstPriced > 0) counts.priceOnlyOnLaterItem++;
    for (const item of items) {
      for (const k of Object.keys(item)) itemKeys.add(k);
      soldBy.add(item.soldBy);
      stockLevels.add(item.inventory?.stockLevel);
      for (const k of Object.keys(item.fulfillment ?? {})) fulfillmentKeys.add(k);
      if (item.price) tallyPrice(item.price);
      // By-weight pricing has to be read by eye: is `regular` per pound or per package? Kept local only.
      if (item.soldBy && item.soldBy.toUpperCase() !== "UNIT" && byWeightSamples.length < 15) {
        byWeightSamples.push({
          term,
          description: p.description,
          size: item.size,
          soldBy: item.soldBy,
          price: item.price,
        });
      }
    }
    const first = items[firstPriced]?.price;
    if (first?.promo && first.effectiveDate?.value) {
      const other = items.find((i, n) => n !== firstPriced && i.price && !i.price.promo)?.price;
      if (other?.effectiveDate?.value === first.effectiveDate.value) counts.effectiveDateEqualsAcrossPromoAndRegular++;
    }
  };

  console.log(`Catalog survey: ${terms.length} terms at one store, then the same terms again at concurrency 4.`);
  const serialStart = performance.now();
  const serial = await pool(terms, 1, async (term) => {
    const r = await ctx.get<KrogerList<KrogerProduct>>(path(term));
    if (!r.body) failures.add(failureLabel(r));
    for (const p of r.body?.data ?? []) tallyProduct(term, p);
    return { term, ms: r.ms, returned: r.body?.data?.length ?? 0 };
  });
  const serialWall = performance.now() - serialStart;
  // A second pass may hit warmer caches on Kroger's side, so read it as a lower bound.
  const parallelStart = performance.now();
  const parallel = await pool(terms, 4, async (term) => {
    const r = await ctx.get<KrogerList<KrogerProduct>>(path(term));
    if (!r.body) failures.add(`${failureLabel(r)} (concurrent pass)`);
    return r.ms;
  });
  const parallelWall = performance.now() - parallelStart;

  const latency = {
    concurrency1: { ...latencyStats(serial.map((s) => s.ms)), wallMs: Math.round(serialWall) },
    concurrency4: { ...latencyStats(parallel), wallMs: Math.round(parallelWall) },
  };
  const tally = {
    ranAt: new Date().toISOString(),
    terms: terms.length,
    returnedPerTerm: Object.fromEntries(serial.map((s) => [s.term, s.returned])),
    failures,
    counts,
    latency,
    categories,
    manufacturerDeclarations: declarations,
    organicClaimName: organicClaims,
    nonGmoClaimName: nonGmoClaims,
    allergens,
    soldBy,
    itemsPerProduct,
    itemKeys,
    priceKeys,
    dateKeys,
    effectiveDate: { withPromo: effectiveWithPromo, withoutPromo: effectiveWithoutPromo },
    expirationDate: { withPromo: expiryWithPromo, withoutPromo: expiryWithoutPromo },
    stockLevels,
    fulfillmentKeys,
    productIdShapes,
    upcShapes,
    byWeightSamples,
  };

  print("Counts", counts);
  print("Failures", failures);
  print("Latency (ms)", latency);
  print("Categories", categories);
  print("manufacturerDeclarations", declarations);
  print("organicClaimName", organicClaims);
  print("nonGmoClaimName", nonGmoClaims);
  print("Allergens (name | containment)", allergens);
  print("soldBy", soldBy);
  print("items[] per product", itemsPerProduct);
  print("Item keys", itemKeys);
  print("Price keys", priceKeys);
  print("Date keys", dateKeys);
  print("effectiveDate on promo prices", effectiveWithPromo);
  print("effectiveDate on regular-only prices", effectiveWithoutPromo);
  print("expirationDate on promo prices", expiryWithPromo);
  print("expirationDate on regular-only prices", expiryWithoutPromo);
  print("Stock levels", stockLevels);
  print("Fulfillment keys", fulfillmentKeys);
  print("productId shapes", productIdShapes);
  print("UPC shapes", upcShapes);
  console.log("\nBy-weight samples (local only; read whether `regular` is per pound or per package):");
  for (const s of byWeightSamples) console.log(`  ${JSON.stringify(s)}`);
  console.log(`\nTallies written to ${ctx.save("survey-catalog", tally)}`);
}
