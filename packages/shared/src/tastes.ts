/**
 * Learned tastes (Phase 6 T2): what a recipe or idea is made of
 * (`recipeTraits`), what the user's choices say they like
 * (`learnedTastes`), and how familiar an idea's ingredients are
 * (`familiarity`). Worked out on read from what's already stored: nothing
 * here is saved. The idea writer (T6) puts tastes in its prompt, and
 * Preferences (T9) shows them in `describeTaste`'s words.
 *
 * Its own module, imported as `@todo-app/shared/tastes`: it reads the deal
 * math's idea of a main ingredient and the item map, which the Meal planning
 * contract (`@todo-app/shared/meal-ideas`) doesn't carry.
 */
import { DAY_MS } from "./calendar";
import { ingredientCounts, type ItemSettingLike } from "./deals";
import { followMerges } from "./item-merges";
import { groceryItemKey, normalizeItem } from "./items";
import type { TasteKind } from "./learned-tastes";
import { cuisineLabel, RECENT_PURCHASE_DAYS, type NotForMeReason } from "./meal-ideas";
import { PRODUCT_TYPES, productTypeKeyFor, type ProductTypeKey } from "./product-types";

/** The product types a recipe's protein is read as. */
export const PROTEIN_TYPES = [
  "chicken",
  "beef",
  "pork",
  "turkey",
  "seafood",
  "tofu",
] as const satisfies readonly ProductTypeKey[];
export type ProteinType = (typeof PROTEIN_TYPES)[number];

/** A signal's weight halves every this many days. */
export const TASTE_HALF_LIFE_DAYS = 90;
/** A like is a taste weighing more than this; a dislike, less than its negative. */
export const TASTE_FLOOR = 1.5;
/** The most likes, and the most dislikes, of each kind. */
export const TASTES_PER_KIND_MAX = 20;

/**
 * What each signal adds to each trait it names (open question 1). "Not for
 * me" for a named ingredient or cuisine moves only that one; for another
 * reason, a little on each of the idea's traits; "Takes too long" moves none
 * (T6 reads it as a time hint).
 */
export const TASTE_WEIGHTS = {
  planned: 1,
  recipeSaved: 1,
  ideaSaved: 2,
  moreLikeThis: 1.5,
  notForMeNamed: -2,
  notForMeOther: -0.5,
} as const;

// ---------------------------------------------------------------------------
// Traits

export type Traits = {
  /** Main ingredients' items, merges followed, each once. */
  ingredients: string[];
  /** The main ingredients' protein types, each once. */
  proteins: ProteinType[];
  cuisine: string | null;
};

type RecipeLines = { ingredients: readonly { name: string; bulk?: boolean }[]; cuisine?: string | null };

/** Each main line's item (merges followed) and type, in the recipe's order, each item once. */
function mainLines(recipe: RecipeLines, settings: readonly ItemSettingLike[]) {
  const index = new Map(settings.map((setting) => [setting.itemKey, setting]));
  const lines: { itemKey: string; name: string; type: string | null }[] = [];
  for (const line of recipe.ingredients) {
    if (normalizeItem(line.name) === "") continue;
    const item = followMerges(groceryItemKey(line.name), (key) => index.get(key));
    const type = index.get(item)?.productTypeKey ?? productTypeKeyFor(item);
    if (ingredientCounts({ bulk: line.bulk ?? false }, type) !== true) continue;
    if (!lines.some((seen) => seen.itemKey === item)) lines.push({ itemKey: item, name: line.name, type });
  }
  return lines;
}

/**
 * What a recipe or an idea is made of, for tastes: its main ingredients
 * (`ingredientCounts` is true for the item's type, the user's own first),
 * through the user's merges; their proteins, as types; and its cuisine. A
 * line that names no item, or whose type is unknown, isn't a trait.
 */
export function recipeTraits(recipe: RecipeLines, settings: readonly ItemSettingLike[]): Traits {
  const lines = mainLines(recipe, settings);
  const proteins: ProteinType[] = [];
  for (const { type } of lines) {
    const protein = PROTEIN_TYPES.find((candidate) => candidate === type);
    if (protein && !proteins.includes(protein)) proteins.push(protein);
  }
  return { ingredients: lines.map((line) => line.itemKey), proteins, cuisine: recipe.cuisine ?? null };
}

