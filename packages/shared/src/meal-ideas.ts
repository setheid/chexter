/**
 * Meal ideas (Phase 6 T2): what the model writes, how code checks it, and
 * what the API answers. The writer (T6) asks for `ideasOutputSchema`, checks
 * each draft with `checkDraft`, and stores what passes; the Meal planning
 * screen (T8) reads `mealIdeasResponseSchema` and opens the recipe editor
 * with `draftToRecipeRequest`.
 *
 * Its own module, imported as `@todo-app/shared/meal-ideas`, so the Meal
 * planning chunk gets the contract without the deal math or the taste math
 * (`@todo-app/shared/tastes`). Its other imports are ones that chunk already
 * loads, and the functions here are dropped from any bundle that doesn't call
 * them.
 */
import { z } from "zod";

import { DAY_MS, daySchema, mondayOf, utcDay } from "./calendar";
import { objectIdSchema } from "./ids";
import { followMerges } from "./item-merges";
import { groceryItemKey, normalizeItem } from "./items";
import { NORMALIZED_INGREDIENT_NAME_MAX_LENGTH } from "./meal-plans";
import {
  INGREDIENT_NAME_MAX_LENGTH,
  RECIPE_SERVINGS_MAX,
  ingredientInputSchema,
  type CreateRecipeRequest,
} from "./recipes";
import { parseTypedQuantity } from "./shopping-list";

// ---------------------------------------------------------------------------
// Constants

/** Ideas in one batch… */
export const IDEAS_PER_BATCH = 3;
/** …of which this many are close to home; the rest are new. */
export const IDEAS_CLOSE = 2;
/** A batch is shown for this long after it was written (open question 2). */
export const IDEA_BATCH_DAYS = 7;
/** "New ideas" waits this long after the start of the last batch that ended ready (open question 3). */
export const IDEA_COOLDOWN_MINUTES = 2;
/** The most entries on a profile's never-suggest list. */
export const NEVER_SUGGEST_MAX = 200;
/** At most this many exploration items are searched for one user's week. */
export const EXPLORATION_TERMS_MAX = 10;
/** "Bought lately", for exploration and familiarity: about six months. */
export const RECENT_PURCHASE_DAYS = 182;

// ---------------------------------------------------------------------------
// Cuisines

/**
 * The cuisines the tagger (T3) and the writer choose from. A closed list, so
 * tastes group; a key may be added later, which is why response schemas read
 * a cuisine as a plain string (an older tab must still parse a newer answer).
 */
export const CUISINES = [
  { key: "american", label: "American" },
  { key: "southern", label: "Southern" },
  { key: "cajun", label: "Cajun" },
  { key: "tex-mex", label: "Tex-Mex" },
  { key: "mexican", label: "Mexican" },
  { key: "caribbean", label: "Caribbean" },
  { key: "latin-american", label: "Latin American" },
  { key: "italian", label: "Italian" },
  { key: "french", label: "French" },
  { key: "spanish", label: "Spanish" },
  { key: "greek", label: "Greek" },
  { key: "mediterranean", label: "Mediterranean" },
  { key: "middle-eastern", label: "Middle Eastern" },
  { key: "north-african", label: "North African" },
  { key: "indian", label: "Indian" },
  { key: "thai", label: "Thai" },
  { key: "vietnamese", label: "Vietnamese" },
  { key: "chinese", label: "Chinese" },
  { key: "japanese", label: "Japanese" },
  { key: "korean", label: "Korean" },
  { key: "filipino", label: "Filipino" },
  { key: "german", label: "German" },
  { key: "eastern-european", label: "Eastern European" },
  { key: "british", label: "British" },
] as const;

export type Cuisine = (typeof CUISINES)[number]["key"];

/** A cuisine as a request or the model sends it: one of `CUISINES`. */
export const cuisineSchema = z.enum(CUISINES.map((cuisine) => cuisine.key) as [Cuisine, ...Cuisine[]]);

/** "Mexican" for `mexican`; a key this build doesn't know, as it is. */
export function cuisineLabel(key: string): string {
  return CUISINES.find((cuisine) => cuisine.key === key)?.label ?? key;
}

// ---------------------------------------------------------------------------
// Exploration items

/**
 * Everyday main ingredients the "new" idea can be built around: produce,
 * proteins and pasta a user may not cook yet. Each is its own item key and
 * typed as one of `DEAL_INGREDIENT_TYPES` (a test checks both), so a sale on
 * one is found and counted like any recipe's main ingredient.
 */
