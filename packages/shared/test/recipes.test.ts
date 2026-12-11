import { describe, expect, it } from "vitest";

import { listRecipesResponseSchema } from "../src/recipes";

const recipe = {
  id: "r1",
  name: "Tacos",
  servings: 4,
  instructions: [],
  ingredients: [],
  slot: null,
  color: "#FF6B3D",
  createdAt: "2026-12-09T12:00:00.000Z",
  updatedAt: "2026-12-09T12:00:00.000Z",
};

describe("listRecipesResponseSchema", () => {
  it("reads a cuisine and a source this build doesn't know, so a newer server can't break the list", () => {
    const parsed = listRecipesResponseSchema.parse({
      recipes: [
        { ...recipe, cuisine: "peruvian", cuisineSource: "idea" },
        { ...recipe, id: "r2" },
      ],
    });
    expect(parsed.recipes[0]).toMatchObject({ cuisine: "peruvian", cuisineSource: "idea" });
    // An answer cached before cuisines.
    expect(parsed.recipes[1]).toMatchObject({ cuisine: null, cuisineSource: null });
  });
});
