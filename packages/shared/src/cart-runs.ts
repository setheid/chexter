/**
 * The Kroger cart's API contract (Phase 7 T1): a cart run, its lines, each
 * line's candidates, and the requests that build, change and send a run. T4
 * serves it, T6 and T7 show it. Picking itself is `cart-picking.ts`.
 *
 * Kroger's strings and prices are carried unchanged: the Acceptable Use
 * Policy requires showing brand, description and size as returned. Unit
 * prices are never sent, since they'd be the app's figure, not Kroger's.
 *
 * Values that may grow (statuses, reasons, codes) are read as plain strings
 * in the response schemas, so a tab on an older build still parses a value a
 * newer server writes (the lesson of #18). The server writes them from the
 * typed constants below, and `cartLabel` falls back to a general message for
 * a code it doesn't know.
 *
 * Its own module, imported as `@todo-app/shared/cart-runs`: only the backend
 * and the lazy cart screen need it.
 */
import { z } from "zod";

import { daySchema } from "./calendar";
import { storeNameSchema } from "./item-settings";
import { KROGER_PRODUCT_ID_PATTERN, KROGER_TERM_MAX_LENGTH, KROGER_TERM_MIN_LENGTH, krogerStoreSchema } from "./kroger";
import { CART_PACKAGE_COUNT_MAX } from "./package-math";

export { CART_PACKAGE_COUNT_MAX } from "./package-math";

// ---------------------------------------------------------------------------
// Codes

/**
 * A run's status:
 * - open: `building` (the first build, or a rebuild, is running) and
 *   `needsApproval` (ready to review);
 * - sent: `sending`, `sentToCart` (every line it sent settled) and
 *   `sendStopped` (it stopped with lines not sent);
 * - `failed`: a first build that found nothing to show.
 */
export const CART_RUN_STATUSES = [
  "building",
  "needsApproval",
  "sending",
  "sentToCart",
  "sendStopped",
  "failed",
] as const;
export type CartRunStatus = (typeof CART_RUN_STATUSES)[number];

export const CART_LINE_STATUSES = ["matched", "needsReview", "skipped"] as const;
export type CartLineStatus = (typeof CART_LINE_STATUSES)[number];

/**
 * Why a line needs review. Without a product: `noMatch`, `unavailable`,
 * `ruleUnmet`, `onlyAvoided`, `notSearched` (Kroger didn't answer the
 * search in time, T4), `chooseOne` (the user searched in their own words,
 * and approved none of what came back, T4). With one: `byWeight` (only while
 * `BY_WEIGHT_QUANTITY_IS_POUNDS` is false; never sent, even once confirmed),
 * `noAmount`, `ambiguousUnits`, `capped` (the need takes more than
 * `CART_PACKAGE_COUNT_MAX` packages, so the line buys less), `largeSurplus`.
 */
export const CART_REVIEW_REASONS = [
  "noMatch",
  "unavailable",
  "ruleUnmet",
  "onlyAvoided",
  "notSearched",
  "chooseOne",
  "byWeight",
  "noAmount",
  "ambiguousUnits",
  "capped",
  "largeSurplus",
] as const;
export type CartReviewReason = (typeof CART_REVIEW_REASONS)[number];

/**
 * Why a line is skipped: the user has it, buys the item at another store, or
 * gave no reason (review's plain **Skip**, T6).
 */
export const CART_SKIP_REASONS = ["haveIt", "elsewhere", "noReason"] as const;
export type CartSkipReason = (typeof CART_SKIP_REASONS)[number];

/**
 * How a line's default product was picked: an `approved` product or a size
 * of one; a product of a brand in the item's history, to confirm
 * (`confirmBrand`); or the best of the rest (`newForYou`).
 */
export const CART_PICKS = ["approved", "confirmBrand", "newForYou"] as const;
export type CartPick = (typeof CART_PICKS)[number];

/** Who chose the line's product: the picker, or the user taking the offer, swapping, or choosing from a search. */
export const CART_CHOSEN_BY = ["default", "offer", "swap", "search"] as const;
export type CartChosenBy = (typeof CART_CHOSEN_BY)[number];

