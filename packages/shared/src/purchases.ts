/**
 * The purchase ledger's API (Phase 4 T7, roadmap 4b). Each purchase is one
 * event, made by one or more signals: a completed Groceries task, an entry
 * the user added, and from Phase 7 a cart sent to Kroger. Each item's history
 * (`purchaseItems`) is worked out from its events. Purchase history (T9)
 * shows it, and Phase 5 ranks staples by it.
 *
 * Its own module, imported as `@todo-app/shared/purchases`: only the backend
 * and the lazy Purchase history screen need it (see item-settings.ts).
 */
import { z } from "zod";

import {
  ITEM_DISPLAY_NAME_MAX_LENGTH,
  ITEM_KEY_MAX_LENGTH,
  itemKeySchema,
  PRODUCT_BRAND_MAX_LENGTH,
  PRODUCT_DESCRIPTION_MAX_LENGTH,
} from "./item-settings";

/** What says a purchase happened, strongest first: a cart sent to Kroger names the product bought. */
export const PURCHASE_SOURCES = ["cartRunSent", "taskCompleted", "manualAdd"] as const;
export const purchaseSourceSchema = z.enum(PURCHASE_SOURCES);
export type PurchaseSource = z.infer<typeof purchaseSourceSchema>;

export const PURCHASE_BRAND_MAX_LENGTH = PRODUCT_BRAND_MAX_LENGTH;
export const PURCHASE_DESCRIPTION_MAX_LENGTH = PRODUCT_DESCRIPTION_MAX_LENGTH;
export const PURCHASE_UNIT_MAX_LENGTH = 60;
/** The most events `GET /api/purchases/events` returns, newest first. */
export const PURCHASE_EVENTS_LIST_MAX = 200;
/**
 * How far past the server's clock a purchase's time may be. A day picked in a
 * zone east of UTC starts before the server's day does, so "today" there can
 * be hours ahead; anything later is in the future.
 */
export const PURCHASE_FUTURE_TOLERANCE_MS = 24 * 60 * 60 * 1000;

/** One amount of one unit ("2 lbs"). The unit is empty for a count ("3"). */
export const purchaseQuantitySchema = z.object({
  numeric: z.number().positive().max(1_000_000),
  unit: z.string().trim().max(PURCHASE_UNIT_MAX_LENGTH),
});
export type PurchaseQuantity = z.infer<typeof purchaseQuantitySchema>;

/** Kroger's product codes: 13 digits, zero-padded, with no check digit. */
const KROGER_UPC_LENGTH = 13;

/** Whether a code's last digit is the GS1 check digit of the digits before it. */
function hasCheckDigit(code: string): boolean {
  let sum = 0;
  for (let i = code.length - 2, weight = 3; i >= 0; i--, weight = 4 - weight) sum += Number(code[i]) * weight;
  return (10 - (sum % 10)) % 10 === Number(code[code.length - 1]);
}

/**
 * The forms a stored product code may take as a Kroger code, for comparing
 * codes from different places (Phase 7 T1): ratings, purchase history and
 * product lookups compare codes only through this, never as plain strings.
 * Receipts save 4–14 digits, PLUs included; Kroger's are 13.
 * - A code that isn't all digits has none.
 * - Up to 13 digits: zero-padded to 13 ("4011" → "0000000004011").
 * - 12 or 14 digits whose last is a valid check digit (a receipt's UPC-A or
 *   GTIN-14): only the code without it, zero-padded ("012345678905" →
 *   "0001234567890"). Not the code padded with its check digit too: that
 *   reads as a different product's Kroger code, which would then look rated
 *   or bought. The cost: a 12-digit code that is really Kroger's form with
 *   its leading zero dropped, and happens to end in a valid check digit
 *   (about 1 in 10), loses that digit and no longer matches its product.
 *   Which form a receipt prints isn't known yet; if it can be that one, the
 *   fix is knowing where a code came from (as for 13 digits), not a second
 *   key (Phase 7 T3).
 * - 14 digits without a valid check digit: without a leading zero. With
 *   neither, the code itself, which matches only itself.
 * - Never a 13-digit code's check digit: that's Kroger's own form, which has
 *   none, and about 1 code in 10 ends in a digit that happens to be valid.
 *   Dropping it would match a different product.
 *
 * Two codes are the same product when they share a key (`sameUpc`).
 */
export function upcKeys(code: string): string[] {
  const trimmed = code.trim();
  if (!/^\d+$/.test(trimmed)) return [];
  if ((trimmed.length === 12 || trimmed.length === 14) && hasCheckDigit(trimmed)) {
    return [trimmed.slice(0, -1).padStart(KROGER_UPC_LENGTH, "0")];
  }
  if (trimmed.length <= KROGER_UPC_LENGTH) return [trimmed.padStart(KROGER_UPC_LENGTH, "0")];
  if (trimmed.length === 14 && trimmed.startsWith("0")) return [trimmed.slice(1)];
  return [trimmed];
}

