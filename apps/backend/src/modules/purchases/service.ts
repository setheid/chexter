/**
 * The purchase ledger (Phase 4 T7, roadmap 4b). `purchaseEvents` is the
 * record: one event per purchase, carrying every signal that says it
 * happened. `purchaseItems` is worked out from it, one item at a time, by
 * rebuildItem; nothing else writes an item.
 *
 * There are no transactions. Each event write is conditional on the event's
 * `rev` and sets `projectedAt: null`; each item write is conditional on the
 * item's `seq`. A rebuild marks the events it read as projected only if they
 * haven't changed since. So a process that dies between an event write and
 * the rebuild leaves the event unprojected, and the projection sweep rebuilds
 * its item; and two rebuilds that overlap can't leave the older view written.
 *
 * A change to the user's merges marks every event it may move as unprojected
 * before it is saved (items/service.ts), so only an unprojected event can be
 * under the wrong item: a rebuild moves those (moveStrays), and the sweep
 * finds them if the process died first.
 */
import { randomUUID } from "node:crypto";

import { ObjectId, type AnyBulkWriteOperation, type Filter, type WithId } from "mongodb";

import {
  followMerges,
  GROCERIES_BUCKET,
  groceryItemKey,
  manualOccurrenceKey,
  mergeTargetOf,
  normalizeItem,
  taskOccurrenceKey,
  walkMerges,
} from "@todo-app/shared";
import {
  PURCHASE_EVENTS_LIST_MAX,
  purchaseQuantitySchema,
  savedProductWords,
  type AddPurchase,
  type BulkPurchase,
  type PurchaseEvent,
  type PurchaseItem,
  type PurchaseQuantity,
  type PurchaseSource,
} from "@todo-app/shared/purchases";

import {
  bucketsCollection,
  itemSettingsCollection,
  livePurchaseEventsFilter,
  purchaseEventsCollection,
  purchaseItemsCollection,
  type PurchaseEventDocument,
  type PurchaseItemDocument,
  type TodoDocument,
} from "../../db/collections";
import { isDuplicateKeyError, isOnlyDuplicateKeyErrors } from "../../lib/mongo-errors";
import { mapStored, type OnSkipped } from "../../lib/stored-documents";
import { startSweep, type SweepLogger } from "../../lib/sweep";
import { wouldExceedLimit } from "../../lib/user-limits";
import {
  applySignal,
  compareStaples,
  isTombstone,
  projectItem,
  removeSignal,
  type EventState,
  type ProjectedItem,
  type SignalInput,
} from "./ledger";
import { mapPurchaseEvent, mapPurchaseItem } from "./mapper";

/** A write that loses its race reads again and retries, up to this many tries in all. */
const MAX_ATTEMPTS = 3;
/** How long an event may wait for its item's rebuild before the sweep does it. */
export const PROJECTION_GRACE_MS = 60 * 1000;
export const PROJECTION_SWEEP_INTERVAL_MS = 10 * 60 * 1000;
// Rebuilds usually follow their writes; the sweep meets the few left by a
// process that died. A pass reads at most this many events, and the next
// pass the rest.
const PROJECTION_SWEEP_BATCH = 500;

type StoredEvent = WithId<PurchaseEventDocument>;

/** A write that lost its race MAX_ATTEMPTS times running: another writer is busy with the same purchase. */
export class LedgerContentionError extends Error {}

/**
 * The item `itemKey`'s purchases count under: the item the user merged it
 * into (itemSettings.mergeInto), else itself, by the shared `walkMerges`,
 * which the client's store lookup also follows.
 */
export async function resolveItemKey(userId: ObjectId, itemKey: string): Promise<string> {
  const walk = walkMerges(itemKey);
  let step = walk.next();
  while (!step.done) {
    step = walk.next(
      await itemSettingsCollection().findOne({ userId, itemKey: step.value }, { projection: { mergeInto: 1 } }),
    );
  }
  return step.value;
}

/**
 * `resolveItemKey` for many keys at once: the settings are read a hop at a
 * time, one query a hop for all the keys, rather than a query a key.
 */
