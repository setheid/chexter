/**
 * What a cart run is built from, and how it ages (Phase 7 T4):
 * - `readGroceries`: the user's Groceries tasks as the lines a build makes,
 *   and the hash `stale` compares (`sourceHash`);
 * - `isStuck`: a build or send whose process is gone, told apart from a slow
 *   one by its heartbeat;
 * - `sentBefore`: which of a run's purchases another run of the user's has
 *   put, or may have put, in the Kroger cart lately. T5's send uses it too.
 */
import { createHash } from "node:crypto";

import type { ObjectId } from "mongodb";

import { followMerges, GROCERIES_BUCKET, groceryItemKey, taskOccurrenceKey } from "@todo-app/shared";
import { CART_RUN_LINES_MAX } from "@todo-app/shared/cart-runs";
import type { ItemSetting } from "@todo-app/shared/item-settings";
import { manualNeed, needAmount, type Need } from "@todo-app/shared/package-math";
import { purchaseQuantitySchema, type PurchaseQuantity } from "@todo-app/shared/purchases";

import {
  bucketsCollection,
  cartRunsCollection,
  todosCollection,
  type CartRunDocument,
  type TodoDocument,
} from "../../db/collections";

/** How long a run's heartbeat may go unbumped, outside this process's own work, before it reads as stuck. */
export const CART_STUCK_MS = 2 * 60 * 1000;

/** How far back another run's send counts as "sent before" (open question 7). */
export const SENT_BEFORE_DAYS = 14;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Send results that put a line in the Kroger cart, or may have: what "sent before" counts. */
export const IN_CART_RESULTS: readonly string[] = ["added", "unknown", "pending", "queued"];

/** One Groceries task as a line of a run: everything about it that isn't picked. */
export type LineSource = {
  todoId: ObjectId;
  title: string;
  /** The item before the user's merges: `shopping.itemKey`, else `groceryItemKey(title)`. */
  baseItemKey: string;
  /** After the merges. */
  itemKey: string;
  need: Need | null;
  needText: string | null;
  occurrenceKey: string;
  purchaseQuantity: PurchaseQuantity | null;
  /** The item's store as the build read it, after merges: null is Kroger. */
  store: string | null;
};

/** What a task stands for: the fields `standsFor` reads. */
export type TaskPurchase = Pick<TodoDocument, "shopping" | "cartOccurrenceKey"> & { _id: ObjectId };

export type GroceriesSource = {
  /**
   * Every active task in the Groceries bucket, whatever its store, by id. A
   * line whose task isn't here is done, and so is one whose task stands for
   * another purchase now (`standingTodoIds`).
   */
  activeTasks: Map<string, TaskPurchase>;
  /** The tasks to build, by the list's order, at most CART_RUN_LINES_MAX. */
  lines: LineSource[];
  /** Tasks to build past CART_RUN_LINES_MAX. */
  leftOut: number;
  /** A hash of the tasks to build (ids, updatedAt, status) and their items' stores. */
  sourceHash: string;
};

type StoredShopping = {
  itemKey: string;
  occurrenceKey: string;
  quantity: PurchaseQuantity | null;
  text: string | null;
};

/** A task's stored `shopping`, read defensively, as `recordTaskPurchase` reads it. */
function storedShopping(shopping: TodoDocument["shopping"]): StoredShopping | null {
  if (!shopping || typeof shopping !== "object") return null;
  const { itemKey, occurrenceKey, quantity, quantityText } = shopping as Record<string, unknown>;
  if (typeof itemKey !== "string" || !itemKey || typeof occurrenceKey !== "string" || !occurrenceKey) return null;
  const parsed = purchaseQuantitySchema.safeParse(quantity);
  return {
    itemKey,
    occurrenceKey,
    quantity: parsed.success ? parsed.data : null,
    text: typeof quantityText === "string" && quantityText.trim() ? quantityText.trim() : null,
  };
}

type GroceriesTask = Pick<
  TodoDocument,
  "title" | "notes" | "status" | "shopping" | "cartOccurrenceKey" | "updatedAt" | "priorityOrder" | "createdAt"
> & { _id: ObjectId };