export const EXPLORATION_ITEMS = [
  // Produce
  "artichoke",
  "asparagus",
  "beet",
  "bok choy",
  "brussels sprout",
  "butternut squash",
  "cauliflower",
  "eggplant",
  "fennel",
  "green bean",
  "kale",
  "leek",
  "okra",
  "parsnip",
  "poblano pepper",
  "snap pea",
  "spaghetti squash",
  "sweet potato",
  "swiss chard",
  "zucchini",
  // Proteins
  "chicken drumstick",
  "chorizo",
  "cod",
  "flank steak",
  "ground turkey",
  "halibut",
  "mussel",
  "pork shoulder",
  "pork tenderloin",
  "salmon",
  "scallop",
  "shrimp",
  "tempeh",
  "tilapia",
  "tofu",
  // Pasta
  "gnocchi",
  "linguine",
  "orzo",
  "rice noodle",
  "udon noodle",
] as const;

/** What the user has said about an item, as far as ideas care (`itemSettings`). */
export type IdeaItemSetting = { itemKey: string; mergeInto?: string | null; store?: string | null };

/**
 * The longest trait a request names: an item key of an idea's line (its name
 * is at most INGREDIENT_NAME_MAX_LENGTH), or a cuisine key.
 */
export const IDEA_TRAIT_MAX_LENGTH = NORMALIZED_INGREDIENT_NAME_MAX_LENGTH;

/** An entry on the profile's never-suggest list (T6 stores it; T9 removes one). */
export const neverSuggestEntrySchema = z.object({
  kind: z.enum(["ingredient", "cuisine"]),
  key: z.string().min(1).max(IDEA_TRAIT_MAX_LENGTH),
});

export type NeverSuggestEntry = z.infer<typeof neverSuggestEntrySchema>;

function settingLookup(settings: readonly IdeaItemSetting[]) {
  const index = new Map(settings.map((setting) => [setting.itemKey, setting]));
  return (key: string) => index.get(key);
}

/** A line's item, through the user's merges; "" when the line names no item ("2 lbs"). */
function lineItem(name: string, settingOf: (key: string) => IdeaItemSetting | undefined): string {
  if (normalizeItem(name) === "") return "";
  return followMerges(groceryItemKey(name), settingOf);
}

/** 32-bit FNV-1a: a stable order that differs by seed. */
function hash(text: string): number {
  let value = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 0x01000193) >>> 0;
  }
  return value;
}

/** The seed for a user's exploration items: the same all week (Monday to Sunday, UTC), different the next. */
export function explorationSeed(userId: string, now: Date): string {
  return `${userId}:${mondayOf(utcDay(now))}`;
}

/**
 * The exploration items to search for one user this week: those not in their
 * recipes, not bought in the last `RECENT_PURCHASE_DAYS`, not on their
 * never-suggest list, and not bought at another store (a Kroger sale is no
 * reason to try one, as `selectRecipeTerms` has it), each compared through
 * the user's merges. Ordered by a hash of `seed` (`explorationSeed`) and the
 * item, so a user gets the same ones all week, and capped at
 * `EXPLORATION_TERMS_MAX`.
 */
export function selectExplorationTerms({
  recipes,
  purchaseItems,
  settings,
  neverSuggest = [],
  seed,
  now,
}: {
  recipes: readonly { ingredients: readonly { name: string }[] }[];
  purchaseItems: readonly { itemKey: string; lastPurchasedAt: string }[];
  settings: readonly IdeaItemSetting[];
  neverSuggest?: readonly NeverSuggestEntry[];
  seed: string;
  now: Date;
}): string[] {
  const settingOf = settingLookup(settings);
  const resolve = (key: string) => followMerges(key, settingOf);
  const known = new Set<string>();
  for (const recipe of recipes) {
    for (const ingredient of recipe.ingredients) {
      const item = lineItem(ingredient.name, settingOf);
      if (item) known.add(item);
    }
  }
  const since = now.getTime() - RECENT_PURCHASE_DAYS * DAY_MS;
  for (const item of purchaseItems) {
    if (Date.parse(item.lastPurchasedAt) >= since) known.add(resolve(item.itemKey));
  }
  for (const entry of neverSuggest) {
    if (entry.kind === "ingredient") known.add(resolve(entry.key));
  }

  return EXPLORATION_ITEMS.filter((item) => {
    const itemKey = resolve(item);
    return !known.has(itemKey) && !settingOf(itemKey)?.store;
  })
    .map((item) => ({ item, order: hash(`${seed}\u0000${item}`) }))
    .sort((a, b) => a.order - b.order || (a.item < b.item ? -1 : 1))
    .slice(0, EXPLORATION_TERMS_MAX)
    .map(({ item }) => item);
}

