/**
 * How the fake model answers each kind of call (fake.ts). Each answer is
 * worked out from the request alone, so a test or an e2e run gets the same
 * answer every time. The task that adds a kind adds its responder here (T3
 * cuisine, T5 receipt, T6 ideas and revisions, T7 combines, T10 product
 * checks); a kind with none fails loudly in the fake.
 */
import type { LlmKind, LlmRequest } from "./client";

/** An answer in the shape of the request's schema; the metered client checks it. */
export type FakeResponder = (request: LlmRequest<unknown>) => unknown;

/** The request's text, as the model would read it: the user turn only, not the system prompt. */
function requestText(request: LlmRequest<unknown>): string {
  return request.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
}

/**
 * The cuisine by keywords in the recipe's name and ingredients (T3): tortilla
 * or taco is Mexican; pasta or parmesan, Italian; soy sauce or ginger,
 * Chinese; anything else, American.
 */
const FAKE_CUISINE_KEYWORDS: readonly (readonly [RegExp, string])[] = [
  [/\b(tortillas?|tacos?)\b/, "mexican"],
  [/\b(pasta|parmesan)\b/, "italian"],
  [/\b(soy sauce|ginger)\b/, "chinese"],
];

function fakeCuisine(request: LlmRequest<unknown>): { cuisine: string } {
  const text = requestText(request).toLowerCase();
  return { cuisine: FAKE_CUISINE_KEYWORDS.find(([pattern]) => pattern.test(text))?.[1] ?? "american" };
}

export const FAKE_RESPONDERS: Partial<Record<LlmKind, FakeResponder>> = {
  cuisine: fakeCuisine,
};