/**
 * An idea's main ingredients as the screen offers them (T8's "Not for me"):
 * the same items as `recipeTraits`' `ingredients`, in the same order, each
 * with the name of the first line that is it. A `trait` sent back is one of
 * these `itemKey`s.
 */
export function mainIngredients(
  recipe: RecipeLines,
  settings: readonly ItemSettingLike[],
): { itemKey: string; name: string }[] {
  return mainLines(recipe, settings).map(({ itemKey, name }) => ({ itemKey, name }));
}

// ---------------------------------------------------------------------------
// Learned tastes

export type { TasteKind } from "./learned-tastes";
export type Taste = { kind: TasteKind; key: string; weight: number };

/**
 * One thing the user did, over the traits of the recipe or idea it was
 * about. A recipe saved from an idea is one `ideaSaved`, not also a
 * `recipeSaved`.
 */
export type TasteSignal =
  | { kind: "planned" | "recipeSaved" | "ideaSaved" | "moreLikeThis"; at: string | Date; traits: Traits }
  | {
      kind: "notForMe";
      at: string | Date;
      traits: Traits;
      reason: NotForMeReason;
      /** The ingredient or cuisine passed on, for those reasons. */
      trait?: string | null;
    };

/** A taste the user forgot: its signals from before `at` are ignored. */
export type ForgottenTaste = { kind: TasteKind; key: string; at: string | Date };

const tasteId = (kind: TasteKind, key: string) => `${kind}\u0000${key}`;
const time = (at: string | Date) => (typeof at === "string" ? Date.parse(at) : at.getTime());

/** Each trait a signal moves, with how much (before decay). */
function moves(signal: TasteSignal): { kind: TasteKind; key: string; weight: number }[] {
  const all = (weight: number) => [
    ...signal.traits.ingredients.map((key) => ({ kind: "ingredient" as const, key, weight })),
    ...signal.traits.proteins.map((key) => ({ kind: "protein" as const, key, weight })),
    ...(signal.traits.cuisine ? [{ kind: "cuisine" as const, key: signal.traits.cuisine, weight }] : []),
  ];
  if (signal.kind !== "notForMe") return all(TASTE_WEIGHTS[signal.kind]);
  if (signal.reason === "tooLong") return [];
  if ((signal.reason === "ingredient" || signal.reason === "cuisine") && signal.trait) {
    return [{ kind: signal.reason, key: signal.trait, weight: TASTE_WEIGHTS.notForMeNamed }];
  }
  return all(TASTE_WEIGHTS.notForMeOther);
}

const byWeight = (a: Taste, b: Taste) =>
  Math.abs(b.weight) - Math.abs(a.weight) || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : a.key < b.key ? -1 : 1);

/** The top `TASTES_PER_KIND_MAX` of each kind, strongest first overall. */
function topOfEachKind(tastes: Taste[]): Taste[] {
  const counts = new Map<TasteKind, number>();
  return tastes.sort(byWeight).filter((taste) => {
    const count = counts.get(taste.kind) ?? 0;
    counts.set(taste.kind, count + 1);
    return count < TASTES_PER_KIND_MAX;
  });
}

/**
 * The user's likes and dislikes from their signals. Each signal's weight
 * halves every `TASTE_HALF_LIFE_DAYS` (one dated after `now` counts in full);
 * a forgotten taste ignores its signals from before it was forgotten. Likes
 * weigh more than `TASTE_FLOOR`, dislikes less than its negative; each list
 * is the top `TASTES_PER_KIND_MAX` of each kind, strongest first.
 */