/** Whether two product codes are the same product: they share a key (`upcKeys`). */
export function sameUpc(a: string, b: string): boolean {
  const keys = upcKeys(b);
  return upcKeys(a).some((key) => keys.includes(key));
}

/** The GS1 check digit of `body`'s digits. */
function checkDigitOf(body: string): string {
  return String(
    (10 -
      ([...body].reverse().reduce((sum, digit, index) => sum + Number(digit) * (index % 2 === 0 ? 3 : 1), 0) % 10)) %
      10,
  );
}

/** The longest code a purchase or a rating stores (`productUpcSchema`). */
const STORED_UPC_MAX_LENGTH = 14;

/**
 * Every code of up to 14 digits that is the same product as `code`
 * (`sameUpc`), `code` itself included (Phase 7 T3). For a database query,
 * which can't run `upcKeys` on what it reads: an item's ratings store each
 * code as it was given, and a rating is matched with `$in` on these. Empty
 * for a code that isn't all digits.
 */
export function upcForms(code: string): string[] {
  const trimmed = code.trim();
  const [key] = upcKeys(trimmed);
  if (key === undefined) return [];
  const candidates = [trimmed];
  const digits = key.replace(/^0+/, "");
  for (let length = Math.max(digits.length, 1); length <= KROGER_UPC_LENGTH; length++) {
    candidates.push(digits.padStart(length, "0"));
  }
  if (key.length === KROGER_UPC_LENGTH) {
    // A UPC-A (11 digits and a check digit) and a GTIN-14 (13 and one), and Kroger's code with a zero in front.
    if (key.startsWith("00")) candidates.push(key.slice(2) + checkDigitOf(key.slice(2)));
    candidates.push(key + checkDigitOf(key), `0${key}`);
  }
  return [
    ...new Set(
      candidates.filter((form) => form.length <= Math.max(STORED_UPC_MAX_LENGTH, trimmed.length) && sameUpc(form, key)),
    ),
  ];
}

/**
 * A product's brand and description as the ledger and the ratings save them
 * (Phase 7 T3): text longer than its limit is null, never cut short, and so
 * is empty text. Kroger's words are never trusted to fit, and one over its
 * limit would fail the schema that reads it back, which leaves out the whole
 * record (an item's history, or every setting of an item's: store, name and
 * merge too). A cut description could also read as another product.
 */
export function savedProductWords(product: { brand?: string | null; description?: string | null }): {
  brand: string | null;
  description: string | null;
} {
  return {
    brand: fits(product.brand, PRODUCT_BRAND_MAX_LENGTH),
    description: fits(product.description, PRODUCT_DESCRIPTION_MAX_LENGTH),
  };
}

function fits(text: string | null | undefined, max: number): string | null {
  return text && text.length <= max ? text : null;
}

const upcSchema = z.string().min(1).max(32);
const brandSchema = z.string().min(1).max(PURCHASE_BRAND_MAX_LENGTH);
const descriptionSchema = z.string().min(1).max(PURCHASE_DESCRIPTION_MAX_LENGTH);

/** One product bought as this item, and how often. */
export const purchasedProductSchema = z.object({
  upc: upcSchema.nullable(),
  brand: brandSchema.nullable(),
  description: descriptionSchema.nullable(),
  count: z.number().int().min(1),
  lastAt: z.iso.datetime(),
});

/** One month's purchases of an item: "2026-11", by each purchase's UTC month. */
export const monthlyCountSchema = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  count: z.number().int().min(1),
});
export type MonthlyCount = z.infer<typeof monthlyCountSchema>;

/** An item's purchase history, with the values worked out from it when it is read. */
export const purchaseItemSchema = z.object({
  itemKey: z.string().min(1).max(ITEM_KEY_MAX_LENGTH),
  /** The user's name for it, else the text of its newest purchase ("Chicken thighs"). */
  displayName: z.string().min(1),
  /** The user's type for it, else `productTypeKeyFor` its key; null when neither says. */
  productTypeKey: z.string().min(1).nullable(),
  /** Every purchase ever recorded. */
  totalPurchases: z.number().int().min(1),
  /** The last 24 months that have a purchase, oldest first. */
  monthly: z.array(monthlyCountSchema),
  firstPurchasedAt: z.iso.datetime(),
  lastPurchasedAt: z.iso.datetime(),
  /** Most bought first. */
  products: z.array(purchasedProductSchema),
  /** Purchases in about the last 30 days: this month's, plus last month's share of the 30. */
  last30Count: z.number().min(0),
  /** Recent purchases count most: each month's count halves in weight every 3 months. */
  stapleScore: z.number().min(0),
  /** Bought at least 4 times, and not in the last 182 days. */
  lapsed: z.boolean(),
  /** The brand bought most; on a tie, the one bought last. */
  usualBrand: brandSchema.nullable(),
});
export type PurchaseItem = z.infer<typeof purchaseItemSchema>;

