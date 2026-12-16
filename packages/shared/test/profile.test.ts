import { describe, expect, it } from "vitest";

import * as shared from "../src";
import { describeRule, productTypeLabel } from "../src/describe-rule";
import { PRODUCT_TYPES } from "../src/product-types";
import {
  effectiveRule,
  emptyProfile,
  normalizeProductTypeKey,
  PRODUCT_TYPE_KEY_MAX_LENGTH,
  productTypeRuleInputSchema,
  productTypeRuleSchema,
  profileSchema,
  updateProfileRequestSchema,
  type ProductTypeRule,
  type ProductTypeRuleInput,
} from "../src/profile";

function rule(fields: Partial<ProductTypeRule> & Pick<ProductTypeRule, "productTypeKey">): ProductTypeRule {
  return {
    require: [],
    preferTags: [],
    preferBrands: [],
    avoidTags: [],
    avoidBrands: [],
    qualityTier: null,
    ...fields,
  };
}

/** Each issue a request's rules get, as [path, message]. */
function ruleIssues(rules: ProductTypeRuleInput[]) {
  const parsed = updateProfileRequestSchema.safeParse({ productTypeRules: rules });
  return parsed.success ? [] : parsed.error.issues.map((issue) => [issue.path.join("."), issue.message]);
}

describe("a rule as sent", () => {
  it("normalizes the product type, tags and brands", () => {
    const parsed = productTypeRuleInputSchema.parse({
      productTypeKey: "  Pastas ",
      require: ["glutenFree", "glutenFree"],
      preferBrands: [" Barilla ", "barilla", "De Cecco"],
      avoidBrands: ["Kraft"],
    });

    expect(parsed).toEqual({
      productTypeKey: "pasta",
      require: ["glutenFree"],
      preferTags: [],
      preferBrands: ["Barilla", "De Cecco"],
      avoidTags: [],
      avoidBrands: ["Kraft"],
      qualityTier: null,
    });
    // What it stores is a valid stored rule.
    expect(productTypeRuleSchema.parse(parsed)).toEqual(parsed);
  });

  it("gives a listed type's key for its label or its key, so effectiveRule finds the rule", () => {
    for (const type of PRODUCT_TYPES) {
      expect(normalizeProductTypeKey(type.label), type.label).toBe(type.key);
      expect(normalizeProductTypeKey(type.key), type.key).toBe(type.key);
    }
    expect(normalizeProductTypeKey("fish and seafood")).toBe("seafood");
    const parsed = updateProfileRequestSchema.parse({
      productTypeRules: [{ productTypeKey: "Fish and seafood", require: ["organic"] }],
    });
    expect(effectiveRule({ ...emptyProfile(), ...parsed }, "seafood").require).toEqual(["organic"]);
  });

  it("keeps a type that isn't listed as its item key", () => {
    expect(normalizeProductTypeKey("Hot sauces")).toBe("hot sauce");
  });

  it("keeps * as the rule for all products", () => {
    expect(productTypeRuleInputSchema.parse({ productTypeKey: " * ", preferTags: ["organic"] }).productTypeKey).toBe(
      "*",
    );
  });

  it("gives each validation error on its field", () => {
    expect(ruleIssues([{ productTypeKey: "2 lbs", require: ["organic"] }])).toEqual([
      ["productTypeRules.0.productTypeKey", "Name a product type"],
    ]);
    expect(ruleIssues([{ productTypeKey: "pasta", require: ["glutenFree"], avoidTags: ["glutenFree"] }])).toEqual([
      ["productTypeRules.0.avoidTags", "Gluten-free can't be both wanted and avoided"],
    ]);
    expect(ruleIssues([{ productTypeKey: "pasta", preferTags: ["organic"], avoidTags: ["organic"] }])).toEqual([
      ["productTypeRules.0.avoidTags", "Organic can't be both wanted and avoided"],
    ]);
    expect(ruleIssues([{ productTypeKey: "pasta", preferBrands: ["Barilla"], avoidBrands: ["BARILLA"] }])).toEqual([
      ["productTypeRules.0.avoidBrands", "BARILLA can't be both preferred and avoided"],
    ]);
    expect(ruleIssues([{ productTypeKey: "*", qualityTier: "organic" }])).toEqual([
      ["productTypeRules.0.qualityTier", "Set the quality tier for all products under Shopping defaults"],
    ]);
    expect(ruleIssues([{ productTypeKey: "pasta" }])).toEqual([
      ["productTypeRules.0", "Choose at least one thing for this rule to do"],
    ]);
    expect(
      ruleIssues([
        { productTypeKey: "Pasta", require: ["glutenFree"] },
        { productTypeKey: "pastas", avoidBrands: ["Kraft"] },
      ]),
    ).toEqual([["productTypeRules.1.productTypeKey", "There's already a rule for this product type"]]);
    expect(
      ruleIssues([
        { productTypeKey: "Fish and seafood", require: ["organic"] },
        { productTypeKey: "seafood", avoidBrands: ["Kraft"] },
      ]),
    ).toEqual([["productTypeRules.1.productTypeKey", "There's already a rule for this product type"]]);
  });

  it("measures the product type once normalized, with one message when it's too long", () => {
    expect(ruleIssues([{ productTypeKey: "x".repeat(PRODUCT_TYPE_KEY_MAX_LENGTH + 1), require: ["organic"] }])).toEqual(
      [["productTypeRules.0.productTypeKey", "That product type is too long"]],
    );
    const padded = `${" ".repeat(40)}${"x".repeat(PRODUCT_TYPE_KEY_MAX_LENGTH - 5)}${" ".repeat(40)}`;
    expect(ruleIssues([{ productTypeKey: padded, require: ["organic"] }])).toEqual([]);
  });

  it("refuses an unknown tag, a blank brand, and too many rules", () => {
    expect(ruleIssues([{ productTypeKey: "pasta", require: ["keto" as never] }])).not.toEqual([]);
    expect(ruleIssues([{ productTypeKey: "pasta", preferBrands: ["  "] }])).not.toEqual([]);
    const many = Array.from({ length: 101 }, (_, index) => ({ productTypeKey: `type ${index}`, require: ["organic"] }));
    expect(ruleIssues(many as ProductTypeRuleInput[])).not.toEqual([]);
  });
});

