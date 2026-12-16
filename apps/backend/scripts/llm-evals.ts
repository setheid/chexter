/**
 * The cases `pnpm llm:eval` runs against the real model, by kind (Phase 6).
 * Each task that adds a kind adds its suite here: T3 cuisine, T5 receipts,
 * T6 ideas, T7 combines, T10 product checks. Every case is invented (no real recipe,
 * receipt or product), and a case's check reads the answer; the runner
 * prints counts, costs and times only, never an answer.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { groceryItemKey } from "@todo-app/shared";

import {
  checkDraft,
  DRAFT_CHECK_LABELS,
  type DraftCheckCode,
  type DraftContext,
  type IdeasOutput,
} from "@todo-app/shared/meal-ideas";
import { PRODUCT_MATCH_CASES, productMatchCategories } from "@todo-app/shared/product-matches";
import { receiptPhotoRows, type ReceiptPhotoItem } from "@todo-app/shared/receipts";
import { productTypeKeyFor } from "@todo-app/shared/product-types";
import { recipeTraits, repeatedDishReason } from "@todo-app/shared/tastes";

import { SEED_RECIPES } from "../src/db/seed";
import type { LlmKind, LlmRequest } from "../src/lib/adapters/llm/client";
import { checkCombinePairs, type CombinesAnswer, combinesRequest } from "../src/modules/items/combine-suggestions";
import {
  type ProductCheckAnswer,
  type ProductCheckPair,
  productCheckRequest,
  readVerdicts,
} from "../src/modules/kroger/product-checks";
import type { IdeaPromptContext } from "../src/modules/meal-ideas/prompts";
import { ideasRequest } from "../src/modules/meal-ideas/service";
import { type ReceiptAnswer, receiptRequest } from "../src/modules/purchases/receipt-photo";
import { type CuisineAnswer, cuisineRequest } from "../src/modules/recipes/cuisine";

export type EvalCase<T> = {
  name: string;
  request: LlmRequest<T>;
  /**
   * Whether the answer is right: true or false, or what was wrong with it as
   * labels of our own (none is right). A failing case's name and labels are
   * printed, never its answer.
   */
  check: (value: T) => boolean | readonly string[];
};

/**
 * Cuisine tags (T3): the seeded recipes, and 20 invented ones. Each lists the
 * cuisines that count as right, since some dishes sit between two.
 */
const SEEDED_CUISINES: Record<string, string[]> = {
  "sheet-pan-chicken": ["american", "mediterranean"],
  "veggie-stir-fry": ["chinese"],
  "overnight-oats": ["american"],
  "greek-salad-bowl": ["greek", "mediterranean"],
  "turkey-chili": ["american", "tex-mex", "southern"],
  "avocado-toast": ["american"],
};

