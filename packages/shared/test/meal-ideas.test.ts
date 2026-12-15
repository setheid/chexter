import { describe, expect, it } from "vitest";

import { DEAL_INGREDIENT_TYPES, searchTermFor } from "../src/deals";
import { normalizeItem } from "../src/items";
import {
  checkDraft,
  CUISINES,
  DRAFT_CHECK_LABELS,
  cuisineLabel,
  cuisineSchema,
  draftToRecipeRequest,
  EXPLORATION_ITEMS,
  EXPLORATION_TERMS_MAX,
  explorationSeed,
  ideaDraftSchema,
  ideaWeekStart,
  nextIdeaWeekStart,
  ideaFeedbackRequestSchema,
  ideaRefSchema,
  ideasOutputSchema,
  ideaTitleKey,
  IDEAS_PER_BATCH,
  mealIdeasResponseSchema,
  selectExplorationTerms,
  type DraftContext,
  type IdeaDraft,
} from "../src/meal-ideas";
import { productTypeKeyFor } from "../src/product-types";
import { createRecipeRequestSchema } from "../src/recipes";

const NOW = new Date("2026-12-09T12:00:00.000Z"); // a Wednesday
const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();

function draft(overrides: Partial<IdeaDraft> = {}): IdeaDraft {
  return {
    title: "Example Chicken Thigh Skillet",
    description: "Seared thighs with peppers and onions.",
    cuisine: "american",
    kind: "close",
    totalMinutes: 35,
    servings: 4,
    ingredients: [
      { name: "chicken thighs", quantity: "8 thighs", storeQuantity: "1.5 lbs", bulk: false },
      { name: "bell pepper", quantity: "2 peppers", storeQuantity: "2 peppers", bulk: false },
      { name: "olive oil", quantity: "2 tbsp", storeQuantity: "1 bottle", bulk: true },
    ],
    steps: ["Sear the thighs.", "Add the peppers."],
    anchors: ["chicken thigh"],
    why: "Like your weeknight skillets",
    ...overrides,
  };
}

const context = (overrides: Partial<DraftContext> = {}): DraftContext => ({
  saleItems: ["chicken thigh"],
  explorationItems: ["fennel"],
  neverSuggest: [],
  timeBudgetMinutes: null,
  savedTitles: [],
  recentTitles: [],
  settings: [],
  ...overrides,
});

