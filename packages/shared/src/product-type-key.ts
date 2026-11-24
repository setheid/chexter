/**
 * A product type key's longest, for a product rule's (profile.ts) and an
 * item setting's (item-settings.ts). Its own module, with no imports, so
 * item-settings.ts can share it without bringing profile.ts's schemas,
 * `normalizeItem` and `PRODUCT_TYPES` with it.
 */
export const PRODUCT_TYPE_KEY_MAX_LENGTH = 60;
