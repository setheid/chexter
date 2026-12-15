/**
 * Meal ideas (Phase 6 T6): writing a batch, reading the current one, and the
 * user's feedback on its ideas.
 *
 * A batch is asked for by `POST /api/meal-ideas` and written in the
 * background of that request: the route answers 202 with the batch `writing`,
 * and the screen polls `GET /api/meal-ideas` until it's `ready` or `failed`.
 * Writing it:
 * 1. Context: the user's own data (profile, recipes, plans, purchases,
 *    earlier ideas and the feedback on them, learned tastes).
 * 2. Sales, when IDEAS_SALE_CONTEXT is on: `saleItemsFor` (T4), as item keys.
 * 3. Write: the `ideas` call on the generation model.
 * 4. Check: `checkDraft` and the week's dish check; what fails goes back with
 *    its reasons (`ideasRevision`), at most twice, and the batch keeps what
 *    passes.
 * 5. Order: the close ideas by anchors, then by learned weight; the new last.
 * 6. Save it `ready`, with its cost.
 *
 * A user has at most `IDEA_BATCHES_PER_WEEK` batches a week (Monday 00:00
 * UTC), failed ones aside, and one being written at a time. Nothing about a
 * batch is logged but counts, statuses and costs: never a title, an item or
 * a prompt.
 */
import { randomUUID } from "node:crypto";

import type { FastifyBaseLogger } from "fastify";
import { ObjectId } from "mongodb";

import { cuisineLabel } from "@todo-app/shared/cuisine-labels";
import { describeRule, productTypeLabel } from "@todo-app/shared/describe-rule";
import {
  checkDraft,
  IDEA_BATCH_DAYS,
  IDEA_BATCHES_PER_WEEK,
  IDEA_TITLE_MAX_LENGTH,
  IDEA_TRAIT_MAX_LENGTH,
  IDEAS_CLOSE,
  IDEAS_PER_BATCH,
  ideasOutputSchema,
  ideaWeekStart,
  mealIdeaSchema,
  nextIdeaWeekStart,
  NEVER_SUGGEST_MAX,
  explorationSeed,
  selectExplorationTerms,
  type DraftCheckCode,
  type IdeaDraft,
  type IdeaFeedbackRequest,
  type IdeaKind,
  type IdeaRef,
  type IdeasOutput,
  type MealIdea,
  type MealIdeaBatch,
  type MealIdeasResponse,
  type NeverSuggestEntry,
  type SaleContext,
} from "@todo-app/shared/meal-ideas";
import { RECIPE_NAME_MAX_LENGTH, type MealPlanEntry, type Recipe } from "@todo-app/shared";
import type { ItemSetting } from "@todo-app/shared/item-settings";
import type { Profile } from "@todo-app/shared/profile";
import type { PurchaseItem } from "@todo-app/shared/purchases";
import {
  familiarity,
  learnedTastes,
  mainIngredients,
  recipeTraits,
  repeatedDishReason,
  tasteLabel,
  type RecentDish,
  type Taste,
  type TasteSignal,
  type Traits,
} from "@todo-app/shared/tastes";

import {
  mealIdeaBatchesCollection,
  profilesCollection,
  type MealIdeaBatchDocument,
  type MealIdeaDocument,
} from "../../db/collections";
import { isLlmError, type LlmClient, type LlmRequest } from "../../lib/adapters/llm";
import { refuseField, type FieldRefusal } from "../../lib/http";
import { isDuplicateKeyError } from "../../lib/mongo-errors";
import type { OnSkipped } from "../../lib/stored-documents";
import { listItemSettings } from "../items/service";
import type { SaleChecks } from "../kroger/sale-checks";
import { listMealPlanEntries } from "../meal-plans/service";
import { getProfile } from "../profile/service";
import { topStaples } from "../purchases/ledger";
import { listPurchaseItems } from "../purchases/service";
import { listRecipes } from "../recipes/service";
import {
  IDEAS_SYSTEM_PROMPT,
  ideasPromptText,
  PROMPT_VERSION,
  REVISION_SYSTEM_PROMPT,
  revisionPromptText,
  type DraftToFix,
  type IdeaPromptContext,
} from "./prompts";

// ---------------------------------------------------------------------------
// Limits

/** Three dinners with their lines and steps are a few thousand tokens; the rest is room for thinking. */
export const IDEAS_MAX_TOKENS = 12_000;
const IDEAS_TIMEOUT_MS = 90_000;
const REVISION_TIMEOUT_MS = 60_000;
/** Rounds of fixing a draft that failed its check (open question 4). */
export const IDEA_REVISIONS_MAX = 2;
/** A batch still `writing` this long after it started is read as failed: the server restarted. */
export const WRITING_STALE_MS = 5 * 60 * 1000;

const SERVINGS_FALLBACK = 4;
const TASTES_PER_KIND_IN_PROMPT = 8;
const STAPLES_IN_PROMPT = 15;
const SAVED_RECIPES_IN_PROMPT = 200;
const PLANNED_LATELY_DAYS = 28;
const EARLIER_BATCHES_MIN = 4;
const SALE_ITEMS_YOURS_MAX = 12;
const SALE_ITEMS_NEW_MAX = 6;

// ---------------------------------------------------------------------------
// What the screen is told

export const IDEAS_WRITING_MESSAGE = "Ideas are still being written";
export const IDEAS_FAILED_MESSAGE = "Ideas couldn't be written right now";
export const IDEAS_WEEK_SPENT_MESSAGE = "You've had this week's new ideas. More on Monday.";
export const NEVER_SUGGEST_FULL_MESSAGE = `You can have up to ${NEVER_SUGGEST_MAX} things on the never-suggest list. Remove one in Preferences first.`;

