/**
 * How the fake model answers each kind of call (fake.ts). Each answer is
 * worked out from the request alone, so a test or an e2e run gets the same
 * answer every time. The task that adds a kind adds its responder here (T3
 * cuisine, T5 receipt, T6 ideas and revisions, T7 combines, T10 product
 * checks); a kind with none fails loudly in the fake.
 */
import type { LlmKind, LlmRequest } from "./client";
import { fakeCombines } from "./fake-combines";
import { fakeIdeas, fakeRevision } from "./fake-ideas";
import { fakeProductCheck } from "./fake-product-check";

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

/**
 * The receipt reader's canned items (T5), whatever the photos: invented
 * products, as printed, with one by weight and one with a UPC. Named by the
 * route as a paste's lines are: Kroger 2% reduced fat milk, Bananas (2.31
 * lb), Example Farms brown eggs (UPC 0000000000123) and ground beef.
 */
export const FAKE_RECEIPT_ITEMS = [
  { text: "KRO 2% RF MLK GAL", brand: null, quantity: null, unit: null, code: null },
  { text: "BANANAS", brand: null, quantity: 2.31, unit: "lb", code: "4011" },
  {
    text: "Example Farms Large Brown Eggs 12 ct",
    brand: "Example Farms",
    quantity: null,
    unit: null,
    code: "0000000000123",
  },
  { text: "GRND BEEF 80/20", brand: null, quantity: 2, unit: null, code: null },
] as const;

function fakeReceipt(): { items: (typeof FAKE_RECEIPT_ITEMS)[number][] } {
  return { items: [...FAKE_RECEIPT_ITEMS] };
}

export const FAKE_RESPONDERS: Partial<Record<LlmKind, FakeResponder>> = {
  cuisine: fakeCuisine,
  receipt: fakeReceipt,
  ideas: (request) => fakeIdeas(request),
  ideasRevision: fakeRevision,
  combines: fakeCombines,
  productCheck: fakeProductCheck,
};
