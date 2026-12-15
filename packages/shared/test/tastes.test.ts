import { describe, expect, it } from "vitest";

import {
  describeTaste,
  familiarity,
  learnedTastes,
  mainIngredients,
  recipeTraits,
  repeatedDishReason,
  sameDish,
  TASTE_FLOOR,
  TASTE_HALF_LIFE_DAYS,
  TASTE_WEIGHTS,
  TASTES_PER_KIND_MAX,
  tasteLabel,
  type TasteSignal,
  type Traits,
} from "../src/tastes";

const NOW = new Date("2026-12-09T12:00:00.000Z");
const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();

const line = (name: string, bulk = false) => ({ name, bulk });

describe("recipeTraits", () => {
  it("keeps main ingredients only, each once, with their proteins", () => {
    const traits = recipeTraits(
      {
        ingredients: [
          line("8 boneless chicken thighs"),
          line("Chicken thigh"),
          line("2 bell peppers"),
          line("1 lb shrimp"),
          line("1 cup rice"), // rice isn't a main ingredient's type
          line("salt", true),
          line("2 tbsp olive oil", true),
          line("1 onion", true), // bulk: a staple, whatever its type
          line("mystery sauce base"), // no type: unknown, not a trait
          line("2 lbs"), // names no item
        ],
        cuisine: "mexican",
      },
      [],
    );
    expect(traits).toEqual<Traits>({
      ingredients: ["chicken thigh", "bell pepper", "shrimp"],
      proteins: ["chicken", "seafood"],
      cuisine: "mexican",
    });
  });

  it("follows merges, and the user's own type for an item", () => {
    const traits = recipeTraits({ ingredients: [line("scallions"), line("seitan strips")] }, [
      { itemKey: "green onion", mergeInto: "onion top" },
      { itemKey: "onion top", productTypeKey: "produce" },
      { itemKey: "seitan strip", productTypeKey: "tofu" },
    ]);
    expect(traits).toEqual<Traits>({ ingredients: ["onion top", "seitan strip"], proteins: ["tofu"], cuisine: null });
  });

  it("reads a line with no bulk flag as not bulk", () => {
    expect(recipeTraits({ ingredients: [{ name: "kale" }] }, []).ingredients).toEqual(["kale"]);
  });
});

describe("mainIngredients", () => {
  it("is recipeTraits' ingredients, each with its first line's name", () => {
    const recipe = {
      ingredients: [
        line("Chicken thighs"),
        line("chicken thigh"),
        line("Scallions"),
        line("1 cup rice"),
        line("Olive oil", true),
      ],
    };
    const settings = [
      { itemKey: "scallion", mergeInto: "green onion" },
      { itemKey: "green onion", productTypeKey: "produce" },
    ];
    expect(mainIngredients(recipe, settings)).toEqual([
      { itemKey: "chicken thigh", name: "Chicken thighs" },
      { itemKey: "green onion", name: "Scallions" },
    ]);
    expect(mainIngredients(recipe, settings).map((each) => each.itemKey)).toEqual(
      recipeTraits(recipe, settings).ingredients,
    );
  });
});

const traits = (overrides: Partial<Traits> = {}): Traits => ({
  ingredients: ["chicken thigh", "cilantro"],
  proteins: ["chicken"],
  cuisine: "mexican",
  ...overrides,
});

const weightOf = (result: ReturnType<typeof learnedTastes>, kind: string, key: string) =>
  [...result.likes, ...result.dislikes].find((taste) => taste.kind === kind && taste.key === key)?.weight;