/**
 * A line's send result (T5): `queued` (a send will send it; no call yet),
 * `pending` (its call is out), `added`, `rejected` (Kroger refused it alone)
 * or `unknown` (Kroger may have added it). Null: not sent.
 */
export const CART_SEND_RESULTS = ["queued", "pending", "added", "rejected", "unknown"] as const;
export type CartSendResult = (typeof CART_SEND_RESULTS)[number];

/** A candidate's standing with the user: its own rating, or `sizeApproved` as another size of an approved product. */
export const CART_APPROVALS = ["approved", "sizeApproved", "tried", "rejected"] as const;
export type CartApproval = (typeof CART_APPROVALS)[number];

/** Why a relevant candidate can't be picked. */
export const CART_UNAVAILABLE_REASONS = ["outOfStock", "noPickup", "unpriced", "ruleUnmet"] as const;
export type CartUnavailableReason = (typeof CART_UNAVAILABLE_REASONS)[number];

/**
 * Why a run failed, why an open run's last rebuild failed (a banner over its
 * kept lines), or why a send stopped. T4 and T5 write them.
 */
export const CART_FAILURES = [
  "unavailable",
  "rateLimited",
  "budget",
  "storeGone",
  "interrupted",
  "needsRelink",
  "uncertain",
] as const;
export type CartFailure = (typeof CART_FAILURES)[number];

/**
 * The words the screen shows for each code, in one table so the API and the
 * screen agree. `cartLabel` reads it.
 */
export const CART_REASON_LABELS = {
  review: {
    noMatch: "Nothing at your store matched. Search for it, or skip it.",
    unavailable: "Out of stock, not available for pickup, or no price at your store.",
    ruleUnmet: "Nothing here has the labels your preferences require.",
    onlyAvoided: "Only products you avoid or turned down.",
    notSearched: "Kroger didn't answer in time. Search again.",
    chooseOne: "Choose the one you want.",
    byWeight: "Sold by weight, which Chexter can't add yet. Add it in the Kroger app.",
    noAmount: "How many? The amount wasn't clear.",
    ambiguousUnits: "Check the amount: it doesn't compare with this size.",
    capped: `Check the amount: it needs more than ${CART_PACKAGE_COUNT_MAX} packages, so this buys less.`,
    largeSurplus: "Check the amount: this buys a lot more than you need.",
  } satisfies Record<CartReviewReason, string>,
  unavailable: {
    outOfStock: "Out of stock",
    noPickup: "Not available for pickup",
    unpriced: "No price at your store",
    ruleUnmet: "Missing a label your preferences require",
  } satisfies Record<CartUnavailableReason, string>,
  skip: {
    haveIt: "You have it",
    elsewhere: "Buying it elsewhere",
    // A plain Skip gives no reason, so the skipped line says nothing beside its title.
    noReason: "",
  } satisfies Record<CartSkipReason, string>,
  failure: {
    unavailable: "Kroger isn't answering right now. Try again in a few minutes.",
    rateLimited: "Kroger is busy. Try again in a few minutes.",
    budget: "Chexter has used today's Kroger requests. Try again tomorrow.",
    storeGone: "Kroger no longer lists your store. Choose another in Preferences.",
    interrupted: "This was interrupted. Try again.",
    needsRelink: "Reconnect Kroger to send your cart.",
    uncertain: "Kroger didn't confirm some items. Check your Kroger cart before sending them again.",
  } satisfies Record<CartFailure, string>,
} as const;

/** Said for a code this build doesn't know, one a newer server wrote. */
export const CART_UNKNOWN_LABEL = "Something needs a look.";

/** The words for a code, or `CART_UNKNOWN_LABEL` for one this build doesn't know. */
export function cartLabel(kind: keyof typeof CART_REASON_LABELS, code: string): string {
  const table: Readonly<Record<string, string>> = CART_REASON_LABELS[kind];
  return Object.hasOwn(table, code) ? table[code] : CART_UNKNOWN_LABEL;
}

// ---------------------------------------------------------------------------
// Limits

/** At most this many lines in a run, by the Groceries list's order; the rest are counted as left out. */
export const CART_RUN_LINES_MAX = 100;
/** A line id, as the server writes it. */
export const CART_LINE_ID_MAX_LENGTH = 64;

