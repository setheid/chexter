/**
 * Where each grocery item is bought (Phase 4 T13), read from the user's item
 * settings (`GET /api/items`). An item with no store, or one set to Kroger
 * under any of its names, is bought at the user's usual store and gets no
 * label. That store is Kroger unless Kroger is off, on the server or in the
 * user's preferences (`kroger`); then the screens call it "your usual store".
 */
import { followMerges, groceryItemKey, savedStore, storeKey } from "@todo-app/shared";
import type { ItemSetting } from "@todo-app/shared/item-settings";

export type ItemStores = {
  /**
   * The item `name` (a task title or a pending line's name) is counted
   * under: its `groceryItemKey`, then the user's merges. A store is saved
   * under this key, as Purchase history shows it.
   */
  keyOf: (name: string) => string;
  /** Where `name` is bought, as the user typed it, or null for Kroger. */
  storeOf: (name: string) => string | null;
  /** Where the item with `groceryItemKey` `itemKey` (a pending line's) is bought, or null for Kroger. */
  storeOfKey: (itemKey: string) => string | null;
  /** The setting saved under `itemKey` itself (no merges followed), if there is one. */
  settingOf: (itemKey: string) => ItemSetting | undefined;
  /** Kroger (unless it's off), then each store the user has set, once, A to Z: the store field's suggestions. */
  stores: string[];
  /** Whether an item with no store is bought at Kroger: false when Kroger is off. */
  kroger: boolean;
};

/** What an item with no store is bought at, as a sentence names it: "Kroger", or "your usual store". */
export function defaultStoreName(kroger: boolean): string {
  return kroger ? "Kroger" : "your usual store";
}

/**
 * The store field's hint: what leaving it empty means. With Kroger off, it
 * also says that entering Kroger means the same: an item saved as Kroger is
 * saved as no store (`savedStore`).
 */
export function emptyStoreHint(kroger: boolean): string {
  return kroger ? "Leave empty for Kroger." : "Leave empty, or enter Kroger, for your usual store.";
}

export function itemStores(settings: readonly ItemSetting[], kroger = true): ItemStores {
  const byKey = new Map(settings.map((setting) => [setting.itemKey, setting]));
  const merged = (itemKey: string) => followMerges(itemKey, (key) => byKey.get(key));
  // Normalizing isn't free, and every card asks on each render.
  const keys = new Map<string, string>();

  function keyOf(name: string): string {
    let key = keys.get(name);
    if (key === undefined) {
      key = merged(groceryItemKey(name));
      keys.set(name, key);
    }
    return key;
  }

  const used = new Map<string, string>();
  for (const setting of settings) {
    const store = savedStore(setting.store);
    if (store && !used.has(storeKey(store))) used.set(storeKey(store), store);
  }

  return {
    keyOf,
    storeOf: (name) => savedStore(byKey.get(keyOf(name))?.store),
    storeOfKey: (itemKey) => savedStore(byKey.get(merged(itemKey))?.store),
    settingOf: (itemKey) => byKey.get(itemKey),
    stores: [...(kroger ? ["Kroger"] : []), ...[...used.values()].sort((left, right) => left.localeCompare(right))],
    kroger,
  };
}
