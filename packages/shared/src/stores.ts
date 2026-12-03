/**
 * Where an item is bought (Phase 4 T7). Each item remembers its store
 * (`itemSettings.store`), and an item with none is bought at Kroger, so a
 * store name that is Kroger, under any of its names, is saved as none.
 *
 * Plain functions over literals, in the package index: the entry chunk keeps
 * only what a screen calls (T13's store labels).
 */

import { KROGER_CHAINS } from "./kroger-vocabulary";

/**
 * Kroger and the other names its stores trade under. All of them are Kroger:
 * the same account, cart and products. Phase 5 T3 checked this list against
 * the banners the Locations API's store names start with (`KROGER_CHAINS`),
 * and added the ones it lacked.
 *
 * Banners whose names are generic enough for another store to share
 * (`KROGER_GENERIC_BANNERS`) are left out, so a co-op called City Market is
 * saved as typed. Someone who shops at those Kroger stores types "Kroger", or
 * leaves the store empty.
 */
export const KROGER_STORE_NAMES = [
  "Kroger",
  "Kroger Marketplace",
  "King Soopers",
  "Ralphs",
  "Ralphs Fresh Fare",
  "Fred Meyer",
  "Fry's",
  "Fry's Food and Drug",
  "Fry's Marketplace",
  "Fry's Mercado",
  "Smith's",
  "Smith's Food and Drug",
  "Smith's Express",
  "Smith's Marketplace",
  "QFC",
  "Quality Food Center",
  "Quality Food Centers",
  "Dillons",
  "Dillons Marketplace",
  "Baker's",
  "Gerbes",
  "Jay C",
  "Mariano's",
  "Pick 'n Save",
  "Ruler Foods",
] as const;

/** Kroger banners left out of `KROGER_STORE_NAMES` on purpose (Phase 4 T7): another store could share the name. */
export const KROGER_GENERIC_BANNERS = ["City Market", "Metro Market", "Pay Less", "Food 4 Less", "Foods Co"] as const;

/**
 * Whether a store of this Locations API `chain` can be chosen as the user's
 * Kroger store: every chain but those whose cart isn't Kroger's (Harris
 * Teeter; Phase 5 open question 8). A chain the table doesn't know can be
 * chosen.
 */
export function isChoosableKrogerChain(chain: string): boolean {
  return KROGER_CHAINS[chain]?.krogerCart !== false;
}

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
