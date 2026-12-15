/**
 * Suggested combines (Phase 6 T7): items in one user's Purchase history that
 * the extraction model takes to be the same thing written two ways ("Chix
 * breast bnls" and "Chicken breast"). Purchase history asks for them with
 * `POST /api/items/combine-suggestions`, and the user settles each pair
 * through `PATCH /api/items`: Combine sends `mergeInto`, exactly as a combine
 * by hand, and Not the same sends `distinctFrom`, so the pair isn't suggested
 * again. Nothing about a suggestion is stored.
 *
 * Its own module, imported as `@todo-app/shared/combine-suggestions`, so only
 * Purchase history's chunk loads it.
 */
import { z } from "zod";

import { ITEM_KEY_MAX_LENGTH } from "./item-settings";

/** The most pairs one ask answers. */
export const COMBINE_SUGGESTIONS_MAX = 10;
/** The most items one ask sends the model: the most bought first. */
export const COMBINE_ITEMS_MAX = 300;

/**
 * One suggested pair: `from` is combined into `into`, so its purchases count
 * there and `into`'s name is kept. The names are the items' as Purchase
 * history shows them, never the model's words.
 */
export const combineSuggestionSchema = z.object({
  from: z.string().min(1).max(ITEM_KEY_MAX_LENGTH),
  into: z.string().min(1).max(ITEM_KEY_MAX_LENGTH),
  fromName: z.string().min(1),
  intoName: z.string().min(1),
});

/** No bound on the count: a later server answering more shouldn't fail an older tab. */
export const combineSuggestionsResponseSchema = z.object({
  pairs: z.array(combineSuggestionSchema),
});

export type CombineSuggestion = z.infer<typeof combineSuggestionSchema>;
export type CombineSuggestionsResponse = z.infer<typeof combineSuggestionsResponseSchema>;