const INVENTED_CUISINE_CASES: { name: string; ingredients: string[]; expected: string[] }[] = [
  {
    name: "Chicken Tikka Masala",
    ingredients: ["chicken thighs", "plain yogurt", "garam masala", "tomato puree", "heavy cream", "ginger", "garlic"],
    expected: ["indian"],
  },
  {
    name: "Weeknight Pad Thai",
    ingredients: ["rice noodles", "shrimp", "eggs", "bean sprouts", "peanuts", "fish sauce", "tamarind paste"],
    expected: ["thai"],
  },
  {
    name: "Beef Pho",
    ingredients: ["rice noodles", "beef brisket", "star anise", "fish sauce", "bean sprouts", "thai basil", "lime"],
    expected: ["vietnamese"],
  },
  {
    name: "Bibimbap Bowls",
    ingredients: ["short grain rice", "ground beef", "spinach", "carrots", "gochujang", "eggs", "sesame oil"],
    expected: ["korean"],
  },
  {
    name: "Chicken Adobo",
    ingredients: ["chicken thighs", "soy sauce", "cane vinegar", "garlic", "bay leaves", "black peppercorns"],
    expected: ["filipino"],
  },
  {
    name: "Shrimp Étouffée",
    ingredients: ["shrimp", "butter", "flour", "onion", "celery", "green bell pepper", "cajun seasoning", "rice"],
    expected: ["cajun"],
  },
  {
    name: "Carnitas Tacos",
    ingredients: ["pork shoulder", "corn tortillas", "white onion", "cilantro", "lime", "orange"],
    expected: ["mexican"],
  },
  {
    name: "Sizzling Beef Fajitas",
    ingredients: ["flank steak", "bell peppers", "onion", "flour tortillas", "shredded cheddar", "sour cream"],
    expected: ["tex-mex", "mexican"],
  },
  {
    name: "Shakshuka",
    ingredients: ["eggs", "crushed tomatoes", "red bell pepper", "onion", "cumin", "paprika", "feta"],
    expected: ["middle-eastern", "north-african", "mediterranean"],
  },
  {
    name: "Chicken Tagine with Olives",
    ingredients: ["chicken thighs", "preserved lemon", "green olives", "onion", "ginger", "cumin", "cinnamon"],
    expected: ["north-african"],
  },
  {
    name: "Coq au Vin",
    ingredients: ["chicken legs", "red wine", "bacon", "mushrooms", "pearl onions", "thyme"],
    expected: ["french"],
  },
  {
    name: "Seafood Paella",
    ingredients: ["bomba rice", "saffron", "chorizo", "shrimp", "mussels", "peas", "smoked paprika"],
    expected: ["spanish"],
  },
  {
    name: "Pork Schnitzel with Spaetzle",
    ingredients: ["pork cutlets", "breadcrumbs", "eggs", "flour", "lemon", "butter"],
    expected: ["german"],
  },
  {
    name: "Potato and Cheese Pierogi",
    ingredients: ["flour", "russet potatoes", "farmer's cheese", "onion", "butter", "sour cream"],
    expected: ["eastern-european"],
  },
  {
    name: "Shepherd's Pie",
    ingredients: ["ground lamb", "potatoes", "carrots", "peas", "onion", "beef broth"],
    expected: ["british"],
  },
  {
    name: "Jerk Chicken with Rice and Peas",
    ingredients: ["chicken legs", "scotch bonnet pepper", "allspice", "thyme", "kidney beans", "coconut milk", "rice"],
    expected: ["caribbean"],
  },
  {
    name: "Shrimp and Grits",
    ingredients: ["shrimp", "stone-ground grits", "bacon", "sharp cheddar", "scallions"],
    expected: ["southern", "cajun"],
  },
  {
    name: "Teriyaki Salmon",
    ingredients: ["salmon fillets", "soy sauce", "mirin", "sake", "ginger", "short grain rice"],
    expected: ["japanese"],
  },
  {
    name: "Lomo Saltado",
    ingredients: ["beef sirloin", "red onion", "tomatoes", "soy sauce", "aji amarillo paste", "french fries"],
    expected: ["latin-american"],
  },
  {
    name: "Spaghetti Carbonara",
    ingredients: ["spaghetti", "eggs", "pecorino romano", "guanciale", "black pepper"],
    expected: ["italian"],
  },
];

function cuisineCase(
  name: string,
  recipe: { name: string; ingredients: readonly { name: string }[] },
  expected: string[],
): EvalCase<CuisineAnswer> {
  return {
    name,
    request: cuisineRequest(recipe),
    check: ({ cuisine }) => cuisine !== null && expected.includes(cuisine),
  };
}

/** The cuisines that count as right for a seeded recipe. A seed without any would fail whatever the model said. */
function seededCuisines(key: string): string[] {
  const expected = SEEDED_CUISINES[key];
  if (!expected) throw new Error(`SEEDED_CUISINES has no entry for the seeded recipe "${key}"`);
  return expected;
}

function cuisineCases(): EvalCase<CuisineAnswer>[] {
  return [
    ...SEED_RECIPES.map((recipe) => cuisineCase(`seeded: ${recipe.key}`, recipe, seededCuisines(recipe.key))),
    ...INVENTED_CUISINE_CASES.map(({ name, ingredients, expected }) =>
      cuisineCase(name, { name, ingredients: ingredients.map((ingredient) => ({ name: ingredient })) }, expected),
    ),
  ];
}

/**
 * Receipts (T5): the invented receipts in test/fixtures/receipt-images, drawn
 * by `pnpm receipts:render` from the text beside them. A case passes when the
 * rows the model's items become name exactly the items the receipt lists,
 * each as often as it's bought: none missed, none invented (the store, a
 * total, a card or a coupon), and an item two screenshots both show listed
 * once.
 */
