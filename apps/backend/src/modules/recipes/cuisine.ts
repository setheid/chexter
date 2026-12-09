/**
 * Cuisine tags on recipes (Phase 6 T3). After a recipe is saved, and only
 * once the save has answered, the extraction model tags its cuisine from its
 * name and ingredient names. A cuisine the user chose is theirs and is never
 * replaced, and a tag is written only for the version of the recipe it was
 * asked about: a save since (another name or other ingredients) or a cuisine
 * the user chose since wins. A call that fails, is refused or is over budget
 * leaves the recipe as it was, and the hourly sweep tries again; the sweep
 * also tags recipes saved before T3.
 *
 * Which version a tag is for is `cuisineInputHash`: of the name and the
 * ingredient names, in any order, ignoring case and spacing, since nothing
 * else reaches the model. An edit to amounts, steps, servings or type isn't
 * asked about again.
 *
 * One call per user at a time: the adapter refuses a second call of a kind
 * while one is running (`busy`), so a user's tags wait their turn here
 * rather than being refused. Logs carry outcomes and counts only: never a
 * recipe's name or ingredients.
 */
import { createHash } from "node:crypto";

import type { FastifyBaseLogger } from "fastify";
import type { Filter, ObjectId } from "mongodb";
import { z } from "zod";

import { cuisineSchema } from "@todo-app/shared";

import { recipesCollection, type RecipeDocument } from "../../db/collections";
import { isLlmError, type LlmClient, type LlmRequest } from "../../lib/adapters/llm";
import { startSweep, type SweepLogger } from "../../lib/sweep";
import { CUISINE_SYSTEM_PROMPT, cuisinePromptText } from "./cuisine-prompt";

export const cuisineAnswerSchema = z.object({ cuisine: cuisineSchema.nullable() });
export type CuisineAnswer = z.infer<typeof cuisineAnswerSchema>;

/** A tag is one short JSON answer; the rest of the room is for the model's thinking. */
const CUISINE_MAX_TOKENS = 1024;
const CUISINE_TIMEOUT_MS = 30_000;

export const CUISINE_SWEEP_INTERVAL_MS = 60 * 60 * 1000;
/** At most this many recipes are asked about in one sweep. */
export const CUISINE_SWEEP_BATCH = 50;

/** What the model is told about a recipe: its name and its ingredient names. */
type CuisineInput = { name: string; ingredients: readonly { name: string }[] };

