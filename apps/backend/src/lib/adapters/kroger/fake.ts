/**
 * A Kroger client over the invented catalog (fake-catalog.ts), served when
 * KROGER_MODE is `fake` and used by every test. Deterministic:
 *
 * - `findStores` returns the stores within 5 of the ZIP (as numbers),
 *   nearest first, so 00001–00003 find all three and other ZIPs find none.
 * - `searchProducts` returns, in catalog order, the products whose
 *   description and categories hold every word of the term (plurals folded).
 *   At a store it doesn't know there are no prices, as Kroger gives none
 *   without a store.
 * - Promo windows follow `now()`, which tests can set.
 * - It refuses what the real client refuses: a malformed ZIP or store id, a
 *   term outside 3–127 characters.
 * - `failNext` makes the next call throw; `calls` logs each call; `delayMs`
 *   holds each answer back, for loading states.
 */
import {
  KROGER_LOCATION_ID_PATTERN,
  KROGER_PRODUCT_LIMIT_MAX,
  KROGER_TERM_MAX_LENGTH,
  KROGER_TERM_MIN_LENGTH,
} from "@todo-app/shared/kroger";

import { KrogerError, type KrogerClient, type KrogerErrorKind, type KrogerProduct, type KrogerStore } from "./client";
import {
  FAKE_PRODUCTS,
  FAKE_STORE_WITH_OTHER_PROMOS,
  FAKE_STORES,
  type FakeProductSpec,
  type FakePromo,
  type FakeStoreSpec,
} from "./fake-catalog";

/** A far-future promo expiry, which means "no stated end". */
const FAR_FUTURE = "2099-12-11T04:59:59.999Z";
/** What Kroger gives a regular price as its expiry (T1). */
const REGULAR_PRICE_EXPIRY = "9999-12-31T00:00:00.000Z";
/** How long ago a regular price took effect, in days. */
const REGULAR_PRICE_AGE_DAYS = 30;
const ZIP_REACH = 5;

export type FakeKrogerCall =
  | { method: "findStores"; zip: string }
  | { method: "getStore"; locationId: string }
  | { method: "searchProducts"; term: string; locationId: string }
  | { method: "getProduct"; idOrUpc: string; locationId: string };

export type FakeKrogerOptions = {
  now?: () => Date;
  delayMs?: number;
};

type Parts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

function zonedParts(ms: number, zone: string): Parts {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(ms);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value);
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
    second: get("second"),
  };
}

/** How far `zone`'s wall clock is ahead of UTC at `ms`. */
function zoneOffsetMs(ms: number, zone: string): number {
  const p = zonedParts(ms, zone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

/**
 * The start (00:00) or end (23:59:59.999) of the store-local day `days` from
 * `nowMs`, as an ISO instant. A store with no zone uses UTC.
 */
export function storeDayBoundary(nowMs: number, days: number, zone: string | null, edge: "start" | "end"): string {
  const tz = zone ?? "UTC";
  const today = zonedParts(nowMs, tz);
  const day = new Date(Date.UTC(today.year, today.month - 1, today.day + days));
  const wall =
    edge === "start"
      ? Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 0, 0, 0, 0)
      : Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 23, 59, 59, 999);
  // Twice, so a guess that lands across a DST change settles on the right offset.
  let instant = wall - zoneOffsetMs(wall, tz);
  instant = wall - zoneOffsetMs(instant, tz);
  return new Date(instant).toISOString();
}

/** Lowercased words with trademark marks and punctuation gone, and plurals folded: "Tomatoes" → "tomato". */
export function searchWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[®™©%]/g, " ")
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((word) => {
      if (word.endsWith("oes")) return word.slice(0, -2);
      if (word.endsWith("s") && !word.endsWith("ss") && word.length > 3) return word.slice(0, -1);
      return word;
    });
}

function toStore(spec: FakeStoreSpec): KrogerStore {
  return { ...spec, address: { ...spec.address } };
}

export class FakeKrogerClient implements KrogerClient {
  readonly calls: FakeKrogerCall[] = [];
  now: () => Date;
  delayMs: number;
  private faults: KrogerError[] = [];

  constructor(options: FakeKrogerOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.delayMs = options.delayMs ?? 0;
  }

  /** The next call throws this, once. Calls queue in order. */
  failNext(fault: { kind: KrogerErrorKind; retryAfterMs?: number }): void {
    this.faults.push(new KrogerError(fault.kind, { retryAfterMs: fault.retryAfterMs }));
  }

