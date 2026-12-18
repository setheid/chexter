/**
 * The user's thumbs up and down on an item's products (Phase 7 T3), kept on
 * the item's settings under its key after merges, so they sit with its
 * purchases. The cart (T4) picks only approved products, and a send (T5)
 * marks a product the user hadn't approved as `tried`.
 *
 * An entry stores the code it was given and is found by `upcKeys`, so a
 * rating from Purchase history on a receipt's code and one from the cart on
 * Kroger's 13 digits are one entry. A query can't run `upcKeys`, so the
 * updates match on `upcForms`, every code that shares the key.
 *
 * Brand and description go through `savedProductWords` first: text over its
 * limit is saved as null, never cut short. One entry over a limit would fail
 * the setting's schema on read and leave out the whole setting.
 *
 * A merge copies the source's ratings onto the target, each marked with the
 * item it came from (`copiedFrom`), so taking that item's merge back removes
 * exactly its copies.
 */
import type { FastifyBaseLogger } from "fastify";
import type { ObjectId, WithId } from "mongodb";

import {
  ITEM_PRODUCT_RATINGS_MAX,
  PRODUCT_RATING_STATUSES,
  productUpcSchema,
  type ItemSetting,
  type ProductRating,
  type ProductRatingChange,
} from "@todo-app/shared/item-settings";
import { sameUpc, savedProductWords, upcForms } from "@todo-app/shared/purchases";

import { itemSettingsCollection, type ItemSettingDocument, type StoredProductRating } from "../../db/collections";
import { isDuplicateKeyError } from "../../lib/mongo-errors";
import { wouldExceedLimit } from "../../lib/user-limits";
import { resolveItemKey } from "../purchases/service";
import { emptyItemSetting, mapItemSetting, storedProducts } from "./mapper";

/** A merge's copy that loses its race reads again and retries, up to this many tries in all. */
const COPY_ATTEMPTS = 5;

/** A product as a rating or a tried mark takes it: Kroger's words, or the receipt's. */
export type RatedProduct = { upc: string; brand?: string | null; description?: string | null };

/** Where a rating logs its metric, and a merge whose copies couldn't be written says so. */
export type RatingLog = Pick<FastifyBaseLogger, "info" | "warn">;

/** The entries of a stored list that are ratings; anything else is dropped when the list is rewritten. */
export function storedRatingEntries(stored: Pick<ItemSettingDocument, "products"> | null): StoredProductRating[] {
  const list: unknown = stored?.products;
  if (!Array.isArray(list)) return [];
  return list.filter(
    (entry: unknown): entry is StoredProductRating =>
      typeof entry === "object" &&
      entry !== null &&
      typeof (entry as StoredProductRating).upc === "string" &&
      PRODUCT_RATING_STATUSES.includes((entry as StoredProductRating).status) &&
      (entry as StoredProductRating).updatedAt instanceof Date,
  );
}

function hasEntryFor(stored: Pick<ItemSettingDocument, "products"> | null, upc: string): boolean {
  return storedRatingEntries(stored).some((entry) => sameUpc(entry.upc, upc));
}

// Pipeline expressions. A list used more than once is bound with $let first.

/** The stored list, or an empty one when there is none or it isn't a list. */
const STORED_LIST = { $cond: [{ $isArray: "$products" }, "$products", []] };

function hasEntry(list: unknown, forms: string[]) {
  return { $anyElementTrue: [{ $map: { input: list, in: { $in: ["$$this.upc", { $literal: forms }] } } }] };
}

function withoutEntry(list: unknown, forms: string[]) {
  return { $filter: { input: list, cond: { $not: [{ $in: ["$$this.upc", { $literal: forms }] }] } } };
}

/** The index of the oldest `tried` entry in `list` (a variable), or -1. */
function oldestTried(list: string) {
  return { $indexOfArray: [{ $map: { input: list, in: "$$this.status" } }, "tried"] };
}

/** `list` (a variable) without its entry at `index`. */
function removeAt(list: string, index: unknown) {
  return {
    $map: {
      input: { $filter: { input: { $range: [0, { $size: list }] }, as: "at", cond: { $ne: ["$$at", index] } } },
      as: "at",
      in: { $arrayElemAt: [list, "$$at"] },
    },
  };
}

