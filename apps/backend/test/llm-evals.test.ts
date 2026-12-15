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