async function resolveItemKeys(userId: ObjectId, itemKeys: Iterable<string>): Promise<Map<string, string>> {
  const keys = [...new Set(itemKeys)];
  const settings = new Map<string, { mergeInto?: string | null } | null>();
  let pending = keys;
  while (pending.length > 0) {
    const found = await itemSettingsCollection()
      .find({ userId, itemKey: { $in: pending } }, { projection: { itemKey: 1, mergeInto: 1 } })
      .toArray();
    for (const key of pending) settings.set(key, null);
    for (const setting of found) settings.set(setting.itemKey, setting);
    pending = [...new Set(found.map(mergeTargetOf).filter((key): key is string => key !== null && !settings.has(key)))];
  }
  return new Map(keys.map((key) => [key, followMerges(key, (step) => settings.get(step))]));
}

/** The event `state` starts as: its first write. */
function newEventDocument(userId: ObjectId, state: EventState, now: Date): PurchaseEventDocument {
  return { userId, ...state, rev: 1, updatedAt: now, projectedAt: null };
}

/**
 * Writes `next` over `existing` if it is unchanged since it was read (its
 * `rev`), or inserts it when there was none. Null when another write got
 * there first: read again.
 */
async function writeEvent(
  userId: ObjectId,
  existing: StoredEvent | null,
  next: EventState,
): Promise<StoredEvent | null> {
  const now = new Date();
  if (!existing) {
    const event = newEventDocument(userId, next, now);
    try {
      const { insertedId } = await purchaseEventsCollection().insertOne(event);
      return { ...event, _id: insertedId };
    } catch (error) {
      if (isDuplicateKeyError(error)) return null;
      throw error;
    }
  }
  const fields = { ...next, rev: existing.rev + 1, updatedAt: now, projectedAt: null };
  const result = await purchaseEventsCollection().updateOne(
    { _id: existing._id, userId, rev: existing.rev },
    { $set: fields },
  );
  return result.matchedCount > 0 ? { ...existing, ...fields } : null;
}

/** A signal to record, with what its sender knows about the purchase. */
export type RecordSignalInput = {
  source: PurchaseSource;
  /** What sent it: a task id, a cart-run line id or a manual entry's id. */
  ref: string;
  at: Date;
  occurrenceKey: string;
  /** The text the item key comes from: a task's title, the name typed. */
  rawText: string;
  /** The item key before the user's merges; `normalizeItem(rawText)` when not given. */
  itemKey?: string;
  upc?: string | null;
  brand?: string | null;
  description?: string | null;
  quantity?: PurchaseQuantity | null;
};

/**
 * `input` as the ledger takes it, under `baseItemKey` and, through the user's
 * merges, `itemKey`. A brand or description over its limit is saved as null,
 * never cut short (`savedProductWords`): a cart's are Kroger's words, which
 * are never trusted to fit, and one over its limit would leave the item's
 * whole history out when it's read.
 */
function signalFrom(input: RecordSignalInput, baseItemKey: string, itemKey: string): SignalInput {
  return {
    source: input.source,
    ref: input.ref,
    at: input.at,
    occurrenceKey: input.occurrenceKey,
    itemKey,
    baseItemKey,
    rawText: input.rawText,
    upc: input.upc ?? null,
    ...savedProductWords(input),
    quantity: input.quantity ?? null,
  };
}

/** A purchase the user added, as `ref`: the name typed is its text. */
function manualSignal(
  ref: string,
  at: Date,
  entry: {
    name: string;
    brand?: string | null;
    description?: string | null;
    quantity?: PurchaseQuantity | null;
    upc?: string | null;
  },
): RecordSignalInput {
  return {
    source: "manualAdd",
    ref,
    at,
    occurrenceKey: manualOccurrenceKey(ref),
    rawText: entry.name,
    upc: entry.upc ?? null,
    brand: entry.brand ?? null,
    description: entry.description ?? null,
    quantity: entry.quantity ?? null,
  };
}

/** The item key `input` is recorded under before the user's merges, or "" when its text names no item ("2 lbs"). */
function signalItemKey(input: RecordSignalInput): string {
  return input.itemKey ?? normalizeItem(input.rawText);
}

