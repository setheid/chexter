/**
 * The fake model's product checks (Phase 6 T10): a product is the item
 * unless its description names something made from it or with it (a word
 * from a small table: soup, sauce, seasoning, jerky…), which is what the
 * prompt asks the model to refuse. So "Pork Shoulder Roast" is pork
 * shoulder, and "Chicken Noodle Soup" isn't chicken. Every pair is answered,
 * by its number, with its ingredient copied.
 */
import type { LlmRequest } from "./client";

/** Words that make a product something other than the ingredient it names. */
const FAKE_NOT_THE_ITEM = new Set([
  "bouillon",
  "broth",
  "chips",
  "dressing",
  "jerky",
  "kit",
  "pesto",
  "pie",
  "ravioli",
  "rinds",
  "salad",
  "sauce",
  "seasoning",
  "soup",
]);

type PromptPair = { id: number; ingredient: string; product: string };

/** The pairs, from the prompt's line of JSON. */
function readPairs(request: LlmRequest<unknown>): PromptPair[] {
  const text = request.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
  const line = text.split("\n").find((candidate) => candidate.startsWith("["));
  return line ? (JSON.parse(line) as PromptPair[]) : [];
}

export function fakeProductCheck(request: LlmRequest<unknown>): {
  verdicts: { id: number; ingredient: string; sameItem: boolean }[];
} {
  return {
    verdicts: readPairs(request).map(({ id, ingredient, product }) => ({
      id,
      ingredient,
      sameItem: !product
        .toLowerCase()
        .split(/[^a-z]+/)
        .some((word) => FAKE_NOT_THE_ITEM.has(word)),
    })),
  };
}