describe("cuisines", () => {
  it("has unique keys, each with a label", () => {
    const keys = CUISINES.map((cuisine) => cuisine.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(cuisineSchema.safeParse("mexican").success).toBe(true);
    expect(cuisineSchema.safeParse("klingon").success).toBe(false);
  });

  it("labels a known key and passes an unknown one through", () => {
    expect(cuisineLabel("tex-mex")).toBe("Tex-Mex");
    expect(cuisineLabel("some-later-key")).toBe("some-later-key");
  });
});

describe("exploration items", () => {
  it.each(EXPLORATION_ITEMS)("%s is its own key, a searchable term and a main ingredient's type", (item) => {
    expect(normalizeItem(item)).toBe(item);
    expect(searchTermFor(item)).toBe(item);
    expect(DEAL_INGREDIENT_TYPES).toContain(productTypeKeyFor(item));
  });

  it("lists each item once, about 40 of them", () => {
    expect(new Set(EXPLORATION_ITEMS).size).toBe(EXPLORATION_ITEMS.length);
    expect(EXPLORATION_ITEMS.length).toBeGreaterThanOrEqual(35);
  });

  const select = (overrides: Partial<Parameters<typeof selectExplorationTerms>[0]> = {}) =>
    selectExplorationTerms({
      recipes: [],
      purchaseItems: [],
      settings: [],
      seed: explorationSeed("user-a", NOW),
      now: NOW,
      ...overrides,
    });

  it("is capped", () => {
    const terms = select();
    expect(terms).toHaveLength(EXPLORATION_TERMS_MAX);
    expect(new Set(terms).size).toBe(terms.length);
  });

  it("leaves out the user's recipe items, recent purchases, never-suggest list and other stores', through merges", () => {
    const everything = select({ seed: "fixed" });
    const [inRecipe, bought, never, merged, elsewhere, mergedElsewhere, atKroger] = everything;
    const terms = selectExplorationTerms({
      recipes: [{ ingredients: [{ name: `2 lbs ${inRecipe}` }, { name: "my special veg" }] }],
      purchaseItems: [
        { itemKey: bought, lastPurchasedAt: daysAgo(30) },
        // Bought, but long ago: still new to them.
        { itemKey: "kale", lastPurchasedAt: daysAgo(400) },
      ],
      settings: [
        { itemKey: merged, mergeInto: "my special veg" },
        { itemKey: elsewhere, store: "Costco" },
        // Merged into an item bought at another store.
        { itemKey: mergedElsewhere, mergeInto: "farm stand veg" },
        { itemKey: "farm stand veg", store: "Farmers market" },
        // A null store is Kroger: still searched.
        { itemKey: atKroger, store: null },
      ],
      neverSuggest: [{ kind: "ingredient", key: never }],
      seed: "fixed",
      now: NOW,
    });
    for (const item of [inRecipe, bought, never, merged, elsewhere, mergedElsewhere]) {
      expect(terms).not.toContain(item);
    }
    expect(terms).toContain(atKroger);
    expect(terms).toHaveLength(EXPLORATION_TERMS_MAX);
  });

  it("counts a purchase as recent for six months", () => {
    const allBut = (kept: string, keptDaysAgo: number) =>
      select({
        purchaseItems: EXPLORATION_ITEMS.map((itemKey) => ({
          itemKey,
          lastPurchasedAt: daysAgo(itemKey === kept ? keptDaysAgo : 1),
        })),
      });
    expect(allBut("kale", 170)).toEqual([]);
    expect(allBut("kale", 200)).toEqual(["kale"]);
  });

  it("is the same all week and different the next", () => {
    const monday = new Date("2026-12-07T00:00:00.000Z");
    const sunday = new Date("2026-12-13T23:59:00.000Z");
    const nextMonday = new Date("2026-12-14T00:00:00.000Z");
    expect(explorationSeed("user-a", monday)).toBe(explorationSeed("user-a", sunday));
    expect(select({ seed: explorationSeed("user-a", monday) })).toEqual(
      select({ seed: explorationSeed("user-a", sunday) }),
    );
    expect(select({ seed: explorationSeed("user-a", nextMonday) })).not.toEqual(
      select({ seed: explorationSeed("user-a", monday) }),
    );
    expect(select({ seed: explorationSeed("user-b", monday) })).not.toEqual(
      select({ seed: explorationSeed("user-a", monday) }),
    );
  });
});

describe("the draft schema", () => {
  it("takes a draft and bounds it", () => {
    expect(ideaDraftSchema.safeParse(draft()).success).toBe(true);
    expect(ideaDraftSchema.safeParse(draft({ totalMinutes: 4 })).success).toBe(false);
    expect(ideaDraftSchema.safeParse(draft({ anchors: ["a", "b", "c", "d"] })).success).toBe(false);
    expect(ideaDraftSchema.safeParse(draft({ ingredients: [] })).success).toBe(false);
    expect(ideaDraftSchema.safeParse({ ...draft(), cuisine: "klingon" }).success).toBe(false);
    expect(ideasOutputSchema.safeParse({ ideas: Array(IDEAS_PER_BATCH + 1).fill(draft()) }).success).toBe(false);
  });
});

describe("checkDraft", () => {
  it("passes a clean draft, with its anchors as item keys", () => {
    expect(checkDraft(draft(), context())).toEqual({ ok: true, anchors: ["chicken thigh"] });
  });

  const cases: Array<[string, Partial<IdeaDraft>, Partial<DraftContext>, string]> = [
    [
      "a line that names no item",
      {
        ingredients: [
          ...draft().ingredients,
          { name: "2 lbs", quantity: "2 lbs", storeQuantity: "2 lbs", bulk: false },
        ],
      },
      {},
      `"2 lbs" doesn't name an ingredient to buy.`,
    ],
    [
      "a store quantity that isn't an amount",
      {
        ingredients: [
          ...draft().ingredients,
          { name: "basil", quantity: "a handful", storeQuantity: "some", bulk: false },
        ],
      },
      {},
      `'some' isn't an amount to buy for basil: give one amount and unit, like "2 lbs" or "1 bunch".`,
    ],
    [
      "a never-suggest ingredient, through merges",
      {
        ingredients: [
          ...draft().ingredients,
          { name: "scallions", quantity: "2", storeQuantity: "1 bunch", bulk: false },
        ],
      },
      {
        neverSuggest: [{ kind: "ingredient", key: "onion top" }],
        settings: [{ itemKey: "green onion", mergeInto: "onion top" }],
      },
      "scallions is on the list of things never to suggest.",
    ],
    [
      "a never-suggest cuisine",
      {},
      { neverSuggest: [{ kind: "cuisine", key: "american" }] },
      "American dishes are on the list of things never to suggest.",
    ],
    [
      "over the time budget",
      { totalMinutes: 50 },
      { timeBudgetMinutes: 45 },
      "It takes 50 minutes, over the weeknight limit of 45 minutes.",
    ],
    [
      "an anchor not on the list",
      { anchors: ["chicken thigh", "salmon"] },
      {},
      `"salmon" isn't one of the items on sale.`,
    ],
    [
      "an anchor not in the ingredients",
      { anchors: ["chicken thigh", "fennel"] },
      {},
      `"fennel" is named as on sale but isn't in the ingredients: name its line "fennel", as the sale list spells it.`,
    ],
    [
      "a close idea with none of the user's items",
      { anchors: [] },
      {},
      "Build this idea around at least one of the user's own items on sale, and name it as an anchor.",
    ],
    [
      "the new idea without an exploration item",
      { kind: "new" },
      {},
      "Build the new idea around one of the new items on sale, and name it as an anchor.",
    ],
    [
      "a saved recipe's title",
      {},
      { savedTitles: ["example chicken-thigh skillet!"] },
      `"Example Chicken Thigh Skillet" is already one of the user's recipes.`,
    ],
    [
      "a recent idea's title",
      {},
      { recentTitles: ["  Example Chicken Thigh   Skillet "] },
      `"Example Chicken Thigh Skillet" was suggested recently.`,
    ],
  ];

  it.each(cases)("refuses %s", (_name, draftOverrides, contextOverrides, reason) => {
    const result = checkDraft(draft(draftOverrides), context(contextOverrides));
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reasons).toEqual([reason]);
    // One code for each reason, from the labeled list.
    expect(result.ok === false && result.codes).toHaveLength(1);
    expect(Object.keys(DRAFT_CHECK_LABELS)).toContain(result.ok === false && result.codes[0]);
  });

  it("gives every reason at once", () => {
    const result = checkDraft(draft({ totalMinutes: 90, anchors: ["salmon"] }), context({ timeBudgetMinutes: 30 }));
    expect(result.ok === false && result.reasons).toHaveLength(3);
    expect(result.ok === false && result.codes).toEqual(["overTime", "anchorNotOnSale", "closeWithoutSale"]);
  });

  it("needs no anchor when nothing of that kind is on sale, and drops anchors with no sales", () => {
    expect(checkDraft(draft({ anchors: [] }), context({ saleItems: [] }))).toEqual({ ok: true, anchors: [] });
    expect(checkDraft(draft({ kind: "new", anchors: ["chicken thigh"] }), context({ explorationItems: [] }))).toEqual({
      ok: true,
      anchors: ["chicken thigh"],
    });
    expect(checkDraft(draft({ anchors: ["anything"] }), context({ saleItems: [], explorationItems: [] }))).toEqual({
      ok: true,
      anchors: [],
    });
  });

  it("takes a new idea built on an exploration item, and an anchor through merges, each once", () => {
    const fennel = { name: "fennel", quantity: "1 bulb", storeQuantity: "1 bulb", bulk: false };
    expect(
      checkDraft(draft({ kind: "new", ingredients: [...draft().ingredients, fennel], anchors: ["Fennel"] }), context()),
    ).toEqual({ ok: true, anchors: ["fennel"] });
    expect(
      checkDraft(
        draft({ anchors: ["chicken thighs", "Chicken thigh"] }),
        context({ saleItems: ["thighs"], settings: [{ itemKey: "chicken thigh", mergeInto: "thighs" }] }),
      ),
    ).toEqual({ ok: true, anchors: ["thighs"] });
  });

  it("follows the user's merges for exploration items too", () => {
    const kale = { name: "kale", quantity: "1 bunch", storeQuantity: "1 bunch", bulk: false };
    expect(
      checkDraft(
        draft({ kind: "new", ingredients: [...draft().ingredients, kale], anchors: ["kale"] }),
        context({ explorationItems: ["kale"], settings: [{ itemKey: "kale", mergeInto: "curly kale" }] }),
      ),
    ).toEqual({ ok: true, anchors: ["curly kale"] });
  });
});