export const purchaseEventSchema = z.object({
  id: z.string().min(1),
  itemKey: z.string().min(1).max(ITEM_KEY_MAX_LENGTH),
  /** The text the item key came from: a task's title, or the name typed. */
  rawText: z.string().min(1),
  upc: upcSchema.nullable(),
  brand: brandSchema.nullable(),
  description: descriptionSchema.nullable(),
  quantity: purchaseQuantitySchema.nullable(),
  /** Each kind of signal that says this purchase happened, strongest first. */
  sources: z.array(purchaseSourceSchema).min(1),
  strongestSource: purchaseSourceSchema,
  /** When the first signal came. */
  at: z.iso.datetime(),
});
export type PurchaseEvent = z.infer<typeof purchaseEventSchema>;

/** Most bought first (`stapleScore`). */
export const listPurchaseItemsResponseSchema = z.object({
  items: z.array(purchaseItemSchema),
});
export type ListPurchaseItemsResponse = z.infer<typeof listPurchaseItemsResponseSchema>;

/** Newest first, at most PURCHASE_EVENTS_LIST_MAX. */
export const listPurchaseEventsResponseSchema = z.object({
  events: z.array(purchaseEventSchema),
});
export type ListPurchaseEventsResponse = z.infer<typeof listPurchaseEventsResponseSchema>;

/** `?itemKey=` on the routes about one item. */
export const purchaseItemQuerySchema = z.object({
  itemKey: itemKeySchema,
});

/**
 * A purchase the user adds by hand. `at` defaults to now, and may not be in
 * the future (past PURCHASE_FUTURE_TOLERANCE_MS).
 */
export const addPurchaseRequestSchema = z.strictObject({
  name: z.string().trim().min(1).max(ITEM_DISPLAY_NAME_MAX_LENGTH),
  /**
   * The item it is a purchase of, when the name was picked from the history:
   * a renamed item's name keys to some other item. Left out, the name's own
   * key. Either way the user's merges are followed.
   */
  itemKey: itemKeySchema.optional(),
  brand: z.string().trim().min(1).max(PURCHASE_BRAND_MAX_LENGTH).nullable().optional(),
  description: z.string().trim().min(1).max(PURCHASE_DESCRIPTION_MAX_LENGTH).nullable().optional(),
  quantity: purchaseQuantitySchema.nullable().optional(),
  at: z.iso
    .datetime({ offset: true })
    .refine(
      (at) => new Date(at).getTime() <= Date.now() + PURCHASE_FUTURE_TOLERANCE_MS,
      "A purchase can't be in the future",
    )
    .optional(),
});
export type AddPurchaseRequest = z.input<typeof addPurchaseRequestSchema>;
export type AddPurchase = z.output<typeof addPurchaseRequestSchema>;

/** Why a purchase's name was refused: it names no item, only an amount ("2 lbs"). */
export const PURCHASE_NO_ITEM_MESSAGE = "Name an item, not only an amount";

/** The most purchases one `POST /api/purchases/bulk` adds. */
export const PURCHASE_BULK_MAX = 200;

/**
 * One purchase of a bulk add (T11): a common item ticked, or a pasted
 * receipt's row. It is dated when it is saved, never back-dated.
 */
export const bulkPurchaseEntrySchema = z.strictObject({
  /** The item, as the user left it; its key comes from this. */
  name: z.string().trim().min(1).max(ITEM_DISPLAY_NAME_MAX_LENGTH),
  brand: z.string().trim().min(1).max(PURCHASE_BRAND_MAX_LENGTH).nullable().optional(),
  quantity: purchaseQuantitySchema.nullable().optional(),
  /** The receipt's line ("KROGER 2% RF MILK 3.49 F"), saved as the purchase's description. */
  rawText: z.string().trim().min(1).max(PURCHASE_DESCRIPTION_MAX_LENGTH).nullable().optional(),
  /** The product's code, from an order receipt's "UPC:" line. */
  upc: z
    .string()
    .trim()
    .regex(/^\d{4,14}$/)
    .nullable()
    .optional(),
});
export type BulkPurchaseEntry = z.input<typeof bulkPurchaseEntrySchema>;

/**
 * `requestId` makes a retry safe. The writes aren't one transaction, so a
 * failure can leave some entries recorded; sent again with the same id and
 * the same entries, those are found rather than added twice. A different
 * set of entries takes a new id.
 */
export const bulkPurchaseRequestSchema = z.strictObject({
  requestId: z.uuid(),
  entries: z.array(bulkPurchaseEntrySchema).min(1).max(PURCHASE_BULK_MAX),
});
export type BulkPurchaseRequest = z.input<typeof bulkPurchaseRequestSchema>;
export type BulkPurchase = z.output<typeof bulkPurchaseRequestSchema>;

/** The purchases added, in the order sent. */
export const bulkPurchaseResponseSchema = z.object({
  events: z.array(purchaseEventSchema),
});
export type BulkPurchaseResponse = z.infer<typeof bulkPurchaseResponseSchema>;