// ---------------------------------------------------------------------------
// What the model writes

export const IDEA_TITLE_MAX_LENGTH = 160;
export const IDEA_DESCRIPTION_MAX_LENGTH = 300;
export const IDEA_WHY_MAX_LENGTH = 160;
export const IDEA_INGREDIENTS_MAX = 40;
export const IDEA_STEPS_MAX = 30;
export const IDEA_ANCHORS_MAX = 3;
export const IDEA_MINUTES_MIN = 5;
export const IDEA_MINUTES_MAX = 240;

/** An idea's ingredient line, as a recipe's: `bulk` is required, so the model decides it. */
export const ideaIngredientSchema = ingredientInputSchema.extend({ bulk: z.boolean() });

/**
 * One idea as the model writes it, which is also the call's output schema.
 * Its bounds are checked again by Zod when the answer is read, since the
 * API's own schema check may not enforce every one.
 */
export const ideaDraftSchema = z.object({
  title: z.string().min(1).max(IDEA_TITLE_MAX_LENGTH),
  description: z.string().min(1).max(IDEA_DESCRIPTION_MAX_LENGTH),
  cuisine: cuisineSchema,
  kind: z.enum(["close", "new"]),
  totalMinutes: z.number().int().min(IDEA_MINUTES_MIN).max(IDEA_MINUTES_MAX),
  servings: z.number().int().min(1).max(RECIPE_SERVINGS_MAX),
  ingredients: z.array(ideaIngredientSchema).min(1).max(IDEA_INGREDIENTS_MAX),
  steps: z.array(z.string().min(1).max(2000)).min(1).max(IDEA_STEPS_MAX),
  /** Names from the on-sale list it was given; code works out their items. */
  anchors: z.array(z.string().min(1).max(INGREDIENT_NAME_MAX_LENGTH)).max(IDEA_ANCHORS_MAX),
  /** One line on why it suits the user: "Like your Sheet-Pan Chicken Thighs, with a smoky glaze". */
  why: z.string().max(IDEA_WHY_MAX_LENGTH),
});

export const ideasOutputSchema = z.object({
  ideas: z.array(ideaDraftSchema).min(1).max(IDEAS_PER_BATCH),
});

export type IdeaDraft = z.infer<typeof ideaDraftSchema>;
export type IdeaKind = IdeaDraft["kind"];
export type IdeasOutput = z.infer<typeof ideasOutputSchema>;

// ---------------------------------------------------------------------------
// Checking a draft

/**
 * A title as compared for repeats: case, accents' forms, punctuation and
 * spacing ignored. A title with no letters or digits ("🌮🌮") keeps its
 * symbols, so two such titles aren't a repeat of each other.
 */
export function ideaTitleKey(title: string): string {
  const folded = title.normalize("NFKC").toLowerCase();
  return folded.replace(/[^\p{L}\p{N}]+/gu, " ").trim() || folded.replace(/\s+/gu, " ").trim();
}

export type DraftContext = {
  /** The user's items on sale, as given to the model (item keys, merges resolved). */
  saleItems: readonly string[];
  /** The exploration items on sale, as given to the model (item keys; merges are followed here). */
  explorationItems: readonly string[];
  neverSuggest: readonly NeverSuggestEntry[];
  /** The weeknight time budget in minutes; null when none is set. */
  timeBudgetMinutes: number | null;
  savedTitles: readonly string[];
  recentTitles: readonly string[];
  settings: readonly IdeaItemSetting[];
};

export type DraftCheck = { ok: true; anchors: string[] } | { ok: false; reasons: string[] };

/**
 * Whether a draft can be shown, and if not, why: each reason a plain
 * sentence the revision prompt quotes back to the model.
 * - Each line names an item, and its store quantity is one amount to buy
 *   (`parseTypedQuantity`).
 * - No line's item (through merges), and not the cuisine, is on the
 *   never-suggest list.
 * - It fits the weeknight time budget, when one is set.
 * - When sales were given, each anchor is a name on the list and the item of
 *   one of the draft's lines. A close idea has at least one of the user's
 *   items when any are on sale; the new idea has an exploration item when any
 *   are on sale. With no sales, anchors are dropped.
 * - The title isn't a saved recipe's or a recent idea's (`ideaTitleKey`).
 *
 * `anchors` on success are item keys, each once.
 */
