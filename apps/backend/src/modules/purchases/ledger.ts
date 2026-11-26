/**
 * The purchase ledger's pure parts (Phase 4 T7, roadmap 4b): how a signal
 * changes an event, how an item's history is worked out from its events, and
 * the values worked out from that history when it is read. service.ts does
 * the reads and writes around them.
 */
import { DAY_MS } from "@todo-app/shared";
import { productTypeKeyFor } from "@todo-app/shared/product-types";
import {
  PURCHASE_SOURCES,
  type MonthlyCount,
  type PurchaseQuantity,
  type PurchaseSource,
} from "@todo-app/shared/purchases";

import type { PurchaseEventDocument, PurchaseSignal, PurchasedProductDocument } from "../../db/collections";

/** A month's purchases weigh half as much in `stapleScore` for every this many months since. */
export const STAPLE_HALF_LIFE_MONTHS = 3;
/** An item is lapsed when it was bought at least this often… */
export const LAPSED_MIN_PURCHASES = 4;
/** …and not in this many days. */
export const LAPSED_AFTER_DAYS = 182;
/** An item's monthly counts go back this many months, this month included. */
export const MONTHLY_HISTORY_MONTHS = 24;
/** The most products an item keeps, most bought first. */
export const PRODUCTS_KEPT = 50;
/** The window `last30Count` counts over. */
export const LAST_COUNT_DAYS = 30;

/** Higher is stronger: a cart sent to Kroger, then a completed Groceries task, then an entry added by hand. */
export function sourceStrength(source: PurchaseSource): number {
  return PURCHASE_SOURCES.length - PURCHASE_SOURCES.indexOf(source);
}

/** The fields of an event that its signals decide; the rest (`_id`, `rev`, …) belong to the write. */
export type EventState = Pick<
  PurchaseEventDocument,
  | "occurrenceKey"
  | "itemKey"
  | "baseItemKey"
  | "rawText"
  | "upc"
  | "brand"
  | "description"
  | "quantity"
  | "signals"
  | "strongestSource"
  | "at"
>;

/** A signal, with what its sender knows about the purchase. */
export type SignalInput = PurchaseSignal & {
  occurrenceKey: string;
  /** The item key, already resolved through the user's merges. */
  itemKey: string;
  /** The item key before them. */
  baseItemKey: string;
  rawText: string;
  upc: string | null;
  brand: string | null;
  description: string | null;
  quantity: PurchaseQuantity | null;
};

/** Whether `event`'s purchase was taken back: it has no signals left (see PurchaseEventDocument). */
export function isTombstone(event: Pick<PurchaseEventDocument, "signals">): boolean {
  return event.signals.length === 0;
}

function stateOf(event: EventState): EventState {
  const {
    occurrenceKey,
    itemKey,
    baseItemKey,
    rawText,
    upc,
    brand,
    description,
    quantity,
    signals,
    strongestSource,
    at,
  } = event;
  return {
    occurrenceKey,
    itemKey,
    baseItemKey,
    rawText,
    upc,
    brand,
    description,
    quantity,
    signals,
    strongestSource,
    at,
  };
}

/** The strongest source among `signals`, and the earliest time. `signals` is not empty. */
function summarize(signals: PurchaseSignal[]): Pick<EventState, "strongestSource" | "at"> {
  let strongest = signals[0];
  let earliest = signals[0];
  for (const signal of signals) {
    if (sourceStrength(signal.source) > sourceStrength(strongest.source)) strongest = signal;
    if (signal.at < earliest.at) earliest = signal;
  }
  return { strongestSource: strongest.source, at: earliest.at };
}

function sameSignal(signal: PurchaseSignal, source: PurchaseSource, ref: string): boolean {
  return signal.source === source && signal.ref === ref;
}

/**
 * `event` with `signal` added, or null when the signal is already on it (a
 * retry, the sweep): nothing to write. With no event, or a tombstone, the
 * signal makes a new one. A product field (upc, brand, description,
 * quantity) is filled when the event has none or the signal's source is
 * stronger than any already on it, so a cart's product wins in either order.
 * The event keeps its item keys and text; `at` is the earliest signal's.
 */
