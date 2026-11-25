/**
 * The words Purchase history (Phase 4 T9) shows for an item and its
 * purchases. Only that lazy screen imports this module.
 */
import { daysBetween, localDay, type Day } from "@todo-app/shared";
import { PRODUCT_TYPES } from "@todo-app/shared/product-types";
import type { PurchaseItem, PurchaseSource } from "@todo-app/shared/purchases";

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/**
 * How long ago `iso` was, by local calendar day: "today", "yesterday",
 * "5 days ago", "last week", "2 weeks ago", "3 months ago", "last year".
 */
export function relativeDay(iso: string, today: Day): string {
  const days = Math.max(0, daysBetween(localDay(new Date(iso)), today));
  if (days < 7) return relative.format(-days, "day");
  if (days < 30) return relative.format(-Math.floor(days / 7), "week");
  if (days < 365) return relative.format(-Math.floor(days / 30), "month");
  return relative.format(-Math.floor(days / 365), "year");
}

/** A product type's name ("Sauces"); a key not in the list is shown as it is. */
export function productTypeName(key: string | null): string | null {
  if (!key) return null;
  return PRODUCT_TYPES.find((type) => type.key === key)?.label ?? key;
}

/**
 * The sentence under an item's name: "Bought 25× · most recently 2 weeks ago
 * · usually Simple Truth". "most recently", not "last": the relative format
 * says "last week" and "yesterday", which "last" would double.
 */
export function purchaseSummary(item: PurchaseItem, today: Day): string {
  return [
    `Bought ${item.totalPurchases.toLocaleString("en")}×`,
    `most recently ${relativeDay(item.lastPurchasedAt, today)}`,
    item.usualBrand ? `usually ${item.usualBrand}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export const LAPSED_TEXT = "You used to buy this";

export const SOURCE_LABELS: Record<PurchaseSource, string> = {
  taskCompleted: "Groceries task",
  manualAdd: "Added by you",
  cartRunSent: "Kroger cart",
};

/** "Nov 11, 2026", in the user's zone. */
export function formatPurchaseDay(iso: string): string {
  return new Date(iso).toLocaleDateString("en", { month: "short", day: "numeric", year: "numeric" });
}

/** Whether `query` is in the item's name, key, or a brand bought as it. Case ignored. */
export function matchesQuery(item: PurchaseItem, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const brands = [item.usualBrand, ...item.products.map((product) => product.brand)];
  return [item.displayName, item.itemKey, ...brands].some((text) => text?.toLowerCase().includes(needle));
}

export type PurchaseSort = "staples" | "recent";

/** Staples first (the API's order, by staple score), or the most recently bought first. */
export function sortItems(items: readonly PurchaseItem[], sort: PurchaseSort): PurchaseItem[] {
  return [...items].sort((left, right) =>
    sort === "staples"
      ? right.stapleScore - left.stapleScore
      : Date.parse(right.lastPurchasedAt) - Date.parse(left.lastPurchasedAt),
  );
}

/**
 * The item a new name would combine `item` with: another item already in
 * the history whose key is the name's (`keyOf`, which follows merges).
 */
export function combineTarget(
  item: PurchaseItem,
  name: string,
  items: readonly PurchaseItem[],
  keyOf: (name: string) => string,
): PurchaseItem | null {
  if (!name.trim()) return null;
  const key = keyOf(name);
  if (key === item.itemKey) return null;
  return items.find((other) => other.itemKey === key) ?? null;
}

/**
 * The item a purchase added by hand as `name` should go to, when the server
 * wouldn't key it there itself: an item whose name (case aside) is `name`,
 * picked from the suggestions, but whose key isn't the name's (a renamed
 * item). Undefined when the name's own key is a listed item, or no item has
 * that name, so the server keys it from the name.
 */
export function addTarget(
  name: string,
  items: readonly PurchaseItem[],
  keyOf: (name: string) => string,
): string | undefined {
  const trimmed = name.trim();
  if (!trimmed) return undefined;
  const key = keyOf(trimmed);
  if (items.some((item) => item.itemKey === key)) return undefined;
  const needle = trimmed.toLowerCase();
  return items.find((item) => item.displayName.toLowerCase() === needle)?.itemKey;
}

/** Each item's name once (case aside), first seen first: the Add form's suggestions. */
export function uniqueNames(items: readonly PurchaseItem[]): string[] {
  const seen = new Map<string, string>();
  for (const item of items) {
    const folded = item.displayName.toLowerCase();
    if (!seen.has(folded)) seen.set(folded, item.displayName);
  }
  return [...seen.values()];
}