/**
 * Records that a purchase happened, on the event for its occurrence, and
 * rebuilds its item. Idempotent: a signal already recorded changes nothing
 * (though a rebuild it was owed still runs). Returns the event, or null when
 * the text names no item and nothing was written.
 */
export async function recordSignal(userId: ObjectId, input: RecordSignalInput): Promise<StoredEvent | null> {
  const key = signalItemKey(input);
  if (!key) {
    return null;
  }
  // Resolved here so the event is written where it counts. The rebuild checks
  // again (moveStrays), which catches a merge saved between this and the write.
  const signal = signalFrom(input, key, await resolveItemKey(userId, key));

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const existing = await purchaseEventsCollection().findOne({ userId, occurrenceKey: input.occurrenceKey });
    const next = applySignal(existing, signal);
    if (!next) {
      // Already recorded (a retry, the sweep). Finish a rebuild a process died before.
      if (existing?.projectedAt === null) await rebuildItem(userId, existing.itemKey);
      return existing;
    }
    const written = await writeEvent(userId, existing, next);
    if (!written) continue;
    // A tombstone brought back under another key: the old key's item loses it.
    if (existing && existing.itemKey !== written.itemKey) await rebuildItem(userId, existing.itemKey);
    await rebuildItem(userId, written.itemKey);
    return written;
  }
  throw new LedgerContentionError(`Couldn't record a purchase signal for ${input.occurrenceKey}`);
}

/**
 * Takes back the signal `source` sent as `ref`, from whichever event holds
 * it, and rebuilds the item. An event left with no signals is taken back
 * whole. Idempotent: a signal that isn't there changes nothing.
 */
export async function withdrawSignal(userId: ObjectId, source: PurchaseSource, ref: string): Promise<void> {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const events = await purchaseEventsCollection().find({ userId, "signals.ref": ref }).toArray();
    let lost = false;
    for (const event of events) {
      const next = removeSignal(event, source, ref);
      if (!next) continue;
      if (!(await writeEvent(userId, event, next))) {
        lost = true;
        continue;
      }
      await rebuildItem(userId, event.itemKey);
    }
    if (!lost) return;
  }
  throw new LedgerContentionError(`Couldn't withdraw the ${source} signal ${ref}`);
}

/**
 * Marks events, tombstones included, as needing a rebuild: those under
 * `itemKey`, and with `merging`, those whose key before merges is `itemKey`
 * too, wherever they are (a change to its merge may move them). Each counts
 * as a change (`rev`), so a rebuild that read them before can't mark them
 * done. Returns the items they are under, to rebuild.
 */
export async function unprojectEvents(
  userId: ObjectId,
  itemKey: string,
  { merging = false }: { merging?: boolean } = {},
): Promise<string[]> {
  const filter: Filter<PurchaseEventDocument> = merging
    ? { userId, $or: [{ itemKey }, { baseItemKey: itemKey }] }
    : { userId, itemKey };
  await purchaseEventsCollection().updateMany(filter, {
    $set: { updatedAt: new Date(), projectedAt: null },
    $inc: { rev: 1 },
  });
  return purchaseEventsCollection().distinct("itemKey", filter);
}

/**
 * Writes `projected` as the item, if its `seq` is still `seq` (null: there
 * was no item), and increments it. With no history, the item is kept empty
 * rather than deleted, so a rebuild that read it before can't insert it back.
 * False when another rebuild wrote first.
 */
async function writeItem(
  userId: ObjectId,
  itemKey: string,
  seq: number | null,
  projected: ProjectedItem | null,
  now: Date,
): Promise<boolean> {
  const history: Pick<PurchaseItemDocument, "totalPurchases"> & Partial<PurchaseItemDocument> = projected ?? {
    totalPurchases: 0,
  };
  if (seq === null) {
    try {
      await purchaseItemsCollection().insertOne({
        userId,
        itemKey,
        ...history,
        seq: 1,
        computedAt: now,
      });
      return true;
    } catch (error) {
      if (isDuplicateKeyError(error)) return false;
      throw error;
    }
  }
  const emptied = {
    displayName: "",
    productTypeKey: "",
    monthly: "",
    firstPurchasedAt: "",
    lastPurchasedAt: "",
    products: "",
  } as const;
  const result = await purchaseItemsCollection().updateOne(
    { userId, itemKey, seq },
    { $set: { ...history, seq: seq + 1, computedAt: now }, ...(projected ? {} : { $unset: emptied }) },
  );
  return result.matchedCount > 0;
}

