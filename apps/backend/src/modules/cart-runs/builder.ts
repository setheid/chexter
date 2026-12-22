/**
 * Building a cart run's lines (Phase 7 T4), in the background of the request
 * that asked for it: each Groceries task's term searched at the user's store
 * (through Phase 5's shared runs and the cache), the user's approved
 * products a search missed looked up, the matches code can't decide settled
 * by the product check (Phase 6 T10), each line picked by T1's `pickLine`,
 * and the user's choices on the run's previous lines carried over.
 *
 * Picking is the shared package's: this file only feeds it products,
 * verdicts, ratings, history and rules. Nothing here is logged but counts.
 */
import type { FastifyBaseLogger } from "fastify";
import type { ObjectId } from "mongodb";

import {
  findCandidate,
  lineFromPick,
  pickLine,
  repickLine,
  type HistoryLike,
  type LineBasis,
  type LinePick,
  type PickContext,
} from "@todo-app/shared/cart-picking";
import type { CartFailure, CartLine, CartSkipReason } from "@todo-app/shared/cart-runs";
import { matchProductToItem, searchTermFor, toDealProduct, type DealProduct } from "@todo-app/shared/deals";
import type { ItemSetting, ProductRating } from "@todo-app/shared/item-settings";
import type { KrogerProduct } from "@todo-app/shared/kroger";
import { KROGER_STOCK_LEVELS } from "@todo-app/shared/kroger-vocabulary";
import { currentPrice, type Need } from "@todo-app/shared/package-math";
import { productTypeKeyFor } from "@todo-app/shared/product-types";
import { effectiveRule, type Profile } from "@todo-app/shared/profile";
import { sameUpc, upcKeys } from "@todo-app/shared/purchases";

import { purchaseItemsCollection, type CartRunLineDocument } from "../../db/collections";
import type { KrogerClient, KrogerErrorKind } from "../../lib/adapters/kroger";
import { untilAborted } from "../../lib/adapters/kroger/util";
import { ratingsFor } from "../items/service";
import {
  AMBIGUOUS_CHECK_MAX,
  PRODUCT_CHECK_CALL_TIMEOUT_MS,
  type ProductCheckPair,
  type ProductChecks,
  type SameItem,
} from "../kroger/product-checks";
import type { SaleChecks } from "../kroger/sale-checks";
import type { LineSource } from "./staleness";

/** When a build takes what its searches have found: a term not finished by then is `notSearched`. */
export const CART_SEARCH_TIME_LIMIT_MS = 45_000;

/** Approved products a search missed, looked up with `getProduct`: at most this many tries a line… */
export const CART_LOOKUPS_PER_LINE = 3;
/** …this many a build… */
export const CART_LOOKUPS_PER_BUILD = 60;
/** …and this many at a time. */
export const CART_LOOKUP_CONCURRENCY = 4;

/** What a line's picking reads about the user: their profile, and each item's setting, ratings and purchases. */
export type ItemData = {
  profile: Profile;
  settings: ReadonlyMap<string, ItemSetting>;
  /** By item key after merges. */
  ratings: ReadonlyMap<string, readonly ProductRating[]>;
  /** By item key after merges: `purchaseItems.products`. */
  history: ReadonlyMap<string, readonly HistoryLike[]>;
};

/** Each item's products bought, by its key (already followed through merges). */
export async function historyFor(userId: ObjectId, itemKeys: Iterable<string>): Promise<Map<string, HistoryLike[]>> {
  const keys = [...new Set(itemKeys)];
  const history = new Map<string, HistoryLike[]>(keys.map((key) => [key, []]));
  const items = await purchaseItemsCollection()
    .find({ userId, itemKey: { $in: keys } }, { projection: { itemKey: 1, products: 1 } })
    .toArray();
  for (const item of items) {
    const products = Array.isArray(item.products) ? item.products : [];
    history.set(
      item.itemKey,
      products.flatMap((product) =>
        product && typeof product.count === "number"
          ? [
              {
                upc: typeof product.upc === "string" ? product.upc : null,
                brand: typeof product.brand === "string" ? product.brand : null,
                count: product.count,
              },
            ]
          : [],
      ),
    );
  }
  return history;
}

const NEED_FAMILIES: readonly string[] = ["weight", "volume", "count", "package"];