const RECEIPT_IMAGES = join(dirname(fileURLToPath(import.meta.url)), "../test/fixtures/receipt-images");

type ReceiptFixture = { name: string; images: { file: string }[]; items: ReceiptPhotoItem[] };

/** The rows' names, sorted, so two lists of rows compare as multisets. */
function rowNames(items: readonly ReceiptPhotoItem[]): string[] {
  return receiptPhotoRows(items)
    .map((row) => row.name.toLowerCase())
    .sort();
}

function receiptCases(): EvalCase<ReceiptAnswer>[] {
  const { receipts } = JSON.parse(readFileSync(join(RECEIPT_IMAGES, "receipts.json"), "utf8")) as {
    receipts: ReceiptFixture[];
  };
  return receipts.map(({ name, images, items }) => {
    const expected = rowNames(items);
    return {
      name,
      request: receiptRequest(images.map(({ file }) => readFileSync(join(RECEIPT_IMAGES, file)).toString("base64"))),
      check: (answer) => JSON.stringify(rowNames(answer.items)) === JSON.stringify(expected),
    };
  });
}

/**
 * Meal ideas (T6): invented households. A case passes when the writing call's
 * drafts are two close and one new, and every one passes the checks the
 * writer runs (`checkDraft` and the dish check) the first time, so none would
 * need a revision. How often revisions run, and save a draft, is in the
 * writer's log line for each batch.
 */
const BASE_CONTEXT: IdeaPromptContext = {
  servings: 4,
  weeknightMinutes: 45,
  rules: [],
  likes: ["chicken thigh", "Mexican dishes", "bell pepper"],
  dislikes: [],
  neverSuggest: [],
  staples: ["chicken thigh", "yellow onion", "bell pepper", "black bean", "rice", "milk", "egg"],
  savedRecipes: ["Sheet-Pan Chicken Thighs", "Black Bean Tacos", "Veggie Stir-Fry"],
  plannedLately: ["Sheet-Pan Chicken Thighs", "Black Bean Tacos"],
  earlierIdeas: [],
  sales: { yours: ["chicken thigh", "bell pepper", "spaghetti"], newItems: ["salmon", "zucchini"], usedThisWeek: [] },
  tryThisWeek: [],
};

const IDEA_HOUSEHOLDS: { name: string; context: IdeaPromptContext; draft?: Partial<DraftContext> }[] = [
  {
    name: "gluten-free household",
    context: { ...BASE_CONTEXT, rules: ["Pasta: always gluten-free", "Bread: always gluten-free"] },
  },
  {
    name: "vegetarian household",
    context: {
      ...BASE_CONTEXT,
      likes: ["black bean", "Indian dishes", "chickpea"],
      neverSuggest: ["chicken thigh", "ground beef", "pork", "salmon", "shrimp"],
      staples: ["black bean", "chickpea", "spinach", "rice", "yellow onion", "tofu"],
      savedRecipes: ["Chana Masala", "Black Bean Tacos"],
      plannedLately: ["Chana Masala"],
      sales: { yours: ["chickpea", "spinach", "bell pepper"], newItems: ["tofu", "zucchini"], usedThisWeek: [] },
    },
    draft: {
      neverSuggest: ["chicken thigh", "ground beef", "pork", "salmon", "shrimp"].map((key) => ({
        kind: "ingredient" as const,
        key,
      })),
    },
  },
  {
    name: "no sales",
    context: { ...BASE_CONTEXT, sales: null, tryThisWeek: ["fennel", "cod", "orzo"] },
  },
  {
    name: "never-suggest list, a second refresh this week",
    context: {
      ...BASE_CONTEXT,
      neverSuggest: ["cilantro", "Thai dishes"],
      earlierIdeas: [
        { title: "Chicken Thigh Fajitas", feedback: "More like this" },
        { title: "Spaghetti with Peppers", feedback: "Not for me: takes too long" },
        { title: "Salmon Rice Bowls", feedback: null },
      ],
      sales: {
        yours: ["bell pepper", "spaghetti", "chicken thigh"],
        newItems: ["zucchini", "salmon"],
        usedThisWeek: ["chicken thigh", "spaghetti", "salmon"],
      },
    },
    draft: {
      neverSuggest: [
        { kind: "ingredient", key: "cilantro" },
        { kind: "cuisine", key: "thai" },
      ],
    },
  },
];

