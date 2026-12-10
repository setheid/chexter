/**
 * Cuisine tags on recipes (Phase 6 T3). After a recipe is saved, and only
 * once the save has answered, the extraction model tags its cuisine from its
 * name and ingredient names. A cuisine the user chose is theirs and is never
 * replaced, and a tag is written only for the version of the recipe it was
 * asked about: a save since (another name or other ingredients) or a cuisine
 * the user chose since wins. A call over budget leaves the recipe as it was,
 * for the hourly sweep; one that fails otherwise (refused, cut off, timed
 * out) is asked about again later, and later still after each failure in a
 * row, so a recipe the model can't tag doesn't use up its owner's budget or
 * the sweep's passes. The sweep also tags recipes saved before T3.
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

/** The wait after a first failure: half a sweep's interval, so the next pass asks again. */
const CUISINE_RETRY_FIRST_MS = CUISINE_SWEEP_INTERVAL_MS / 2;
const CUISINE_RETRY_MAX_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * How long after its `failures`th failed tag in a row a version is asked
 * about again: half an hour, doubling with each failure, at most a week. A
 * recipe the model never tags costs its owner about a dozen calls in its
 * first month and four a month after, not one a pass; after an outage, a
 * recipe waits about as long again as the outage lasted, a week at most.
 */
export function cuisineRetryDelayMs(failures: number): number {
  return Math.min(CUISINE_RETRY_MAX_MS, CUISINE_RETRY_FIRST_MS * 2 ** Math.max(0, failures - 1));
}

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

/**
 * A recipe whose cuisine the model should (re)work out at `now`: not the
 * user's, not tagged for this version, and not waiting to retry a failed tag.
 */
export function needsCuisineTag(recipe: RecipeDocument, now: Date): boolean {
  if (recipe.cuisineSource === "user") return false;
  if (recipe.cuisineRetryAt && recipe.cuisineRetryAt > now) return false;
  return recipe.cuisineInputHash === undefined || recipe.cuisineInputHash !== recipe.cuisineTaggedHash;
}

/** `needsCuisineTag` as a query. A recipe not saved since before T3 has no input hash yet. */
function needsCuisineTagFilter(now: Date): Filter<RecipeDocument> {
  return {
    cuisineSource: { $ne: "user" },
    // Never failed, or due again.
    cuisineRetryAt: { $not: { $gt: now } },
    $or: [{ cuisineInputHash: { $exists: false } }, { $expr: { $ne: ["$cuisineInputHash", "$cuisineTaggedHash"] } }],
  };
}

/**
 * The version of the recipe `hash` is for, and not the user's: what a tag, or
 * a failed one, is written onto. A recipe saved before T3 has no hash until
 * its next save writes one, so its lack is the version check.
 */
function sameVersionFilter(recipeId: ObjectId, userId: ObjectId, hash: string): Filter<RecipeDocument> {
  return {
    _id: recipeId,
    userId,
    cuisineSource: { $ne: "user" },
    $or: [{ cuisineInputHash: hash }, { cuisineInputHash: { $exists: false } }],
  };
}

/**
 * - `tagged`: the model's cuisine (or its null) is written.
 * - `stale`: the recipe changed, or the user chose a cuisine, while the model was asked; nothing written.
 * - `skipped`: nothing to do (gone, the user's, already tagged for this version, waiting to retry, or the
 *   tagger is closed), or the caller's signal aborted while the tag waited its turn.
 * - `budget`: a monthly budget is spent. `failed`: any other failure of the call, noted on the recipe
 *   (`cuisineFailures`) unless the call was stopped.
 */
export type CuisineTagOutcome = "tagged" | "stale" | "skipped" | "budget" | "failed";

