/**
 * What Chexter has learned (Phase 6 T9), shown as Preferences' "Meal ideas":
 * the user's tastes, worked out on read from what's already stored (T2's
 * math), and their corrections to them, kept on the profile: tastes
 * forgotten, and the never-suggest list.
 * The idea writer (T6) reads the same signals, so what Preferences shows is
 * what the prompt says.
 */
import type { ObjectId } from "mongodb";

import { cuisineLabel } from "@todo-app/shared/cuisine-labels";
import type { ItemSetting } from "@todo-app/shared/item-settings";
import {
  FORGOTTEN_TASTES_MAX,
  TASTE_KINDS,
  type LearnedTaste,
  type LearnedTastesResponse,
  type NeverSuggestRequest,
  type TasteRequest,
} from "@todo-app/shared/learned-tastes";
import type { MealPlanEntry, Recipe } from "@todo-app/shared";
import { capitalize } from "@todo-app/shared/profile";
import { productTypeKeyFor } from "@todo-app/shared/product-types";
import {
  describeTaste,
  learnedTastes,
  mainIngredients,
  PROTEIN_TYPES,
  recipeTraits,
  tasteLabel,
  type Taste,
  type TasteSignal,
} from "@todo-app/shared/tastes";

import {
  mealIdeaBatchesCollection,
  profilesCollection,
  type ForgottenTasteDocument,
  type MealIdeaBatchDocument,
} from "../../db/collections";
import { isDuplicateKeyError } from "../../lib/mongo-errors";
import type { OnSkipped } from "../../lib/stored-documents";
import { listItemSettings } from "../items/service";
import { listMealPlanEntries } from "../meal-plans/service";
import { getProfile } from "../profile/service";
import { listRecipes } from "../recipes/service";

// ---------------------------------------------------------------------------
// Signals

/**
 * Everything the user has done that says what they like, for `learnedTastes`
 * (T2): meals planned, recipes saved, ideas saved, and feedback on ideas. A
 * recipe saved from an idea is one `ideaSaved`, not also a `recipeSaved`.
 * Read by Preferences and by the idea writer alike.
 */