export function learnedTastes({
  signals,
  forgotten = [],
  now,
}: {
  signals: readonly TasteSignal[];
  forgotten?: readonly ForgottenTaste[];
  now: Date;
}): { likes: Taste[]; dislikes: Taste[] } {
  const forgottenAt = new Map<string, number>();
  for (const entry of forgotten) {
    const id = tasteId(entry.kind, entry.key);
    forgottenAt.set(id, Math.max(forgottenAt.get(id) ?? -Infinity, time(entry.at)));
  }

  const totals = new Map<string, Taste>();
  for (const signal of signals) {
    const at = time(signal.at);
    if (Number.isNaN(at)) continue;
    const ageDays = Math.max(0, now.getTime() - at) / DAY_MS;
    const decay = 0.5 ** (ageDays / TASTE_HALF_LIFE_DAYS);
    for (const move of moves(signal)) {
      const id = tasteId(move.kind, move.key);
      if (at < (forgottenAt.get(id) ?? -Infinity)) continue;
      const taste = totals.get(id) ?? { kind: move.kind, key: move.key, weight: 0 };
      taste.weight += move.weight * decay;
      totals.set(id, taste);
    }
  }

  const tastes = [...totals.values()];
  return {
    likes: topOfEachKind(tastes.filter((taste) => taste.weight > TASTE_FLOOR)),
    dislikes: topOfEachKind(tastes.filter((taste) => taste.weight < -TASTE_FLOOR)),
  };
}

// ---------------------------------------------------------------------------
// Words

/** How a taste reads mid-sentence when the caller has no name for it: the item, the cuisine, the protein. */
export function tasteLabel(taste: Pick<Taste, "kind" | "key">): string {
  if (taste.kind === "cuisine") return cuisineLabel(taste.key);
  if (taste.kind === "protein") {
    return (PRODUCT_TYPES.find((type) => type.key === taste.key)?.label ?? taste.key).toLowerCase();
  }
  return taste.key;
}

/**
 * A taste as Preferences says it: "You often cook with chicken thighs",
 * "Mexican dishes come up a lot", "You've passed on cilantro". `label` is how
 * the taste reads mid-sentence (the user's name for an item); `tasteLabel`'s
 * when left out.
 */
export function describeTaste(taste: Taste, label = tasteLabel(taste)): string {
  if (taste.weight >= 0) {
    return taste.kind === "cuisine" ? `${label} dishes come up a lot` : `You often cook with ${label}`;
  }
  return taste.kind === "cuisine" ? `You've passed on ${label} dishes` : `You've passed on ${label}`;
}

// ---------------------------------------------------------------------------
// Familiarity

/**
 * How many of the main ingredients the user has bought in the last
 * `RECENT_PURCHASE_DAYS`: "You buy 5 of these 7". Purchase items are keyed
 * with merges followed, as traits are.
 */
export function familiarity(
  traits: Pick<Traits, "ingredients">,
  purchaseItems: readonly { itemKey: string; lastPurchasedAt: string }[],
  now: Date,
): { bought: number; of: number } {
  const since = now.getTime() - RECENT_PURCHASE_DAYS * DAY_MS;
  const recent = new Set(
    purchaseItems.filter((item) => Date.parse(item.lastPurchasedAt) >= since).map((item) => item.itemKey),
  );
  return {
    bought: traits.ingredients.filter((item) => recent.has(item)).length,
    of: traits.ingredients.length,
  };
}

// ---------------------------------------------------------------------------
// Repeated dishes

/**
 * Whether two ideas are the same dish under any title: the same cuisine, and
 * at least half of the smaller set of main ingredients shared. Two Mexican
 * chicken-thigh dishes are; a Thai one with the same thighs isn't. With no
 * cuisine or no main ingredients on either side, only the title can say
 * (`checkDraft`). Settled with the owner on 2026-12-14, with the week's
 * batch allowance.
 */
export function sameDish(a: Traits, b: Traits): boolean {
  if (a.cuisine === null || a.cuisine !== b.cuisine) return false;
  const smaller = Math.min(a.ingredients.length, b.ingredients.length);
  if (smaller === 0) return false;
  const shared = a.ingredients.filter((item) => b.ingredients.includes(item)).length;
  return shared * 2 >= smaller;
}

/** An idea already shown, as the dish check reads it. */
export type RecentDish = { title: string; traits: Traits };

/**
 * The reason a draft repeats one of `recent` (this week's ideas), for the
 * revision prompt to quote; null when it doesn't. The idea writer adds it to
 * `checkDraft`'s reasons: the dish check needs the deal math (`recipeTraits`),
 * which the ideas' contract module doesn't load.
 */
export function repeatedDishReason(traits: Traits, recent: readonly RecentDish[]): string | null {
  const earlier = recent.find((dish) => sameDish(traits, dish.traits));
  return earlier ? `It's too close to "${earlier.title}", suggested earlier this week: make a different dish.` : null;
}