export type CuisineTagger = {
  /** Tags the recipe in the background, after the user's earlier tags. A recipe already waiting isn't queued twice. */
  schedule(userId: ObjectId, recipeId: ObjectId): void;
  /**
   * Tags the recipe as it's stored when its turn comes, and says how that went
   * (the sweep). `signal` aborts the call, as stopping the sweep does, and
   * gives up waiting for the turn: the tags ahead may be the user's scheduled
   * ones, which nothing aborts until the server closes.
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
    if (!recipe || !needsCuisineTag(recipe, new Date())) return "skipped";
    const hash = recipe.cuisineInputHash ?? cuisineInputHash(recipe);

    let answer: CuisineAnswer;
    try {
      answer = (await llm.call(cuisineRequest(recipe), { userId, signal })).value;
    } catch (error) {
      if (!isLlmError(error)) throw error;
      log.info({ llmError: error.kind }, "Recipe cuisine not tagged");
      if (error.kind === "budget") return "budget";
      // A call stopped by the sweep or the server closing isn't the recipe's failure.
      if (closed || signal?.aborted) return "failed";
      // Tags run one at a time per user, so the count read above is still the stored one.
      const failures = (recipe.cuisineFailures ?? 0) + 1;
      await recipesCollection().updateOne(sameVersionFilter(recipeId, userId, hash), {
        $set: {
          cuisineInputHash: hash,
          cuisineFailures: failures,
          cuisineRetryAt: new Date(Date.now() + cuisineRetryDelayMs(failures)),
        },
      });
      return "failed";
    }

    // Only onto the version asked about, and never over the user's choice.
    const written = await recipesCollection().updateOne(sameVersionFilter(recipeId, userId, hash), {
      $set: { cuisine: answer.cuisine, cuisineSource: "model", cuisineInputHash: hash, cuisineTaggedHash: hash },
      $unset: { cuisineFailures: "", cuisineRetryAt: "" },
    });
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
      if (!signal) return inTurn(userId, () => tagNow(userId, recipeId));
      if (signal.aborted) return Promise.resolve("skipped");
      return new Promise<CuisineTagOutcome>((resolve, reject) => {
        let started = false;
        // Once it has started, its call is aborted and answers soon; until then it may wait a long time.
        const giveUp = () => {
          if (!started) resolve("skipped");
        };
        signal.addEventListener("abort", giveUp, { once: true });
        inTurn(userId, () => {
          started = true;
          return tagNow(userId, recipeId, signal);
        })
          .then(resolve, reject)
          .finally(() => signal.removeEventListener("abort", giveUp));
      });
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

export type CuisineSweepSummary = {
  tagged: number;
  stale: number;
  failed: number;
  usersOverBudget: number;
  /** The app's monthly budget is spent, which ended the pass. */
  appBudgetSpent: boolean;
};

/**
 * One pass of the cuisine sweep: the recipes that need a tag and aren't
 * waiting to retry, at most `limit` of them asked about. Those that have
 * never failed go first, so a few the model can't tag don't hold up the rest,
 * and then the longest unchanged. Each is counted against its owner's budget;
 * a user whose budget is spent is passed over for the rest of the pass, so
 * they don't hold up anyone else's, and once the app's is spent the pass
 * ends. A recipe that fails waits to be asked again (cuisineRetryDelayMs).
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
  const summary: CuisineSweepSummary = { tagged: 0, stale: 0, failed: 0, usersOverBudget: 0, appBudgetSpent: false };
  const asked: ObjectId[] = [];
  const overBudget: ObjectId[] = [];
  const isOverBudget = (userId: ObjectId) => overBudget.some((id) => id.equals(userId));
  const passOver = (userId: ObjectId) => {
    overBudget.push(userId);
    summary.usersOverBudget += 1;
  };
  const filter = needsCuisineTagFilter(new Date());

  while (asked.length < limit && !signal?.aborted && !summary.appBudgetSpent) {
    const batch = await recipesCollection()
      .find(
        { ...filter, _id: { $nin: asked }, userId: { $nin: overBudget } },
        { projection: { _id: 1, userId: 1, name: 1, ingredients: 1 } },
      )
      // An absent count sorts first.
      .sort({ cuisineFailures: 1, updatedAt: 1, _id: 1 })
      .limit(limit - asked.length)
      .toArray();
    if (batch.length === 0) break;

    for (const recipe of batch) {
      if (signal?.aborted || asked.length >= limit) break;
      if (isOverBudget(recipe.userId)) continue;
      const budget = await llm.budgetLeft(recipe.userId, tagger.worstCaseMicros(recipe));
      if (!budget.ok && budget.cap === "app") {
        // Every user's call would be refused: each recipe's worst case is much the same.
        summary.appBudgetSpent = true;
        break;
      }
      if (!budget.ok) {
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
      if (summary.tagged + summary.stale + summary.failed + summary.usersOverBudget > 0 || summary.appBudgetSpent) {
        log.info({ summary }, "Swept recipe cuisines");
      }
    },
  });
}