export function applySignal(event: EventState | null, signal: SignalInput): EventState | null {
  const entry: PurchaseSignal = { source: signal.source, ref: signal.ref, at: signal.at };
  if (!event || isTombstone(event)) {
    return {
      occurrenceKey: signal.occurrenceKey,
      itemKey: signal.itemKey,
      baseItemKey: signal.baseItemKey,
      rawText: signal.rawText,
      upc: signal.upc,
      brand: signal.brand,
      description: signal.description,
      quantity: signal.quantity,
      signals: [entry],
      strongestSource: signal.source,
      at: signal.at,
    };
  }
  if (event.signals.some((existing) => sameSignal(existing, signal.source, signal.ref))) {
    return null;
  }

  const stronger = sourceStrength(signal.source) > sourceStrength(event.strongestSource);
  const fill = <T>(current: T | null, incoming: T | null): T | null =>
    incoming !== null && (current === null || stronger) ? incoming : current;
  const signals = [...event.signals, entry];
  return {
    ...stateOf(event),
    upc: fill(event.upc, signal.upc),
    brand: fill(event.brand, signal.brand),
    description: fill(event.description, signal.description),
    quantity: fill(event.quantity, signal.quantity),
    signals,
    ...summarize(signals),
  };
}

/**
 * `event` without the signal `source` sent as `ref`, or null when it isn't
 * there. With none left, the result is a tombstone. The product fields stay:
 * they still describe what was bought, as far as anything said.
 */
export function removeSignal(event: EventState, source: PurchaseSource, ref: string): EventState | null {
  const signals = event.signals.filter((signal) => !sameSignal(signal, source, ref));
  if (signals.length === event.signals.length) {
    return null;
  }
  return { ...stateOf(event), signals, ...(signals.length > 0 ? summarize(signals) : {}) };
}

/** An item's history as projectItem works it out: what a rebuild writes, besides `seq`. */
export type ProjectedItem = {
  itemKey: string;
  displayName: string;
  productTypeKey: string | null;
  totalPurchases: number;
  monthly: MonthlyCount[];
  firstPurchasedAt: Date;
  lastPurchasedAt: Date;
  products: PurchasedProductDocument[];
};

/** What the user has said about the item (its itemSettings), as far as the history uses it. */
export type ItemOverride = { displayName?: string | null; productTypeKey?: string | null } | null;

/** "2026-11": `date`'s UTC month. */
export function monthOf(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** A month as a count of months, so two can be subtracted. */
function monthNumber(month: string): number {
  return Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
}

function monthFromNumber(value: number): string {
  return `${Math.floor(value / 12)}-${String((value % 12) + 1).padStart(2, "0")}`;
}

/** Products are the same when their UPCs are, or, without one, their brand and description (case aside). */
function productKey(event: EventState): string | null {
  if (event.upc) return `upc:${event.upc}`;
  if (!event.brand && !event.description) return null;
  return `text:${(event.brand ?? "").toLowerCase()}\u0000${(event.description ?? "").toLowerCase()}`;
}

/**
 * `itemKey`'s history from its events, or null when none is live. The same
 * events always give the same item, whatever order they come in.
 *
 * - The monthly counts take each purchase's UTC month, for the last
 *   MONTHLY_HISTORY_MONTHS months up to `now`'s; the total counts them all.
 * - `displayName` is the user's, else the newest purchase's text.
 * - `productTypeKey` is the user's, else `productTypeKeyFor` the key.
 * - Products are what the purchases name (a UPC, a brand or a description),
 *   most bought first, then most recent; each shows its newest purchase's
 *   fields.
 */
export function projectItem(
  itemKey: string,
  events: EventState[],
  override: ItemOverride,
  now: Date,
): ProjectedItem | null {
  const live = events
    .filter((event) => !isTombstone(event))
    .sort(
      (left, right) => left.at.getTime() - right.at.getTime() || left.occurrenceKey.localeCompare(right.occurrenceKey),
    );
  if (live.length === 0) {
    return null;
  }

  const oldestMonth = monthNumber(monthOf(now)) - (MONTHLY_HISTORY_MONTHS - 1);
  const months = new Map<string, number>();
  const products = new Map<string, PurchasedProductDocument>();
  for (const event of live) {
    const month = monthOf(event.at);
    if (monthNumber(month) >= oldestMonth) {
      months.set(month, (months.get(month) ?? 0) + 1);
    }
    const key = productKey(event);
    if (key) {
      const count = (products.get(key)?.count ?? 0) + 1;
      products.set(key, {
        upc: event.upc,
        brand: event.brand,
        description: event.description,
        count,
        lastAt: event.at,
      });
    }
  }

  const newest = live[live.length - 1];
  return {
    itemKey,
    displayName: override?.displayName || newest.rawText,
    productTypeKey: override?.productTypeKey || productTypeKeyFor(itemKey),
    totalPurchases: live.length,
    monthly: [...months]
      .map(([month, count]) => ({ month, count }))
      .sort((left, right) => left.month.localeCompare(right.month)),
    firstPurchasedAt: live[0].at,
    lastPurchasedAt: newest.at,
    products: [...products.values()]
      .sort((left, right) => right.count - left.count || right.lastAt.getTime() - left.lastAt.getTime())
      .slice(0, PRODUCTS_KEPT),
  };
}

function round(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

/**
 * Purchases in about the last 30 days: all of this month's, plus last month's
 * count in proportion to how much of last month the 30 days reach back into.
 * By UTC month, as the counts are kept.
 */
export function last30Count(monthly: MonthlyCount[], now: Date): number {
  const current = monthNumber(monthOf(now));
  const countIn = (month: number) => monthly.find((entry) => entry.month === monthFromNumber(month))?.count ?? 0;
  const daysInLastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0)).getUTCDate();
  const share = Math.min(1, Math.max(0, LAST_COUNT_DAYS - now.getUTCDate()) / daysInLastMonth);
  return round(countIn(current) + countIn(current - 1) * share, 2);
}

