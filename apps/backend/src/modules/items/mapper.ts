import {
  itemSettingSchema,
  productRatingSchema,
  type ItemSetting,
  type ProductRating,
} from "@todo-app/shared/item-settings";

import type { ItemSettingDocument } from "../../db/collections";

/** The setting of an item the user has said nothing about: bought at Kroger, under its own name and type. */
export function emptyItemSetting(itemKey: string): ItemSetting {
  return {
    itemKey,
    store: null,
    mergeInto: null,
    displayName: null,
    productTypeKey: null,
    distinctFrom: [],
    products: [],
    updatedAt: null,
  };
}

/**
 * The "Not the same" marks a stored setting holds: its readable keys. A
 * setting saved before them has none, and a list that isn't one reads as
 * empty rather than failing the whole setting.
 */
export function storedDistinctFrom(stored: Pick<ItemSettingDocument, "distinctFrom">): string[] {
  const list = stored.distinctFrom;
  return Array.isArray(list) ? list.filter((key): key is string => typeof key === "string" && key !== "") : [];
}

/**
 * The product ratings a stored setting holds, as the API sends them (Phase 7
 * T3). A setting saved before them has none. An entry that fails the schema
 * is left out, and a list that isn't one reads as empty, rather than failing
 * the whole setting: its store, name and merge still count.
 */
export function storedProducts(stored: Pick<ItemSettingDocument, "products">): ProductRating[] {
  const list: unknown = stored.products;
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return [];
    const { updatedAt, ...rest } = entry as Record<string, unknown>;
    const parsed = productRatingSchema.safeParse({
      ...rest,
      updatedAt: updatedAt instanceof Date && !Number.isNaN(updatedAt.getTime()) ? updatedAt.toISOString() : null,
    });
    return parsed.success ? [parsed.data] : [];
  });
}

/**
 * A stored setting as the API sends it, missing fields as null (a store never
 * set is Kroger, as one set to Kroger is) and no marks or ratings as empty
 * lists. Throws if it is malformed (see lib/stored-documents).
 */
export function mapItemSetting(stored: ItemSettingDocument): ItemSetting {
  return itemSettingSchema.parse({
    itemKey: stored.itemKey,
    store: stored.store ?? null,
    mergeInto: stored.mergeInto ?? null,
    displayName: stored.displayName ?? null,
    productTypeKey: stored.productTypeKey ?? null,
    distinctFrom: storedDistinctFrom(stored),
    products: storedProducts(stored),
    updatedAt: stored.updatedAt.toISOString(),
  });
}
