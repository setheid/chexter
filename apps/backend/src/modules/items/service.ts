/**
 * What the user has said about each item (Phase 4 T7): where they buy it, a
 * name or product type of their own, and items that are the same as another,
 * and from Phase 7 T3 their ratings of its products (ratings.ts). Purchase
 * history (T9) and a Groceries task's edit dialog (T13) save them.
 */
import type { ObjectId, WithId } from "mongodb";

import { mergeTargetOf } from "@todo-app/shared";
import {
  ITEM_DISTINCT_FROM_MAX,
  type DistinctFromChange,
  type ItemSetting,
  type ItemSettingUpdate,
} from "@todo-app/shared/item-settings";
import { ALL_PRODUCTS, normalizeProductTypeKey, PRODUCT_TYPE_KEY_MAX_LENGTH } from "@todo-app/shared/profile";

import { itemSettingsCollection, type ItemSettingDocument, type StoredProductRating } from "../../db/collections";
import { refuseField, type FieldRefusal } from "../../lib/http";
import { isDuplicateKeyError } from "../../lib/mongo-errors";
import { mapStored, type OnSkipped } from "../../lib/stored-documents";
import { wouldExceedLimit } from "../../lib/user-limits";
import { rebuildItem, resolveItemKey, unprojectEvents } from "../purchases/service";
import { emptyItemSetting, mapItemSetting } from "./mapper";
import { copyRatings, dropCopies, rateProduct, storedRatingEntries, uncopyRatings, type RatingLog } from "./ratings";

/** For the cart (Phase 7): T4 reads the ratings, and T5 marks a product sent unapproved as tried. */
export { markTried, ratingsFor } from "./ratings";

/** Every setting the user has saved, by item key. One that fails the schema is left out. */
export async function listItemSettings(userId: ObjectId, onSkipped: OnSkipped): Promise<ItemSetting[]> {
  const settings = await itemSettingsCollection().find({ userId }).sort({ itemKey: 1 }).toArray();
  return mapStored("item setting", settings, mapItemSetting, onSkipped);
}

/** Why a save was refused: a 400 naming the field. */
export type ItemSettingRefusal = FieldRefusal;

/** Upserts `set` onto `itemKey`'s setting and returns it as saved. */
async function saveSetting(
  userId: ObjectId,
  itemKey: string,
  set: Partial<ItemSettingDocument>,
): Promise<WithId<ItemSettingDocument>> {
  const now = new Date();
  const write = async () =>
    (await itemSettingsCollection().findOneAndUpdate(
      { userId, itemKey },
      { $set: { ...set, updatedAt: now }, $setOnInsert: { createdAt: now } },
      { upsert: true, returnDocument: "after" },
    ))!;
  try {
    return await write();
  } catch (error) {
    // Two first saves at once: the other inserted it, so this one updates it.
    if (!isDuplicateKeyError(error)) throw error;
    return write();
  }
}

/**
 * Adds or removes one of `itemKey`'s "Not the same" marks, making the setting
 * if there is none, and returns it as saved. One pipeline update, so two
 * marks saved at once both stay. An added mark is the newest (one already
 * there moves to the end), and past ITEM_DISTINCT_FROM_MAX the oldest goes.
 * A stored list that isn't one is replaced.
 */
async function saveDistinctFrom(
  userId: ObjectId,
  itemKey: string,
  change: DistinctFromChange,
): Promise<WithId<ItemSettingDocument>> {
  const now = new Date();
  const key = { $literal: "add" in change ? change.add : change.remove };
  const others = {
    $filter: {
      input: { $cond: [{ $isArray: "$distinctFrom" }, "$distinctFrom", []] },
      cond: { $ne: ["$$this", key] },
    },
  };
  const distinctFrom =
    "add" in change ? { $slice: [{ $concatArrays: [others, [key]] }, -ITEM_DISTINCT_FROM_MAX] } : others;
  const write = async () =>
    (await itemSettingsCollection().findOneAndUpdate(
      { userId, itemKey },
      [{ $set: { distinctFrom, updatedAt: now, createdAt: { $ifNull: ["$createdAt", now] } } }],
      { upsert: true, returnDocument: "after" },
    ))!;
  try {
    return await write();
  } catch (error) {
    // Two first saves at once: the other inserted it, so this one updates it.
    if (!isDuplicateKeyError(error)) throw error;
    return write();
  }
}