/**
 * Runs `pipeline` on `itemKey`'s setting, making it if there is none, and
 * returns it as saved. Two first saves at once: the other inserted it, so
 * this one updates it.
 */
async function upsertWith(
  userId: ObjectId,
  itemKey: string,
  pipeline: Record<string, unknown>[],
): Promise<WithId<ItemSettingDocument>> {
  const write = async () =>
    (await itemSettingsCollection().findOneAndUpdate({ userId, itemKey }, pipeline, {
      upsert: true,
      returnDocument: "after",
    }))!;
  try {
    return await write();
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;
    return write();
  }
}

/**
 * Saves the user's thumbs on one product (`up` approves it, `down` rejects
 * it, null takes the rating back) under the item `itemKey` is merged into,
 * and returns that item's setting as saved. One pipeline update, so two
 * ratings saved at once both land. A rating replaces the product's entry and
 * is the newest. Past ITEM_PRODUCT_RATINGS_MAX the oldest `tried` mark goes,
 * and only when there is none, the oldest rating.
 *
 * A rating on an item with no setting makes one, so it's counted against the
 * settings limit first. Taking back a rating that isn't there writes nothing,
 * and logs nothing: `log` gets the metric only for a rating saved.
 *
 * If the item was merged while the rating was saved, the merge copied its
 * ratings without this one, so the rating follows it (`carryRating`).
 */
export async function rateProduct(
  userId: ObjectId,
  itemKey: string,
  change: ProductRatingChange,
  log?: RatingLog,
): Promise<ItemSetting | "limit-reached"> {
  const key = await resolveItemKey(userId, itemKey);
  const previous = await itemSettingsCollection().findOne({ userId, itemKey: key });
  if (change.rating === null && !hasEntryFor(previous, change.upc)) {
    return previous ? mapItemSetting(previous) : emptyItemSetting(key);
  }
  if (!previous && (await wouldExceedLimit(userId, "itemSettings"))) {
    return "limit-reached";
  }

  const now = new Date();
  const forms = upcForms(change.upc);
  let products: unknown = withoutEntry(STORED_LIST, forms);
  if (change.rating !== null) {
    const entry: StoredProductRating = {
      upc: change.upc,
      ...savedProductWords(change),
      status: change.rating === "up" ? "approved" : "rejected",
      updatedAt: now,
    };
    products = {
      $let: {
        vars: { list: { $concatArrays: [products, { $literal: [entry] }] } },
        in: {
          $cond: [
            { $lte: [{ $size: "$$list" }, ITEM_PRODUCT_RATINGS_MAX] },
            "$$list",
            // The new entry is a decision, never `tried`, so it's never the one dropped.
            { $let: { vars: { tried: oldestTried("$$list") }, in: removeAt("$$list", { $max: ["$$tried", 0] }) } },
          ],
        },
      },
    };
  }
  const saved = await upsertWith(userId, key, [
    { $set: { products, updatedAt: now, createdAt: { $ifNull: ["$createdAt", now] } } },
  ]);
  if (log) logProductRated(log, change);
  const mergedInto = await resolveItemKey(userId, key);
  return mergedInto === key ? mapItemSetting(saved) : carryRating(userId, key, mergedInto, saved, change, log);
}

/**
 * A rating saved on `source` after a merge into `target` read `source`'s
 * ratings: the merge saves `mergeInto` and reads the ratings in one write,
 * and a rating resolves its key before it writes, so one of the two always
 * sees the other. Copies the product's entry to `target` as the merge would
 * have, or for a rating taken back, removes the merge's copy of it. Returns
 * `target`'s setting.
 *
 * A copy that would make `target`'s setting is counted against the limit
 * first. Here the rating is already saved on `source`, where it counts
 * again if the merge is taken back.
 */
