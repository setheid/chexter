/**
 * Raw Kroger API records → the shared contract. Each record is checked on
 * its own: one that doesn't fit is skipped and counted, and the caller logs
 * the count once, never the body. Strings pass through unchanged; what's
 * missing becomes null. Fields the app doesn't use are dropped.
 */
import {
  krogerProductSchema,
  krogerStoreSchema,
  type KrogerPrice,
  type KrogerProduct,
  type KrogerStore,
} from "@todo-app/shared/kroger";

type Raw = Record<string, unknown>;

function record(value: unknown): Raw | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : null;
}

function string(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function positive(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

/** A zone `Intl` accepts, or null. */
export function validTimeZone(value: unknown): string | null {
  if (typeof value !== "string" || value === "") return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return value;
  } catch {
    return null;
  }
}

/** `{ value: "<instant>" }` → an ISO instant, or null when missing or unparseable. */
function instant(value: unknown): string | null {
  const raw = string(record(value)?.value);
  if (raw === null) return null;
  const time = Date.parse(raw);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

/** The department a store lists when it offers pickup (T1: the only pickup-like name Kroger uses). */
const PICKUP_DEPARTMENT = "Pickup";

/**
 * Whether a Locations record is a store. Kroger also lists facilities
 * ("Forecast Shed", "Zero Warehouse"…) that carry no departments; T1 found no
 * store without them. They're left out, not counted as skipped.
 */
export function isStoreRecord(raw: unknown): boolean {
  const departments = record(raw)?.departments;
  return Array.isArray(departments) && departments.length > 0;
}

function hasPickup(departments: unknown): boolean | null {
  if (!Array.isArray(departments) || departments.length === 0) return null;
  return departments.some((d) => string(record(d)?.name) === PICKUP_DEPARTMENT);
}

export function parseStore(raw: unknown): KrogerStore | null {
  const r = record(raw);
  if (!r) return null;
  const address = record(r.address);
  const store = {
    locationId: string(r.locationId),
    chain: string(r.chain),
    name: string(r.name),
    address: address && {
      addressLine1: string(address.addressLine1),
      city: string(address.city),
      state: string(address.state),
      zipCode: string(address.zipCode),
    },
    timezone: validTimeZone(record(r.hours)?.timezone),
    pickup: hasPickup(r.departments),
  };
  const parsed = krogerStoreSchema.safeParse(store);
  return parsed.success ? parsed.data : null;
}

function parsePrice(raw: unknown): KrogerPrice | null {
  const r = record(raw);
  const regular = positive(r?.regular);
  if (!r || regular === null) return null;
  return {
    regular,
    // Kroger leaves promo out when nothing is on sale; a 0 means the same.
    promo: positive(r.promo),
    effectiveAt: instant(r.effectiveDate),
    expiresAt: instant(r.expirationDate),
  };
}

function parseFulfillment(raw: unknown): KrogerProduct["fulfillment"] {
  const r = record(raw);
  if (!r) return null;
  const { curbside, delivery, inStore, shipToHome } = r;
  if (
    typeof curbside !== "boolean" ||
    typeof delivery !== "boolean" ||
    typeof inStore !== "boolean" ||
    typeof shipToHome !== "boolean"
  ) {
    return null;
  }
  return { curbside, delivery, inStore, shipToHome };
}

export function parseProduct(raw: unknown): KrogerProduct | null {
  const r = record(raw);
  if (!r) return null;
  const items = Array.isArray(r.items) ? r.items.map(record).filter((i): i is Raw => i !== null) : [];
  // The price comes from the first item that has one (T1 says whether items ever differ), and the item's
  // other fields come with it, so size and price always describe the same thing.
  let priced: { item: Raw; price: KrogerPrice } | null = null;
  for (const item of items) {
    const price = parsePrice(item.price);
    if (price) {
      priced = { item, price };
      break;
    }
  }
  const item = priced?.item ?? items[0] ?? null;
  const product = {
    productId: string(r.productId),
    upc: string(r.upc),
    brand: string(r.brand),
    description: string(r.description),
    categories: strings(r.categories),
    size: string(item?.size),
    soldBy: string(item?.soldBy),
    price: priced?.price ?? null,
    stockLevel: string(record(item?.inventory)?.stockLevel),
    fulfillment: parseFulfillment(item?.fulfillment),
    labels: {
      organicClaim: string(r.organicClaimName),
      nonGmoClaim: string(r.nonGmoClaimName),
      declarations: strings(r.manufacturerDeclarations),
      allergens: (Array.isArray(r.allergens) ? r.allergens : []).flatMap((a) => {
        const name = string(record(a)?.name);
        const level = string(record(a)?.levelOfContainmentName);
        return name !== null && level !== null ? [{ name, level }] : [];
      }),
    },
  };
  const parsed = krogerProductSchema.safeParse(product);
  return parsed.success ? parsed.data : null;
}

/**
 * A list response's `data`, each record parsed on its own. `skipped` counts
 * the ones that failed; records `keep` rejects are dropped without counting.
 */
export function parseList<T>(
  body: unknown,
  parseOne: (raw: unknown) => T | null,
  keep: (raw: unknown) => boolean = () => true,
): { records: T[]; skipped: number } {
  const raw = record(body)?.data;
  if (!Array.isArray(raw)) return { records: [], skipped: 0 };
  const data = raw.filter(keep);
  const records: T[] = [];
  let skipped = 0;
  for (const raw of data) {
    const parsed = parseOne(raw);
    if (parsed === null) skipped++;
    else records.push(parsed);
  }
  return { records, skipped };
}

/** A single-record response's `data`. `skipped` is 1 when it was there but didn't parse. */
export function parseOne<T>(body: unknown, parse: (raw: unknown) => T | null): { record: T | null; skipped: number } {
  const data = record(body)?.data;
  if (data === undefined || data === null) return { record: null, skipped: 0 };
  const parsed = parse(data);
  return { record: parsed, skipped: parsed === null ? 1 : 0 };
}