/**
 * Settles the other settings once `source` is merged into `target`. Merges
 * stay one hop: an item merged into `source` before is merged into `target`
 * now. `target` keeps its own store, Kroger included, or takes `source`'s if
 * it never had one. It gets copies of `source`'s product ratings, where its
 * own rating of a product wins (Phase 7 T3), and `source` keeps only its own.
 * The merge is saved by now, so copies that lose every race to other writes
 * are left out and logged, not refused: the request still finishes. Then
 * `source` keeps the copies it holds from items merged into it, which are
 * merged into `target` now, so saving this merge again copies them.
 */
async function settleMerge(
  userId: ObjectId,
  source: string,
  target: string,
  sourceStore: string | null,
  sourceRatings: readonly StoredProductRating[],
  log?: RatingLog,
): Promise<void> {
  const now = new Date();
  await itemSettingsCollection().updateMany(
    { userId, mergeInto: source },
    { $set: { mergeInto: target, updatedAt: now } },
  );
  if (sourceStore) {
    try {
      // Matches a target setting that never had a store, or makes one. Null is a store: Kroger.
      await itemSettingsCollection().updateOne(
        { userId, itemKey: target, store: { $exists: false } },
        { $set: { store: sourceStore, updatedAt: now }, $setOnInsert: { createdAt: now } },
        { upsert: true },
      );
    } catch (error) {
      // The target has a store of its own, so the upsert's insert collided with it.
      if (!isDuplicateKeyError(error)) throw error;
    }
  }
  if (await copyRatings(userId, source, target, sourceRatings)) {
    await dropCopies(userId, source);
  } else {
    log?.warn("An item's product ratings weren't copied to the item it was combined with");
  }
}

/**
 * Saves the fields `update` has and keeps the rest, making the setting if
 * there is none. A product type is normalized as a product rule's is. A
 * merge resolves the target's own merge first, so it never chains, and
 * refuses a target that comes back to this item. A request with no fields
 * writes nothing and returns the setting as it is.
 *
 * A change to the merge (saved, pointed elsewhere or taken back) moves the
 * item's purchases, and the purchases of items merged into it. They are
 * marked unprojected before the setting is saved, so if the process dies
 * anywhere after, the projection sweep moves them. A merge the other way
 * saved at the same moment would make a cycle: whichever save sees the
 * other's takes its own back and is refused.
 *
 * `distinctFrom` adds or removes one "Not the same" mark (Phase 6 T7), saved
 * last, once any merge has been.
 *
 * `productRating` rates one product (Phase 7 T3, ratings.ts) under the item
 * `itemKey` is merged into, and returns that item's setting. It comes with no
 * other field (the request schema refuses one). A merge copies the item's
 * ratings onto the target, and taking it back or pointing it elsewhere
 * removes those copies from the old target. `log` gets the rating's metric,
 * and word of a merge whose copies weren't written. A merge change answers
 * the setting as it is once the copies are settled.
 */