/**
 * Marks each of `events` that the rebuild read unprojected as projected,
 * deleting the tombstones, but only those unchanged since (their `rev`). One
 * changed since waits for its own rebuild or the sweep.
 */
async function markProjected(userId: ObjectId, events: StoredEvent[], now: Date): Promise<void> {
  const operations: AnyBulkWriteOperation<PurchaseEventDocument>[] = events
    .filter((event) => event.projectedAt === null)
    .map((event) =>
      isTombstone(event)
        ? { deleteOne: { filter: { _id: event._id, userId, rev: event.rev } } }
        : {
            updateOne: {
              filter: { _id: event._id, userId, rev: event.rev, projectedAt: null },
              update: { $set: { projectedAt: now } },
            },
          },
    );
  if (operations.length > 0) {
    await purchaseEventsCollection().bulkWrite(operations, { ordered: false });
  }
}

/**
 * Moves each of `events` that is unprojected and that the user's merges now
 * count under another item there, and returns those it moved and the items
 * they went to. An event under `itemKey` by its own key needs no lookup
 * unless `setting` (itemKey's) merges it. Only unprojected events can be
 * strays: a change to the merges unprojects every event it may move first.
 */
async function moveStrays(
  userId: ObjectId,
  itemKey: string,
  events: StoredEvent[],
  setting: { mergeInto?: string | null } | null,
): Promise<{ moved: Set<string>; targets: string[] }> {
  const bases = new Set(events.filter((event) => event.projectedAt === null).map((event) => event.baseItemKey));
  const moved = new Set<string>();
  const targets = new Set<string>();
  for (const base of bases) {
    const target = base === itemKey && !mergeTargetOf(setting) ? itemKey : await resolveItemKey(userId, base);
    if (target === itemKey) continue;
    await purchaseEventsCollection().updateMany(
      { userId, itemKey, baseItemKey: base, projectedAt: null },
      { $set: { itemKey: target, updatedAt: new Date(), projectedAt: null }, $inc: { rev: 1 } },
    );
    moved.add(base);
    targets.add(target);
  }
  return { moved, targets: [...targets] };
}

/**
 * Moves `itemKey`'s strays (moveStrays), works out its history from the
 * events left and writes it (see writeItem), then marks the events it read.
 * The item's `seq` is read before the events, so a write that succeeds was
 * worked out from events at least as new as any other rebuild's that wrote
 * before it; that holds for an empty item too, so it is written even when
 * nothing changed. Goes again when another rebuild wrote first; if that
 * happened every time, the events are left for whichever rebuild comes next,
 * or the sweep. Returns the items strays went to.
 */
async function projectOne(userId: ObjectId, itemKey: string): Promise<string[]> {
  const targets = new Set<string>();
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const item = await purchaseItemsCollection().findOne({ userId, itemKey }, { projection: { seq: 1 } });
    const [read, setting] = await Promise.all([
      purchaseEventsCollection().find({ userId, itemKey }).toArray(),
      itemSettingsCollection().findOne({ userId, itemKey }),
    ]);
    const strays = await moveStrays(userId, itemKey, read, setting);
    strays.targets.forEach((target) => targets.add(target));
    const events = read.filter((event) => !(event.projectedAt === null && strays.moved.has(event.baseItemKey)));
    const seq = item?.seq ?? null;
    if (seq === null && events.length === 0) {
      break;
    }
    const now = new Date();
    const projected = projectItem(itemKey, events, setting, now);
    if (!(await writeItem(userId, itemKey, seq, projected, now))) continue;
    await markProjected(userId, events, now);
    break;
  }
  return [...targets];
}

/**
 * Brings `itemKey`'s history up to date with its events. An event the user's
 * merges count under another item moves there, and that item is rebuilt
 * too: a merge's events go to the other item, and a merge taken back or
 * pointed elsewhere sends them on. That also catches an event written under
 * the old key by a signal that read the key before the merge was saved.
 */
