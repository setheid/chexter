/**
 * Where model usage is counted (Phase 6 T1): per UTC month, a row for each
 * user and one for the whole app. The metered client (metered.ts) reads what
 * a month has spent before a call and adds what the call used after it.
 *
 * Stores counts and estimated dollars, nothing else.
 */
import type { ObjectId } from "mongodb";

import { llmUsageCollection } from "../../../db/collections";
import { isDuplicateKeyError } from "../../mongo-errors";
import type { LlmKind } from "./client";

/** "2026-12": the UTC month of `at`. */
export function utcMonth(at: Date): string {
  return at.toISOString().slice(0, 7);
}

/** "2027-01-01": the first day of the UTC month after `at`'s, when the budgets reset. */
export function nextMonthStart(at: Date): string {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
}

export type CallUsage = { inputTokens: number; outputTokens: number; costMicros: number };

export interface LlmMeter {
  /** What `month` has cost so far, in micro-dollars: the user's and the app's. */
  spent(userId: ObjectId, month: string): Promise<{ user: number; total: number }>;
  /** Adds one call of `kind` and its usage to the user's row and the app's. */
  record(userId: ObjectId, kind: LlmKind, usage: CallUsage, at: Date): Promise<void>;
}

/** Two writers racing to create a month's row can make one fail its upsert; it then tries again. */
const UPSERT_ATTEMPTS = 5;

export function createMongoLlmMeter(): LlmMeter {
  return {
    async spent(userId, month) {
      const rows = await llmUsageCollection()
        .find({ month, userId: { $in: [userId, null] } }, { projection: { userId: 1, costMicros: 1 } })
        .toArray();
      return {
        user: rows.find((row) => row.userId !== null)?.costMicros ?? 0,
        total: rows.find((row) => row.userId === null)?.costMicros ?? 0,
      };
    },

    async record(userId, kind, usage, at) {
      const month = utcMonth(at);
      const update = {
        $inc: {
          [`calls.${kind}`]: 1,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          costMicros: usage.costMicros,
        },
        $set: { updatedAt: at },
        $setOnInsert: { createdAt: at },
      };
      await Promise.all(
        [userId, null].map(async (rowUserId) => {
          for (let attempt = 1; ; attempt++) {
            try {
              await llmUsageCollection().updateOne({ month, userId: rowUserId }, update, { upsert: true });
              return;
            } catch (error) {
              if (!isDuplicateKeyError(error) || attempt >= UPSERT_ATTEMPTS) throw error;
            }
          }
        }),
      );
    },
  };
}

/** For scripts and tests: counts in memory. */
export function createMemoryLlmMeter(): LlmMeter & {
  rows: Map<string, CallUsage & { calls: Partial<Record<LlmKind, number>> }>;
} {
  const rows = new Map<string, CallUsage & { calls: Partial<Record<LlmKind, number>> }>();
  const key = (userId: ObjectId | null, month: string) => `${month}:${userId?.toHexString() ?? "total"}`;
  return {
    rows,
    spent(userId, month) {
      return Promise.resolve({
        user: rows.get(key(userId, month))?.costMicros ?? 0,
        total: rows.get(key(null, month))?.costMicros ?? 0,
      });
    },
    record(userId, kind, usage, at) {
      for (const rowKey of [key(userId, utcMonth(at)), key(null, utcMonth(at))]) {
        const row = rows.get(rowKey) ?? { inputTokens: 0, outputTokens: 0, costMicros: 0, calls: {} };
        row.inputTokens += usage.inputTokens;
        row.outputTokens += usage.outputTokens;
        row.costMicros += usage.costMicros;
        row.calls[kind] = (row.calls[kind] ?? 0) + 1;
        rows.set(rowKey, row);
      }
      return Promise.resolve();
    },
  };
}