  private async begin(call: FakeKrogerCall, signal?: AbortSignal): Promise<void> {
    this.calls.push(call);
    if (this.delayMs > 0) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, this.delayMs);
        signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            reject(signal.reason as Error);
          },
          { once: true },
        );
      });
    }
    signal?.throwIfAborted();
    const fault = this.faults.shift();
    if (fault) throw fault;
  }

  async findStores({ zip, limit = 10 }: { zip: string; limit?: number }, signal?: AbortSignal) {
    await this.begin({ method: "findStores", zip }, signal);
    if (!/^\d{5}$/.test(zip)) throw new KrogerError("badRequest");
    const near = Number(zip);
    return FAKE_STORES.map((store) => ({ store, distance: Math.abs(Number(store.address.zipCode) - near) }))
      .filter(({ distance }) => distance <= ZIP_REACH)
      .sort((a, b) => a.distance - b.distance || a.store.locationId.localeCompare(b.store.locationId))
      .slice(0, Math.max(1, limit))
      .map(({ store }) => toStore(store));
  }

  async getStore(locationId: string, signal?: AbortSignal) {
    await this.begin({ method: "getStore", locationId }, signal);
    const store = FAKE_STORES.find((s) => s.locationId === locationId);
    return store ? toStore(store) : null;
  }

  async searchProducts(
    { term, locationId, limit = KROGER_PRODUCT_LIMIT_MAX }: { term: string; locationId: string; limit?: number },
    signal?: AbortSignal,
  ) {
    await this.begin({ method: "searchProducts", term, locationId }, signal);
    const trimmed = term.trim();
    if (trimmed.length < KROGER_TERM_MIN_LENGTH || trimmed.length > KROGER_TERM_MAX_LENGTH) {
      throw new KrogerError("badRequest");
    }
    if (!KROGER_LOCATION_ID_PATTERN.test(locationId)) throw new KrogerError("badRequest");
    const wanted = searchWords(trimmed);
    const store = FAKE_STORES.find((s) => s.locationId === locationId) ?? null;
    return FAKE_PRODUCTS.filter((spec) => {
      const words = new Set(searchWords(`${spec.description} ${spec.categories.join(" ")}`));
      return wanted.every((word) => words.has(word));
    })
      .slice(0, Math.min(Math.max(1, limit), KROGER_PRODUCT_LIMIT_MAX))
      .map((spec) => this.toProduct(spec, store));
  }

  async getProduct(idOrUpc: string, locationId: string, signal?: AbortSignal) {
    await this.begin({ method: "getProduct", idOrUpc, locationId }, signal);
    if (!KROGER_LOCATION_ID_PATTERN.test(locationId)) throw new KrogerError("badRequest");
    const spec = FAKE_PRODUCTS.find((s) => s.upc === idOrUpc);
    const store = FAKE_STORES.find((s) => s.locationId === locationId) ?? null;
    return spec ? this.toProduct(spec, store) : null;
  }

  private promoAt(spec: FakeProductSpec, store: FakeStoreSpec): FakePromo | null {
    if (store.locationId === FAKE_STORE_WITH_OTHER_PROMOS && spec.otherStorePromo !== undefined) {
      return spec.otherStorePromo;
    }
    return spec.promo ?? null;
  }

  private toProduct(spec: FakeProductSpec, store: FakeStoreSpec | null): KrogerProduct {
    let price: KrogerProduct["price"] = null;
    if (store) {
      const promo = this.promoAt(spec, store);
      const nowMs = this.now().getTime();
      price = promo
        ? {
            regular: spec.regular,
            promo: promo.price,
            effectiveAt: storeDayBoundary(nowMs, promo.from, store.timezone, "start"),
            expiresAt: promo.to === "far" ? FAR_FUTURE : storeDayBoundary(nowMs, promo.to, store.timezone, "end"),
          }
        : {
            regular: spec.regular,
            promo: null,
            effectiveAt: storeDayBoundary(nowMs, -REGULAR_PRICE_AGE_DAYS, store.timezone, "start"),
            expiresAt: REGULAR_PRICE_EXPIRY,
          };
    }
    return {
      productId: spec.upc,
      upc: spec.upc,
      brand: spec.brand,
      description: spec.description,
      categories: [...spec.categories],
      size: spec.size,
      soldBy: spec.soldBy,
      price,
      stockLevel: spec.stockLevel ?? "HIGH",
      fulfillment: { curbside: true, delivery: true, inStore: true, shipToHome: false },
      labels: {
        organicClaim: spec.organic ? "Example organic claim" : null,
        nonGmoClaim: null,
        declarations: [...(spec.declarations ?? []), ...(spec.organic ? ["Organic"] : [])],
        allergens: (spec.allergens ?? []).map((a) => ({ ...a })),
      },
    };
  }
}