// ---------------------------------------------------------------------------
// Responses

/** A code as a response carries it: any string, so an older tab parses a newer one. */
const codeSchema = z.string().min(1);

const priceSchema = z.number().positive();

/**
 * A product a line could send, with Kroger's strings unchanged, and what it
 * comes to for this line's need.
 * - `price`: what it costs now (`currentPrice`); `promoPrice` is the promo
 *   when that's the price; `regularPrice` is null while a promo shows and
 *   `SHOW_SAVINGS` is false. `promoEndsDay` is the promo's last day in the
 *   store's zone, null with no stated end.
 * - `approval`: its rating, or `sizeApproved`; null when unrated.
 * - `bought`: in the item's purchase history. `avoided`: a rule avoids its
 *   brand or a tag.
 * - `eligible`: it can be picked; else `unavailableReason` says why.
 * - `packageCount` and `lineCost`: the packages that meet the need, and their
 *   cost at `price`.
 */
export const cartCandidateSchema = z.object({
  productId: z.string().min(1),
  upc: z.string().min(1),
  brand: z.string().nullable(),
  description: z.string(),
  size: z.string().nullable(),
  soldBy: z.string().nullable(),
  byWeight: z.boolean(),
  price: priceSchema.nullable(),
  promoPrice: priceSchema.nullable(),
  regularPrice: priceSchema.nullable(),
  promoEndsDay: daySchema.nullable(),
  stockLevel: z.string().nullable(),
  tags: z.array(z.string()),
  approval: codeSchema.nullable(),
  bought: z.boolean(),
  avoided: z.boolean(),
  eligible: z.boolean(),
  unavailableReason: codeSchema.nullable(),
  packageCount: z.number().int().min(1),
  lineCost: z.number().min(0).nullable(),
});
export type CartCandidate = z.infer<typeof cartCandidateSchema>;

/** What a line needs (`Need`, from `package-math.ts`); `family` as a plain string. */
export const cartNeedSchema = z.object({
  family: codeSchema,
  amount: z.number().positive(),
  unit: z.string(),
  quantity: z.number().positive(),
});

/** A cheaper product the line offers instead of its default, and what it saves on the line. */
export const cartOfferSchema = z.object({
  upc: z.string().min(1),
  savingPerLine: z.number().positive(),
});

/** A product sent without approval, which the line asks the user to rate. Stored text, so it shows when the store no longer has it. */
export const cartRateSchema = z.object({
  upc: z.string().min(1),
  brand: z.string().nullable(),
  description: z.string().nullable(),
});

/**
 * One Groceries task, as a line of the run.
 * - `title`, `itemKey`, `need` and `needText` (the amount as the task shows
 *   it): what the task asks for. `need` is null when the amount is unknown.
 * - `status`, `reviewReason` and `reviewed` (the user has looked at the
 *   line: confirmed it, set a count, swapped, or answered the offer).
 * - `skipReason`; `pick` (how its default was picked) and `chosenBy`.
 * - `selectedUpc`: the product it sends. `offer`, `rate`, `packageCount`
 *   (`countSetByUser` when the user set it) and `surplusNote`.
 * - `searchTerm`: the user's own search, when they searched.
 * - `candidates`: empty once the run is sent; `selected` is then the line's
 *   chosen product, whether or not the line was sent. `sendResult` and
 *   `rejectCode` (Kroger's code) come from the send.
 * - `taskActive`: false once the task is completed or deleted, and the line
 *   isn't sent.
 */
export const cartLineSchema = z.object({
  id: z.string().min(1).max(CART_LINE_ID_MAX_LENGTH),
  todoId: z.string().min(1),
  title: z.string(),
  itemKey: z.string().min(1),
  need: cartNeedSchema.nullable(),
  needText: z.string().nullable(),
  status: codeSchema,
  reviewReason: codeSchema.nullable(),
  reviewed: z.boolean(),
  skipReason: codeSchema.nullable(),
  pick: codeSchema.nullable(),
  chosenBy: codeSchema.nullable(),
  selectedUpc: z.string().nullable(),
  offer: cartOfferSchema.nullable(),
  rate: cartRateSchema.nullable(),
  packageCount: z.number().int().min(1),
  countSetByUser: z.boolean(),
  surplusNote: z.string().nullable(),
  searchTerm: z.string().nullable(),
  candidates: z.array(cartCandidateSchema),
  selected: cartCandidateSchema.nullable(),
  sendResult: codeSchema.nullable(),
  rejectCode: z.string().nullable(),
  taskActive: z.boolean(),
});
export type CartLine = z.infer<typeof cartLineSchema>;