function ideasCase({ name, context, draft }: (typeof IDEA_HOUSEHOLDS)[number]): EvalCase<IdeasOutput> {
  const draftContext: DraftContext = {
    saleItems: context.sales?.yours ?? [],
    explorationItems: context.sales?.newItems ?? [],
    neverSuggest: [],
    timeBudgetMinutes: context.weeknightMinutes,
    savedTitles: context.savedRecipes,
    recentTitles: context.earlierIdeas.map((idea) => idea.title),
    settings: [],
    ...draft,
  };
  return {
    name,
    request: ideasRequest(context),
    check: ({ ideas }) => {
      // Each failed check as "kind: label", so the owner can see what to change: the prompt, or the case.
      const failures: string[] = [];
      const kinds = ideas.map((idea) => idea.kind).sort();
      if (kinds.join() !== "close,close,new") failures.push(DRAFT_CHECK_LABELS.kinds);
      ideas.forEach((idea, index) => {
        const earlier = ideas.slice(0, index).map((other) => ({ title: other.title, traits: recipeTraits(other, []) }));
        const check = checkDraft(idea, {
          ...draftContext,
          recentTitles: [...draftContext.recentTitles, ...earlier.map((other) => other.title)],
        });
        const codes: DraftCheckCode[] = check.ok ? [] : [...check.codes];
        if (repeatedDishReason(recipeTraits(idea, []), earlier)) codes.push("sameDish");
        failures.push(...codes.map((code) => `${idea.kind}: ${DRAFT_CHECK_LABELS[code]}`));
      });
      return failures;
    },
  };
}

function ideasCases(): EvalCase<IdeasOutput>[] {
  return IDEA_HOUSEHOLDS.map(ideasCase);
}

/**
 * Suggested combines (T7): one invented purchase history, with items that are
 * the same written two ways and look-alikes that aren't. A case passes when
 * every key is copied exactly, every same pair is suggested (either way
 * round), and no look-alike or marked pair is. Its failures are our own
 * labels ("missed: a brand left in"), never the model's answer.
 */
const SAME_ITEMS: [string, string, string][] = [
  ["Chix breast bnls", "Chicken breast", "a receipt abbreviation"],
  ["Example Farms brown eggs", "Brown eggs", "a brand left in"],
  ["Pnut butter creamy", "Creamy peanut butter", "an abbreviation, words reordered"],
  ["Example Greek Yogurt 32oz", "Greek yogurt", "a brand and a size left in"],
];

const LOOK_ALIKES: [string, string, string][] = [
  ["Whole milk", "2% reduced fat milk", "a different fat content"],
  ["Chicken thighs", "Chicken breast", "a different cut"],
  ["Chicken drumsticks", "Chicken thighs", "a different cut"],
  ["Roma tomatoes", "Cherry tomatoes", "a different variety"],
  ["Yellow onions", "Red onions", "a different variety"],
  ["Shredded mozzarella", "Shredded cheddar", "a different cheese"],
  ["Frozen broccoli", "Broccoli", "frozen and fresh"],
];

const OTHER_ITEMS = ["Bananas", "Sourdough bread", "Jasmine rice", "Black beans", "Olive oil", "Lemons"];

