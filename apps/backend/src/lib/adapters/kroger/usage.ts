/**
 * Counts every request the real clients send to Kroger, the tokens'
 * included, per UTC day and endpoint, and refuses Products, Locations and
 * Cart calls past their daily budgets. Kroger's own reset time is unknown, so
 * the UTC day is a conservative stand-in. Cache hits never reach here.
 *
 * Token requests, the app's and each user's sign-in and refreshes (Phase 7
 * T2), are counted and never refused: every other call needs a token, and
 * the routes' own rate limits bound how many a user can cause.
 *
 * Stores call counts and nothing else: no terms, stores or results.
 */
import { isDuplicateKeyError } from "../../mongo-errors";
import { krogerUsageCollection } from "../../../db/collections";
import { KrogerError } from "./client";

export type KrogerEndpoint = "products" | "locations" | "token" | "cart";

export type KrogerBudgets = { products: number; locations: number; cart: number };

export interface KrogerUsage {
  /** Count one request to `endpoint`, or throw KrogerError("budget") without counting it. */
  take(endpoint: KrogerEndpoint): Promise<void>;
}

/** "2026-12-02": the UTC day of `at`. */
export function utcDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/**
 * Two writers racing to create a day's row can make one fail its upsert; it
 * then tries again. Past this many losses the last error is thrown as is: the
 * real client treats it as a failed attempt, never as a spent budget.
 */
const UPSERT_ATTEMPTS = 5;

export function createMongoKrogerUsage(budgets: KrogerBudgets, now: () => Date = () => new Date()): KrogerUsage {
  return {
    async take(endpoint) {
      const at = now();
      const day = utcDay(at);
      const collection = krogerUsageCollection();
      const update = { $inc: { count: 1 }, $setOnInsert: { createdAt: at } };
      const budget = endpoint === "token" ? undefined : budgets[endpoint];
      // Counts only while under budget. At the budget the filter matches nothing, the upsert tries to
      // insert a second row for the day, and the unique index refuses it. The token has no budget.
      const filter = budget === undefined ? { day, endpoint } : { day, endpoint, count: { $lt: budget } };
      for (let attempt = 1; ; attempt++) {
        try {
          await collection.updateOne(filter, update, { upsert: true });
          return;
        } catch (error) {
          if (!isDuplicateKeyError(error)) throw error;
          if (budget !== undefined) {
            const row = await collection.findOne({ day, endpoint }, { projection: { count: 1 } });
            if (row && row.count >= budget) throw new KrogerError("budget");
          }
          if (attempt >= UPSERT_ATTEMPTS) throw error;
        }
      }
    },
  };
}

/** For scripts and tests: counts in memory, with the same budget rule. */
export function createMemoryKrogerUsage(
  budgets: KrogerBudgets = { products: Infinity, locations: Infinity, cart: Infinity },
): KrogerUsage & { counts: Record<KrogerEndpoint, number> } {
  const counts: Record<KrogerEndpoint, number> = { products: 0, locations: 0, token: 0, cart: 0 };
  return {
    counts,
    take(endpoint) {
      if (endpoint !== "token" && counts[endpoint] >= budgets[endpoint]) {
        return Promise.reject(new KrogerError("budget"));
      }
      counts[endpoint]++;
      return Promise.resolve();
    },
  };
}