/** A send's outcome by line. `notSent`: lines it didn't reach, or that a stop put back. */
export const cartSendSummarySchema = z.object({
  added: z.number().int().min(0),
  rejected: z.number().int().min(0),
  unknown: z.number().int().min(0),
  notSent: z.number().int().min(0),
});

/**
 * A cart run, as the review and success screens read it.
 * - `weekIso`: the Monday of the week the screen showed, for display.
 * - `store`: the user's store as `getStore` lists it now; null when Kroger
 *   no longer lists it.
 * - `includeOtherStores`: built with items bought elsewhere too. `leftOut`:
 *   tasks past `CART_RUN_LINES_MAX`.
 * - `pricesAsOf`: when the searches ran; `pricesStale` once that's long
 *   enough ago to search again. `stale`: the Groceries list has changed
 *   since the build.
 * - `estimatedTotal`: the lines Send would send, at their prices
 *   (`estimatedTotal`); ours, not Kroger's.
 * - `sentBefore`: lines whose tasks another run sent recently (T4).
 * - `failure`: see `CART_FAILURES`.
 */
export const cartRunSchema = z.object({
  id: z.string().min(1),
  status: codeSchema,
  weekIso: daySchema,
  store: krogerStoreSchema.nullable(),
  includeOtherStores: z.boolean(),
  leftOut: z.number().int().min(0),
  builtAt: z.iso.datetime().nullable(),
  pricesAsOf: z.iso.datetime().nullable(),
  pricesStale: z.boolean(),
  stale: z.boolean(),
  lines: z.array(cartLineSchema),
  estimatedTotal: z.number().min(0),
  sentAt: z.iso.datetime().nullable(),
  sendSummary: cartSendSummarySchema.nullable(),
  sentBefore: z.object({ count: z.number().int().min(1), lastSentAt: z.iso.datetime() }).nullable(),
  failure: codeSchema.nullable(),
});
export type CartRun = z.infer<typeof cartRunSchema>;

/** `POST /api/cart-runs` (202) and `GET /api/cart-runs/:id`. */
export const cartRunResponseSchema = z.object({ run: cartRunSchema });
export type CartRunResponse = z.infer<typeof cartRunResponseSchema>;

/**
 * `PATCH /api/cart-runs/:id/lines/:lineId` and its `/search`: the line as it
 * now is, and the run's estimated total with it (T4).
 */
export const cartLineResponseSchema = z.object({ line: cartLineSchema, estimatedTotal: z.number().min(0) });
export type CartLineResponse = z.infer<typeof cartLineResponseSchema>;

/**
 * `GET /api/cart-runs/current`: the open run, else the latest one sent in the
 * last week, else a failed first build; null when there's none.
 */
export const currentCartRunResponseSchema = z.object({ run: cartRunSchema.nullable() });
export type CurrentCartRunResponse = z.infer<typeof currentCartRunResponseSchema>;

// ---------------------------------------------------------------------------
// Requests

/** `POST /api/cart-runs`: build (or rebuild) the open run for the week shown. */
export const buildCartRunRequestSchema = z.strictObject({
  weekOf: daySchema,
  includeOtherStores: z.boolean().optional(),
});
export type BuildCartRunRequest = z.input<typeof buildCartRunRequestSchema>;

const upcSchema = z.string().regex(KROGER_PRODUCT_ID_PATTERN);

/**
 * `PATCH /api/cart-runs/:id/lines/:lineId`: one action.
 * - `choose`: send this candidate (a swap, the offer, or a search result);
 *   `keepUsual`: keep the default and answer the offer.
 * - `skip` (`haveIt`: the user has it; `noReason`: a plain Skip), `unskip`;
 *   `buyElsewhere`: save the item's store and skip the line. Kroger, under
 *   any of its names, is refused: that's no other store.
 * - `packageCount`; `confirm`: the line's review reason is fine as it is.
 * - `rate`: a thumbs up or down on a candidate or the product to rate.
 */