describe("the profile request", () => {
  it("says what's wrong with a default, and with too many rules, as the screen shows it", () => {
    const messages = (request: Record<string, unknown>) =>
      updateProfileRequestSchema.safeParse(request).error?.issues.map((issue) => issue.message);
    expect(messages({ servingsDefault: 2.5 })).toEqual(["Enter a whole number from 1 to 20"]);
    expect(messages({ weeknightTimeBudgetMinutes: 241 })).toEqual(["Enter a whole number of minutes from 5 to 240"]);
    const many = Array.from({ length: 101 }, (_, index) => ({ productTypeKey: `type ${index}`, require: ["organic"] }));
    expect(messages({ productTypeRules: many })).toEqual(["You can have up to 100 rules. Remove one to add another."]);
  });

  it("takes the editable fields, each optional", () => {
    expect(updateProfileRequestSchema.parse({})).toEqual({});
    expect(
      updateProfileRequestSchema.parse({
        defaultQualityTier: "storeBrand",
        servingsDefault: 4,
        weeknightTimeBudgetMinutes: 30,
      }),
    ).toEqual({ defaultQualityTier: "storeBrand", servingsDefault: 4, weeknightTimeBudgetMinutes: 30 });
  });

  it("refuses likes, dislikes and out-of-range settings", () => {
    for (const body of [
      { likes: { ingredients: [], cuisines: [], proteins: [] } },
      { dislikes: [] },
      { servingsDefault: 0 },
      { servingsDefault: 21 },
      { weeknightTimeBudgetMinutes: 4 },
      { weeknightTimeBudgetMinutes: 241 },
      { defaultQualityTier: "cheapest" },
    ]) {
      expect(updateProfileRequestSchema.safeParse(body).success, JSON.stringify(body)).toBe(false);
    }
  });

  it("starts empty", () => {
    expect(profileSchema.parse(emptyProfile())).toEqual(emptyProfile());
  });

  it("reads a profile cached before T9 (likes and dislikes, no forgotten tastes) as forgetting nothing", () => {
    const { forgottenTastes: _forgottenTastes, ...rest } = emptyProfile();
    const older = { ...rest, likes: { ingredients: [], cuisines: [], proteins: [] }, dislikes: [] };
    expect(profileSchema.parse(older)).toEqual(emptyProfile());
  });

  it("refuses forgotten tastes and never-suggest entries through PATCH", () => {
    expect(updateProfileRequestSchema.safeParse({ forgottenTastes: [] }).success).toBe(false);
    expect(updateProfileRequestSchema.safeParse({ neverSuggest: [] }).success).toBe(false);
  });

  it("reads a profile cached before the Kroger store existed as having none", () => {
    const { krogerLocationId: _krogerLocationId, ...older } = emptyProfile();
    expect(profileSchema.parse(older)).toEqual(emptyProfile());
  });
});

