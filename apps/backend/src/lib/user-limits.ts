import type { FastifyReply } from "fastify";
import type { Collection, Filter, ObjectId } from "mongodb";

import {
  bucketsCollection,
  itemSettingsCollection,
  mealPlansCollection,
  purchaseEventsCollection,
  recipesCollection,
  todosCollection,
  type UserOwned,
} from "../db/collections";
import { sendError } from "./http";

/**
 * The most records of each kind one account may keep, so one account (or a
 * stolen session) can't fill the database. Each is far above what a
 * household uses: years of daily tasks, weekly meal plans and grocery runs.
 * Counted over everything the user has, done or not, because history is
 * what grows. Only requests that add records are refused; nothing is ever
 * deleted to make room, and the app's own writes (a repeating task's next
 * occurrence, a purchase recorded when a Groceries task is done, a product a
 * cart send marks tried) are never refused.
 *
 * Checked in the service that writes, not the route, because only it knows
 * what a request will insert:
 * - After every check that could refuse the request for another reason (a
 *   name that names no item, a missing recipe or bucket, a taken name), so a
 *   user at the limit gets the error that is theirs to fix.
 * - Before anything is written, so a refused request writes nothing.
 * - Counting only the records the request will insert: none for an entry a
 *   retry already wrote, one more for a record a write makes as a side effect
 *   (a merge target's item setting).
 * A service that can be refused returns "limit-reached", and its route
 * replies with sendLimitReached.
 *
 * A soft cap: the count and the insert are two steps, so requests racing
 * each other can each pass at the edge. The per-user write rate limit
 * (app.ts) keeps that to a handful.
 */
export const USER_LIMITS = {
  buckets: { max: 200, noun: "lists" },
  recipes: { max: 500, noun: "recipes" },
  mealPlanEntries: { max: 20_000, noun: "planned meals" },
  todos: { max: 50_000, noun: "things" },
  purchaseEvents: { max: 50_000, noun: "purchases" },
  itemSettings: { max: 10_000, noun: "item settings" },
} as const;

export type LimitedKind = keyof typeof USER_LIMITS;

/** How many records `userId` has in `collection`, counting no further than `max`. */
function countUpTo<T extends UserOwned>(collection: Collection<T>, userId: ObjectId, max: number): Promise<number> {
  return collection.countDocuments({ userId } as Filter<T>, { limit: max });
}

const counters: Record<LimitedKind, (userId: ObjectId, max: number) => Promise<number>> = {
  buckets: (userId, max) => countUpTo(bucketsCollection(), userId, max),
  recipes: (userId, max) => countUpTo(recipesCollection(), userId, max),
  mealPlanEntries: (userId, max) => countUpTo(mealPlansCollection(), userId, max),
  todos: (userId, max) => countUpTo(todosCollection(), userId, max),
  purchaseEvents: (userId, max) => countUpTo(purchaseEventsCollection(), userId, max),
  itemSettings: (userId, max) => countUpTo(itemSettingsCollection(), userId, max),
};

/** The 409 a refused request gets. */
export function limitReachedMessage(kind: LimitedKind): string {
  const { max, noun } = USER_LIMITS[kind];
  return `An account can keep up to ${max.toLocaleString("en-US")} ${noun}. Delete some to add more.`;
}

/**
 * Whether adding `adding` more of `kind` would take `userId` past its limit.
 * The count stops at the limit, so it never reads more index entries than that.
 */
export async function wouldExceedLimit(userId: ObjectId, kind: LimitedKind, adding = 1): Promise<boolean> {
  if (adding <= 0) return false;
  const { max } = USER_LIMITS[kind];
  return (await counters[kind](userId, max)) + adding > max;
}

export function sendLimitReached(reply: FastifyReply, kind: LimitedKind): FastifyReply {
  return sendError(reply, 409, limitReachedMessage(kind));
}