export function tasteSignals({
  recipes,
  entries,
  batches,
  settings,
}: {
  recipes: readonly Recipe[];
  entries: readonly MealPlanEntry[];
  batches: readonly Pick<MealIdeaBatchDocument, "createdAt" | "ideas">[];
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

// ---------------------------------------------------------------------------
// Reading

const idOf = (taste: Pick<Taste, "kind" | "key">) => `${taste.kind}\u0000${taste.key}`;
const same = (a: Pick<Taste, "kind" | "key">) => (b: Pick<Taste, "kind" | "key">) =>
  a.kind === b.kind && a.key === b.key;

/** The protein an item is (its type, the user's own first), or null: "chicken thigh" is chicken. */
function proteinOf(itemKey: string, settings: readonly ItemSetting[]): string | null {
  const type = settings.find((setting) => setting.itemKey === itemKey)?.productTypeKey ?? productTypeKeyFor(itemKey);
  return PROTEIN_TYPES.find((protein) => protein === type) ?? null;
}

/**
 * The proteins in `list` that an ingredient in it stands for ("Chicken
 * thighs" stands for chicken): of every ingredient in `list`, or of
 * `ingredient` alone. Preferences leaves them out, since the ingredient says
 * it, and forgetting the ingredient forgets them too, so one doesn't show in
 * its place. A protein no ingredient stands for ("pork", from several pork
 * dishes) is shown.
 */
function proteinsBehind(
  list: readonly Taste[],
  settings: readonly ItemSetting[],
  ingredient?: Pick<Taste, "kind" | "key">,
): Taste[] {
  const covered = new Set(
    (ingredient ? [ingredient] : list).flatMap((taste) =>
      taste.kind === "ingredient" ? [proteinOf(taste.key, settings)] : [],
    ),
  );
  return list.filter((taste) => taste.kind === "protein" && covered.has(taste.key));
}

/**
 * The user's own name for each main ingredient's item, as Preferences says it
 * mid-sentence: their name for the item (Purchase history's), else the first
 * recipe line that is it, else the first idea line. Lowercased, as the ideas'
 * "Never suggest chicken thighs again" says it. An item with none reads as
 * its key.
 */
function ingredientLabels(
  settings: readonly ItemSetting[],
  recipes: readonly Recipe[],
  batches: readonly Pick<MealIdeaBatchDocument, "ideas">[],
): Map<string, string> {
  const labels = new Map<string, string>();
  for (const setting of settings) {
    if (setting.displayName) labels.set(setting.itemKey, setting.displayName.toLowerCase());
  }
  const lines = [...recipes, ...batches.flatMap((batch) => batch.ideas)];
  for (const recipe of lines) {
    for (const { itemKey, name } of mainIngredients(recipe, settings)) {
      if (!labels.has(itemKey)) labels.set(itemKey, name.trim().toLowerCase());
    }
  }
  return labels;
}

/**
 * What `tasteSignals` and `ingredientLabels` read of a batch: each idea's
 * lines, cuisine, save and feedback, without its steps, words or checks.
 * Batches are kept a year (TTL), which bounds how many there are.
 */
const TASTE_BATCH_PROJECTION = {
  createdAt: 1,
  "ideas.ingredients.name": 1,
  "ideas.ingredients.bulk": 1,
  "ideas.cuisine": 1,
  "ideas.savedRecipeId": 1,
  "ideas.feedback": 1,
} as const;

/** The tastes in `list` that aren't on the never-suggest list, which shows them instead. */
function notNeverSuggested(list: readonly Taste[], neverSuggest: readonly Pick<Taste, "kind" | "key">[]): Taste[] {
  const never = new Set(neverSuggest.map(idOf));
  return list.filter((taste) => !never.has(idOf(taste)));
}

/** Everything the section is worked out from, and the tastes themselves (before Preferences leaves any out). */
async function loadTastes(userId: ObjectId, onSkipped: OnSkipped) {
  const [profile, recipes, settings, entries, batches] = await Promise.all([
    getProfile(userId, onSkipped),
    listRecipes(userId, onSkipped),
    listItemSettings(userId, onSkipped),
    listMealPlanEntries(userId, onSkipped),
    mealIdeaBatchesCollection()
      .find({ userId }, { projection: TASTE_BATCH_PROJECTION })
      .sort({ createdAt: -1, _id: -1 })
      .toArray(),
  ]);
  const tastes = learnedTastes({
    signals: tasteSignals({ recipes, entries, batches, settings }),
    forgotten: profile.forgottenTastes,
    now: new Date(),
  });
  return { profile, recipes, settings, batches, tastes };
}

/**
 * What Chexter has learned about the user, as Preferences shows it ("Meal
 * ideas"): likes and dislikes, less the tastes they forgot, and the
 * never-suggest list. A taste on the never-suggest list shows only there,
 * and a protein an ingredient in the same list stands for isn't shown
 * (`proteinsBehind`).
 */
export async function readLearnedTastes(userId: ObjectId, onSkipped: OnSkipped): Promise<LearnedTastesResponse> {
  const { profile, recipes, settings, batches, tastes } = await loadTastes(userId, onSkipped);
  const labels = ingredientLabels(settings, recipes, batches);
  const labelOf = (taste: Pick<Taste, "kind" | "key">) =>
    (taste.kind === "ingredient" ? labels.get(taste.key) : undefined) ?? tasteLabel(taste);
  const shown = (list: readonly Taste[]): LearnedTaste[] => {
    const kept = notNeverSuggested(list, profile.neverSuggest);
    const hidden = new Set(proteinsBehind(kept, settings));
    return kept
      .filter((taste) => !hidden.has(taste))
      .map((taste) => {
        const label = labelOf(taste);
        return { kind: taste.kind, key: taste.key, label, text: describeTaste(taste, label) };
      });
  };

  return {
    likes: shown(tastes.likes),
    dislikes: shown(tastes.dislikes),
    neverSuggest: profile.neverSuggest.map((entry) => {
      const label = labelOf(entry);
      return {
        kind: entry.kind,
        key: entry.key,
        label,
        text: entry.kind === "cuisine" ? `${cuisineLabel(entry.key)} dishes` : capitalize(label),
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// Corrections

/**
 * The proteins that forgetting `ingredient` forgets with it: those in its
 * list that it stands for (`proteinsBehind`) and that no other ingredient
 * shown in that list stands for. One that another still stands for stays
 * hidden behind that one, and still shapes ideas.
 */
async function proteinsForgottenWith(
  userId: ObjectId,
  ingredient: TasteRequest,
  onSkipped: OnSkipped,
): Promise<Taste[]> {
  const { profile, settings, tastes } = await loadTastes(userId, onSkipped);
  const itsList = [tastes.likes, tastes.dislikes].find((each) => each.some(same(ingredient))) ?? [];
  const others = notNeverSuggested(itsList, profile.neverSuggest).filter((taste) => !same(ingredient)(taste));
  const stillHidden = proteinsBehind(others, settings);
  return proteinsBehind(itsList, settings, ingredient).filter((protein) => !stillHidden.includes(protein));
}

/** In a pipeline, whether `$$this` is the entry for this taste. */
const isEntryFor = ({ kind, key }: Pick<Taste, "kind" | "key">) => ({
  // A string starting with "$" is a field path or variable, so the key goes in as a literal.
  $and: [{ $eq: ["$$this.kind", kind] }, { $eq: ["$$this.key", { $literal: key }] }],
});

/**
 * Forgets a taste: adds `{ kind, key, at: now }` to the profile's
 * `forgottenTastes`, creating the profile if there is none, so its signals
 * until now are ignored and later ones count again. An ingredient takes with
 * it the proteins only it stands for (`proteinsForgottenWith`), which
 * Preferences didn't show, with the same `at`, or one would show in its
 * place; its entry names them (`withProteins`) for Undo.
 *
 * A taste already forgotten moves to the newest end with the new time, and
 * keeps the time it replaced as `previousAt`, so Undo can put it back. Past
 * `FORGOTTEN_TASTES_MAX`, nothing is added and the answer is `full`: unlike
 * the repeat dismissals, an old entry still hides its taste, so none is
 * dropped to make room.
 *
 * As `addNeverSuggest` does, a stored value that isn't a list is replaced,
 * and only readable entries count toward the cap. One write, so two at once
 * can't pass it, and the answer is read from what that write left, so
 * another forget just after can't change it. Leaves `updatedAt` alone:
 * that's when the user last saved their preferences.
 */
export async function forgetTaste(
  userId: ObjectId,
  taste: TasteRequest,
  onSkipped: OnSkipped,
): Promise<"forgotten" | "full"> {
  const behind = taste.kind === "ingredient" ? await proteinsForgottenWith(userId, taste, onSkipped) : [];
  const forgotten: Pick<Taste, "kind" | "key">[] = [taste, ...behind];
  const at = new Date();
  const list = { $cond: [{ $isArray: "$forgottenTastes" }, "$forgottenTastes", []] };
  /** The new entry for `one`, with the time of the entry it replaces, if it was forgotten before. */
  const entry = (one: Pick<Taste, "kind" | "key">, withProteins: readonly string[] = []) => ({
    kind: one.kind,
    key: { $literal: one.key },
    at,
    previousAt: {
      $let: {
        vars: {
          was: { $max: { $map: { input: { $filter: { input: "$$list", cond: isEntryFor(one) } }, in: "$$this.at" } } },
        },
        in: { $cond: [{ $eq: [{ $type: "$$was" }, "date"] }, "$$was", "$$REMOVE"] },
      },
    },
    ...(withProteins.length > 0 ? { withProteins: { $literal: withProteins } } : {}),
  });
  const values = [
    entry(
      taste,
      behind.map((protein) => protein.key),
    ),
    ...behind.map((protein) => entry(protein)),
  ];
  const others = { $filter: { input: "$$list", cond: { $not: [{ $or: forgotten.map(isEntryFor) }] } } };
  // Near enough the reader's check (`mapProfile`), for counting toward the cap.
  const readable = {
    $filter: {
      input: "$$others",
      cond: {
        $and: [
          { $in: ["$$this.kind", [...TASTE_KINDS]] },
          { $eq: [{ $type: "$$this.key" }, "string"] },
          { $eq: [{ $type: "$$this.at" }, "date"] },
        ],
      },
    },
  };
  const write = () =>
    profilesCollection().findOneAndUpdate(
      { userId },
      [
        {
          $set: {
            forgottenTastes: {
              $let: {
                vars: { list },
                in: {
                  $let: {
                    vars: { others },
                    in: {
                      $cond: [
                        { $lte: [{ $add: [{ $size: readable }, forgotten.length] }, FORGOTTEN_TASTES_MAX] },
                        { $concatArrays: ["$$others", values] },
                        "$$list",
                      ],
                    },
                  },
                },
              },
            },
            createdAt: { $ifNull: ["$createdAt", at] },
          },
        },
      ],
      { upsert: true, returnDocument: "after", projection: { forgottenTastes: 1 } },
    );
  let saved: Awaited<ReturnType<typeof write>>;
  try {
    saved = await write();
  } catch (error) {
    // Two first saves at once: the profile exists now, so the retry updates it.
    if (!isDuplicateKeyError(error)) throw error;
    saved = await write();
  }
  const stored: unknown = saved?.forgottenTastes;
  const added =
    Array.isArray(stored) &&
    (stored as Partial<ForgottenTasteDocument>[]).some(
      (each) =>
        each?.kind === taste.kind &&
        each.key === taste.key &&
        each.at instanceof Date &&
        each.at.getTime() === at.getTime(),
    );
  return added ? "forgotten" : "full";
}

/**
 * Undoes the taste's last forget, and the proteins forgotten with it (its
 * entry's `withProteins`, with the same `at`): each entry that replaced an
 * older one (`previousAt`) puts that one back, so signals from before the
 * first forget stay ignored; the others come off, so their signals count
 * again. A forget made since of one of those proteins (a newer `at`) is left
 * alone, as is anything forgotten at the same moment but not with it. One
 * write, worked out from the stored list. Nothing to undo changes nothing.
 */
export async function unforgetTaste(userId: ObjectId, taste: TasteRequest): Promise<void> {
  const undone = { $first: { $filter: { input: "$forgottenTastes", cond: isEntryFor(taste) } } };
  const proteins = { $cond: [{ $isArray: "$$undone.withProteins" }, "$$undone.withProteins", []] };
  const forgottenWith = { $and: [{ $eq: ["$$this.kind", "protein"] }, { $in: ["$$this.key", proteins] }] };
  const isUndone = { $and: [{ $eq: ["$$this.at", "$$undone.at"] }, { $or: [isEntryFor(taste), forgottenWith] }] };
  const putBack = {
    $cond: [
      { $eq: [{ $type: "$$this.previousAt" }, "date"] },
      { kind: "$$this.kind", key: "$$this.key", at: "$$this.previousAt" },
      null,
    ],
  };
  await profilesCollection().updateOne(
    // Only a list holding it, so the pipeline never meets a stored value that isn't a list.
    { userId, forgottenTastes: { $elemMatch: { kind: taste.kind, key: taste.key } } },
    [
      {
        $set: {
          forgottenTastes: {
            $let: {
              vars: { undone },
              in: {
                // An entry taken off is null here, then dropped (with any null already stored, which nothing reads).
                $filter: {
                  input: { $map: { input: "$forgottenTastes", in: { $cond: [isUndone, putBack, "$$this"] } } },
                  cond: { $ne: ["$$this", null] },
                },
              },
            },
          },
        },
      },
    ],
  );
}

/**
 * Takes one entry off the never-suggest list. Nothing to take off (not
 * there, no list, no profile) changes nothing. Leaves `updatedAt` alone, as
 * `forgetTaste` does.
 */
export async function removeNeverSuggest(userId: ObjectId, entry: NeverSuggestRequest): Promise<void> {
  await profilesCollection().updateOne(
    // Only a list holding it, so `$pull` never meets a stored value that isn't a list.
    { userId, neverSuggest: { $elemMatch: { kind: entry.kind, key: entry.key } } },
    { $pull: { neverSuggest: { kind: entry.kind, key: entry.key } } },
  );
}