/** A line's need as picking reads it: the API reads `family` as any string, and a family this build doesn't know is no need. */
function needOf(need: CartLine["need"]): Need | null {
  return need !== null && NEED_FAMILIES.includes(need.family) ? (need as Need) : null;
}

/** What `pickLine` and `repickLine` know about a line's item. */
export function contextFor(line: Pick<CartLine, "itemKey" | "need">, data: ItemData): PickContext {
  const itemTypeKey = data.settings.get(line.itemKey)?.productTypeKey ?? productTypeKeyFor(line.itemKey);
  return {
    itemKey: line.itemKey,
    itemTypeKey,
    need: needOf(line.need),
    ratings: data.ratings.get(line.itemKey) ?? [],
    history: data.history.get(line.itemKey) ?? [],
    rule: effectiveRule(data.profile, itemTypeKey),
  };
}

/** The ItemData for a set of items: their ratings and purchases read now. */
export async function loadItemData(
  userId: ObjectId,
  profile: Profile,
  settings: readonly ItemSetting[],
  itemKeys: Iterable<string>,
): Promise<ItemData> {
  const keys = [...new Set(itemKeys)];
  const [ratings, history] = await Promise.all([ratingsFor(userId, keys), historyFor(userId, keys)]);
  return { profile, settings: new Map(settings.map((setting) => [setting.itemKey, setting])), ratings, history };
}

/** A search term as compared with an item's own (`searchTermFor`): case and spacing aside. */
export function comparableTerm(term: string): string {
  return term.trim().toLowerCase().replace(/\s+/g, " ");
}

// ---------------------------------------------------------------------------
// Approved lookups

/** One line's lookups: its approved ratings that its products miss, newest first. */
type LookupWant = { line: number; ratings: ProductRating[] };

export type LookupStats = { tried: number; found: number };

export type LookupOptions = {
  perLine?: number;
  perBuild?: number;
  /** For a product's read time when the client doesn't keep results (epoch ms). */
  now?: () => number;
};

/**
 * Looks up the user's approved products that each line's products miss
 * (none of their `upcKeys` among them), with `getProduct`, each key tried in
 * order until one is found. Each try counts toward the caps: at most
 * CART_LOOKUPS_PER_LINE a line and CART_LOOKUPS_PER_BUILD a build, lines in
 * order, CART_LOOKUP_CONCURRENCY at a time. A failure is ignored. Answers the
 * products found, by line, and when the oldest of them was read from Kroger
 * (the cache keeps a product up to an hour), null with none found.
 */
export async function lookUpApproved(
  kroger: KrogerClient,
  locationId: string,
  wants: readonly LookupWant[],
  signal: AbortSignal | undefined,
  options: LookupOptions = {},
): Promise<{ found: Map<number, KrogerProduct[]>; stats: LookupStats; oldestReadAt: number | null }> {
  const perLine = options.perLine ?? CART_LOOKUPS_PER_LINE;
  const perBuild = options.perBuild ?? CART_LOOKUPS_PER_BUILD;
  const now = options.now ?? Date.now;
  const found = new Map<number, KrogerProduct[]>();
  const stats: LookupStats = { tried: 0, found: 0 };
  let oldestReadAt: number | null = null;
  // Each item, in line order: a line's own tries stop at its cap, the build's at its own.
  const queue = wants.flatMap(({ line, ratings }) => ratings.map((rating) => ({ line, rating })));
  const triesByLine = new Map<number, number>();
  let next = 0;

  async function lookUp(key: string): Promise<{ product: KrogerProduct | null; readAt: number }> {
    if (kroger.getProductWithTime) return kroger.getProductWithTime(key, locationId, signal);
    return { product: await kroger.getProduct(key, locationId, signal), readAt: now() };
  }

  async function tryKeys(line: number, rating: ProductRating) {
    for (const key of upcKeys(rating.upc)) {
      if (signal?.aborted) return;
      const lineTries = triesByLine.get(line) ?? 0;
      if (lineTries >= perLine || stats.tried >= perBuild) return;
      triesByLine.set(line, lineTries + 1);
      stats.tried++;
      try {
        const { product, readAt } = await lookUp(key);
        if (product) {
          stats.found++;
          found.set(line, [...(found.get(line) ?? []), product]);
          oldestReadAt = oldestReadAt === null ? readAt : Math.min(oldestReadAt, readAt);
          return;
        }
      } catch {
        // Ignored: the line goes with what its search found.
      }
    }
  }

  async function worker() {
    while (next < queue.length && !signal?.aborted && stats.tried < perBuild) {
      const { line, rating } = queue[next++];
      await tryKeys(line, rating);
    }
  }
  await Promise.all(Array.from({ length: Math.min(CART_LOOKUP_CONCURRENCY, queue.length) }, worker));
  return { found, stats, oldestReadAt };
}