/** A Groceries task as a line's source, with its item's store (after merges; null is Kroger). */
function lineSource(
  task: GroceriesTask,
  settingOf: (key: string) => ItemSetting | undefined,
): { source: LineSource; store: string | null } {
  const shopping = storedShopping(task.shopping);
  const id = task._id.toHexString();
  const baseItemKey = shopping?.itemKey ?? groceryItemKey(task.title);
  const itemKey = followMerges(baseItemKey, settingOf);
  const notes = typeof task.notes === "string" && task.notes.trim() ? task.notes.trim() : null;
  const store = settingOf(itemKey)?.store ?? null;
  const occurrenceKey =
    (typeof task.cartOccurrenceKey === "string" && task.cartOccurrenceKey) ||
    shopping?.occurrenceKey ||
    taskOccurrenceKey(id);
  return {
    source: {
      todoId: task._id,
      title: task.title,
      baseItemKey,
      itemKey,
      need: needAmount(shopping?.quantity ?? null) ?? manualNeed(task.title, notes),
      needText: shopping?.text ?? notes,
      occurrenceKey,
      purchaseQuantity: shopping?.quantity ?? null,
      store,
    },
    store,
  };
}

/**
 * The user's Groceries list as a build reads it: every active task in the
 * Groceries bucket (the system one, archived or not), by the list's order.
 * A task whose item has a store is left out unless `includeOtherStores`.
 */
export async function readGroceries(
  userId: ObjectId,
  settings: readonly ItemSetting[],
  includeOtherStores: boolean,
): Promise<GroceriesSource> {
  const bucket = await bucketsCollection().findOne(
    { userId, system: GROCERIES_BUCKET.system },
    { projection: { _id: 1 } },
  );
  const tasks: GroceriesTask[] = bucket
    ? await todosCollection()
        .find(
          { userId, bucketId: bucket._id, status: "active" },
          {
            projection: {
              title: 1,
              notes: 1,
              status: 1,
              shopping: 1,
              cartOccurrenceKey: 1,
              updatedAt: 1,
              priorityOrder: 1,
              createdAt: 1,
            },
          },
        )
        .sort({ priorityOrder: 1, createdAt: 1, _id: 1 })
        .toArray()
    : [];
  const byKey = new Map(settings.map((setting) => [setting.itemKey, setting]));
  const settingOf = (key: string) => byKey.get(key);

  const eligible: { task: GroceriesTask; source: LineSource; store: string | null }[] = [];
  for (const task of tasks) {
    const { source, store } = lineSource(task, settingOf);
    if (store !== null && !includeOtherStores) continue;
    eligible.push({ task, source, store });
  }
  const hash = createHash("sha256");
  for (const { task, store } of [...eligible].sort((a, b) =>
    a.task._id.toHexString().localeCompare(b.task._id.toHexString()),
  )) {
    hash.update(JSON.stringify([task._id.toHexString(), task.updatedAt?.getTime() ?? null, task.status, store]));
    hash.update("\n");
  }
  return {
    activeTasks: new Map(tasks.map((task) => [task._id.toHexString(), task])),
    lines: eligible.slice(0, CART_RUN_LINES_MAX).map(({ source }) => source),
    leftOut: Math.max(0, eligible.length - CART_RUN_LINES_MAX),
    sourceHash: hash.digest("base64url"),
  };
}

/**
 * Whether a task still stands for the purchase `occurrenceKey` names, so a
 * run's line for that purchase is still the task's line. A generated task
 * that a new week's list has reused carries that week's `shopping` and no
 * cart key: it stands for that week's purchase, not the one an older run's
 * line names.
 * - A task with a cart key (`cartOccurrenceKey`, from a send) stands for that
 *   key alone: a send under another key would add the purchase again, and
 *   its key write would split the task's one purchase across two events.
 * - Without one: a generated line's key while the task is that line, or has
 *   been renamed since (`shopping: null`), which list generation never
 *   reuses; and the task's own key while it has no generated line.
 *
 * Each key and `shopping` are read as `lineSource` and `recordTaskPurchase`
 * read them (an empty key, or a `shopping` that `storedShopping` refuses, is
 * none). The send effects' `standsForFilter` (sender.ts) is the same test as a
 * query, so that a late write can't put an old week's key back: the two must
 * agree.
 */