describe("ideaTitleKey", () => {
  it.each([
    ["Sheet-Pan Chicken", "sheet pan chicken"],
    ["  Chili,  Mild! ", "chili mild"],
    ["Ｆｕｌｌ　Width", "full width"],
    [" 🌮  🌮 ", "🌮 🌮"],
  ])("%s → %s", (title, key) => expect(ideaTitleKey(title)).toBe(key));

  it("doesn't count two titles with no letters or digits as a repeat", () => {
    expect(ideaTitleKey("!!!")).not.toBe(ideaTitleKey("🌮🌮"));
    const result = checkDraft(draft({ title: "🌮🌮" }), context({ savedTitles: ["!!!"] }));
    expect(result.ok).toBe(true);
  });
});

describe("draftToRecipeRequest", () => {
  it("makes a dinner the recipe request takes", () => {
    const request = draftToRecipeRequest(draft());
    expect(createRecipeRequestSchema.safeParse(request).success).toBe(true);
    expect(request).toMatchObject({
      name: "Example Chicken Thigh Skillet",
      servings: 4,
      slot: "dinner",
      instructions: ["Sear the thighs.", "Add the peppers."],
    });
    expect(request.ingredients[2]).toEqual({
      name: "olive oil",
      quantity: "2 tbsp",
      storeQuantity: "1 bottle",
      bulk: true,
    });
  });

  it("holds for a draft at every bound", () => {
    const longest = draft({
      title: "t".repeat(160),
      servings: 100,
      steps: Array(30).fill("s".repeat(2000)),
      ingredients: Array(40).fill({
        name: "n".repeat(120),
        quantity: "q".repeat(60),
        storeQuantity: "1 lb",
        bulk: false,
      }),
    });
    expect(ideaDraftSchema.safeParse(longest).success).toBe(true);
    expect(createRecipeRequestSchema.safeParse(draftToRecipeRequest(longest)).success).toBe(true);
  });
});