describe("learnedTastes", () => {
  it.each<[TasteSignal["kind"], number]>([
    ["planned", TASTE_WEIGHTS.planned],
    ["recipeSaved", TASTE_WEIGHTS.recipeSaved],
    ["ideaSaved", TASTE_WEIGHTS.ideaSaved],
    ["moreLikeThis", TASTE_WEIGHTS.moreLikeThis],
  ])("%s adds its weight to every trait", (kind, weight) => {
    const signal = { kind, at: NOW, traits: traits() } as TasteSignal;
    const result = learnedTastes({ signals: [signal, signal], now: NOW });
    for (const [tasteKind, key] of [
      ["ingredient", "chicken thigh"],
      ["ingredient", "cilantro"],
      ["protein", "chicken"],
      ["cuisine", "mexican"],
    ]) {
      expect(weightOf(result, tasteKind, key)).toBeCloseTo(2 * weight);
    }
  });

  it("moves only the named ingredient or cuisine for Not for me, a little on each for another reason, none for too long", () => {
    const notForMe = (reason: "ingredient" | "cuisine" | "tooLong" | "other", trait?: string): TasteSignal => ({
      kind: "notForMe",
      at: NOW,
      traits: traits(),
      reason,
      trait,
    });
    const named = learnedTastes({
      signals: [notForMe("ingredient", "cilantro"), notForMe("cuisine", "mexican")],
      now: NOW,
    });
    expect(named.likes).toEqual([]);
    expect(named.dislikes).toEqual([
      { kind: "cuisine", key: "mexican", weight: TASTE_WEIGHTS.notForMeNamed },
      { kind: "ingredient", key: "cilantro", weight: TASTE_WEIGHTS.notForMeNamed },
    ]);

    const other = learnedTastes({ signals: Array(4).fill(notForMe("other")), now: NOW });
    expect(weightOf(other, "ingredient", "chicken thigh")).toBeCloseTo(4 * TASTE_WEIGHTS.notForMeOther);
    expect(weightOf(other, "protein", "chicken")).toBeCloseTo(4 * TASTE_WEIGHTS.notForMeOther);

    expect(learnedTastes({ signals: Array(10).fill(notForMe("tooLong")), now: NOW })).toEqual({
      likes: [],
      dislikes: [],
    });
  });

  it("halves a signal's weight every half-life", () => {
    const at = daysAgo(TASTE_HALF_LIFE_DAYS);
    const signals = Array.from({ length: 4 }, (): TasteSignal => ({ kind: "planned", at, traits: traits() }));
    expect(weightOf(learnedTastes({ signals, now: NOW }), "cuisine", "mexican")).toBeCloseTo(2);
    const twice = signals.map((signal) => ({ ...signal, at: daysAgo(2 * TASTE_HALF_LIFE_DAYS) }));
    expect(learnedTastes({ signals: twice, now: NOW }).likes).toEqual([]);
    // One dated after now counts in full.
    const future = signals.map((signal) => ({ ...signal, at: new Date(NOW.getTime() + DAY) }));
    expect(weightOf(learnedTastes({ signals: future, now: NOW }), "cuisine", "mexican")).toBeCloseTo(4);
  });

  it("ignores a forgotten taste's signals from before it was forgotten, not after", () => {
    const old: TasteSignal = { kind: "ideaSaved", at: daysAgo(10), traits: traits() };
    const later: TasteSignal = { kind: "ideaSaved", at: daysAgo(1), traits: traits() };
    const forgotten = [
      { kind: "cuisine" as const, key: "mexican", at: daysAgo(20) },
      { kind: "cuisine" as const, key: "mexican", at: daysAgo(5) }, // the latest wins
    ];
    const before = learnedTastes({ signals: [old], forgotten, now: NOW });
    expect(weightOf(before, "cuisine", "mexican")).toBeUndefined();
    expect(weightOf(before, "ingredient", "cilantro")).toBeCloseTo(2 * 0.5 ** (10 / TASTE_HALF_LIFE_DAYS));
    const after = learnedTastes({ signals: [old, later], forgotten, now: NOW });
    expect(weightOf(after, "cuisine", "mexican")).toBeCloseTo(2 * 0.5 ** (1 / TASTE_HALF_LIFE_DAYS));
  });

  it("keeps only tastes past the floor", () => {
    const one: TasteSignal = { kind: "planned", at: NOW, traits: traits() };
    expect(TASTE_WEIGHTS.planned).toBeLessThanOrEqual(TASTE_FLOOR);
    expect(learnedTastes({ signals: [one], now: NOW })).toEqual({ likes: [], dislikes: [] });
    expect(learnedTastes({ signals: [one, one], now: NOW }).likes).toHaveLength(4);
  });

  it("keeps the top of each kind, strongest first", () => {
    const signals: TasteSignal[] = Array.from({ length: TASTES_PER_KIND_MAX + 5 }, (_, index) => ({
      kind: "ideaSaved",
      at: daysAgo(index), // older is weaker
      traits: { ingredients: [`item ${index}`], proteins: [], cuisine: null },
    }));
    const { likes } = learnedTastes({ signals, now: NOW });
    expect(likes).toHaveLength(TASTES_PER_KIND_MAX);
    expect(likes[0].key).toBe("item 0");
    expect(likes.map((taste) => taste.key)).not.toContain(`item ${TASTES_PER_KIND_MAX}`);
    expect(likes.every((taste, index) => index === 0 || likes[index - 1].weight >= taste.weight)).toBe(true);
  });
});