/** "January 1", for a budget that resets on "2027-01-01" (UTC). */
function resetDay(resetsOn: string): string {
  return new Date(`${resetsOn}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function ideasBudgetMessage(resetsOn: string): string {
  return `This month's meal ideas are used up. They come back on ${resetDay(resetsOn)}.`;
}

// ---------------------------------------------------------------------------
// The calls

export function ideasRequest(context: IdeaPromptContext): LlmRequest<IdeasOutput> {
  return {
    kind: "ideas",
    tier: "generation",
    system: IDEAS_SYSTEM_PROMPT,
    content: [{ type: "text", text: ideasPromptText(context) }],
    schema: ideasOutputSchema,
    maxTokens: IDEAS_MAX_TOKENS,
    effort: "medium",
    timeoutMs: IDEAS_TIMEOUT_MS,
  };
}

export function revisionRequest(context: IdeaPromptContext, drafts: readonly DraftToFix[]): LlmRequest<IdeasOutput> {
  return {
    kind: "ideasRevision",
    tier: "generation",
    system: REVISION_SYSTEM_PROMPT,
    content: [{ type: "text", text: revisionPromptText(context, drafts) }],
    schema: ideasOutputSchema,
    maxTokens: IDEAS_MAX_TOKENS,
    effort: "medium",
    timeoutMs: REVISION_TIMEOUT_MS,
  };
}

/**
 * The largest context the writer sends, near enough: every list at its cap,
 * every name as long as its limit allows (a recipe's name, an idea's title,
 * an item key at twice an ingredient name's length). For the up-front budget
 * check, before anything is read, so a batch it lets start can't be refused
 * for budget after its writing call is paid for.
 */
function largestContext(): IdeaPromptContext {
  const names = (count: number, length: number) => Array.from({ length: count }, () => "x".repeat(length));
  const itemKeys = (count: number) => names(count, IDEA_TRAIT_MAX_LENGTH);
  return {
    servings: 20,
    weeknightMinutes: 240,
    rules: names(100, 120),
    likes: itemKeys(TASTES_PER_KIND_IN_PROMPT * 3),
    dislikes: itemKeys(TASTES_PER_KIND_IN_PROMPT * 3),
    neverSuggest: itemKeys(NEVER_SUGGEST_MAX),
    staples: itemKeys(STAPLES_IN_PROMPT),
    savedRecipes: names(SAVED_RECIPES_IN_PROMPT, RECIPE_NAME_MAX_LENGTH),
    plannedLately: names(56, RECIPE_NAME_MAX_LENGTH),
    earlierIdeas: names(
      IDEAS_PER_BATCH * IDEA_BATCHES_PER_WEEK + IDEAS_PER_BATCH * EARLIER_BATCHES_MIN,
      IDEA_TITLE_MAX_LENGTH,
    ).map((title) => ({ title, feedback: `Not for me: the ${"x".repeat(IDEA_TRAIT_MAX_LENGTH)}` })),
    sales: {
      yours: itemKeys(SALE_ITEMS_YOURS_MAX),
      newItems: itemKeys(SALE_ITEMS_NEW_MAX),
      usedThisWeek: itemKeys(IDEAS_PER_BATCH * IDEA_BATCHES_PER_WEEK),
    },
    tryThisWeek: itemKeys(10),
  };
}

/**
 * The worst case of a whole batch, in micro-dollars: the writing call and
 * every revision, the drafts to fix as long as the writing call's answer can
 * be. A batch is refused up front when this doesn't fit the budget.
 */
export function batchWorstCaseMicros(llm: LlmClient): number {
  const context = largestContext();
  const longest: DraftToFix = {
    draft: {
      title: "x".repeat(IDEAS_MAX_TOKENS * 3),
      description: "",
      cuisine: "american",
      kind: "close",
      totalMinutes: 30,
      servings: 4,
      ingredients: [],
      steps: [],
      anchors: [],
      why: "",
    },
    reasons: [],
  };
  return (
    llm.worstCaseMicros(ideasRequest(context)) +
    IDEA_REVISIONS_MAX * llm.worstCaseMicros(revisionRequest(context, [longest]))
  );
}

// ---------------------------------------------------------------------------
// Tastes

/**
 * Everything the user has done that says what they like, for `learnedTastes`
 * (T2): meals planned, recipes saved, ideas saved, and feedback on ideas. A
 * recipe saved from an idea is one `ideaSaved`, not also a `recipeSaved`.
 * Shared with Preferences' learned section (T9).
 */
export function tasteSignals({
  recipes,
  entries,
  batches,
  settings,
}: {
  recipes: readonly Recipe[];
  entries: readonly MealPlanEntry[];
  batches: readonly MealIdeaBatchDocument[];
  settings: readonly ItemSetting[];
}): TasteSignal[] {
  const traitsOf = new Map(recipes.map((recipe) => [recipe.id, recipeTraits(recipe, settings)]));
  const savedFromIdeas = new Set<string>();
  const signals: TasteSignal[] = [];

  for (const batch of batches) {
    for (const idea of batch.ideas) {
      const traits = recipeTraits(idea, settings);
      if (idea.savedRecipeId) {
        const recipeId = idea.savedRecipeId.toHexString();
        savedFromIdeas.add(recipeId);
        const recipe = recipes.find((candidate) => candidate.id === recipeId);
        signals.push({ kind: "ideaSaved", at: recipe?.createdAt ?? batch.createdAt, traits });
      }
      const feedback = idea.feedback;
      if (feedback?.kind === "moreLikeThis") {
        signals.push({ kind: "moreLikeThis", at: feedback.at, traits });
      } else if (feedback?.kind === "notForMe") {
        const reason = feedback.reason;
        if (reason === "ingredient" || reason === "cuisine" || reason === "tooLong" || reason === "other") {
          signals.push({ kind: "notForMe", at: feedback.at, traits, reason, trait: feedback.trait });
        }
      }
    }
  }
  for (const recipe of recipes) {
    if (savedFromIdeas.has(recipe.id)) continue;
    signals.push({ kind: "recipeSaved", at: recipe.createdAt, traits: traitsOf.get(recipe.id)! });
  }
  for (const entry of entries) {
    const traits = traitsOf.get(entry.recipeId);
    if (traits) signals.push({ kind: "planned", at: entry.createdAt, traits });
  }
  return signals;
}

/** The top `n` of each kind, strongest first, as the prompt says them. */
function tasteWords(tastes: readonly Taste[], n: number): string[] {
  const counts = new Map<string, number>();
  return tastes.flatMap((taste) => {
    const count = counts.get(taste.kind) ?? 0;
    counts.set(taste.kind, count + 1);
    if (count >= n) return [];
    return [taste.kind === "cuisine" ? `${tasteLabel(taste)} dishes` : tasteLabel(taste)];
  });
}

/** What the user said about an idea, as the prompt says it. */
function feedbackWords(idea: MealIdeaDocument): string | null {
  if (idea.savedRecipeId) return "Saved as a recipe";
  const feedback = idea.feedback;
  if (!feedback) return null;
  if (feedback.kind === "moreLikeThis") return "More like this";
  switch (feedback.reason) {
    case "ingredient":
      return `Not for me: the ${feedback.trait ?? "ingredient"}`;
    case "cuisine":
      return `Not for me: ${feedback.trait ? cuisineLabel(feedback.trait) : "the"} cuisine`;
    case "tooLong":
      return "Not for me: takes too long";
    default:
      return "Not for me";
  }
}

function neverSuggestWords(entry: NeverSuggestEntry): string {
  return entry.kind === "cuisine" ? `${cuisineLabel(entry.key)} dishes` : entry.key;
}

// ---------------------------------------------------------------------------
// Reading batches

/** A batch as the screen reads it now: a `writing` batch past `WRITING_STALE_MS` has failed. */
function statusNow(batch: Pick<MealIdeaBatchDocument, "status" | "createdAt">, now: Date): MealIdeaBatch["status"] {
  if (batch.status === "writing" && now.getTime() - batch.createdAt.getTime() >= WRITING_STALE_MS) return "failed";
  return batch.status;
}

/** The filter for a user's batches that count against this week's allowance: started this week, and not failed. */
function countingThisWeek(userId: ObjectId, now: Date) {
  return {
    userId,
    createdAt: { $gte: ideaWeekStart(now) },
    $or: [
      { status: "ready" as const },
      { status: "writing" as const, createdAt: { $gt: new Date(now.getTime() - WRITING_STALE_MS) } },
    ],
  };
}

/** How many more batches the user may have this week, and when "New ideas" comes back once none are left. */
async function weekAllowance(userId: ObjectId, now: Date): Promise<{ left: number; nextAllowedAt: Date | null }> {
  const used = await mealIdeaBatchesCollection().countDocuments(countingThisWeek(userId, now), {
    limit: IDEA_BATCHES_PER_WEEK,
  });
  const left = Math.max(0, IDEA_BATCHES_PER_WEEK - used);
  return { left, nextAllowedAt: left > 0 ? null : nextIdeaWeekStart(now) };
}

/** What an idea's answer works out on read, from the user's settings and purchases. */
type ReadOf = (idea: MealIdeaDocument) => Pick<MealIdea, "familiarity" | "mainIngredients">;

function mapIdea(idea: MealIdeaDocument, readOf: ReadOf): MealIdea {
  return mealIdeaSchema.parse({
    id: idea.id,
    title: idea.title,
    description: idea.description,
    cuisine: idea.cuisine,
    kind: idea.kind,
    totalMinutes: idea.totalMinutes,
    servings: idea.servings,
    ingredients: idea.ingredients.map(({ name, quantity, storeQuantity, bulk }) => ({
      name,
      quantity,
      storeQuantity,
      bulk,
    })),
    steps: idea.steps,
    anchors: idea.anchors,
    why: idea.why,
    ...readOf(idea),
    feedback: idea.feedback ? { ...idea.feedback, at: idea.feedback.at.toISOString() } : null,
    savedRecipeId: idea.savedRecipeId?.toHexString() ?? null,
  });
}

/** What the screen needs to work out an idea's familiarity and main ingredients: the user's settings and purchases. */
type ReadInputs = { settings: readonly ItemSetting[]; purchaseItems: readonly PurchaseItem[] };

function readFor({ settings, purchaseItems }: ReadInputs, now: Date): ReadOf {
  return (idea) => ({
    familiarity: familiarity(recipeTraits(idea, settings), purchaseItems, now),
    mainIngredients: mainIngredients(idea, settings),
  });
}

const NOTHING_READ: ReadOf = () => ({ familiarity: { bought: 0, of: 0 }, mainIngredients: [] });

function mapBatch(
  batch: MealIdeaBatchDocument,
  allowance: { left: number; nextAllowedAt: Date | null },
  readOf: ReadOf,
  now: Date,
): MealIdeaBatch {
  const status = statusNow(batch, now);
  return {
    id: batch._id.toHexString(),
    status,
    createdAt: batch.createdAt.toISOString(),
    expiresAt: batch.expiresAt.toISOString(),
    refreshesLeft: allowance.left,
    nextAllowedAt: allowance.nextAllowedAt?.toISOString() ?? null,
    saleContext: batch.saleContext,
    ideas: status === "ready" ? batch.ideas.map((idea) => mapIdea(idea, readOf)) : [],
    failure: status === "failed" ? (batch.failure ?? IDEAS_FAILED_MESSAGE) : null,
  };
}

/** The newest batch that hasn't expired, if any; with `ready`, the newest ready one. */
function currentBatch(userId: ObjectId, now: Date, ready = false): Promise<MealIdeaBatchDocument | null> {
  // Ids break a tie: two batches started in the same millisecond, newest last made.
  return mealIdeaBatchesCollection().findOne(
    { userId, expiresAt: { $gt: now }, ...(ready ? { status: "ready" as const } : {}) },
    { sort: { createdAt: -1, _id: -1 } },
  );
}

/** An idea as recipe-deals marks it (T6): recipe-shaped, its lines' ids their places. */
export type IdeaForMarks = {
  id: string;
  name: string;
  updatedAt: string;
  ingredients: { id: string; name: string; bulk: boolean }[];
  /** Its anchors, searched first. */
  anchors: string[];
};

/**
 * The newest ready batch's ideas the user hasn't passed on, for recipe-deals'
 * marks: those the screen shows, so a refresh that failed, or one still being
 * written, leaves the ideas before it marked.
 */
export async function ideasForMarks(userId: ObjectId, now: Date): Promise<IdeaForMarks[]> {
  const batch = await currentBatch(userId, now, true);
  if (!batch) return [];
  return batch.ideas
    .filter((idea) => idea.feedback?.kind !== "notForMe")
    .map((idea) => ({
      id: idea.id,
      name: idea.title,
      updatedAt: batch.createdAt.toISOString(),
      ingredients: idea.ingredients.map((line, index) => ({ id: String(index), name: line.name, bulk: line.bulk })),
      anchors: idea.anchors,
    }));
}

// ---------------------------------------------------------------------------
// The never-suggest list

/**
 * Adds `entry` to the user's never-suggest list, creating the profile if
 * there is none. One already there is left as it is; past
 * `NEVER_SUGGEST_MAX`, nothing is added and the answer is `full`.
 *
 * As `dismissRecurrence` does, a stored value that isn't a list is replaced,
 * since the profile's reader skips it whole. Only readable entries count
 * toward the cap: the reader skips the others, so the user can neither see
 * nor remove them. One write, so two at once can't pass the cap.
 */
export async function addNeverSuggest(userId: ObjectId, entry: NeverSuggestEntry): Promise<"added" | "full"> {
  // In a pipeline a string starting with "$" is a field path or variable, so the entry goes in as a literal.
  const value = { $literal: { kind: entry.kind, key: entry.key } };
  const now = new Date();
  const list = { $cond: [{ $isArray: "$neverSuggest" }, "$neverSuggest", []] };
  // Near enough the reader's schema (`neverSuggestEntrySchema`), for counting toward the cap.
  const readable = {
    $filter: {
      input: "$$list",
      cond: {
        $and: [{ $in: ["$$this.kind", ["ingredient", "cuisine"]] }, { $eq: [{ $type: "$$this.key" }, "string"] }],
      },
    },
  };
  const write = () =>
    profilesCollection().updateOne(
      { userId },
      [
        {
          $set: {
            neverSuggest: {
              $let: {
                vars: { list },
                in: {
                  $cond: [
                    {
                      $and: [{ $not: [{ $in: [value, "$$list"] }] }, { $lt: [{ $size: readable }, NEVER_SUGGEST_MAX] }],
                    },
                    { $concatArrays: ["$$list", [value]] },
                    "$$list",
                  ],
                },
              },
            },
            createdAt: { $ifNull: ["$createdAt", now] },
          },
        },
      ],
      { upsert: true },
    );
  try {
    await write();
  } catch (error) {
    // Two first saves at once: the profile exists now, so the retry updates it.
    if (!isDuplicateKeyError(error)) throw error;
    await write();
  }
  // Already there, added now or before (at the cap or not), or left out of a full list.
  const saved = await profilesCollection().findOne(
    { userId, neverSuggest: { $elemMatch: { kind: entry.kind, key: entry.key } } },
    { projection: { _id: 1 } },
  );
  return saved ? "added" : "full";
}

// ---------------------------------------------------------------------------
// The service

export type MealIdeasOptions = {
  llm: LlmClient;
  saleChecks: SaleChecks;
  log: FastifyBaseLogger;
  /** Whether the prompt names the store's sales (IDEAS_SALE_CONTEXT). */
  saleContext: boolean;
  /** The clock batches and weeks are judged by; the system's by default. A test seam. */
  now?: () => Date;
};

/** Why a new batch can't be written now, as the route answers it. */
export type IdeasRefusal =
  { status: 409; message: string } | { status: 429; message: string; retryAfterSeconds?: number };

export type FeedbackResult = MealIdea | "not-found" | "never-full" | FieldRefusal;

export type MealIdeas = {
  /** Takes the user's one writing slot; false when a batch of theirs is already being written here. */
  reserve(userId: ObjectId): boolean;
  /** Lets go of a slot `reserve` took, when no batch was started with it. */
  release(userId: ObjectId): void;
  /** What stops a new batch now, beyond the slot: one being written, the week's allowance, or the budget. */
  refusal(userId: ObjectId): Promise<IdeasRefusal | null>;
  /** Saves a `writing` batch and writes it in the background; the reserved slot goes with it. */
  start(userId: ObjectId, log: FastifyBaseLogger): Promise<MealIdeaBatch>;
  read(userId: ObjectId, onSkipped: OnSkipped): Promise<MealIdeasResponse>;
  feedback(userId: ObjectId, ref: IdeaRef, request: IdeaFeedbackRequest, onSkipped: OnSkipped): Promise<FeedbackResult>;
  /** Aborts the batches being written, which end `failed`, and any started after. */
  close(): void;
  /** Settles once every batch being written has been saved. */
  idle(): Promise<void>;
};

/** One draft through the checks: where it is, the kind the batch needs it to be, and each round that refused it. */
type Candidate = {
  draft: IdeaDraft;
  kind: IdeaKind;
  checks: { round: number; reasons: string[]; codes: DraftCheckCode[] }[];
  anchors: string[] | null;
};

/**
 * The kind each draft must be for the batch to be two close and one new, in
 * the model's order: its own while the batch needs more of it, else the
 * other. A draft is checked as that kind, so a batch never keeps three close
 * ideas or two new ones, and a revision that changes a draft's kind is sent
 * back.
 */
export function batchKinds(drafts: readonly Pick<IdeaDraft, "kind">[]): IdeaKind[] {
  const left: Record<IdeaKind, number> = { close: IDEAS_CLOSE, new: IDEAS_PER_BATCH - IDEAS_CLOSE };
  const own = drafts.map(({ kind }) => {
    if (left[kind] === 0) return null;
    left[kind] -= 1;
    return kind;
  });
  return own.map((kind, index) => {
    if (kind) return kind;
    const other: IdeaKind = drafts[index].kind === "close" ? "new" : "close";
    if (left[other] === 0) return drafts[index].kind;
    left[other] -= 1;
    return other;
  });
}

/** Why a draft of the wrong kind fails, as the revision prompt quotes it. */
function kindReason(kind: IdeaKind): string {
  return kind === "close"
    ? 'The batch already has its new idea: make this one close to home, built from what the household already cooks and buys, with kind "close".'
    : 'The batch already has its two close ideas: make this the new idea, built around something they don\'t cook, with kind "new".';
}

/** How many times each check failed, over every round and every draft (dropped ones included): for the log. */
function countFailures(candidates: readonly Candidate[]): Partial<Record<DraftCheckCode, number>> {
  const counts: Partial<Record<DraftCheckCode, number>> = {};
  for (const code of candidates.flatMap((candidate) => candidate.checks.flatMap((check) => check.codes))) {
    counts[code] = (counts[code] ?? 0) + 1;
  }
  return counts;
}

export function createMealIdeas(options: MealIdeasOptions): MealIdeas {
  const { llm, saleChecks } = options;
  const now = options.now ?? (() => new Date());
  const worstCase = batchWorstCaseMicros(llm);
  const slots = new Set<string>();
  const jobs = new Set<Promise<void>>();
  const controllers = new Set<AbortController>();
  let closed = false;

  async function budgetCheck(userId: ObjectId) {
    try {
      return await llm.budgetLeft(userId, worstCase);
    } catch (error) {
      // The month's spending couldn't be read: the calls themselves check again.
      if (!isLlmError(error)) throw error;
      return null;
    }
  }

  async function refusal(userId: ObjectId): Promise<IdeasRefusal | null> {
    const at = now();
    const writing = await mealIdeaBatchesCollection().findOne(
      { userId, status: "writing", createdAt: { $gt: new Date(at.getTime() - WRITING_STALE_MS) } },
      { projection: { _id: 1 } },
    );
    if (writing) return { status: 409, message: IDEAS_WRITING_MESSAGE };
    const allowance = await weekAllowance(userId, at);
    if (allowance.left === 0) {
      const seconds = Math.ceil((nextIdeaWeekStart(at).getTime() - at.getTime()) / 1000);
      return { status: 429, message: IDEAS_WEEK_SPENT_MESSAGE, retryAfterSeconds: Math.max(1, seconds) };
    }
    const budget = await budgetCheck(userId);
    if (budget && !budget.ok) return { status: 429, message: ideasBudgetMessage(budget.resetsOn) };
    return null;
  }

  async function start(userId: ObjectId, log: FastifyBaseLogger): Promise<MealIdeaBatch> {
    const key = userId.toHexString();
    const createdAt = now();
    const batch: MealIdeaBatchDocument = {
      _id: new ObjectId(),
      userId,
      status: "writing",
      createdAt,
      expiresAt: new Date(createdAt.getTime() + IDEA_BATCH_DAYS * 24 * 60 * 60 * 1000),
      promptVersion: PROMPT_VERSION,
      saleContext: "off",
      explorationItems: [],
      ideas: [],
      failure: null,
      costMicros: 0,
    };
    try {
      await mealIdeaBatchesCollection().insertOne(batch);
    } catch (error) {
      slots.delete(key);
      throw error;
    }
    const controller = new AbortController();
    if (closed) controller.abort();
    controllers.add(controller);
    const job = write(batch, controller.signal, log).finally(() => {
      controllers.delete(controller);
      slots.delete(key);
      jobs.delete(job);
    });
    jobs.add(job);
    const allowance = await weekAllowance(userId, createdAt);
    return mapBatch(batch, allowance, NOTHING_READ, createdAt);
  }

  /** Writes `batch` and saves how it ended. Never throws: a failure is saved on the batch. */
  async function write(batch: MealIdeaBatchDocument, signal: AbortSignal, log: FastifyBaseLogger): Promise<void> {
    const startedAt = performance.now();
    let costMicros = 0;
    const call = async (request: LlmRequest<IdeasOutput>) => {
      try {
        const result = await llm.call(request, { userId: batch.userId, signal });
        costMicros += result.costMicros;
        return result.value;
      } catch (error) {
        // A call that reached the model is metered whether or not it answered.
        if (isLlmError(error)) costMicros += error.costMicros;
        throw error;
      }
    };
    try {
      const outcome = await writeIdeas(batch, call, log);
      if (outcome.ideas.length === 0) {
        await finish(batch, { status: "failed", failure: IDEAS_FAILED_MESSAGE, costMicros, ...outcome });
        log.warn(
          { costMicros, revisions: outcome.revisions, checkFailures: outcome.checkFailures },
          "Meal ideas failed every check",
        );
        return;
      }
      await finish(batch, { status: "ready", failure: null, costMicros, ...outcome });
      log.info(
        {
          ideas: outcome.ideas.length,
          revisions: outcome.revisions,
          revised: outcome.ideas.filter((idea) => idea.checks.length > 0).length,
          dropped: outcome.dropped,
          // Codes and counts only (`DRAFT_CHECK_LABELS`): never the model's text.
          checkFailures: outcome.checkFailures,
          saleContext: outcome.saleContext,
          costMicros,
          ms: Math.round(performance.now() - startedAt),
        },
        "Meal ideas written",
      );
    } catch (error) {
      const failure =
        isLlmError(error, "budget") && error.resetsOn ? ideasBudgetMessage(error.resetsOn) : IDEAS_FAILED_MESSAGE;
      if (isLlmError(error)) {
        log.warn({ llmError: error.kind, costMicros }, "Meal ideas not written");
      } else {
        log.error({ err: error }, "Meal ideas not written");
      }
      try {
        await finish(batch, { status: "failed", failure, costMicros });
      } catch (saveError) {
        // Mongo is gone (the server closing): the batch reads as failed once it's stale.
        log.error({ err: saveError }, "A failed batch of meal ideas couldn't be saved");
      }
    }
  }

  async function finish(
    batch: MealIdeaBatchDocument,
    outcome: Pick<MealIdeaBatchDocument, "status" | "failure" | "costMicros"> &
      Partial<Pick<MealIdeaBatchDocument, "ideas" | "saleContext" | "explorationItems">>,
  ): Promise<void> {
    const { status, failure, costMicros, ideas, saleContext, explorationItems } = outcome;
    await mealIdeaBatchesCollection().updateOne(
      { _id: batch._id, userId: batch.userId },
      {
        $set: {
          status,
          failure,
          costMicros,
          ...(ideas ? { ideas } : {}),
          ...(saleContext ? { saleContext } : {}),
          ...(explorationItems ? { explorationItems } : {}),
        },
      },
    );
  }

  /** Steps 1 to 5: the ideas that passed, ordered, and what it took. */
  async function writeIdeas(
    batch: MealIdeaBatchDocument,
    call: (request: LlmRequest<IdeasOutput>) => Promise<IdeasOutput>,
    log: FastifyBaseLogger,
  ): Promise<{
    ideas: MealIdeaDocument[];
    saleContext: SaleContext;
    explorationItems: string[];
    revisions: number;
    dropped: number;
    checkFailures: Partial<Record<DraftCheckCode, number>>;
  }> {
    const { userId } = batch;
    const at = batch.createdAt;
    const weekStart = ideaWeekStart(at);
    const onSkipped: OnSkipped = ({ kind, id, error }) =>
      log.warn({ kind, id, err: error }, `Left a stored ${kind} that fails its schema out of meal ideas`);

    // 1. Context.
    const [profile, recipes, settings, purchaseItems, entries, batches] = await Promise.all([
      getProfile(userId, onSkipped),
      listRecipes(userId, onSkipped),
      listItemSettings(userId, onSkipped),
      listPurchaseItems(userId, onSkipped),
      listMealPlanEntries(userId, onSkipped),
      mealIdeaBatchesCollection()
        .find({ userId, _id: { $ne: batch._id } })
        .sort({ createdAt: -1, _id: -1 })
        .toArray(),
    ]);
    const ready = batches.filter((earlier) => earlier.status === "ready");
    const thisWeek = ready.filter((earlier) => earlier.createdAt >= weekStart);
    const earlierBatches = thisWeek.length >= EARLIER_BATCHES_MIN ? thisWeek : ready.slice(0, EARLIER_BATCHES_MIN);
    const weekIdeas = thisWeek.flatMap((earlier) => earlier.ideas);
    const tastes = learnedTastes({ signals: tasteSignals({ recipes, entries, batches, settings }), now: at });

    // 2. Sales.
    let saleContext: SaleContext = "off";
    let yours: string[] = [];
    let newItems: string[] = [];
    if (options.saleContext) {
      const sales = await saleChecks.saleItemsFor(userId, { exploration: true, log });
      if (sales.status === "ok") {
        saleContext = "sales";
        const used = new Set(weekIdeas.flatMap((idea) => idea.anchors));
        yours = [...sales.yours.filter((item) => !used.has(item)), ...sales.yours.filter((item) => used.has(item))];
        yours = yours.slice(0, SALE_ITEMS_YOURS_MAX);
        newItems = sales.exploration.slice(0, SALE_ITEMS_NEW_MAX);
      } else if (sales.status === "noStore") {
        saleContext = "noStore";
      }
    }

    const context = promptContext({
      profile,
      recipes,
      purchaseItems,
      settings,
      entries,
      tastes,
      earlierBatches,
      weekIdeas,
      sales: saleContext === "sales" ? { yours, newItems } : null,
      userId,
      at,
    });

    // 3 and 4. Write, then check, and fix what fails.
    const draftContext = {
      saleItems: yours,
      explorationItems: newItems,
      neverSuggest: profile.neverSuggest,
      timeBudgetMinutes: profile.weeknightTimeBudgetMinutes,
      savedTitles: recipes.map((recipe) => recipe.name),
      recentTitles: earlierBatches.flatMap((earlier) => earlier.ideas.map((idea) => idea.title)),
      settings,
    };
    const weekDishes: RecentDish[] = weekIdeas.map((idea) => ({
      title: idea.title,
      traits: recipeTraits(idea, settings),
    }));

    const written = await call(ideasRequest(context));
    const kinds = batchKinds(written.ideas);
    const candidates: Candidate[] = written.ideas.map((draft, index) => ({
      draft,
      kind: kinds[index],
      checks: [],
      anchors: null,
    }));
    let revisions = 0;
    for (let round = 1; ; round += 1) {
      // Each draft is checked against the week's ideas and this batch's that have passed, so two in one batch
      // aren't the same dish either.
      const failing: { candidate: Candidate; reasons: string[] }[] = [];
      for (const candidate of candidates) {
        if (candidate.anchors) continue;
        const passed = candidates.filter((other) => other.anchors);
        // Checked as the kind the batch needs, so its sale reasons agree with the kind reason below.
        const check = checkDraft(
          { ...candidate.draft, kind: candidate.kind },
          {
            ...draftContext,
            recentTitles: [...draftContext.recentTitles, ...passed.map((other) => other.draft.title)],
          },
        );
        const reasons = check.ok ? [] : [...check.reasons];
        const codes: DraftCheckCode[] = check.ok ? [] : [...check.codes];
        const repeat = repeatedDishReason(recipeTraits(candidate.draft, settings), [
          ...weekDishes,
          ...passed.map((other) => ({ title: other.draft.title, traits: recipeTraits(other.draft, settings) })),
        ]);
        if (repeat) {
          reasons.push(repeat);
          codes.push("sameDish");
        }
        if (candidate.draft.kind !== candidate.kind) {
          reasons.push(kindReason(candidate.kind));
          codes.push("kinds");
        }
        if (check.ok && reasons.length === 0) {
          candidate.anchors = check.anchors;
        } else {
          candidate.checks.push({ round, reasons, codes });
          failing.push({ candidate, reasons });
        }
      }
      if (failing.length === 0 || round > IDEA_REVISIONS_MAX) break;
      revisions += 1;
      let revised: IdeasOutput;
      try {
        revised = await call(
          revisionRequest(
            context,
            failing.map(({ candidate, reasons }) => ({ draft: candidate.draft, reasons })),
          ),
        );
      } catch (error) {
        // The drafts being fixed are dropped; what passed is kept. A budget refusal or the server closing ends
        // the batch as any failed call does.
        if (isLlmError(error) && (error.kind === "invalid" || error.kind === "refused")) {
          log.warn({ llmError: error.kind }, "A meal idea revision failed");
          break;
        }
        throw error;
      }
      failing.forEach(({ candidate }, index) => {
        const draft = revised.ideas[index];
        // A draft whose kind the model changed from the one asked for fails its next check (`kinds`).
        if (draft) candidate.draft = draft;
      });
    }

    // 5. Order: the close ideas by anchors, then by learned weight; the new last.
    const weightOf = new Map(
      [...tastes.likes, ...tastes.dislikes].map((taste) => [`${taste.kind}:${taste.key}`, taste.weight]),
    );
    const weight = (traits: Traits) =>
      [
        ...traits.ingredients.map((key) => `ingredient:${key}`),
        ...traits.proteins.map((key) => `protein:${key}`),
        ...(traits.cuisine ? [`cuisine:${traits.cuisine}`] : []),
      ].reduce((sum, key) => sum + (weightOf.get(key) ?? 0), 0);
    const passed = candidates
      .filter((candidate): candidate is Candidate & { anchors: string[] } => candidate.anchors !== null)
      .map((candidate) => ({ ...candidate, weight: weight(recipeTraits(candidate.draft, settings)) }))
      .sort(
        (a, b) =>
          (a.draft.kind === "new" ? 1 : 0) - (b.draft.kind === "new" ? 1 : 0) ||
          b.anchors.length - a.anchors.length ||
          b.weight - a.weight,
      )
      .slice(0, IDEAS_PER_BATCH);

    return {
      ideas: passed.map(({ draft, anchors, checks }) => ({
        id: randomUUID(),
        ...draft,
        anchors,
        checks,
        feedback: null,
        savedRecipeId: null,
      })),
      saleContext,
      explorationItems: newItems,
      revisions,
      dropped: candidates.length - passed.length,
      checkFailures: countFailures(candidates),
    };
  }

  async function read(userId: ObjectId, onSkipped: OnSkipped): Promise<MealIdeasResponse> {
    const at = now();
    const [newest, allowance, budget] = await Promise.all([
      currentBatch(userId, at),
      weekAllowance(userId, at),
      budgetCheck(userId),
    ]);
    // A refresh that failed leaves the ideas before it on screen, with why it failed beside them.
    let batch = newest;
    let lastFailure: string | null = null;
    if (newest && statusNow(newest, at) === "failed") {
      const ready = await currentBatch(userId, at, true);
      if (ready) {
        batch = ready;
        lastFailure = newest.failure ?? IDEAS_FAILED_MESSAGE;
      }
    }
    let readOf = NOTHING_READ;
    if (batch && statusNow(batch, at) === "ready" && batch.ideas.length > 0) {
      const [settings, purchaseItems] = await Promise.all([
        listItemSettings(userId, onSkipped),
        listPurchaseItems(userId, onSkipped),
      ]);
      readOf = readFor({ settings, purchaseItems }, at);
    }
    return {
      batch: batch ? mapBatch(batch, allowance, readOf, at) : null,
      lastFailure,
      budget: {
        exhausted: budget !== null && !budget.ok,
        resetsOn: budget && !budget.ok ? budget.resetsOn : null,
      },
    };
  }

  async function feedback(
    userId: ObjectId,
    ref: IdeaRef,
    request: IdeaFeedbackRequest,
    onSkipped: OnSkipped,
  ): Promise<FeedbackResult> {
    const batchId = new ObjectId(ref.batchId);
    const batch = await mealIdeaBatchesCollection().findOne({ _id: batchId, userId });
    const idea = batch?.ideas.find((candidate) => candidate.id === ref.ideaId);
    if (!batch || !idea) return "not-found";

    const [settings, purchaseItems] = await Promise.all([
      listItemSettings(userId, onSkipped),
      listPurchaseItems(userId, onSkipped),
    ]);
    let stored: MealIdeaDocument["feedback"] = null;
    if (request.kind === "moreLikeThis") {
      stored = { kind: "moreLikeThis", reason: null, trait: null, at: now() };
    } else if (request.kind === "notForMe") {
      const trait = request.trait ?? null;
      if (request.reason === "ingredient" && !recipeTraits(idea, settings).ingredients.includes(trait ?? "")) {
        return refuseField("trait", "Choose one of the idea's main ingredients");
      }
      if (request.reason === "cuisine" && trait !== idea.cuisine) {
        return refuseField("trait", "Choose the idea's cuisine");
      }
      if (request.never && trait !== null && (request.reason === "ingredient" || request.reason === "cuisine")) {
        if ((await addNeverSuggest(userId, { kind: request.reason, key: trait })) === "full") return "never-full";
      }
      stored = { kind: "notForMe", reason: request.reason, trait, at: now() };
    }

    const updated = await mealIdeaBatchesCollection().findOneAndUpdate(
      { _id: batchId, userId, "ideas.id": ref.ideaId },
      { $set: { "ideas.$.feedback": stored } },
      { returnDocument: "after" },
    );
    const saved = updated?.ideas.find((candidate) => candidate.id === ref.ideaId);
    if (!saved) return "not-found";
    return mapIdea(saved, readFor({ settings, purchaseItems }, now()));
  }

  return {
    reserve(userId) {
      const key = userId.toHexString();
      if (slots.has(key)) return false;
      slots.add(key);
      return true;
    },
    release(userId) {
      slots.delete(userId.toHexString());
    },
    refusal,
    start,
    read,
    feedback,
    close() {
      closed = true;
      for (const controller of controllers) controller.abort();
    },
    async idle() {
      while (jobs.size > 0) await Promise.allSettled([...jobs]);
    },
  };
}

/** The prompt's context, from the user's own data. */
function promptContext({
  profile,
  recipes,
  purchaseItems,
  settings,
  entries,
  tastes,
  earlierBatches,
  weekIdeas,
  sales,
  userId,
  at,
}: {
  profile: Profile;
  recipes: readonly Recipe[];
  purchaseItems: readonly PurchaseItem[];
  settings: readonly ItemSetting[];
  entries: readonly MealPlanEntry[];
  tastes: { likes: Taste[]; dislikes: Taste[] };
  earlierBatches: readonly MealIdeaBatchDocument[];
  weekIdeas: readonly MealIdeaDocument[];
  sales: { yours: string[]; newItems: string[] } | null;
  userId: ObjectId;
  at: Date;
}): IdeaPromptContext {
  const lastPlanned = new Map<string, number>();
  for (const entry of entries) {
    const time = Date.parse(entry.weekOf);
    if (time > (lastPlanned.get(entry.recipeId) ?? -Infinity)) lastPlanned.set(entry.recipeId, time);
  }
  // Most recently planned first; never planned after, newest first (as listed).
  const byPlanned = recipes
    .map((recipe, index) => ({ recipe, index, planned: lastPlanned.get(recipe.id) ?? -Infinity }))
    .sort((a, b) => b.planned - a.planned || a.index - b.index)
    .map(({ recipe }) => recipe.name);
  const since = ideaWeekStart(at).getTime() - PLANNED_LATELY_DAYS * 24 * 60 * 60 * 1000;
  const names = new Map(recipes.map((recipe) => [recipe.id, recipe.name]));
  const plannedLately = [
    ...new Set(
      entries.flatMap((entry) => {
        const name = names.get(entry.recipeId);
        return name && Date.parse(entry.weekOf) >= since ? [name] : [];
      }),
    ),
  ];

  return {
    servings: profile.servingsDefault ?? SERVINGS_FALLBACK,
    weeknightMinutes: profile.weeknightTimeBudgetMinutes,
    rules: profile.productTypeRules.map((rule) => `${productTypeLabel(rule.productTypeKey)}: ${describeRule(rule)}`),
    likes: tasteWords(tastes.likes, TASTES_PER_KIND_IN_PROMPT),
    dislikes: tasteWords(tastes.dislikes, TASTES_PER_KIND_IN_PROMPT),
    neverSuggest: profile.neverSuggest.map(neverSuggestWords),
    staples: topStaples([...purchaseItems], STAPLES_IN_PROMPT).map((item) => item.itemKey),
    savedRecipes: byPlanned.slice(0, SAVED_RECIPES_IN_PROMPT),
    plannedLately,
    earlierIdeas: earlierBatches.flatMap((earlier) =>
      earlier.ideas.map((idea) => ({ title: idea.title, feedback: feedbackWords(idea) })),
    ),
    sales: sales
      ? {
          yours: sales.yours,
          newItems: sales.newItems,
          usedThisWeek: [...new Set(weekIdeas.flatMap((i) => i.anchors))],
        }
      : null,
    tryThisWeek: sales
      ? []
      : selectExplorationTerms({
          recipes,
          purchaseItems,
          settings,
          neverSuggest: profile.neverSuggest,
          seed: explorationSeed(userId.toHexString(), at),
          now: at,
        }),
  };
}