export async function rebuildItem(userId: ObjectId, itemKey: string): Promise<void> {
  const queue = [itemKey];
  const rebuilt = new Set<string>();
  for (let key = queue.shift(); key !== undefined; key = queue.shift()) {
    if (rebuilt.has(key)) continue;
    rebuilt.add(key);
    queue.push(...(await projectOne(userId, key)));
  }
}

type ProjectionSummary = { rebuilt: number; failed: number };

/**
 * Rebuilds every item with an event no rebuild has seen within the grace
 * period: ones whose process died first, or whose rebuild lost every race.
 * Across all users, as the other sweeps are. A pass takes the items waiting
 * longest, PROJECTION_SWEEP_BATCH of them, however many events each has, so
 * one item with many events, or one that keeps failing, can't hold the rest
 * back. Stops between items once `signal` aborts.
 */
export async function rebuildUnprojectedItems({
  now = new Date(),
  signal,
  onFailed,
}: {
  now?: Date;
  signal?: AbortSignal;
  onFailed: (item: { userId: ObjectId; itemKey: string }, error: unknown) => void;
}): Promise<ProjectionSummary> {
  const cutoff = new Date(now.getTime() - PROJECTION_GRACE_MS);
  const pending = await purchaseEventsCollection()
    .aggregate<{ _id: { userId: ObjectId; itemKey: string } }>([
      { $match: { projectedAt: null, updatedAt: { $lt: cutoff } } },
      { $group: { _id: { userId: "$userId", itemKey: "$itemKey" }, since: { $min: "$updatedAt" } } },
      { $sort: { since: 1, _id: 1 } },
      { $limit: PROJECTION_SWEEP_BATCH },
    ])
    .toArray();

  const summary = { rebuilt: 0, failed: 0 };
  for (const { _id: item } of pending) {
    if (signal?.aborted) break;
    try {
      await rebuildItem(item.userId, item.itemKey);
      summary.rebuilt += 1;
    } catch (error) {
      summary.failed += 1;
      onFailed(item, error);
    }
  }
  return summary;
}

/** Rebuilds items left behind at startup and then every 10 minutes (see startSweep). */
export function startPurchaseProjectionSweep(
  log: SweepLogger,
  intervalMs = PROJECTION_SWEEP_INTERVAL_MS,
): () => Promise<void> {
  return startSweep(log, {
    name: "Purchase projection sweep",
    intervalMs,
    run: async (signal) => {
      const summary = await rebuildUnprojectedItems({
        signal,
        onFailed: ({ userId, itemKey }, error) =>
          log.error({ err: error, userId, itemKey }, "Purchase item rebuild failed"),
      });
      if (summary.rebuilt + summary.failed > 0) log.info({ summary }, "Rebuilt purchase items");
    },
  });
}

/** The user's items with any purchases, most bought first (`stapleScore`). A stored item that fails the schema is left out. */
export async function listPurchaseItems(userId: ObjectId, onSkipped: OnSkipped): Promise<PurchaseItem[]> {
  const now = new Date();
  const items = await purchaseItemsCollection()
    .find({ userId, totalPurchases: { $gt: 0 } })
    .toArray();
  return mapStored("purchase item", items, (item) => mapPurchaseItem(item, now), onSkipped).sort(compareStaples);
}

/** `itemKey`'s purchases, newest first, at most PURCHASE_EVENTS_LIST_MAX. */
export async function listPurchaseEvents(
  userId: ObjectId,
  itemKey: string,
  onSkipped: OnSkipped,
): Promise<PurchaseEvent[]> {
  const events = await purchaseEventsCollection()
    .find({ userId, itemKey, ...livePurchaseEventsFilter })
    .sort({ at: -1 })
    .limit(PURCHASE_EVENTS_LIST_MAX)
    .toArray();
  return mapStored("purchase event", events, mapPurchaseEvent, onSkipped);
}

/**
 * Records a purchase the user added by hand. Null when the name names no
 * item ("2 lbs"); "limit-reached" when the user has as many purchases as they
 * may keep. Nothing is written for either.
 */
