/**
 * Where an item is bought (Phase 4 T7). Each item remembers its store
 * (`itemSettings.store`), and an item with none is bought at Kroger, so a
 * store name that is Kroger, under any of its names, is saved as none.
 *
 * Plain functions over literals, in the package index: the entry chunk keeps
 * only what a screen calls (T13's store labels).
 */

/**
 * Kroger and the other names its stores trade under. All of them are Kroger:
 * the same account, cart and products. Phase 5 checks this list against the
 * store names the Kroger Locations API returns.
 *
 * Banners whose names are generic enough for another store to share (City
 * Market, Metro Market, Pay Less, Food 4 Less, Foods Co) are left out, so a
 * co-op called City Market is saved as typed. Someone who shops at those
 * Kroger stores types "Kroger", or leaves the store empty.
 */
export const KROGER_STORE_NAMES = [
  "Kroger",
  "Kroger Marketplace",
  "King Soopers",
  "Ralphs",
  "Fred Meyer",
  "Fry's",
  "Fry's Food and Drug",
  "Fry's Marketplace",
  "Smith's",
  "Smith's Food and Drug",
  "QFC",
  "Quality Food Centers",
  "Dillons",
  "Baker's",
  "Gerbes",
  "Jay C",
  "Mariano's",
  "Pick 'n Save",
  "Ruler Foods",
] as const;

/**
 * A store name as it is compared: lowercase, apostrophes dropped, other
 * punctuation and runs of space made one space ("Trader Joe's" is
 * `trader joes`). Two names with the same key are the same store.
 */
export function storeKey(name: string): string {
  return name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/['‘’`]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

let krogerKeys: Set<string> | undefined;

/** A store key with its spaces taken out too, so "JayC", "KingSoopers" and "Pick-n-Save" match. */
function compactKey(name: string): string {
  return storeKey(name).replace(/ /g, "");
}

/** Whether `name` is Kroger under one of its names (`KROGER_STORE_NAMES`), in any case or punctuation. */
export function isKroger(name: string): boolean {
  krogerKeys ??= new Set(KROGER_STORE_NAMES.map(compactKey));
  return krogerKeys.has(compactKey(name));
}

/**
 * A store name as it is saved: trimmed, and null for none, for empty, or for
 * Kroger under any of its names. `storeNameSchema` saves by this, and the edit
 * dialog compares by it, so the two agree on what counts as no store.
 */
export function savedStore(name: string | null | undefined): string | null {
  const trimmed = name?.trim();
  return trimmed && !isKroger(trimmed) ? trimmed : null;
}