describe("effectiveRule", () => {
  const profile = {
    defaultQualityTier: "storeBrand" as const,
    productTypeRules: [
      rule({
        productTypeKey: "*",
        require: ["nonGmo"],
        preferTags: ["organic"],
        preferBrands: ["Simple Truth"],
        avoidTags: ["glutenFree"],
        avoidBrands: ["Kraft", "Barilla"],
      }),
      rule({
        productTypeKey: "pasta",
        require: ["glutenFree"],
        preferBrands: ["barilla"],
        avoidTags: ["organic"],
        qualityTier: "nameBrand",
      }),
      rule({ productTypeKey: "cheese", avoidBrands: ["simple truth"], avoidTags: ["nonGmo"] }),
    ],
  };

  it.each([
    [
      "a type with no rule gets the all-products rule and the default tier",
      "rice",
      {
        require: ["nonGmo"],
        preferTags: ["organic"],
        preferBrands: ["Simple Truth"],
        avoidTags: ["glutenFree"],
        avoidBrands: ["Kraft", "Barilla"],
        qualityTier: "storeBrand",
      },
    ],
    [
      "an item with no known type gets the same",
      null,
      {
        require: ["nonGmo"],
        preferTags: ["organic"],
        preferBrands: ["Simple Truth"],
        avoidTags: ["glutenFree"],
        avoidBrands: ["Kraft", "Barilla"],
        qualityTier: "storeBrand",
      },
    ],
    [
      "the type wins where they disagree: its wants leave the avoid list, its avoids leave the wants",
      "pasta",
      {
        require: ["nonGmo", "glutenFree"],
        preferTags: [],
        preferBrands: ["Simple Truth", "barilla"],
        avoidTags: ["organic"],
        avoidBrands: ["Kraft"],
        qualityTier: "nameBrand",
      },
    ],
    [
      "a type's avoided brand and tag leave the all-products prefer and require lists",
      "cheese",
      {
        require: [],
        preferTags: ["organic"],
        preferBrands: [],
        avoidTags: ["glutenFree", "nonGmo"],
        avoidBrands: ["Kraft", "Barilla", "simple truth"],
        qualityTier: "storeBrand",
      },
    ],
  ])("%s", (_, productTypeKey, expected) => {
    expect(effectiveRule(profile, productTypeKey)).toEqual(expected);
  });

  it("is empty with no rules and no default", () => {
    expect(effectiveRule(emptyProfile(), "pasta")).toEqual({
      require: [],
      preferTags: [],
      preferBrands: [],
      avoidTags: [],
      avoidBrands: [],
      qualityTier: null,
    });
  });
});

describe("describeRule", () => {
  it("says a rule in plain language", () => {
    expect(
      describeRule(
        rule({ productTypeKey: "pasta", require: ["glutenFree"], preferBrands: ["Barilla"], avoidBrands: ["Kraft"] }),
      ),
    ).toBe("Pasta: always gluten-free · prefer Barilla · never auto-pick Kraft");
    expect(
      describeRule(
        rule({
          productTypeKey: "*",
          require: ["glutenFree", "nutFree"],
          preferTags: ["organic"],
          preferBrands: ["Simple Truth", "Private Selection"],
          avoidTags: ["lowSodium"],
        }),
      ),
    ).toBe(
      "All products: always gluten-free and nut-free · prefer organic, Simple Truth, or Private Selection · never auto-pick low sodium",
    );
    expect(describeRule(rule({ productTypeKey: "egg", qualityTier: "organic" }))).toBe("Eggs: buy organic");
    expect(describeRule(rule({ productTypeKey: "hot sauce", qualityTier: "nameBrand" }))).toBe(
      "Hot sauce: buy name brand",
    );
  });

  it("labels listed types by their label and others as typed", () => {
    expect(productTypeLabel("seafood")).toBe("Fish and seafood");
    expect(productTypeLabel("*")).toBe("All products");
    expect(productTypeLabel("hot sauce")).toBe("Hot sauce");
  });

  it("isn't exported from the package index, and neither is the profile, so the entry chunk carries neither", () => {
    expect("describeRule" in shared).toBe(false);
    expect("profileSchema" in shared).toBe(false);
    expect("effectiveRule" in shared).toBe(false);
  });
});
