import { afterEach, describe, expect, it, vi } from "vitest";

import { formatCheckedAt, formatMoney, formatSaleEnd } from "../src/lib/dealFormat";
import { dealsAnnouncement, joinIngredientNames, marksByIdea, marksByRecipe } from "../src/lib/recipeMarks";
import { TACOS_IDEA, ZITI_IDEA, batch, ideaOnSale, writing } from "./fixtures/mealIdeas";
import { CHICKEN, ONION_DEALS, SCRAMBLE, TACOS, onSale, recipe, response } from "./fixtures/recipeDeals";

describe("marksByRecipe", () => {
  it("marks each recipe in the answer, in its ranking, by ingredient id", () => {
    const marks = marksByRecipe([SCRAMBLE, TACOS, CHICKEN], response());
    expect([...marks.keys()]).toEqual(["r1", "r3"]);
    const chicken = marks.get("r1")!;
    expect(chicken.count).toBe(2);
    expect([...chicken.itemByIngredient]).toEqual([
      ["r1-i0", "chicken thighs"],
      ["r1-i1", "onion"],
    ]);
    expect(chicken.names).toEqual(["Chicken thighs", "Onion"]);
  });

  it("gives a recipe not in the answer no marks", () => {
    expect(marksByRecipe([SCRAMBLE], response()).has("r2")).toBe(false);
  });

  it("gives none to a recipe whose updatedAt differs from the answer's", () => {
    const edited = { ...CHICKEN, updatedAt: "2026-12-04T16:00:00.000Z" };
    const marks = marksByRecipe([edited, TACOS], response());
    expect(marks.has("r1")).toBe(false);
    expect(marks.has("r3")).toBe(true);
  });

  it("gives none to a recipe the user no longer has", () => {
    expect([...marksByRecipe([TACOS], response()).keys()]).toEqual(["r3"]);
  });

  it("marks by id, not by name: a second line with the same name, not in the answer, isn't marked", () => {
    const twice = recipe("r9", "Onion soup", [["Onion"], ["Onion"], ["Broth"]]);
    const marks = marksByRecipe(
      [twice],
      response({ recipes: [onSale(twice, [[0, "onion"]])], deals: { onion: ONION_DEALS } }),
    );
    expect([...marks.get("r9")!.itemByIngredient.keys()]).toEqual(["r9-i0"]);
  });

  it("names an item once when two lines share it", () => {
    const twice = recipe("r9", "Onion soup", [["Red onion"], ["Onion"]]);
    const answer = response({
      recipes: [
        onSale(twice, [
          [0, "onion"],
          [1, "onion"],
        ]),
      ],
      deals: { onion: ONION_DEALS },
    });
    const marks = marksByRecipe([twice], answer).get("r9")!;
    expect(marks.count).toBe(1);
    expect(marks.names).toEqual(["Red onion"]);
    expect(marks.itemByIngredient.size).toBe(2);
  });

  it("skips an item the answer has no deals for, and counts only what it kept", () => {
    const marks = marksByRecipe([CHICKEN], response({ deals: { onion: ONION_DEALS } }));
    const chicken = marks.get("r1")!;
    expect([...chicken.itemByIngredient.values()]).toEqual(["onion"]);
    expect(chicken.count).toBe(1);
    expect(chicken.names).toEqual(["Onion"]);
  });
});

describe("joinIngredientNames", () => {
  it("keeps the first name as written and lowercases the rest", () => {
    expect(joinIngredientNames(["Chicken thighs", "Onion"])).toBe("Chicken thighs, onion");
  });
});

describe("dealsAnnouncement", () => {
  it("counts recipes, and says nothing for none", () => {
    expect(dealsAnnouncement("ready", 3)).toBe("3 recipes have ingredients on sale this week.");
    expect(dealsAnnouncement("ready", 1)).toBe("1 recipe has ingredients on sale this week.");
    expect(dealsAnnouncement("ready", 0)).toBeNull();
  });

  it("says why there are no marks with no store or after an error, and nothing before an answer", () => {
    expect(dealsAnnouncement("no-store", 0)).toBe(
      "Choose your Kroger store in Preferences to see which ingredients are on sale.",
    );
    expect(dealsAnnouncement("error", 0)).toBe("Sales couldn't be checked right now.");
    expect(dealsAnnouncement("loading", 0)).toBeNull();
    expect(dealsAnnouncement("offline", 0)).toBeNull();
  });
});

describe("deal formatting", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("formats money as US dollars", () => {
    expect(formatMoney(3.99)).toBe("$3.99");
    expect(formatMoney(12)).toBe("$12.00");
  });

  it.each(["America/Los_Angeles", "America/New_York", "Pacific/Auckland"])(
    "shows the sale's last day as the server sent it, in %s",
    (zone) => {
      vi.stubEnv("TZ", zone);
      const expected = new Date(2026, 11, 8).toLocaleDateString(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric",
      });
      expect(formatSaleEnd("2026-12-08")).toBe(expected);
    },
  );

  it("shows when Kroger was asked in the user's zone", () => {
    vi.stubEnv("TZ", "America/New_York");
    const expected = new Date(2026, 11, 4, 10, 42).toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    });
    expect(formatCheckedAt("2026-12-04T15:42:00.000Z")).toBe(expected);
  });
});

describe("marksByIdea", () => {
  it("marks the batch's ideas by line place, only for that batch, and only lines with deals", () => {
    const answer = response({
      ideas: [
        ideaOnSale(TACOS_IDEA, [
          [0, "chicken thighs"],
          [1, "onion"],
          [2, "olive oil"], // no deals in the answer
          [9, "onion"], // no such line
        ]),
        ideaOnSale(ZITI_IDEA, [[0, "chicken thighs"]], "2026-12-08T01:00:00.000Z"),
      ],
    });
    const marks = marksByIdea(batch(), answer);
    expect([...marks.keys()]).toEqual(["i1"]);
    expect(marks.get("i1")!.count).toBe(2);
    expect([...marks.get("i1")!.itemByLine]).toEqual([
      [0, "chicken thighs"],
      [1, "onion"],
    ]);
  });

  it("marks nothing without a ready batch or an answer", () => {
    const answer = response({ ideas: [ideaOnSale(TACOS_IDEA, [[0, "chicken thighs"]])] });
    expect(marksByIdea(null, answer).size).toBe(0);
    expect(marksByIdea(writing(), answer).size).toBe(0);
    expect(marksByIdea(batch(), null).size).toBe(0);
  });
});