function normalizedText(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Which version of a recipe a tag is for: its name and ingredient names, in any order, case and spacing aside. */
export function cuisineInputHash({ name, ingredients }: { name: string; ingredients: readonly { name: string }[] }) {
  const names = ingredients.map((ingredient) => normalizedText(ingredient.name)).sort();
  return createHash("sha256")
    .update(JSON.stringify([normalizedText(name), names]))
    .digest("hex")
    .slice(0, 32);
}

export function cuisineRequest(recipe: CuisineInput): LlmRequest<CuisineAnswer> {
  return {
    kind: "cuisine",
    tier: "extraction",
    system: CUISINE_SYSTEM_PROMPT,
    content: [{ type: "text", text: cuisinePromptText(recipe) }],
    schema: cuisineAnswerSchema,
    maxTokens: CUISINE_MAX_TOKENS,
    effort: "low",
    timeoutMs: CUISINE_TIMEOUT_MS,
  };
}

/** A recipe whose cuisine the model should (re)work out: not the user's, and not tagged for this version. */
export function needsCuisineTag(recipe: RecipeDocument): boolean {
  if (recipe.cuisineSource === "user") return false;
  return recipe.cuisineInputHash === undefined || recipe.cuisineInputHash !== recipe.cuisineTaggedHash;
}

/** `needsCuisineTag` as a query. A recipe not saved since before T3 has no input hash yet. */
const needsCuisineTagFilter: Filter<RecipeDocument> = {
  cuisineSource: { $ne: "user" },
  $or: [{ cuisineInputHash: { $exists: false } }, { $expr: { $ne: ["$cuisineInputHash", "$cuisineTaggedHash"] } }],
};

/**
 * - `tagged`: the model's cuisine (or its null) is written.
 * - `stale`: the recipe changed, or the user chose a cuisine, while the model was asked; nothing written.
 * - `skipped`: nothing to do (gone, the user's, already tagged for this version, or the tagger is closed).
 * - `budget`: a monthly budget is spent. `failed`: any other failure of the call.
 */
export type CuisineTagOutcome = "tagged" | "stale" | "skipped" | "budget" | "failed";

export type CuisineTagger = {
  /** Tags the recipe in the background, after the user's earlier tags. A recipe already waiting isn't queued twice. */
  schedule(userId: ObjectId, recipeId: ObjectId): void;
  /**
   * Tags the recipe as it's stored when its turn comes, and says how that went
   * (the sweep). `signal` aborts the call, as stopping the sweep does.
   */
  tag(userId: ObjectId, recipeId: ObjectId, signal?: AbortSignal): Promise<CuisineTagOutcome>;
  /** The most a tag of this recipe could cost, for checking a budget first. */
  worstCaseMicros(recipe: CuisineInput): number;
  /** Settles once nothing is waiting or running. */
  idle(): Promise<void>;
  /** Starts nothing more. A call in flight is aborted by the adapter's own close. */
  close(): void;
};

export function createCuisineTagger({ llm, log }: { llm: LlmClient; log: FastifyBaseLogger }): CuisineTagger {
  // Each user's tags, one after another. Each value settles, never rejects.
  const turns = new Map<string, Promise<void>>();
  const waiting = new Set<string>();
  let closed = false;

  function inTurn<T>(userId: ObjectId, task: () => Promise<T>): Promise<T> {
    const key = userId.toHexString();
    const result = (turns.get(key) ?? Promise.resolve()).then(task);
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    turns.set(key, settled);
    void settled.then(() => {
      if (turns.get(key) === settled) turns.delete(key);
    });
    return result;
  }

  async function tagNow(userId: ObjectId, recipeId: ObjectId, signal?: AbortSignal): Promise<CuisineTagOutcome> {
    if (closed || signal?.aborted) return "skipped";
    // Read when its turn comes: a save or a tag while it waited is what counts.
    const recipe = await recipesCollection().findOne({ _id: recipeId, userId });
    if (!recipe || !needsCuisineTag(recipe)) return "skipped";
    const hash = recipe.cuisineInputHash ?? cuisineInputHash(recipe);

    let answer: CuisineAnswer;
    try {
      answer = (await llm.call(cuisineRequest(recipe), { userId, signal })).value;
    } catch (error) {
      if (!isLlmError(error)) throw error;
      log.info({ llmError: error.kind }, "Recipe cuisine not tagged");
      return error.kind === "budget" ? "budget" : "failed";
    }

    // Only onto the version asked about, and never over the user's choice. A recipe saved before T3
    // has no hash until its next save, which writes one, so its lack is the version check.
    const written = await recipesCollection().updateOne(
      {
        _id: recipeId,
        userId,
        cuisineSource: { $ne: "user" },
        $or: [{ cuisineInputHash: hash }, { cuisineInputHash: { $exists: false } }],
      },
      { $set: { cuisine: answer.cuisine, cuisineSource: "model", cuisineInputHash: hash, cuisineTaggedHash: hash } },
    );
    return written.matchedCount === 1 ? "tagged" : "stale";
  }

  return {
    schedule(userId, recipeId) {
      const key = recipeId.toHexString();
      if (closed || waiting.has(key)) return;
      waiting.add(key);
      inTurn(userId, () => {
        waiting.delete(key);
        return tagNow(userId, recipeId);
      }).catch((error: unknown) => log.error({ err: error }, "Recipe cuisine tagging failed"));
    },

    tag(userId, recipeId, signal) {
      return inTurn(userId, () => tagNow(userId, recipeId, signal));
    },

    worstCaseMicros(recipe) {
      return llm.worstCaseMicros(cuisineRequest(recipe));
    },

    async idle() {
      while (turns.size > 0) await Promise.all(turns.values());
    },

    close() {
      closed = true;
    },
  };
}

export type CuisineSweepSummary = { tagged: number; stale: number; failed: number; usersOverBudget: number };

/**
 * One pass of the cuisine sweep: the recipes that need a tag, the longest
 * unchanged first, at most `limit` of them asked about. Each is counted
 * against its owner's budget; a user whose budget is spent is passed over
 * for the rest of the pass, so they don't hold up anyone else's. A recipe
 * that fails is left for the next pass.
 */
export async function sweepCuisines({
  tagger,
  llm,
  signal,
  limit = CUISINE_SWEEP_BATCH,
}: {
  tagger: CuisineTagger;
  llm: LlmClient;
  signal?: AbortSignal;
  limit?: number;
}): Promise<CuisineSweepSummary> {
  const summary: CuisineSweepSummary = { tagged: 0, stale: 0, failed: 0, usersOverBudget: 0 };
  const asked: ObjectId[] = [];
  const overBudget: ObjectId[] = [];
  const isOverBudget = (userId: ObjectId) => overBudget.some((id) => id.equals(userId));
  const passOver = (userId: ObjectId) => {
    overBudget.push(userId);
    summary.usersOverBudget += 1;
  };

  while (asked.length < limit && !signal?.aborted) {
    const batch = await recipesCollection()
      .find(
        { ...needsCuisineTagFilter, _id: { $nin: asked }, userId: { $nin: overBudget } },
        { projection: { _id: 1, userId: 1, name: 1, ingredients: 1 } },
      )
      .sort({ updatedAt: 1, _id: 1 })
      .limit(limit - asked.length)
      .toArray();
    if (batch.length === 0) break;

    for (const recipe of batch) {
      if (signal?.aborted || asked.length >= limit) break;
      if (isOverBudget(recipe.userId)) continue;
      const { ok } = await llm.budgetLeft(recipe.userId, tagger.worstCaseMicros(recipe));
      if (!ok) {
        passOver(recipe.userId);
        continue;
      }
      asked.push(recipe._id);
      const outcome = await tagger.tag(recipe.userId, recipe._id, signal);
      if (outcome === "tagged") summary.tagged += 1;
      else if (outcome === "stale") summary.stale += 1;
      else if (outcome === "failed") summary.failed += 1;
      else if (outcome === "budget") {
        summary.failed += 1;
        passOver(recipe.userId);
      }
    }
  }
  return summary;
}

/** Tags recipes that need it at startup and then every hour (see startSweep). */
export function startCuisineSweep(
  log: SweepLogger,
  { tagger, llm }: { tagger: CuisineTagger; llm: LlmClient },
  intervalMs = CUISINE_SWEEP_INTERVAL_MS,
): () => Promise<void> {
  return startSweep(log, {
    name: "Cuisine sweep",
    intervalMs,
    run: async (signal) => {
      const summary = await sweepCuisines({ tagger, llm, signal });
      if (summary.tagged + summary.stale + summary.failed + summary.usersOverBudget > 0) {
        log.info({ summary }, "Swept recipe cuisines");
      }
    },
  });
}