export async function addManualPurchase(
  userId: ObjectId,
  input: AddPurchase,
): Promise<PurchaseEvent | null | "limit-reached"> {
  const signal: RecordSignalInput = {
    ...manualSignal(randomUUID(), input.at ? new Date(input.at) : new Date(), input),
    ...(input.itemKey ? { itemKey: input.itemKey } : {}),
  };
  if (!signalItemKey(signal)) {
    return null;
  }
  // A fresh occurrence key, so this always adds an event.
  if (await wouldExceedLimit(userId, "purchaseEvents")) {
    return "limit-reached";
  }
  const event = await recordSignal(userId, signal);
  return event && mapPurchaseEvent(event);
}

/** How many items a bulk add rebuilds at once. */
const BULK_REBUILD_CONCURRENCY = 8;

/**
 * Records purchases the user added in one go (T11: common items ticked, a
 * pasted receipt's rows), each its own purchase dated now, then rebuilds
 * each item they touch once, not once per event. Every entry's name must
 * name an item (the route checks).
 *
 * Not one transaction: a failure partway through the insert leaves the
 * entries before it recorded, unprojected, for the sweep. So entry N's
 * ref is `<requestId>:N`, and the request sent again with the same id finds
 * the events already written (the unique occurrence key) rather than adding
 * them twice, then writes the rest. A retry records every entry, so one the
 * user took back since is recorded again.
 *
 * A rebuild that fails is passed to `onRebuildFailed` and left for the
 * projection sweep: the purchases are recorded either way.
 *
 * "limit-reached", with nothing written, when the entries not yet written
 * would take the user past their purchase limit. Only those count, so a
 * retry near the limit can still finish the request it started.
 */
export async function addManualPurchases(
  userId: ObjectId,
  { requestId, entries }: BulkPurchase,
  onRebuildFailed: (itemKey: string, error: unknown) => void,
): Promise<PurchaseEvent[] | "limit-reached"> {
  const at = new Date();
  const inputs = entries.map((entry, index) =>
    manualSignal(`${requestId}:${index}`, at, { ...entry, description: entry.rawText }),
  );
  // An event a failed try left, even one taken back since (a tombstone the
  // retry records again in place), is not a new event.
  const written = await purchaseEventsCollection().countDocuments({
    userId,
    occurrenceKey: { $in: inputs.map((input) => input.occurrenceKey) },
  });
  if (await wouldExceedLimit(userId, "purchaseEvents", inputs.length - written)) {
    return "limit-reached";
  }
  const baseKeys = inputs.map((input) => normalizeItem(input.rawText));
  const resolved = await resolveItemKeys(userId, baseKeys);
  const documents = inputs.map((input, index) => {
    const baseItemKey = baseKeys[index];
    const state = applySignal(null, signalFrom(input, baseItemKey, resolved.get(baseItemKey) ?? baseItemKey));
    if (!state) throw new Error(`A new purchase event came out empty: ${input.occurrenceKey}`);
    return newEventDocument(userId, state, at);
  });

  try {
    await purchaseEventsCollection().insertMany(documents, { ordered: false });
  } catch (error) {
    // A retry: the events the failed try wrote are there already.
    if (!isOnlyDuplicateKeyErrors(error)) throw error;
  }
  const stored = new Map(
    (
      await purchaseEventsCollection()
        .find({ userId, occurrenceKey: { $in: inputs.map((input) => input.occurrenceKey) } })
        .toArray()
    ).map((event) => [event.occurrenceKey, event]),
  );
  const events: StoredEvent[] = [];
  for (const input of inputs) {
    const event = stored.get(input.occurrenceKey);
    // Taken back since the failed try, before its rebuild cleared it: the retry records it again.
    const recorded = event && !isTombstone(event) ? event : await recordSignal(userId, input);
    if (!recorded) throw new Error(`Couldn't record ${input.occurrenceKey}`);
    events.push(recorded);
  }

  const itemKeys = [...new Set(events.map((event) => event.itemKey))];
  for (let start = 0; start < itemKeys.length; start += BULK_REBUILD_CONCURRENCY) {
    await Promise.all(
      itemKeys.slice(start, start + BULK_REBUILD_CONCURRENCY).map(async (itemKey) => {
        try {
          await rebuildItem(userId, itemKey);
        } catch (error) {
          onRebuildFailed(itemKey, error);
        }
      }),
    );
  }
  return events.map(mapPurchaseEvent);
}