/**
 * How much of a staple the item is: each month's count, weighted by half for
 * every STAPLE_HALF_LIFE_MONTHS months since (this month weighs 1). Something
 * bought weekly scores about four times what something bought monthly does.
 */
export function stapleScore(monthly: MonthlyCount[], now: Date): number {
  const current = monthNumber(monthOf(now));
  const score = monthly.reduce((sum, { month, count }) => {
    const age = Math.max(0, current - monthNumber(month));
    return sum + count * 0.5 ** (age / STAPLE_HALF_LIFE_MONTHS);
  }, 0);
  return round(score, 3);
}

/** Bought at least LAPSED_MIN_PURCHASES times, and not in the last LAPSED_AFTER_DAYS days. */
export function isLapsed(item: Pick<ProjectedItem, "totalPurchases" | "lastPurchasedAt">, now: Date): boolean {
  return (
    item.totalPurchases >= LAPSED_MIN_PURCHASES &&
    now.getTime() - item.lastPurchasedAt.getTime() >= LAPSED_AFTER_DAYS * DAY_MS
  );
}

/**
 * The brand the item's products were bought under most (case aside, shown as
 * its latest spelling); on a tie, the one bought most recently. Null when no
 * purchase named a brand.
 */
export function usualBrand(products: PurchasedProductDocument[]): string | null {
  const brands = new Map<string, { brand: string; count: number; lastAt: Date }>();
  for (const product of products) {
    if (!product.brand) continue;
    const key = product.brand.toLowerCase();
    const seen = brands.get(key);
    if (!seen) {
      brands.set(key, { brand: product.brand, count: product.count, lastAt: product.lastAt });
      continue;
    }
    seen.count += product.count;
    if (product.lastAt > seen.lastAt) {
      seen.brand = product.brand;
      seen.lastAt = product.lastAt;
    }
  }
  let best: { brand: string; count: number; lastAt: Date } | null = null;
  for (const candidate of brands.values()) {
    if (!best || candidate.count > best.count || (candidate.count === best.count && candidate.lastAt > best.lastAt)) {
      best = candidate;
    }
  }
  return best?.brand ?? null;
}

/** The values a read works out from an item's history, as of `now`. */
export type DerivedValues = { last30Count: number; stapleScore: number; lapsed: boolean; usualBrand: string | null };

export function deriveValues(item: ProjectedItem, now: Date): DerivedValues {
  return {
    last30Count: last30Count(item.monthly, now),
    stapleScore: stapleScore(item.monthly, now),
    lapsed: isLapsed(item, now),
    usualBrand: usualBrand(item.products),
  };
}

type Rankable = { stapleScore: number; lastPurchasedAt: Date | string };

/** Higher `stapleScore` first; on a tie, the one bought most recently. */
export function compareStaples(left: Rankable, right: Rankable): number {
  return (
    right.stapleScore - left.stapleScore ||
    new Date(right.lastPurchasedAt).getTime() - new Date(left.lastPurchasedAt).getTime()
  );
}

/** The `n` items with the highest staple score (Phase 5 snapshots their prices). */
export function topStaples<T extends Rankable>(items: T[], n: number): T[] {
  return [...items].sort(compareStaples).slice(0, n);
}
