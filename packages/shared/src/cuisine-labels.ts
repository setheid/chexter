/**
 * What each cuisine is called on screen and in prompts. Apart from
 * cuisines.ts, and not in the package's main entry, so the app's entry chunk
 * carries only the keys: the screens that show cuisines (Meal planning,
 * Preferences) import these as `@todo-app/shared/cuisine-labels`.
 */
import { CUISINE_KEYS, type Cuisine } from "./cuisines";

const LABELS: Record<Cuisine, string> = {
  american: "American",
  southern: "Southern",
  cajun: "Cajun",
  "tex-mex": "Tex-Mex",
  mexican: "Mexican",
  caribbean: "Caribbean",
  "latin-american": "Latin American",
  italian: "Italian",
  french: "French",
  spanish: "Spanish",
  greek: "Greek",
  mediterranean: "Mediterranean",
  "middle-eastern": "Middle Eastern",
  "north-african": "North African",
  indian: "Indian",
  thai: "Thai",
  vietnamese: "Vietnamese",
  chinese: "Chinese",
  japanese: "Japanese",
  korean: "Korean",
  filipino: "Filipino",
  german: "German",
  "eastern-european": "Eastern European",
  british: "British",
};

/** Each cuisine's key and its words, in `CUISINE_KEYS`' order. */
export const CUISINES: readonly { key: Cuisine; label: string }[] = CUISINE_KEYS.map((key) => ({
  key,
  label: LABELS[key],
}));

/** "Mexican" for `mexican`; a key this build doesn't know, as it is. */
export function cuisineLabel(key: string): string {
  return Object.hasOwn(LABELS, key) ? LABELS[key as Cuisine] : key;
}