/** The line's approved ratings none of whose keys is among its products, newest first. */
function missingApprovals(ratings: readonly ProductRating[], products: readonly KrogerProduct[]): ProductRating[] {
  const have = new Set(products.flatMap((product) => upcKeys(product.upc)));
  return ratings
    .filter((rating) => rating.status === "approved" && !upcKeys(rating.upc).some((key) => have.has(key)))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

// ---------------------------------------------------------------------------
// The product check

/** Whether a product could be picked, but for its relevance: priced, in stock, with pickup, and the rule's tags. */
function wouldBeEligible(product: DealProduct, context: PickContext, now: Date): boolean {
  return (
    currentPrice(product.price, now) !== null &&
    product.stockLevel !== KROGER_STOCK_LEVELS.out &&
    product.fulfillment?.curbside === true &&
    context.rule.require.every((tag) => product.tags.includes(tag))
  );
}

/**
 * The pairs to send the product check: per line in order, its products the
 * matcher calls `ambiguous` that would otherwise be eligible, each pair once,
 * at most AMBIGUOUS_CHECK_MAX.
 */
export function checkPairs(
  lines: readonly { context: PickContext; products: readonly DealProduct[] }[],
  now: Date,
): ProductCheckPair[] {
  const pairs = new Map<string, ProductCheckPair>();
  for (const { context, products } of lines) {
    for (const product of products) {
      if (pairs.size >= AMBIGUOUS_CHECK_MAX) return [...pairs.values()];
      if (matchProductToItem(context.itemKey, product, context.itemTypeKey) !== "ambiguous") continue;
      if (!wouldBeEligible(product, context, now)) continue;
      const key = JSON.stringify([product.productId, context.itemKey]);
      if (pairs.has(key)) continue;
      pairs.set(key, {
        itemKey: context.itemKey,
        productId: product.productId,
        description: product.description,
        categories: product.categories,
      });
    }
  }
  return [...pairs.values()];
}

// ---------------------------------------------------------------------------
// Carrying choices over

/**
 * Whether a previous line is still for its task's item: the same item before
 * merges, or after them. A task renamed to another item (a title edit clears
 * its `shopping`) is a new line, and nothing carries over to it: not the
 * user's search words, nor a product chosen or a skip for the old item.
 */
export function sameLineItem(
  previous: Pick<CartRunLineDocument, "baseItemKey" | "itemKey">,
  source: Pick<LineSource, "baseItemKey" | "itemKey">,
): boolean {
  return previous.baseItemKey === source.baseItemKey || previous.itemKey === source.itemKey;
}

/** Whether two lines need the same amount, so a count set for one is meant for the other. */
function sameNeed(a: CartLine["need"], b: CartLine["need"]): boolean {
  if (a === null || b === null) return a === b;
  return a.family === b.family && Math.abs(a.amount - b.amount) < 1e-9;
}

/**
 * A rebuilt line with the user's choices on the run's previous line for the
 * same task and item (`sameLineItem`): a product they chose (a swap, the
 * offer, a search result) while it's still a candidate, with how they chose
 * it, unless they've turned it down since (in Purchase history, or on another
 * line for the item); a count they set, while the product and the need are
 * the same; and, only while the line is still for the same purchase
 * (`samePurchase`: the same occurrence key), a skip and their review, when
 * the reason and the product are the same. Generating a new week's list
 * rewrites the same task with a new occurrence key: last week's "have it"
 * isn't this week's, and nobody has looked at this week's line yet.
 */
export function carryOver(line: CartLine, previous: CartLine, context: PickContext, samePurchase: boolean): CartLine {
  let next = line;
  const chosen = previous.chosenBy !== null && previous.chosenBy !== "default" ? previous.selectedUpc : null;
  const candidate = chosen === null ? undefined : findCandidate(next, chosen);
  // One already turned down when they chose it (Pick this time) stays: the previous line's candidate says so.
  const turnedDownSince =
    chosen !== null && candidate?.approval === "rejected" && findCandidate(previous, chosen)?.approval !== "rejected";
  if (chosen !== null && candidate && !turnedDownSince) {
    const taken = repickLine(next, { kind: "choose", upc: chosen }, context);
    if (taken !== next) {
      next =
        taken.selectedUpc !== null && sameUpc(taken.selectedUpc, chosen)
          ? { ...taken, chosenBy: previous.chosenBy }
          : taken;
    }
  }
  const sameProduct =
    next.selectedUpc !== null && previous.selectedUpc !== null && sameUpc(next.selectedUpc, previous.selectedUpc);
  // A count set for another amount would buy the wrong one, and a count short of the need has no review reason.
  if (previous.countSetByUser && sameProduct && sameNeed(previous.need, next.need)) {
    const counted = repickLine(next, { kind: "count", packageCount: previous.packageCount }, context);
    // Setting a count in review is a look at the line; carrying it over isn't. The review carries by the rule below.
    next = { ...counted, reviewed: next.reviewed && counted.reviewReason === next.reviewReason };
  }
  if (!samePurchase) return next;
  if (previous.skipReason !== null) {
    next = repickLine(next, { kind: "skip", reason: previous.skipReason as CartSkipReason }, context);
  }
  if (previous.reviewed && !next.reviewed && sameProduct && next.reviewReason === previous.reviewReason) {
    next = { ...next, reviewed: true };
  }
  return next;
}

// ---------------------------------------------------------------------------
// Lines as stored

/** A line as the API reads it, from its stored form and whether its task is still active. */
export function toCartLine(line: CartRunLineDocument, taskActive: boolean): CartLine {
  const {
    todoId,
    baseItemKey: _base,
    occurrenceKey: _key,
    purchaseQuantity: _quantity,
    queuedAt: _queued,
    storeBefore: _store,
    builtStore: _built,
    sendAlone: _alone,
    ...rest
  } = line;
  return { ...rest, todoId: todoId.toHexString(), taskActive };
}

/** What a stored line keeps besides the API's line. */
export type LineExtra = Pick<
  CartRunLineDocument,
  "todoId" | "baseItemKey" | "occurrenceKey" | "purchaseQuantity" | "queuedAt" | "storeBefore" | "builtStore"
>;

/**
 * A line as stored, from the API's line and what the send and the ledger
 * need. `storeBefore` is kept only on a line skipped as bought elsewhere,
 * and `builtStore` only when the line has one.
 */
export function toLineDocument(line: CartLine, extra: LineExtra): CartRunLineDocument {
  const { todoId: _todoId, taskActive: _active, ...rest } = line;
  const { storeBefore, builtStore, ...kept } = extra;
  return {
    ...rest,
    ...kept,
    ...(line.skipReason === "elsewhere" && storeBefore !== undefined ? { storeBefore } : {}),
    ...(builtStore !== undefined ? { builtStore } : {}),
  };
}

// ---------------------------------------------------------------------------
// A build

export type BuildInput = {
  userId: ObjectId;
  kroger: KrogerClient;
  saleChecks: SaleChecks;
  productChecks: ProductChecks | null;
  locationId: string;
  /** The store's zone, for a promo's last day. */
  timezone: string | null;
  lines: readonly LineSource[];
  /** The open run's lines from its last build, by task id, for carrying over. */
  previous: ReadonlyMap<string, CartRunLineDocument>;
  data: ItemData;
  now: () => Date;
  searchTimeLimitMs: number;
  signal: AbortSignal;
  log: FastifyBaseLogger;
};

export type BuildStats = {
  termsAsked: number;
  termsChecked: number;
  termsSkipped: number;
  notSearched: number;
  lookups: LookupStats;
  checkPairs: number;
};

export type BuildResult =
  | { ok: true; lines: CartRunLineDocument[]; pricesAsOf: Date | null; stats: BuildStats }
  | { ok: false; failure: CartFailure; stats: BuildStats };

/** A run's failure code for how every search failed (`everyTermFailedWith`), or a run with nothing finished. */
export function searchFailure(kind: KrogerErrorKind | null | undefined): CartFailure {
  switch (kind) {
    case "rateLimited":
      return "rateLimited";
    case "budget":
      return "budget";
    default:
      return "unavailable";
  }
}

/**
 * `untilAborted`, answering null once the build is stopped. Any other
 * failure is thrown, for `launch` to log and save as `interrupted`.
 */
async function unlessStopped<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | null> {
  try {
    return await untilAborted(promise, signal);
  } catch (error) {
    if (signal.aborted) return null;
    throw error;
  }
}

/**
 * Builds a run's lines. Fails only when at least one term was asked for and
 * none finished (Kroger down or busy). With no term to ask for (every line
 * names no searchable item), Kroger isn't called, and the lines are `noMatch`.
 * A term not finished by the time limit, or left unstarted by a spent budget
 * or a rate limit, makes its lines `notSearched`. Answers `aborted` when the
 * signal stops it, and calls Kroger for nothing once it has.
 */
export async function buildLines(input: BuildInput): Promise<BuildResult | "aborted"> {
  const { userId, kroger, locationId, data, signal } = input;
  // Stopped before it starts (the server closing, or a newer build while this one read the user's data).
  if (signal.aborted) return "aborted";
  const plans = input.lines.map((source) => {
    const found = input.previous.get(source.todoId.toHexString());
    const previous = found && sameLineItem(found, source) ? found : undefined;
    // A line the user searched in their own words is searched with their words again (owner, 2026-12-18).
    const userTerm = previous?.searchTerm ?? null;
    const term = userTerm ?? searchTermFor(source.itemKey);
    return { source, previous, userTerm, term };
  });
  const terms = [...new Set(plans.flatMap(({ term }) => (term === null ? [] : [term])))];
  const stats: BuildStats = {
    termsAsked: terms.length,
    termsChecked: 0,
    termsSkipped: 0,
    notSearched: 0,
    lookups: { tried: 0, found: 0 },
    checkPairs: 0,
  };

  // 1. The searches, through the shared runs and the cache.
  const byId = new Map<string, KrogerProduct>();
  let found: ReadonlyMap<string, readonly string[]> = new Map();
  let oldestReadAt: number | null = null;
  if (terms.length > 0) {
    const run = input.saleChecks.searches(userId, locationId, terms, { kind: "cart" });
    // Stopping the build stops the wait, not the run: its searches still fill the cache.
    const answer = await unlessStopped(run.answer(input.searchTimeLimitMs), signal);
    if (answer === null || signal.aborted) return "aborted";
    stats.termsChecked = answer.termsChecked;
    stats.termsSkipped = answer.termsSkipped;
    if (answer.termsChecked === 0) {
      return { ok: false, failure: searchFailure(answer.everyTermFailedWith ?? answer.stoppedBy?.kind), stats };
    }
    for (const product of answer.products) byId.set(product.productId, product);
    found = answer.foundByTerm;
    oldestReadAt = answer.oldestReadAt;
  }
  const searched = plans.map(({ term }) => {
    const ids = term === null ? undefined : found.get(term);
    return ids?.flatMap((id) => byId.get(id) ?? []) ?? null;
  });

  // 2. Approved products the searches missed. Not for a line whose search didn't finish: it's searched again. Nor
  // for one searched in the user's own words, which picks only from what their words found, as `searchOneLine` does.
  const contexts = plans.map(({ source }) => contextFor(source, data));
  const wants: LookupWant[] = plans.flatMap(({ term, userTerm }, index) => {
    if (userTerm !== null || (term !== null && searched[index] === null)) return [];
    const missing = missingApprovals(contexts[index].ratings, searched[index] ?? []);
    return missing.length > 0 ? [{ line: index, ratings: missing }] : [];
  });
  const lookups = await lookUpApproved(kroger, locationId, wants, signal, { now: () => input.now().getTime() });
  if (signal.aborted) return "aborted";
  stats.lookups = lookups.stats;
  const products = plans.map((_plan, index) =>
    [...(searched[index] ?? []), ...(lookups.found.get(index) ?? [])].map(toDealProduct),
  );

  // 3. The product check, on the matches code can't decide, for lines searched by the item's own term.
  let sameItem: SameItem | null = null;
  if (input.productChecks) {
    const pairs = checkPairs(
      plans.flatMap(({ userTerm }, index) =>
        userTerm === null ? [{ context: contexts[index], products: products[index] }] : [],
      ),
      input.now(),
    );
    stats.checkPairs = pairs.length;
    if (pairs.length > 0) {
      sameItem = await unlessStopped(
        input.productChecks.verdicts(userId, pairs, input.log, { timeLimitMs: PRODUCT_CHECK_CALL_TIMEOUT_MS }),
        signal,
      );
      if (sameItem === null || signal.aborted) return "aborted";
    }
  }

  // 4. Each line picked, then the user's choices carried over. Prices are judged after the check, which can take a while.
  const now = input.now();
  const lines = plans.map(({ source, previous, userTerm, term }, index) => {
    const context = contexts[index];
    const basis: LineBasis = {
      id: source.todoId.toHexString(),
      todoId: source.todoId.toHexString(),
      title: source.title,
      itemKey: source.itemKey,
      need: source.need,
      needText: source.needText,
      taskActive: true,
      searchTerm: userTerm,
    };
    const notSearched = term !== null && searched[index] === null;
    let line: CartLine;
    if (notSearched) {
      stats.notSearched++;
      const nothing: LinePick = pickLine({ ...context, now, products: [], sameItem: () => false, timezone: null });
      line = { ...lineFromPick(basis, nothing), status: "needsReview", reviewReason: "notSearched" };
    } else {
      line = lineFromPick(
        basis,
        pickLine({
          ...context,
          now,
          products: products[index],
          sameItem: (productId) => sameItem?.(source.itemKey, productId) ?? false,
          timezone: input.timezone,
          relevance: userTerm === null ? "matcher" : "waived",
          approvedOnly: userTerm !== null,
        }),
      );
    }
    const samePurchase = previous?.occurrenceKey === source.occurrenceKey;
    if (previous) line = carryOver(line, toCartLine(previous, true), context, samePurchase);
    return toLineDocument(line, {
      todoId: source.todoId,
      baseItemKey: source.baseItemKey,
      occurrenceKey: source.occurrenceKey,
      purchaseQuantity: source.purchaseQuantity,
      queuedAt: null,
      // Kept with a carried "bought elsewhere" skip, so unskipping it still puts the item's store back.
      storeBefore: samePurchase ? (previous?.storeBefore ?? null) : null,
      builtStore: source.store,
    });
  });
  // The oldest product the build used, searched or looked up (either may come from the cache, up to an hour old).
  const readTimes = [oldestReadAt, lookups.oldestReadAt].filter((time): time is number => time !== null);
  return {
    ok: true,
    lines,
    pricesAsOf: readTimes.length > 0 ? new Date(Math.min(...readTimes)) : null,
    stats,
  };
}

/** One line searched again from review: its products picked as a build would, or as the user's own search. */
export async function searchOneLine(input: {
  userId: ObjectId;
  kroger: KrogerClient;
  productChecks: ProductChecks | null;
  locationId: string;
  timezone: string | null;
  products: readonly KrogerProduct[];
  /** The user's own words; null when the term is the item's own, searched as a build would. */
  userTerm: string | null;
  context: PickContext;
  now: () => Date;
  signal: AbortSignal | undefined;
  log: FastifyBaseLogger;
}): Promise<LinePick> {
  const { context } = input;
  let products = [...input.products];
  let sameItem: SameItem | null = null;
  if (input.userTerm === null) {
    const missing = missingApprovals(context.ratings, products);
    if (missing.length > 0) {
      const looked = await lookUpApproved(
        input.kroger,
        input.locationId,
        [{ line: 0, ratings: missing }],
        input.signal,
        {
          perLine: CART_LOOKUPS_PER_LINE,
          perBuild: CART_LOOKUPS_PER_LINE,
        },
      );
      products = [...products, ...(looked.found.get(0) ?? [])];
    }
  }
  const deals = products.map(toDealProduct);
  if (input.userTerm === null && input.productChecks) {
    const pairs = checkPairs([{ context, products: deals }], input.now());
    if (pairs.length > 0) sameItem = await input.productChecks.verdicts(input.userId, pairs, input.log);
  }
  return pickLine({
    ...context,
    now: input.now(),
    products: deals,
    sameItem: (productId) => sameItem?.(context.itemKey, productId) ?? false,
    timezone: input.timezone,
    relevance: input.userTerm === null ? "matcher" : "waived",
    approvedOnly: input.userTerm !== null,
  });
}
