/**
 * The fake model's meal ideas (Phase 6 T6), worked out from the context the
 * writer sends (modules/meal-ideas/prompts.ts), so a test or an e2e run gets
 * the same ideas every time and can see its inputs change them.
 *
 * - Two close ideas, each from one of the user's items on sale (the unused
 *   ones come first in the context), else from their staples; the new one from
 *   the first new item on sale, else the first item to try this week.
 *   "Example Chicken Thigh Skillet" with "1.5 lbs chicken thighs".
 * - Never-suggest and dislikes are honored: an item or cuisine named in
 *   either is never used.
 * - Cuisines turn with the week's earlier ideas, so a refresh built on the
 *   same item is still a different dish.
 * - `badAmount` writes one amount to buy that doesn't parse ("some"), so the
 *   revision path runs; the fake revision replaces it with "1 lb".
 */
import { groceryItemKey } from "@todo-app/shared";
import { parseTypedQuantity } from "@todo-app/shared/shopping-list";
import { cuisineLabel, type IdeaDraft, type IdeasOutput } from "@todo-app/shared/meal-ideas";

import {
  CONTEXT_MARKER,
  DRAFTS_MARKER,
  type DraftToFix,
  type IdeaPromptContext,
} from "../../../modules/meal-ideas/prompts";
import type { LlmRequest } from "./client";

/**
 * The cuisines the fake turns through, with the dish word its titles use: at
 * least one for each idea a week allows (three batches of three), since two
 * dishes of one cuisine are the same dish here (each has onion).
 */
const FAKE_CUISINES = [
  ["american", "Skillet"],
  ["mexican", "Tacos"],
  ["italian", "Pasta"],
  ["chinese", "Stir-Fry"],
  ["indian", "Curry"],
  ["greek", "Sheet Pan"],
  ["japanese", "Rice Bowl"],
  ["thai", "Noodles"],
  ["french", "Stew"],
] as const;

function requestText(request: LlmRequest<unknown>): string {
  return request.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
}

/** The JSON after `marker`, up to the next blank line. */
function readBlock<T>(text: string, marker: string): T {
  const start = text.indexOf(marker);
  if (start < 0) throw new Error(`The fake model found no "${marker}" in the request`);
  const rest = text.slice(start + marker.length).trimStart();
  const end = rest.indexOf("\n\n");
  return JSON.parse(end < 0 ? rest : rest.slice(0, end)) as T;
}

const titleCase = (text: string) => text.replace(/\b\p{L}/gu, (letter) => letter.toUpperCase());

/** "chicken thighs" for "chicken thigh": a line's name, as a recipe writes it, when it still names the item. */
function plural(item: string): string {
  const plural = /(s|sh|ch|x|z)$/.test(item) ? item : `${item}s`;
  return groceryItemKey(plural) === item ? plural : item;
}

export type FakeIdeasOptions = {
  /** Write "some" as the first close idea's first amount to buy, so the revision path runs. */
  badAmount?: boolean;
};

/** The fake's answer to an `ideas` call. */
export function fakeIdeas(request: LlmRequest<unknown>, options: FakeIdeasOptions = {}): IdeasOutput {
  const context = readBlock<IdeaPromptContext>(requestText(request), CONTEXT_MARKER);
  const avoided = new Set([...context.neverSuggest, ...context.dislikes].map((word) => word.toLowerCase()));
  const allowedItem = (item: string) => !avoided.has(item.toLowerCase());
  const cuisines = FAKE_CUISINES.filter(([key]) => {
    const label = cuisineLabel(key).toLowerCase();
    return !avoided.has(label) && !avoided.has(`${label} dishes`);
  });
  const earlier = new Set(context.earlierIdeas.map((idea) => idea.title.toLowerCase()));
  const turn = context.earlierIdeas.length;
  const minutes = Math.max(5, Math.min(30, context.weeknightMinutes ?? 30));

  const yours = (context.sales?.yours ?? []).filter(allowedItem);
  const closeItems = yours.length > 0 ? yours : context.staples.filter(allowedItem);
  const fallbackClose = ["chicken thigh", "black bean", "ground beef"].filter(allowedItem);
  const newItems = (context.sales?.newItems ?? []).filter(allowedItem);
  const newItem = newItems[0] ?? context.tryThisWeek.find(allowedItem) ?? "tofu";

  function idea(item: string, kind: IdeaDraft["kind"], index: number, anchored: boolean): IdeaDraft {
    const [cuisine, dish] = cuisines[(turn + index) % cuisines.length] ?? FAKE_CUISINES[0];
    let title = `Example ${titleCase(item)} ${dish}`;
    for (let n = 2; earlier.has(title.toLowerCase()); n += 1) title = `Example ${titleCase(item)} ${dish} ${n}`;
    const ingredients: IdeaDraft["ingredients"] = [
      { name: plural(item), quantity: "1.5 lbs", storeQuantity: "1.5 lbs", bulk: false },
      ...(allowedItem("onion") ? [{ name: "onion", quantity: "1, sliced", storeQuantity: "1 lb", bulk: false }] : []),
      { name: "olive oil", quantity: "2 tbsp", storeQuantity: "1 bottle", bulk: true },
    ];
    return {
      title,
      description: `${titleCase(item)}, cooked simply. A fake idea for tests.`,
      cuisine,
      kind,
      totalMinutes: minutes,
      servings: context.servings,
      ingredients,
      steps: [`Cook the ${plural(item)} with the onion.`, "Serve."],
      anchors: anchored ? [item] : [],
      why: kind === "new" ? `Something new: ${item}` : `Built on ${item}, which you buy`,
    };
  }

  const close = [0, 1].map((index) => {
    const pool = closeItems.length > 0 ? closeItems : fallbackClose;
    const item = pool[index % pool.length] ?? "chicken thigh";
    return idea(item, "close", index, yours.includes(item));
  });
  const ideas = [...close, idea(newItem, "new", 2, newItems.includes(newItem))];
  if (options.badAmount && ideas[0]?.ingredients[0]) ideas[0].ingredients[0].storeQuantity = "some";
  return { ideas };
}

/**
 * The fake's answer to an `ideasRevision` call: each draft with its amounts
 * to buy that don't parse made "1 lb", and a repeat retitled in the next
 * cuisine. Whatever else failed is sent back as it was, to fail again.
 */
export function fakeRevision(request: LlmRequest<unknown>): IdeasOutput {
  const drafts = readBlock<DraftToFix[]>(requestText(request), DRAFTS_MARKER);
  return {
    ideas: drafts.map(({ draft, reasons }) => {
      const fixed: IdeaDraft = {
        ...draft,
        ingredients: draft.ingredients.map((line) =>
          parseTypedQuantity(line.storeQuantity) ? line : { ...line, storeQuantity: "1 lb" },
        ),
      };
      if (reasons.some((reason) => /too close|suggested recently|already one of/.test(reason))) {
        const at = FAKE_CUISINES.findIndex(([key]) => key === draft.cuisine);
        const [cuisine, dish] = FAKE_CUISINES[(at + 1) % FAKE_CUISINES.length];
        fixed.cuisine = cuisine;
        fixed.title = `${draft.title} ${dish}`;
      }
      return fixed;
    }),
  };
}