export async function updateItemSetting(
  userId: ObjectId,
  update: ItemSettingUpdate,
  log?: RatingLog,
): Promise<ItemSetting | ItemSettingRefusal | "limit-reached"> {
  const { itemKey } = update;
  if (update.productRating) {
    return rateProduct(userId, itemKey, update.productRating, log);
  }
  const set: Partial<ItemSettingDocument> = {};
  if (update.store !== undefined) {
    set.store = update.store;
  }
  if (update.displayName !== undefined) {
    set.displayName = update.displayName;
  }
  if (update.productTypeKey !== undefined) {
    const key = update.productTypeKey === null ? null : normalizeProductTypeKey(update.productTypeKey);
    if (key === "" || key === ALL_PRODUCTS) {
      return refuseField("productTypeKey", "Name a product type");
    }
    if (key && key.length > PRODUCT_TYPE_KEY_MAX_LENGTH) {
      return refuseField("productTypeKey", "That product type is too long");
    }
    set.productTypeKey = key;
  }
  if (update.mergeInto !== undefined) {
    const target = update.mergeInto === null ? null : await resolveItemKey(userId, update.mergeInto);
    if (target === itemKey) {
      return refuseField("mergeInto", "An item can't be combined with itself");
    }
    set.mergeInto = target;
  }
  const distinct = update.distinctFrom;
  if (distinct && "add" in distinct && distinct.add === itemKey) {
    return refuseField("distinctFrom.add", "An item is always the same as itself");
  }

  if (Object.keys(set).length === 0 && !distinct) {
    const stored = await itemSettingsCollection().findOne({ userId, itemKey });
    return stored ? mapItemSetting(stored) : emptyItemSetting(itemKey);
  }
  const previous = await itemSettingsCollection().findOne({ userId, itemKey });
  if (!previous && distinct && "remove" in distinct && Object.keys(set).length === 0) {
    // Taking a mark off an item with no setting: there is nothing to take, so nothing is made.
    return emptyItemSetting(itemKey);
  }
  // The settings this save adds, counted before anything is written: this
  // item's own on its first save, and the merge target's when settleMerge
  // will make one to carry this item's store or its ratings.
  const store = set.store !== undefined ? set.store : (previous?.store ?? null);
  const hasRatings = storedRatingEntries(previous).length > 0;
  const target = set.mergeInto && (store || hasRatings) ? set.mergeInto : null;
  const makesTarget =
    target !== null && (await itemSettingsCollection().countDocuments({ userId, itemKey: target }, { limit: 1 })) === 0;
  if (await wouldExceedLimit(userId, "itemSettings", (previous ? 0 : 1) + (makesTarget ? 1 : 0))) {
    return "limit-reached";
  }

  // The item's history carries its name and type, and its merge says where its
  // purchases are. Marking the events first leaves the rebuild to the sweep if
  // this process dies before it.
  const merging = set.mergeInto !== undefined;
  const rebuild = merging || set.displayName !== undefined || set.productTypeKey !== undefined;
  const touched = rebuild ? await unprojectEvents(userId, itemKey, { merging }) : [];
  const rebuildTouched = async () => {
    for (const key of new Set([...touched, itemKey])) await rebuildItem(userId, key);
  };

  // A mark alone writes only the mark; anything else is saved first.
  let saved = distinct && Object.keys(set).length === 0 ? null : await saveSetting(userId, itemKey, set);
  if (saved && set.mergeInto !== undefined) {
    if (set.mergeInto && (await resolveItemKey(userId, set.mergeInto)) === itemKey) {
      // The target was merged into this item meanwhile.
      await saveSetting(userId, itemKey, { mergeInto: mergeTargetOf(previous) });
      await rebuildTouched();
      return refuseField("mergeInto", "That item was just combined with this one");
    }
    const before = mergeTargetOf(previous);
    let ratings = storedRatingEntries(saved);
    if (before && before !== set.mergeInto) {
      if (!(await uncopyRatings(userId, itemKey, before))) {
        log?.warn("Product ratings weren't copied back to an item when another item was taken out of it");
      }
      // Nothing can be merged into an item while it's merged, so any copies it
      // holds are ones a failed copy left (settleMerge), from items merged into
      // `before` now. They stay with `before`'s items, not with this one.
      await dropCopies(userId, itemKey);
      ratings = ratings.filter((entry) => entry.copiedFrom === undefined);
    }
    if (set.mergeInto) {
      await settleMerge(userId, itemKey, set.mergeInto, saved.store ?? null, ratings, log);
    }
    // The copies it held may be gone now.
    saved = (await itemSettingsCollection().findOne({ userId, itemKey })) ?? saved;
  }
  if (rebuild) {
    await rebuildTouched();
  }
  if (distinct) {
    saved = await saveDistinctFrom(userId, itemKey, distinct);
  }
  return mapItemSetting(saved!);
}