export const updateCartLineRequestSchema = z.union([
  z.strictObject({ choose: z.strictObject({ upc: upcSchema }) }),
  z.strictObject({ keepUsual: z.literal(true) }),
  z.strictObject({ skip: z.enum(["haveIt", "noReason"]) }),
  z.strictObject({ unskip: z.literal(true) }),
  z.strictObject({
    buyElsewhere: z.strictObject({
      store: storeNameSchema.refine((store) => store !== null, "Name a store other than Kroger"),
    }),
  }),
  z.strictObject({ packageCount: z.number().int().min(1).max(CART_PACKAGE_COUNT_MAX) }),
  z.strictObject({ confirm: z.literal(true) }),
  z.strictObject({ rate: z.strictObject({ upc: upcSchema, rating: z.enum(["up", "down"]) }) }),
]);
export type UpdateCartLineRequest = z.input<typeof updateCartLineRequestSchema>;
export type CartLineAction = z.output<typeof updateCartLineRequestSchema>;

/** `POST /api/cart-runs/:id/lines/:lineId/search`: the user's own words for the line. */
export const searchCartLineRequestSchema = z.strictObject({
  term: z.string().trim().min(KROGER_TERM_MIN_LENGTH).max(KROGER_TERM_MAX_LENGTH),
});
export type SearchCartLineRequest = z.input<typeof searchCartLineRequestSchema>;

/**
 * `POST /api/cart-runs/:id/send`. `requestId` makes a retry safe; `lineIds`
 * picks a follow-up's lines (else every line Send would send; a first send
 * names none). Each refusal below that may add an item twice has its own
 * confirmation, so confirming one never skips the other (T5): `again` sends
 * `unknown` lines again (`sendAgain`), and `sentBefore` sends lines another
 * run sent lately (`sentBefore`).
 */
export const sendCartRunRequestSchema = z.strictObject({
  requestId: z.uuid(),
  lineIds: z.array(z.string().min(1).max(CART_LINE_ID_MAX_LENGTH)).min(1).max(CART_RUN_LINES_MAX).optional(),
  again: z.boolean().optional(),
  sentBefore: z.boolean().optional(),
});
export type SendCartRunRequest = z.input<typeof sendCartRunRequestSchema>;

/**
 * Why a send was refused, when the screen acts on it (T5), as a 409's
 * `code`:
 * - `notLinked`: Kroger isn't connected; `needsRelink`: it needs signing in
 *   again. The screen offers Connect or Reconnect.
 * - `sentBefore`: `count` of the lines were sent by another run in the last
 *   14 days, sent with `sentBefore: true` once the user confirms.
 * - `sendAgain`: `count` of the lines named are `unknown`, so may already be
 *   in the Kroger cart, sent with `again: true` once the user confirms.
 * A request that meets both is refused for `sendAgain` first, then, with
 * `again`, for `sentBefore`.
 */
export const CART_SEND_REFUSAL_CODES = ["notLinked", "needsRelink", "sentBefore", "sendAgain"] as const;
export type CartSendRefusalCode = (typeof CART_SEND_REFUSAL_CODES)[number];

/** A refused send's body: the message, and for the refusals above, the code and how many lines it's about. */
export const cartSendRefusalSchema = z.object({
  message: z.string(),
  code: codeSchema.optional(),
  count: z.number().int().min(1).optional(),
});
export type CartSendRefusal = z.infer<typeof cartSendRefusalSchema>;

/**
 * `POST /api/cart-runs/:id/mark-done` (T5): completes the tasks of the lines
 * Kroger added. `today` is the client's calendar date, as completing a task
 * takes it (a repeating task's next occurrence comes after it).
 */
export const markCartRunDoneRequestSchema = z.strictObject({ today: daySchema });
export type MarkCartRunDoneRequest = z.input<typeof markCartRunDoneRequestSchema>;

/** How many tasks it completed: those still active. */
export const markCartRunDoneResponseSchema = z.object({ completed: z.number().int().min(0) });
export type MarkCartRunDoneResponse = z.infer<typeof markCartRunDoneResponseSchema>;
