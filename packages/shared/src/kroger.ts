/**
 * Kroger stores and products as the app passes them around (Phase 5 T2).
 * The backend's Kroger adapter maps each API record to one of these; the
 * store lookup (T3) and recipe deals (T6) send them on to the frontend.
 *
 * Every string holds Kroger's value unchanged: the Acceptable Use Policy
 * requires showing brand, description, size, store name and address exactly
 * as returned. A value Kroger leaves out is `null`, never filled in. Fields
 * the app doesn't use are left out, which the policy allows.
 *
 * Its own module, imported as `@todo-app/shared/kroger`: its schemas are
 * built when the module loads, so in the package index they would sit in the
 * frontend's entry chunk whether or not a screen used them.
 */
import { z } from "zod";

/**
 * A Kroger store's `locationId`: eight digits. T1's survey found every store's
 * id so; the only ids with letters belonged to records that aren't stores.
 */
export const KROGER_LOCATION_ID_PATTERN = /^\d{8}$/;

export const krogerLocationIdSchema = z.string().regex(KROGER_LOCATION_ID_PATTERN);

/**
 * What `getProduct` accepts as a product id or UPC: digits only, at most 14
 * (Kroger's are 13; receipts carry UPCs of 4–14). Anything else is refused
 * before it can reach the request path.
 */
export const KROGER_PRODUCT_ID_PATTERN = /^\d{1,14}$/;

export const krogerStoreSchema = z.object({
  locationId: krogerLocationIdSchema,
  chain: z.string(),
  name: z.string(),
  address: z.object({
    addressLine1: z.string(),
    city: z.string(),
    state: z.string(),
    zipCode: z.string(),
  }),
  /** The store's IANA zone; null when Kroger's is missing or not a zone `Intl` knows. */
  timezone: z.string().nullable(),
  /** Whether the store lists a "Pickup" department; null when Kroger lists no departments. */
  pickup: z.boolean().nullable(),
});

export type KrogerStore = z.infer<typeof krogerStoreSchema>;

export const krogerPriceSchema = z.object({
  regular: z.number().positive(),
  /** The sale price; null when nothing is on sale. May be at or above `regular`: deal math decides. */
  promo: z.number().positive().nullable(),
  /** UTC instants. Convert to the store's zone before taking a day. */
  effectiveAt: z.string().datetime().nullable(),
  /** Far-future values (years out) mean "no stated end". */
  expiresAt: z.string().datetime().nullable(),
});

export type KrogerPrice = z.infer<typeof krogerPriceSchema>;

export const krogerProductSchema = z.object({
  productId: z.string().min(1),
  upc: z.string().min(1),
  brand: z.string().nullable(),
  description: z.string(),
  categories: z.array(z.string()),
  size: z.string().nullable(),
  soldBy: z.string().nullable(),
  /** Null without a store (Kroger returns no price then) or when no item carries one. */
  price: krogerPriceSchema.nullable(),
  stockLevel: z.string().nullable(),
  fulfillment: z
    .object({ curbside: z.boolean(), delivery: z.boolean(), inStore: z.boolean(), shipToHome: z.boolean() })
    .nullable(),
  labels: z.object({
    organicClaim: z.string().nullable(),
    nonGmoClaim: z.string().nullable(),
    declarations: z.array(z.string()),
    allergens: z.array(z.object({ name: z.string(), level: z.string() })),
  }),
});

export type KrogerProduct = z.infer<typeof krogerProductSchema>;

/** Kroger's own limits on a product search term (`PRODUCT-2017`). */
export const KROGER_TERM_MIN_LENGTH = 3;
export const KROGER_TERM_MAX_LENGTH = 127;
/** Kroger's cap on `filter.limit` for products (`PRODUCT-2013`). */
export const KROGER_PRODUCT_LIMIT_MAX = 50;

/** A ZIP code as the store search takes it: exactly five digits (T3). */
export const ZIP_CODE_MESSAGE = "Enter a 5-digit ZIP code";
export const zipCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{5}$/, ZIP_CODE_MESSAGE);

/** `GET /api/kroger/stores?zip=` (T3). */
export const findStoresQuerySchema = z.object({ zip: zipCodeSchema });

/** Why a store can't be chosen: Kroger lists no time zone for it, which sale dates need. */
export const NO_TIMEZONE_REASON = "Kroger doesn't list this store's time zone, so its sale dates can't be shown";

/**
 * A store in the search results: Kroger's record, unchanged, and whether it
 * can be chosen. `reason` says why not, and is null when it can.
 */
export const krogerStoreChoiceSchema = krogerStoreSchema.extend({
  selectable: z.boolean(),
  reason: z.string().nullable(),
});

export type KrogerStoreChoice = z.infer<typeof krogerStoreChoiceSchema>;

/** At most this many stores per search. */
export const STORE_SEARCH_LIMIT = 10;

export const findStoresResponseSchema = z.object({
  /** In Kroger's order. Chains whose cart isn't Kroger's are left out. */
  stores: z.array(krogerStoreChoiceSchema).max(STORE_SEARCH_LIMIT),
});

export type FindStoresResponse = z.infer<typeof findStoresResponseSchema>;

/** `PUT /api/kroger/store`: the store just saved, as Kroger lists it. */
export const krogerStoreResponseSchema = z.object({ store: krogerStoreSchema });

export type KrogerStoreResponse = z.infer<typeof krogerStoreResponseSchema>;

/**
 * `GET /api/kroger/store`: the id the profile holds now (null when no store is
 * chosen), and that store as Kroger lists it (null when none is chosen, or
 * Kroger no longer lists it). The id lets a client whose copy of the profile
 * is out of date catch up.
 */
export const savedKrogerStoreResponseSchema = z.object({
  locationId: z.string().nullable(),
  store: krogerStoreSchema.nullable(),
});

export type SavedKrogerStoreResponse = z.infer<typeof savedKrogerStoreResponseSchema>;

/** `PUT /api/kroger/store`: the store to save on the profile. */
export const setKrogerStoreRequestSchema = z.strictObject({
  locationId: z.string().regex(KROGER_LOCATION_ID_PATTERN, "Choose a store from the list"),
});

export type SetKrogerStoreRequest = z.infer<typeof setKrogerStoreRequestSchema>;