export function checkDraft(draft: IdeaDraft, context: DraftContext): DraftCheck {
  const settingOf = settingLookup(context.settings);
  const resolve = (key: string) => followMerges(key, settingOf);
  const reasons: string[] = [];

  const neverIngredients = new Set(
    context.neverSuggest.filter((entry) => entry.kind === "ingredient").map((entry) => resolve(entry.key)),
  );
  const neverCuisines = new Set(context.neverSuggest.filter((entry) => entry.kind === "cuisine").map((e) => e.key));

  const lineItems = new Set<string>();
  for (const line of draft.ingredients) {
    const item = lineItem(line.name, settingOf);
    if (!item) {
      reasons.push(`"${line.name}" doesn't name an ingredient to buy.`);
      continue;
    }
    lineItems.add(item);
    if (!parseTypedQuantity(line.storeQuantity)) {
      reasons.push(
        `'${line.storeQuantity}' isn't an amount to buy for ${line.name}: give one amount and unit, like "2 lbs" or "1 bunch".`,
      );
    }
    if (neverIngredients.has(item)) {
      reasons.push(`${line.name} is on the list of things never to suggest.`);
    }
  }

  if (neverCuisines.has(draft.cuisine)) {
    reasons.push(`${cuisineLabel(draft.cuisine)} dishes are on the list of things never to suggest.`);
  }

  if (context.timeBudgetMinutes !== null && draft.totalMinutes > context.timeBudgetMinutes) {
    reasons.push(
      `It takes ${draft.totalMinutes} minutes, over the weeknight limit of ${context.timeBudgetMinutes} minutes.`,
    );
  }

  const yours = new Set(context.saleItems);
  // `selectExplorationTerms` gives the list's own keys, not the user's merge
  // targets, so follow merges here as for each line.
  const exploration = new Set(context.explorationItems.map(resolve));
  const anchors: string[] = [];
  if (yours.size + exploration.size > 0) {
    for (const name of draft.anchors) {
      const item = lineItem(name, settingOf);
      if (!yours.has(item) && !exploration.has(item)) {
        reasons.push(`"${name}" isn't one of the items on sale.`);
      } else if (!lineItems.has(item)) {
        reasons.push(`"${name}" is named as on sale but isn't in the ingredients.`);
      } else if (!anchors.includes(item)) {
        anchors.push(item);
      }
    }
    if (draft.kind === "close" && yours.size > 0 && !anchors.some((item) => yours.has(item))) {
      reasons.push("Build this idea around at least one of the user's own items on sale, and name it as an anchor.");
    }
    if (draft.kind === "new" && exploration.size > 0 && !anchors.some((item) => exploration.has(item))) {
      reasons.push("Build the new idea around one of the new items on sale, and name it as an anchor.");
    }
  }

  const title = ideaTitleKey(draft.title);
  if (context.savedTitles.some((saved) => ideaTitleKey(saved) === title)) {
    reasons.push(`"${draft.title}" is already one of the user's recipes.`);
  } else if (context.recentTitles.some((recent) => ideaTitleKey(recent) === title)) {
    reasons.push(`"${draft.title}" was suggested recently.`);
  }

  return reasons.length ? { ok: false, reasons } : { ok: true, anchors };
}

// ---------------------------------------------------------------------------
// To a recipe

/** The recipe editor's starting values for an idea (T8): a dinner, its steps as instructions, its lines as written. */
export function draftToRecipeRequest(
  draft: Pick<IdeaDraft, "title" | "servings" | "steps" | "ingredients">,
): CreateRecipeRequest {
  return {
    name: draft.title,
    servings: draft.servings,
    instructions: [...draft.steps],
    ingredients: draft.ingredients.map(({ name, quantity, storeQuantity, bulk }) => ({
      name,
      quantity,
      storeQuantity,
      bulk,
    })),
    slot: "dinner",
  };
}

// ---------------------------------------------------------------------------
// What the API answers

/** Which idea, in which batch: feedback's route params and `POST /api/recipes`'s `fromIdea`. */
export const ideaRefSchema = z.strictObject({
  batchId: objectIdSchema,
  ideaId: z.string().min(1).max(64),
});

export type IdeaRef = z.infer<typeof ideaRefSchema>;

export const NOT_FOR_ME_REASONS = ["ingredient", "cuisine", "tooLong", "other"] as const;
export type NotForMeReason = (typeof NOT_FOR_ME_REASONS)[number];

/**
 * Feedback on one idea (T6's route). `{ kind: null }` undoes it. "Not for me"
 * for an ingredient or the cuisine names it as `trait` (one of the idea's main
 * ingredients, or its cuisine, which the server checks), and `never` puts it
 * on the never-suggest list; other reasons take neither.
 */
