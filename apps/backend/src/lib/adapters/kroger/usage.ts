/**
 * Counts every request the real client sends to Kroger, the token's
 * included, per UTC day and endpoint, and refuses Products and Locations
 * calls past their daily budgets. Kroger's own reset time is unknown, so the
 * UTC day is a conservative stand-in. Cache hits never reach here.
 *
 * Stores call counts and nothing else: no terms, stores or results.
 */
import { isDuplicateKeyError } from "../../mongo-errors";
import { krogerUsageCollection } from "../../../db/collections";
import { KrogerError } from "./client";

export type KrogerEndpoint = "products" | "locations" | "token";

export type KrogerBudgets = { products: number; locations: number };

export interface KrogerUsage {
  /** Count one request to `endpoint`, or throw KrogerError("budget") without counting it. */
  take(endpoint: KrogerEndpoint): Promise<void>;
}

/** "2026-12-02": the UTC day of `at`. */
export function utcDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/** Two writers racing to create a day's row can make one fail its upsert; it then tries again. */
const UPSERT_ATTEMPTS = 3;

export function createMongoKrogerUsage(budgets: KrogerBudgets, now: () => Date = () => new Date()): KrogerUsage {
  return {
    async take(endpoint) {
      const at = now();
      const day = utcDay(at);
      const collection = krogerUsageCollection();
      const update = { $inc: { count: 1 }, $setOnInsert: { createdAt: at } };
      if (endpoint === "token") {
        await collection.updateOne({ day, endpoint }, update, { upsert: true });
        return;
      }
      const budget = budgets[endpoint];
      for (let attempt = 1; attempt <= UPSERT_ATTEMPTS; attempt++) {
        try {
          // Counts only while under budget. At the budget the filter matches nothing, the upsert tries to
          // insert a second row for the day, and the unique index refuses it.
          await collection.updateOne({ day, endpoint, count: { $lt: budget } }, update, { upsert: true });
          return;
        } catch (error) {
          if (!isDuplicateKeyError(error)) throw error;
          const row = await collection.findOne({ day, endpoint }, { projection: { count: 1 } });
          if (row && row.count >= budget) throw new KrogerError("budget");
        }
      }
      throw new KrogerError("budget");
    },
  };
}

/** For scripts and tests: counts in memory, with the same budget rule. */
export function createMemoryKrogerUsage(
  budgets: KrogerBudgets = { products: Infinity, locations: Infinity },
): KrogerUsage & { counts: Record<KrogerEndpoint, number> } {
  const counts: Record<KrogerEndpoint, number> = { products: 0, locations: 0, token: 0 };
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
