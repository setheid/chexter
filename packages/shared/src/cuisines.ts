/**
 * The cuisines a recipe (Phase 6 T3) or an idea (T2) is tagged with: their
 * keys, and the schema a request or the model's answer is checked with. Its
 * own module, since both the recipe contract and the meal-ideas contract take
 * one, and `meal-ideas` imports the recipe contract. The words for each are
 * in cuisine-labels.ts, kept apart so the entry chunk, which checks recipe
 * requests with these keys, doesn't carry them.
 *
 * A closed list, so tastes group. A key may be added later, which is why
 * response schemas read a cuisine as a plain string: an older tab must still
 * parse a newer answer.
 */
import { z } from "zod";

export const CUISINE_KEYS = [
  "american",
  "southern",
  "cajun",
  "tex-mex",
  "mexican",
  "caribbean",
  "latin-american",
  "italian",
  "french",
  "spanish",
  "greek",
  "mediterranean",
  "middle-eastern",
  "north-african",
  "indian",
  "thai",
  "vietnamese",
  "chinese",
  "japanese",
  "korean",
  "filipino",
  "german",
  "eastern-european",
  "british",
] as const;

export type Cuisine = (typeof CUISINE_KEYS)[number];

/** A cuisine as a request or the model sends it: one of `CUISINE_KEYS`. */
export const cuisineSchema = z.enum(CUISINE_KEYS);