describe("describeTaste", () => {
  it.each([
    [{ kind: "ingredient", key: "chicken thigh", weight: 3 }, "chicken thighs", "You often cook with chicken thighs"],
    [{ kind: "cuisine", key: "mexican", weight: 3 }, undefined, "Mexican dishes come up a lot"],
    [{ kind: "protein", key: "seafood", weight: 3 }, undefined, "You often cook with fish and seafood"],
    [{ kind: "ingredient", key: "cilantro", weight: -2 }, undefined, "You've passed on cilantro"],
    [{ kind: "cuisine", key: "thai", weight: -2 }, undefined, "You've passed on Thai dishes"],
  ] as const)("%j", (taste, label, words) => {
    expect(describeTaste(taste, label)).toBe(words);
  });

  it("labels each kind", () => {
    expect(tasteLabel({ kind: "protein", key: "tofu" })).toBe("tofu and tempeh");
    expect(tasteLabel({ kind: "cuisine", key: "middle-eastern" })).toBe("Middle Eastern");
    expect(tasteLabel({ kind: "ingredient", key: "fennel" })).toBe("fennel");
  });
});

describe("familiarity", () => {
  it("counts the main ingredients bought in the last six months", () => {
    const purchaseItems = [
      { itemKey: "chicken thigh", lastPurchasedAt: daysAgo(3) },
      { itemKey: "cilantro", lastPurchasedAt: daysAgo(170) },
      { itemKey: "fennel", lastPurchasedAt: daysAgo(200) },
      { itemKey: "milk", lastPurchasedAt: daysAgo(1) },
    ];
    expect(familiarity({ ingredients: ["chicken thigh", "cilantro", "fennel", "shrimp"] }, purchaseItems, NOW)).toEqual(
      {
        bought: 2,
        of: 4,
      },
    );
    expect(familiarity({ ingredients: [] }, purchaseItems, NOW)).toEqual({ bought: 0, of: 0 });
  });
});

describe("sameDish", () => {
  const dish = (cuisine: string | null, ingredients: string[], proteins: Traits["proteins"] = []): Traits => ({
    cuisine,
    ingredients,
    proteins,
  });

  it.each<[string, Traits, Traits, boolean]>([
    [
      "the same cuisine, half the smaller set shared",
      dish("mexican", ["chicken thigh", "onion", "poblano pepper"], ["chicken"]),
      dish("mexican", ["chicken thigh", "black bean"], ["chicken"]),
      true,
    ],
    [
      "the same cuisine, less than half shared",
      dish("mexican", ["chicken thigh", "onion", "poblano pepper"]),
      dish("mexican", ["shrimp", "onion", "zucchini", "corn"]),
      false,
    ],
    [
      "the same ingredients in another cuisine",
      dish("mexican", ["chicken thigh", "onion"]),
      dish("thai", ["chicken thigh", "onion"]),
      false,
    ],
    [
      "a vegetarian dish, compared the same way",
      dish("indian", ["chickpea", "spinach", "tomato"]),
      dish("indian", ["spinach", "chickpea"]),
      true,
    ],
    ["no cuisine on either", dish(null, ["chicken thigh"]), dish(null, ["chicken thigh"]), false],
    ["no main ingredients", dish("italian", []), dish("italian", ["linguine"]), false],
  ])("%s", (_name, a, b, same) => {
    expect(sameDish(a, b)).toBe(same);
    expect(sameDish(b, a)).toBe(same);
  });

  it("names the earlier idea a draft repeats, or nothing", () => {
    const tacos = { title: "Chicken Tinga Tacos", traits: dish("mexican", ["chicken thigh", "onion"]) };
    const curry = { title: "Green Curry", traits: dish("thai", ["chicken thigh", "eggplant"]) };
    expect(repeatedDishReason(dish("mexican", ["chicken thigh"]), [curry, tacos])).toBe(
      'It\'s too close to "Chicken Tinga Tacos", suggested earlier this week: make a different dish.',
    );
    expect(repeatedDishReason(dish("italian", ["chicken thigh"]), [curry, tacos])).toBeNull();
  });
});