async function carryRating(
  userId: ObjectId,
  source: string,
  target: string,
  saved: ItemSettingDocument,
  change: ProductRatingChange,
  log?: RatingLog,
): Promise<ItemSetting | "limit-reached"> {
  const entry = storedRatingEntries(saved).find((rating) => sameUpc(rating.upc, change.upc));
  if (entry) {
    const exists = (await itemSettingsCollection().countDocuments({ userId, itemKey: target }, { limit: 1 })) > 0;
    if (!exists && (await wouldExceedLimit(userId, "itemSettings"))) {
      return "limit-reached";
    }
    if (!(await copyRatings(userId, source, target, [entry]))) {
      log?.warn("A product rating wasn't copied to the item its item was just combined with");
    }
  } else {
    await uncopyRatings(userId, source, target, change.upc);
  }
  const stored = await itemSettingsCollection().findOne({ userId, itemKey: target });
  return stored ? mapItemSetting(stored) : emptyItemSetting(target);
}

/**
 * Marks a product sent to the Kroger cart as `tried` on the item `itemKey`
 * is merged into, for T5, so the next cart asks the user to rate it. Only
 * when the product has no entry: never over the user's own approval or
 * rejection. At the cap it drops the oldest `tried` mark to make room, and
 * when every entry is a decision it writes nothing: an automatic mark never
 * pushes out the user's own. One pipeline update, so a rating saved at the
 * same moment wins.
 *
 * It's the app's record of a purchase, as the ledger's signals are, so the
 * settings limit doesn't refuse it, even when it makes the item's setting.
 * A code a rating can't hold (not 1–14 digits) is ignored.
 */
export async function markTried(userId: ObjectId, itemKey: string, product: RatedProduct): Promise<void> {
  const upc = product.upc.trim();
  if (!productUpcSchema.safeParse(upc).success) return;
  const key = await resolveItemKey(userId, itemKey);
  const now = new Date();
  const entry: StoredProductRating = { upc, ...savedProductWords(product), status: "tried", updatedAt: now };
  const add = { $literal: [entry] };
  const next = {
    $let: {
      vars: { list: STORED_LIST },
      in: {
        $cond: [
          hasEntry("$$list", upcForms(upc)),
          "$$list",
          {
            $cond: [
              { $lt: [{ $size: "$$list" }, ITEM_PRODUCT_RATINGS_MAX] },
              { $concatArrays: ["$$list", add] },
              {
                $let: {
                  vars: { tried: oldestTried("$$list") },
                  in: {
                    $cond: [
                      { $gte: ["$$tried", 0] },
                      { $concatArrays: [removeAt("$$list", "$$tried"), add] },
                      "$$list",
                    ],
                  },
                },
              },
            ],
          },
        ],
      },
    },
  };
  await upsertWith(userId, key, [
    { $set: { nextProducts: next } },
    {
      $set: {
        // Unchanged, the setting is left as it was: not even its updatedAt moves.
        updatedAt: { $cond: [{ $eq: ["$nextProducts", STORED_LIST] }, "$updatedAt", now] },
        createdAt: { $ifNull: ["$createdAt", now] },
        products: "$nextProducts",
      },
    },
    { $unset: "nextProducts" },
  ]);
}

/** Each item's ratings, by its key as given (already followed through the user's merges), for T4. */
export async function ratingsFor(userId: ObjectId, itemKeys: Iterable<string>): Promise<Map<string, ProductRating[]>> {
  const keys = [...new Set(itemKeys)];
  const ratings = new Map<string, ProductRating[]>(keys.map((key) => [key, []]));
  const settings = await itemSettingsCollection()
    .find({ userId, itemKey: { $in: keys } }, { projection: { itemKey: 1, products: 1 } })
    .toArray();
  for (const setting of settings) ratings.set(setting.itemKey, storedProducts(setting));
  return ratings;
}

/**
 * `ratings`, oldest first, cut to ITEM_PRODUCT_RATINGS_MAX: the oldest `tried`
 * marks go first, and only when there are none left, the oldest decisions.
 */
function trimRatings(ratings: StoredProductRating[]): StoredProductRating[] {
  const list = [...ratings].sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime());
  while (list.length > ITEM_PRODUCT_RATINGS_MAX) {
    const tried = list.findIndex((entry) => entry.status === "tried");
    list.splice(Math.max(tried, 0), 1);
  }
  return list;
}

/**
 * Whether `target`'s entry for a product gives way to a merge's copy of
 * another entry for it: when it's an older copy from the same item, or a
 * `tried` mark and the copy is the user's decision. Otherwise the target's
 * entry wins.
 */