function combinesCase(name: string, notSame: [string, string, string][]): EvalCase<CombinesAnswer> {
  const named = [...SAME_ITEMS, ...LOOK_ALIKES].flatMap(([a, b]) => [a, b]);
  const names = [...new Set([...named, ...OTHER_ITEMS])];
  const items = names.map((itemName) => {
    const key = groceryItemKey(itemName);
    return { name: itemName, key, type: productTypeKeyFor(key) };
  });
  const keyOf = (itemName: string) => groceryItemKey(itemName);
  const pairKey = (a: string, b: string) => [a, b].sort().join("\n");
  const marked = new Set(notSame.map(([a, b]) => pairKey(keyOf(a), keyOf(b))));
  return {
    name,
    request: combinesRequest(
      items,
      notSame.map(([a, b]): [string, string] => [keyOf(a), keyOf(b)]),
    ),
    check: ({ pairs }) => {
      const failures: string[] = [];
      const { pairs: kept, dropped } = checkCombinePairs(pairs, {
        items: new Map(items.map((item) => [item.key, { displayName: item.name }])),
        settings: new Map(),
        mergeTargets: new Set(),
      });
      if (dropped.unknown) failures.push("a key not copied exactly");
      const suggested = new Set(pairs.map(({ from, into }) => pairKey(from, into)));
      const shown = new Set(kept.map(({ from, into }) => pairKey(from, into)));
      for (const [a, b, label] of SAME_ITEMS) {
        if (!marked.has(pairKey(keyOf(a), keyOf(b))) && !shown.has(pairKey(keyOf(a), keyOf(b)))) {
          failures.push(`missed: ${label}`);
        }
      }
      for (const [a, b, label] of [...LOOK_ALIKES, ...notSame]) {
        if (suggested.has(pairKey(keyOf(a), keyOf(b)))) failures.push(`paired: ${label}`);
      }
      const known = new Set([...SAME_ITEMS, ...LOOK_ALIKES].map(([a, b]) => pairKey(keyOf(a), keyOf(b))));
      if ([...suggested].some((pair) => !known.has(pair))) failures.push("paired two other items");
      return failures;
    },
  };
}

function combinesCases(): EvalCase<CombinesAnswer>[] {
  return [
    combinesCase("near-duplicates and look-alikes", []),
    combinesCase("one pair marked Not the same", [
      ["Chix breast bnls", "Chicken breast", "a pair marked Not the same"],
    ]),
  ];
}

/**
 * Product checks (T10): every `ambiguous` row of Phase 5's relevance table
 * (`@todo-app/shared/product-matches`), as one call, as a Meal planning load
 * sends them, each with the verdict it should get. A near miss that became
 * `ambiguous` ("chicken noodle soup" for chicken) must get false. The call
 * has the production call's own limit, not the load's 3 seconds, so the case
 * judges the verdicts, and the time printed shows whether a load would have
 * had them. A failure is labeled with the invented title and item, never the
 * model's answer.
 */
function productCheckCases(): EvalCase<ProductCheckAnswer>[] {
  const pairs: (ProductCheckPair & { expected: boolean })[] = PRODUCT_MATCH_CASES.flatMap((row, rowIndex) =>
    Object.entries(row.expect).flatMap(([itemKey, expectation]) =>
      expectation !== null && typeof expectation === "object"
        ? [
            {
              itemKey,
              productId: String(rowIndex),
              description: row.description,
              categories: productMatchCategories(row),
              expected: expectation.ambiguous,
            },
          ]
        : [],
    ),
  );
  return [
    {
      name: "the relevance table's ambiguous rows",
      request: productCheckRequest(pairs),
      check: (answer) => {
        const { verdicts, answered, dropped, duplicated } = readVerdicts(pairs, answer);
        const failures: string[] = [];
        if (dropped > 0) failures.push("an answer for no pair, or with its ingredient miscopied");
        if (duplicated > 0) failures.push(`${duplicated} pairs answered twice`);
        if (answered < pairs.length)
          failures.push(`${pairs.length - answered} pairs not answered, or answered both ways`);
        pairs.forEach((pair, index) => {
          // A pair with no verdict is counted above.
          if (verdicts[index] === undefined || verdicts[index] === pair.expected) return;
          failures.push(`${pair.expected ? "missed" : "taken wrongly"}: ${pair.description} for ${pair.itemKey}`);
        });
        return failures;
      },
    },
  ];
}

/** Each kind's cases, built when asked for. */
export const EVAL_SUITES: Partial<Record<LlmKind, () => EvalCase<unknown>[]>> = {
  cuisine: cuisineCases as () => EvalCase<unknown>[],
  receipt: receiptCases as () => EvalCase<unknown>[],
  ideas: ideasCases as () => EvalCase<unknown>[],
  combines: combinesCases as () => EvalCase<unknown>[],
  productCheck: productCheckCases as () => EvalCase<unknown>[],
};