/** Takes back the live events `filter` matches, with all their signals: each is left a tombstone for its rebuild. */
function takeBack(filter: Filter<PurchaseEventDocument>) {
  return {
    filter: { ...filter, ...livePurchaseEventsFilter },
    update: { $set: { signals: [], updatedAt: new Date(), projectedAt: null }, $inc: { rev: 1 } },
  };
}

/** Removes one purchase and every signal on it. False when the user has no such purchase. */
export async function deletePurchaseEvent(userId: ObjectId, id: ObjectId): Promise<boolean> {
  const { filter, update } = takeBack({ _id: id, userId });
  const event = await purchaseEventsCollection().findOneAndUpdate(filter, update);
  if (!event) {
    return false;
  }
  await rebuildItem(userId, event.itemKey);
  return true;
}

/** Removes every purchase of `itemKey`. False when it has none. Its settings stay. */
export async function deletePurchaseItem(userId: ObjectId, itemKey: string): Promise<boolean> {
  const { filter, update } = takeBack({ userId, itemKey });
  const result = await purchaseEventsCollection().updateMany(filter, update);
  if (result.matchedCount === 0) {
    return false;
  }
  await rebuildItem(userId, itemKey);
  return true;
}

/** What a generated grocery line stored on its task says about the purchase, if it is well formed. */
function storedShopping(
  shopping: unknown,
): { itemKey: string; occurrenceKey: string; quantity: PurchaseQuantity | null } | null {
  if (!shopping || typeof shopping !== "object") return null;
  const { itemKey, occurrenceKey, quantity } = shopping as Record<string, unknown>;
  if (typeof itemKey !== "string" || !itemKey || typeof occurrenceKey !== "string" || !occurrenceKey) return null;
  const parsed = purchaseQuantitySchema.safeParse(quantity);
  return { itemKey, occurrenceKey, quantity: parsed.success ? parsed.data : null };
}

/**
 * A completed task's purchase, if it is in the user's Groceries bucket (the
 * system one, as it is now): a generated line counts once per item per
 * week, whichever of the week's tasks for it is completed; any other task
 * counts once. Keyed by the line's item, else the title's
 * (`groceryItemKey`), then the user's merges.
 *
 * Its occurrence is the one a cart send recorded on the task
 * (`cartOccurrenceKey`, Phase 7 T5), else the generated line's, else the
 * task's own: sending and completing count one purchase, in either order,
 * even when a title edit has cleared `shopping` in between.
 */
export async function recordTaskPurchase(todo: WithId<TodoDocument>): Promise<void> {
  if (!todo.bucketId) {
    return;
  }
  const groceries = await bucketsCollection().findOne(
    { _id: todo.bucketId, userId: todo.userId, system: GROCERIES_BUCKET.system },
    { projection: { _id: 1 } },
  );
  if (!groceries) {
    return;
  }
  const id = todo._id.toHexString();
  const shopping = storedShopping(todo.shopping);
  const cartKey = typeof todo.cartOccurrenceKey === "string" && todo.cartOccurrenceKey ? todo.cartOccurrenceKey : null;
  await recordSignal(todo.userId, {
    source: "taskCompleted",
    ref: id,
    at: todo.completedAt ?? new Date(),
    occurrenceKey: cartKey ?? shopping?.occurrenceKey ?? taskOccurrenceKey(id),
    itemKey: shopping?.itemKey ?? groceryItemKey(todo.title),
    rawText: todo.title,
    quantity: shopping?.quantity ?? null,
  });
}

/** Takes back the purchase a task's completion recorded, wherever it is now: reopening says it didn't happen. */
export async function withdrawTaskPurchase(todo: WithId<TodoDocument>): Promise<void> {
  await withdrawSignal(todo.userId, "taskCompleted", todo._id.toHexString());
}