function givesWay(entry: StoredProductRating, copy: StoredProductRating): boolean {
  return entry.copiedFrom === copy.copiedFrom || (entry.status === "tried" && copy.status !== "tried");
}

/**
 * Copies `source`'s ratings onto `target` once `source` is merged into it,
 * where `target`'s own rating for a product wins (`givesWay`), and trims the
 * result to the cap (oldest `tried` first). Each copy is marked with the item
 * it came from: `source`, or for a copy `source` holds itself, the item
 * merged into `source` that it came from, which is merged into `target` now
 * (settleMerge). Taking that item's merge back removes it (`uncopyRatings`).
 *
 * Written only if the target's list is unchanged since it was read; else
 * read again. False when every try lost its race: the merge stands, and the
 * target lacks the copies.
 */
export async function copyRatings(
  userId: ObjectId,
  source: string,
  target: string,
  ratings: readonly StoredProductRating[],
): Promise<boolean> {
  if (ratings.length === 0) return true;
  const copies = ratings.map((rating): StoredProductRating => ({
    upc: rating.upc,
    ...savedProductWords(rating),
    status: rating.status,
    updatedAt: rating.updatedAt,
    copiedFrom: rating.copiedFrom ?? source,
  }));
  for (let attempt = 1; attempt <= COPY_ATTEMPTS; attempt += 1) {
    const stored = await itemSettingsCollection().findOne({ userId, itemKey: target }, { projection: { products: 1 } });
    const own = storedRatingEntries(stored);
    const added = copies.filter((copy) => own.every((entry) => !sameUpc(entry.upc, copy.upc) || givesWay(entry, copy)));
    if (added.length === 0) return true;
    const kept = own.filter((entry) => !added.some((copy) => sameUpc(entry.upc, copy.upc)));
    const products = trimRatings([...kept, ...added]);
    const now = new Date();
    if (stored) {
      const { matchedCount } = await itemSettingsCollection().updateOne(
        { _id: stored._id, products: stored.products === undefined ? { $exists: false } : stored.products },
        { $set: { products, updatedAt: now } },
      );
      if (matchedCount > 0) return true;
    } else {
      try {
        await itemSettingsCollection().insertOne({ userId, itemKey: target, products, createdAt: now, updatedAt: now });
        return true;
      } catch (error) {
        if (!isDuplicateKeyError(error)) throw error;
      }
    }
  }
  return false;
}

/**
 * Removes from `target` the ratings `source`'s merge copied there, once that
 * merge is taken back or pointed elsewhere, or with `upc`, only its copy of
 * that product. A product the user rated on `target` since has an entry of
 * its own, which stays. `$elemMatch` matches only a list, so a stored
 * `products` that isn't one is left alone: it holds no copies, and `$pull`
 * would fail on it.
 */
export async function uncopyRatings(userId: ObjectId, source: string, target: string, upc?: string): Promise<void> {
  const copy = upc === undefined ? { copiedFrom: source } : { copiedFrom: source, upc: { $in: upcForms(upc) } };
  await itemSettingsCollection().updateOne(
    { userId, itemKey: target, products: { $elemMatch: copy } },
    { $pull: { products: copy }, $set: { updatedAt: new Date() } },
  );
}

/**
 * Removes every copy `itemKey` holds once it's merged into another item. They
 * came from items merged into it, which are merged into that item now
 * (settleMerge), so they're copied there instead. If this merge is taken
 * back, `itemKey` has only its own ratings again.
 */
export async function dropCopies(userId: ObjectId, itemKey: string): Promise<void> {
  const copy = { copiedFrom: { $exists: true } };
  await itemSettingsCollection().updateOne(
    { userId, itemKey, products: { $elemMatch: copy } },
    { $pull: { products: copy }, $set: { updatedAt: new Date() } },
  );
}

/** The metric for Phase 8: what the rating was and where it was given. Never the product or the item. */
function logProductRated(log: RatingLog, change: ProductRatingChange): void {
  log.info({ rating: change.rating ?? "cleared", from: change.from ?? "purchaseHistory" }, "Product rated");
}