export const ideaFeedbackRequestSchema = z
  .union([
    z.strictObject({ kind: z.literal("moreLikeThis") }),
    z.strictObject({
      kind: z.literal("notForMe"),
      reason: z.enum(NOT_FOR_ME_REASONS),
      trait: z.string().min(1).max(IDEA_TRAIT_MAX_LENGTH).optional(),
      never: z.boolean().optional(),
    }),
    z.strictObject({ kind: z.null() }),
  ])
  .superRefine((request, ctx) => {
    if (request.kind !== "notForMe") return;
    const named = request.reason === "ingredient" || request.reason === "cuisine";
    if (named && request.trait === undefined) {
      ctx.addIssue({ code: "custom", path: ["trait"], message: "Choose what isn't for you" });
    }
    if (!named && request.trait !== undefined) {
      ctx.addIssue({ code: "custom", path: ["trait"], message: "Only an ingredient or the cuisine is named" });
    }
    if (!named && request.never) {
      ctx.addIssue({
        code: "custom",
        path: ["never"],
        message: "Only an ingredient or the cuisine can be never suggested",
      });
    }
  });

export type IdeaFeedbackRequest = z.infer<typeof ideaFeedbackRequestSchema>;

/** Feedback as stored and returned. `reason` is read as a string, as a value that may grow. */
export const ideaFeedbackSchema = z.object({
  kind: z.enum(["moreLikeThis", "notForMe"]),
  reason: z.string().nullable(),
  trait: z.string().nullable(),
  at: z.iso.datetime(),
});

export type IdeaFeedback = z.infer<typeof ideaFeedbackSchema>;

/** How many of an idea's main ingredients the user has bought lately (`familiarity`). */
export const familiaritySchema = z.object({
  bought: z.number().int().min(0),
  of: z.number().int().min(0),
});

export type Familiarity = z.infer<typeof familiaritySchema>;

/**
 * An idea as the API returns it. Read loosely where a later build may add
 * values (the cuisine), and with no bounds beyond the shape: the server
 * checked the draft when it was written.
 */
export const mealIdeaSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  description: z.string(),
  cuisine: z.string(),
  kind: z.enum(["close", "new"]),
  totalMinutes: z.number().int(),
  servings: z.number().int().positive(),
  ingredients: z.array(
    z.object({ name: z.string(), quantity: z.string(), storeQuantity: z.string(), bulk: z.boolean() }),
  ),
  steps: z.array(z.string()),
  /** Item keys of the sale items it's built around; marks come from recipe-deals' `ideas`. */
  anchors: z.array(z.string()),
  why: z.string(),
  familiarity: familiaritySchema,
  feedback: ideaFeedbackSchema.nullable(),
  /** The recipe it was saved as, if it was. */
  savedRecipeId: z.string().nullable(),
});

export type MealIdea = z.infer<typeof mealIdeaSchema>;

export const IDEA_BATCH_STATUSES = ["writing", "ready", "failed"] as const;
export type IdeaBatchStatus = (typeof IDEA_BATCH_STATUSES)[number];

/** What a batch was written from: the store's sales, no store chosen, or no sales at all. */
export type SaleContext = "sales" | "noStore" | "off";

export const mealIdeaBatchSchema = z.object({
  id: z.string().min(1),
  status: z.enum(IDEA_BATCH_STATUSES),
  createdAt: z.iso.datetime(),
  /** `createdAt` plus `IDEA_BATCH_DAYS`. */
  expiresAt: z.iso.datetime(),
  /** When "New ideas" may be pressed; null when it may be now. */
  nextAllowedAt: z.iso.datetime().nullable(),
  /** A `SaleContext`, read as a string, as a value that may grow. */
  saleContext: z.string(),
  ideas: z.array(mealIdeaSchema),
  /** Why a failed batch failed, as the screen says it; null otherwise. */
  failure: z.string().nullable(),
});

export type MealIdeaBatch = z.infer<typeof mealIdeaBatchSchema>;

export const mealIdeasResponseSchema = z.object({
  /** The newest batch that hasn't expired; null when there is none. */
  batch: mealIdeaBatchSchema.nullable(),
  budget: z.object({
    /** The month's model budget is spent: no batch can be written until `resetsOn`. */
    exhausted: z.boolean(),
    resetsOn: daySchema.nullable(),
  }),
});

export type MealIdeasResponse = z.infer<typeof mealIdeasResponseSchema>;
