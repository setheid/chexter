/**
 * The never-suggest list (Phase 6 T6): ingredients and cuisines the user said
 * never to put in a meal idea. Its own module, so the profile's contract
 * (`@todo-app/shared/profile`) can carry the list without loading the meal
 * ideas' contract, and the ideas' contract re-exports it.
 */
import { z } from "zod";

import { INGREDIENT_NAME_MAX_LENGTH } from "./recipes";

/** The most entries on a profile's never-suggest list. */
export const NEVER_SUGGEST_MAX = 200;

/**
 * The longest trait a request names: an item key of an idea's line (its name
 * is at most INGREDIENT_NAME_MAX_LENGTH, and a key at most twice that), or a
 * cuisine key.
 */
export const IDEA_TRAIT_MAX_LENGTH = 2 * INGREDIENT_NAME_MAX_LENGTH;

/** An entry on the profile's never-suggest list (T6 stores it; T9 removes one). */
export const neverSuggestEntrySchema = z.object({
  kind: z.enum(["ingredient", "cuisine"]),
  key: z.string().min(1).max(IDEA_TRAIT_MAX_LENGTH),
});

export type NeverSuggestEntry = z.infer<typeof neverSuggestEntrySchema>;
