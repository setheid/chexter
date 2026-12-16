import { describe, expect, it } from "vitest";

import type { IdeaDraft, IdeasOutput } from "@todo-app/shared/meal-ideas";

import { EVAL_SUITES, type EvalCase } from "../scripts/llm-evals";

/** The `ideas` eval's checks, on answers made up here: what passes, and the labels a failure prints. */

function idea(overrides: Partial<IdeaDraft> = {}): IdeaDraft {
  return {
    title: "Roast Fennel and Cod",
    description: "Cod over fennel.",
    cuisine: "mediterranean",
    kind: "close",
    totalMinutes: 30,
    servings: 4,
    ingredients: [{ name: "cod", quantity: "1.5 lbs", storeQuantity: "1.5 lbs", bulk: false }],
    steps: ["Roast."],
    anchors: [],
    why: "Something different",
    ...overrides,
  };
}

const noSales = (EVAL_SUITES.ideas!() as EvalCase<IdeasOutput>[]).find((testCase) => testCase.name === "no sales")!;

describe("the ideas eval", () => {
  it("passes two close ideas and one new that pass every check, with no sales to build on", () => {
    const ideas = [
      idea(),
      idea({
        title: "Orzo with Peas",
        cuisine: "italian",
        ingredients: [{ name: "orzo", quantity: "1 lb", storeQuantity: "1 lb", bulk: false }],
      }),
      idea({
        title: "Black Bean Chili",
        cuisine: "tex-mex",
        kind: "new",
        ingredients: [{ name: "black beans", quantity: "2 cans", storeQuantity: "2 cans", bulk: false }],
      }),
    ];
    expect(noSales.check({ ideas })).toEqual([]);
  });

  it("names each failed check by kind, never quoting the answer", () => {
    const ideas = [
      idea({ totalMinutes: 90 }),
      idea({
        title: "Black Bean Tacos",
        ingredients: [{ name: "x", quantity: "1", storeQuantity: "to taste", bulk: false }],
      }),
    ];
    expect(noSales.check({ ideas })).toEqual([
      "not two close ideas and one new",
      "close: over the weeknight time limit",
      "close: an amount to buy isn't one amount and unit",
      "close: the title is one of the user's recipes",
    ]);
  });
});

describe("the combines eval", () => {
  const [plain, marked] = EVAL_SUITES.combines!() as EvalCase<{ pairs: { from: string; into: string }[] }>[];
  const SAME = [
    { from: "chix breast bnl", into: "chicken breast" },
    { from: "example farms brown egg", into: "brown egg" },
    { from: "pnut butter creamy", into: "creamy peanut butter" },
    { from: "greek yogurt", into: "example greek yogurt" },
  ];

  it("passes every same pair, either way round, and nothing else", () => {
    expect(plain.check({ pairs: SAME })).toEqual([]);
    expect(marked.check({ pairs: SAME.slice(1) })).toEqual([]);
  });

  it("names what was missed, paired or miscopied, never quoting the answer", () => {
    expect(
      plain.check({
        pairs: [
          ...SAME.slice(1),
          { from: "whole milk", into: "2% reduced fat milk" },
          { from: "banana", into: "lemon" },
          { from: "chicken thighs", into: "chicken breast" },
        ],
      }),
    ).toEqual([
      "a key not copied exactly",
      "missed: a receipt abbreviation",
      "paired: a different fat content",
      "paired two other items",
    ]);
    expect(marked.check({ pairs: SAME })).toEqual(["paired: a pair marked Not the same"]);
  });
});

describe("the product check eval", () => {
  type Answer = { verdicts: { id: number; ingredient: string; sameItem: boolean }[] };
  const [table] = EVAL_SUITES.productCheck!() as EvalCase<Answer>[];
  const sent = () => {
    const text = table.request.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
    return JSON.parse(text.split("\n").find((line) => line.startsWith("["))!) as {
      id: number;
      ingredient: string;
      product: string;
    }[];
  };
  // The verdicts the table expects, by product and ingredient.
  const SAME = new Set([
    "Example Farms® Organic Chicken Breast Tenderloins\nchicken breast",
    "Example Farms® Organic Chicken Breast Tenderloins\nchicken",
    "Sample Valley Pork Shoulder Roast\npork shoulder",
    "Sample Valley Pork Shoulder Roast\npork",
    "Sample Valley Beef Stew Meat\nbeef",
    "Testwood Beef Bouillon Cubes\nbeef bouillon",
    "Sample Valley Turkey Breast Roast\nturkey breast",
    "Sample Valley Turkey Breast Roast\nturkey",
    "Testwood Atlantic Salmon Portions Skin-On\nsalmon",
    "Testwood Atlantic Salmon Portions Skin-On\natlantic salmon",
    "Example Farms Tilapia Loins\ntilapia",
    "Sample Valley Chicken Nuggets Frozen\nchicken nugget",
  ]);
  const right = (): Answer => ({
    verdicts: sent().map(({ id, ingredient, product }) => ({
      id,
      ingredient,
      sameItem: SAME.has(`${product}\n${ingredient}`),
    })),
  });

  it("sends every ambiguous row of the relevance table, with its near misses, in one call", () => {
    expect(sent()).toHaveLength(23);
    expect(sent().filter(({ product, ingredient }) => SAME.has(`${product}\n${ingredient}`))).toHaveLength(SAME.size);
  });

  it("passes the verdicts the table expects", () => {
    expect(table.check(right())).toEqual([]);
  });

  it("names each wrong verdict by its invented product and item, and what wasn't answered, was miscopied or was answered twice", () => {
    const answer = right();
    const soup = answer.verdicts.find((verdict) => verdict.ingredient === "noodle")!;
    soup.sameItem = true;
    const roast = answer.verdicts.find((verdict) => verdict.ingredient === "pork shoulder")!;
    roast.sameItem = false;
    answer.verdicts = answer.verdicts.filter((verdict) => verdict.ingredient !== "tilapia");
    answer.verdicts.push({ id: 99, ingredient: "beef", sameItem: true });
    const salmon = answer.verdicts.find((verdict) => verdict.ingredient === "salmon")!;
    answer.verdicts.push({ ...salmon, sameItem: !salmon.sameItem });
    expect(table.check(answer)).toEqual([
      "an answer for no pair, or with its ingredient miscopied",
      "1 pairs answered twice",
      "2 pairs not answered, or answered both ways",
      "taken wrongly: Placeholder Mills Chicken Noodle Soup 10.75 oz for noodle",
      "missed: Sample Valley Pork Shoulder Roast for pork shoulder",
    ]);
  });
});