describe("requests and responses", () => {
  const id = "507f1f77bcf86cd799439011";

  it("takes an idea ref", () => {
    expect(ideaRefSchema.safeParse({ batchId: id, ideaId: "a1" }).success).toBe(true);
    expect(ideaRefSchema.safeParse({ batchId: "nope", ideaId: "a1" }).success).toBe(false);
  });

  it.each([
    [{ kind: "moreLikeThis" }, true],
    [{ kind: null }, true],
    [{ kind: "notForMe", reason: "ingredient", trait: "cilantro", never: true }, true],
    [{ kind: "notForMe", reason: "cuisine", trait: "thai" }, true],
    [{ kind: "notForMe", reason: "tooLong" }, true],
    [{ kind: "notForMe", reason: "other" }, true],
    [{ kind: "notForMe", reason: "ingredient" }, false],
    [{ kind: "notForMe", reason: "other", trait: "cilantro" }, false],
    [{ kind: "notForMe", reason: "tooLong", never: true }, false],
    [{ kind: "notForMe", reason: "bored" }, false],
    [{ kind: "moreLikeThis", reason: "other" }, false],
  ])("feedback %j: %s", (request, ok) => {
    expect(ideaFeedbackRequestSchema.safeParse(request).success).toBe(ok);
  });

  it("reads a batch with a cuisine and sale context this build doesn't know", () => {
    const at = "2026-12-09T12:00:00.000Z";
    const response = {
      batch: {
        id,
        status: "ready",
        createdAt: at,
        expiresAt: "2026-12-16T12:00:00.000Z",
        refreshesLeft: 2,
        nextAllowedAt: null,
        saleContext: "someLaterContext",
        ideas: [
          {
            ...draft({ cuisine: "american" }),
            cuisine: "some-later-cuisine",
            id: "a1",
            anchors: ["chicken thigh"],
            familiarity: { bought: 1, of: 2 },
            feedback: { kind: "notForMe", reason: "someLaterReason", trait: null, at },
            savedRecipeId: null,
          },
        ],
        failure: null,
      },
      budget: { exhausted: false, resetsOn: null },
    };
    expect(mealIdeasResponseSchema.safeParse(response).success).toBe(true);
    expect(
      mealIdeasResponseSchema.safeParse({ batch: null, budget: { exhausted: true, resetsOn: "2027-01-01" } }).success,
    ).toBe(true);
  });
});

describe("the idea week", () => {
  it.each([
    ["2026-12-14T00:00:00.000Z", "2026-12-14T00:00:00.000Z"],
    ["2026-12-16T12:30:00.000Z", "2026-12-14T00:00:00.000Z"],
    // Sunday evening in the US is already Monday in UTC.
    ["2026-12-20T23:59:59.999Z", "2026-12-14T00:00:00.000Z"],
    ["2026-12-21T00:00:00.000Z", "2026-12-21T00:00:00.000Z"],
  ])("%s is in the week from %s", (now, start) => {
    expect(ideaWeekStart(new Date(now)).toISOString()).toBe(start);
    expect(nextIdeaWeekStart(new Date(now)).getTime() - new Date(start).getTime()).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it("is the exploration items' week", () => {
    const monday = new Date("2026-12-14T00:00:00.000Z");
    const justBefore = new Date(monday.getTime() - 1);
    expect(explorationSeed("u", monday)).toBe(explorationSeed("u", new Date("2026-12-20T23:00:00.000Z")));
    expect(explorationSeed("u", justBefore)).not.toBe(explorationSeed("u", monday));
  });
});
