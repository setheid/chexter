/**
 * Where each grocery item is bought (Phase 4 T13), read from the user's item
 * settings (`GET /api/items`). An item with no store, or one set to Kroger
 * under any of its names, is bought at Kroger and gets no label.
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
  /** Kroger, then each store the user has set, once, A to Z: the store field's suggestions. */
  stores: string[];
};

export function itemStores(settings: readonly ItemSetting[]): ItemStores {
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
    stores: ["Kroger", ...[...used.values()].sort((left, right) => left.localeCompare(right))],
  };
}