export function standsFor(task: TaskPurchase, occurrenceKey: string): boolean {
  const cartKey = typeof task.cartOccurrenceKey === "string" && task.cartOccurrenceKey ? task.cartOccurrenceKey : null;
  if (cartKey !== null) return cartKey === occurrenceKey;
  const shoppingKey = storedShopping(task.shopping)?.occurrenceKey ?? null;
  if (occurrenceKey === taskOccurrenceKey(task._id.toHexString())) return shoppingKey === null;
  return shoppingKey === occurrenceKey || task.shopping === null;
}

/**
 * The tasks of `lines`, by id, that are still active and still stand for
 * their line's purchase (`standsFor`): the lines Send and the screen count as
 * the task's. A line whose task a new week's list has reused reads as done,
 * so it isn't sent again under the old week, counted as left to send, or
 * shown as waiting.
 */
export function standingTodoIds(
  lines: readonly { todoId: ObjectId; occurrenceKey: string }[],
  source: Pick<GroceriesSource, "activeTasks">,
): Set<string> {
  const ids = new Set<string>();
  for (const line of lines) {
    const id = line.todoId.toHexString();
    const task = source.activeTasks.get(id);
    if (task && standsFor(task, line.occurrenceKey)) ids.add(id);
  }
  return ids;
}

/**
 * Whether a `building` or `sending` run is stuck: no process here is working
 * on it, and its heartbeat is older than CART_STUCK_MS, so the process that
 * was has gone (a restart). A slow build that keeps beating isn't.
 */
export function isStuck(
  run: Pick<CartRunDocument, "_id" | "heartbeatAt">,
  working: (runId: string) => boolean,
  now: Date,
  stuckMs = CART_STUCK_MS,
): boolean {
  return !working(run._id.toHexString()) && now.getTime() - run.heartbeatAt.getTime() > stuckMs;
}

/** What `sentBefore` found: per occurrence key, the newest `queuedAt` of a line in the cart, or that may be. */
export type SentBefore = Map<string, Date>;

/**
 * The purchases (occurrence keys) of `occurrenceKeys` that a line of another
 * of the user's runs has put, or may have put, in the Kroger cart in the
 * last SENT_BEFORE_DAYS: its `sendResult` is `added`, `unknown`, `pending` or
 * `queued`, and its `queuedAt` is in the window. A line skipped, rejected or
 * never tried doesn't count. The runs are found by `sendStartedAt` (a line's
 * `queuedAt` is never later than its run's newest), so a send still running,
 * or one a restart stopped, counts though it has no `sentAt`.
 */
export async function sentBefore(
  userId: ObjectId,
  excludeRunId: ObjectId,
  occurrenceKeys: Iterable<string>,
  now: Date,
): Promise<SentBefore> {
  const keys = new Set(occurrenceKeys);
  const found: SentBefore = new Map();
  if (keys.size === 0) return found;
  const since = new Date(now.getTime() - SENT_BEFORE_DAYS * DAY_MS);
  const runs = await cartRunsCollection()
    .find(
      { userId, _id: { $ne: excludeRunId }, sendStartedAt: { $gte: since } },
      { projection: { "lines.occurrenceKey": 1, "lines.sendResult": 1, "lines.queuedAt": 1 } },
    )
    .toArray();
  for (const run of runs) {
    for (const line of run.lines ?? []) {
      if (!keys.has(line.occurrenceKey) || !IN_CART_RESULTS.includes(line.sendResult ?? "")) continue;
      if (!(line.queuedAt instanceof Date) || line.queuedAt < since) continue;
      const kept = found.get(line.occurrenceKey);
      if (!kept || line.queuedAt > kept) found.set(line.occurrenceKey, line.queuedAt);
    }
  }
  return found;
}

/** The run's `sentBefore` for the API: how many of its lines were sent before, and the newest such send. */
export function sentBeforeSummary(
  lines: readonly { occurrenceKey: string }[],
  found: SentBefore,
): { count: number; lastSentAt: string } | null {
  let count = 0;
  let last: Date | null = null;
  for (const line of lines) {
    const at = found.get(line.occurrenceKey);
    if (!at) continue;
    count++;
    if (!last || at > last) last = at;
  }
  return count === 0 || !last ? null : { count, lastSentAt: last.toISOString() };
}
