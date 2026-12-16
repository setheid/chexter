/**
 * What Chexter has learned (Phase 6 T9): the contract of `/api/tastes`, and
 * the forgotten tastes the profile keeps. The tastes themselves are worked
 * out on read by the server (`learnedTastes` in `@todo-app/shared/tastes`,
 * which loads the deal math); this module carries only what Preferences and
 * the profile need, so neither loads that math.
 *
 * Its own module, imported as `@todo-app/shared/learned-tastes`: only the
 * backend and the lazy Preferences screen need it.
 */
import { z } from "zod";

import { ITEM_KEY_MAX_LENGTH } from "./item-settings";
import { IDEA_TRAIT_MAX_LENGTH, neverSuggestEntrySchema } from "./never-suggest";

export type { NeverSuggestEntry } from "./never-suggest";

/** The kinds of taste: a main ingredient's item, a cuisine, a protein's product type. */
export const TASTE_KINDS = ["ingredient", "cuisine", "protein"] as const;
export const tasteKindSchema = z.enum(TASTE_KINDS);

/** The most tastes a profile keeps as forgotten. Past it, forgetting another is refused. */
export const FORGOTTEN_TASTES_MAX = 500;

export const FORGOTTEN_TASTES_FULL_MESSAGE = `You can forget up to ${FORGOTTEN_TASTES_MAX} things. That's the most Chexter keeps.`;

/**
 * The longest key a taste can have: an ingredient's is an item key (a merge
 * target can be any item, up to `ITEM_KEY_MAX_LENGTH`); a cuisine's or a
 * protein's is far shorter. Every taste `GET` shows can be forgotten.
 */
export const TASTE_KEY_MAX_LENGTH = Math.max(ITEM_KEY_MAX_LENGTH, IDEA_TRAIT_MAX_LENGTH);

/** A taste the user forgot: its signals from before `at` are ignored, later ones count again. */
export const forgottenTasteSchema = z.object({
  kind: tasteKindSchema,
  key: z.string().min(1).max(TASTE_KEY_MAX_LENGTH),
  at: z.iso.datetime(),
});

/**
 * `POST /api/tastes/forget` and `/unforget` (Undo): the taste, as `GET`
 * named it.
 */
export const tasteRequestSchema = z.strictObject({
  kind: tasteKindSchema,
  key: z.string().min(1).max(TASTE_KEY_MAX_LENGTH),
});

/**
 * `DELETE /api/tastes/never-suggest` takes the entry off the list; `POST`
 * puts it back (Undo). The entry as `GET` named it.
 */
export const neverSuggestRequestSchema = z.strictObject(neverSuggestEntrySchema.shape);

/**
 * A learned taste as Preferences shows it. `kind` is read as a plain string,
 * so a kind added later can't fail an older tab's whole answer.
 * - `label`: how it reads mid-sentence ("chicken thighs", "Mexican"), for
 *   the button's name ("Forget chicken thighs").
 * - `text`: the sentence (`describeTaste`): "You often cook with chicken thighs".
 */
export const learnedTasteSchema = z.object({
  kind: z.string().min(1),
  key: z.string().min(1),
  label: z.string().min(1),
  text: z.string().min(1),
});

/** A never-suggest entry as Preferences shows it: `text` is the line ("Cilantro", "Mexican dishes"). */
export const neverSuggestedSchema = z.object({
  kind: z.string().min(1),
  key: z.string().min(1),
  label: z.string().min(1),
  text: z.string().min(1),
});

/**
 * `GET /api/tastes`, and the answer to each change: likes and dislikes,
 * strongest first, and the never-suggest list, oldest first. A dislike that
 * is also on the never-suggest list shows only there.
 */
export const learnedTastesResponseSchema = z.object({
  likes: z.array(learnedTasteSchema),
  dislikes: z.array(learnedTasteSchema),
  neverSuggest: z.array(neverSuggestedSchema),
});

export type TasteKind = (typeof TASTE_KINDS)[number];
export type ForgottenTaste = z.infer<typeof forgottenTasteSchema>;
export type TasteRequest = z.infer<typeof tasteRequestSchema>;
export type NeverSuggestRequest = z.infer<typeof neverSuggestRequestSchema>;
export type LearnedTaste = z.infer<typeof learnedTasteSchema>;
export type NeverSuggested = z.infer<typeof neverSuggestedSchema>;
export type LearnedTastesResponse = z.infer<typeof learnedTastesResponseSchema>;
