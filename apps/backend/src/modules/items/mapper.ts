import { itemSettingSchema, type ItemSetting } from "@todo-app/shared/item-settings";

import type { ItemSettingDocument } from "../../db/collections";

/** The setting of an item the user has said nothing about: bought at Kroger, under its own name and type. */
export function emptyItemSetting(itemKey: string): ItemSetting {
  return { itemKey, store: null, mergeInto: null, displayName: null, productTypeKey: null, updatedAt: null };
}

/**
 * A stored setting as the API sends it, missing fields as null (a store never
 * set is Kroger, as one set to Kroger is). Throws if it is malformed (see
 * lib/stored-documents).
 */
export function mapItemSetting(stored: ItemSettingDocument): ItemSetting {
  return itemSettingSchema.parse({
    itemKey: stored.itemKey,
    store: stored.store ?? null,
    mergeInto: stored.mergeInto ?? null,
    displayName: stored.displayName ?? null,
    productTypeKey: stored.productTypeKey ?? null,
    updatedAt: stored.updatedAt.toISOString(),
  });
}
