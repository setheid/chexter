/**
 * What the user has said about an item (Phase 4 T7): where they buy it, a
 * name or product type of their own, or another item it is the same as. One
 * setting per item, including items never bought. Purchase history (T9) and a
 * Groceries task's edit dialog (T13) write them through `PATCH /api/items`.
 *
 * Its own module, imported as `@todo-app/shared/item-settings`: its schemas
 * are built when the module loads, so in the package index they would sit in
 * the entry chunk whether or not a screen used them.
 */
import { z } from "zod";

import { PRODUCT_TYPE_KEY_MAX_LENGTH } from "./product-type-key";
import { isKroger } from "./stores";

/**
 * An item key is `groceryItemKey` of a line or a title: a task title is at
 * most 240 characters, and lowercasing can at most double a string's length
 * (see NORMALIZED_INGREDIENT_NAME_MAX_LENGTH).
 */
export const ITEM_KEY_MAX_LENGTH = 480;
export const STORE_NAME_MAX_LENGTH = 60;
export const ITEM_DISPLAY_NAME_MAX_LENGTH = 240;
/** The typed text of a product type, before it is normalized to a key. */
export const PRODUCT_TYPE_TEXT_MAX_LENGTH = 240;

export const itemKeySchema = z.string().trim().min(1).max(ITEM_KEY_MAX_LENGTH);

/**
 * Where an item is bought, as typed and trimmed ("Costco"). Kroger, under any
 * of its names, is saved as null: an item with no store is bought at Kroger.
 */
export const storeNameSchema = z
  .string()
  .trim()
  .min(1, "Name a store, or leave it empty for Kroger")
  .max(STORE_NAME_MAX_LENGTH)
  .nullable()
  .transform((store) => (store === null || isKroger(store) ? null : store));

export const itemSettingSchema = z.object({
  itemKey: z.string().min(1).max(ITEM_KEY_MAX_LENGTH),
  /** Null: bought at Kroger. */
  store: z.string().min(1).max(STORE_NAME_MAX_LENGTH).nullable(),
  /** The item this one is the same as: its purchases are counted there. Never itself, and never a chain. */
  mergeInto: z.string().min(1).max(ITEM_KEY_MAX_LENGTH).nullable(),
  displayName: z.string().min(1).max(ITEM_DISPLAY_NAME_MAX_LENGTH).nullable(),
  productTypeKey: z.string().min(1).max(PRODUCT_TYPE_KEY_MAX_LENGTH).nullable(),
  /** Null for an item with nothing saved. */
  updatedAt: z.iso.datetime().nullable(),
});

export const listItemSettingsResponseSchema = z.object({
  settings: z.array(itemSettingSchema),
});

/**
 * Saves the fields sent and keeps the rest. `productTypeKey` is typed text,
 * normalized as a product rule's is ("Pastas" is `pasta`). `mergeInto`
 * counts this item's purchases as the other item's from now on, and moves
 * the ones already made.
 */
export const updateItemSettingRequestSchema = z.strictObject({
  itemKey: itemKeySchema,
  store: storeNameSchema.optional(),
  displayName: z.string().trim().min(1).max(ITEM_DISPLAY_NAME_MAX_LENGTH).nullable().optional(),
  productTypeKey: z.string().trim().min(1).max(PRODUCT_TYPE_TEXT_MAX_LENGTH).nullable().optional(),
  mergeInto: itemKeySchema.nullable().optional(),
});

export type ItemSetting = z.infer<typeof itemSettingSchema>;
export type ListItemSettingsResponse = z.infer<typeof listItemSettingsResponseSchema>;
export type UpdateItemSettingRequest = z.input<typeof updateItemSettingRequestSchema>;
/** A request as the schema leaves it: trimmed, with a Kroger store as null. */
export type ItemSettingUpdate = z.output<typeof updateItemSettingRequestSchema>;
