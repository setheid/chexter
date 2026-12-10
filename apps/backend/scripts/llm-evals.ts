/**
 * The cases `pnpm llm:eval` runs against the real model, by kind (Phase 6).
 * Each task that adds a kind adds its suite here: T3 cuisine, T5 receipts,
 * T6 ideas, T10 product checks. Every case is invented (no real recipe,
 * receipt or product), and a case's check reads the answer; the runner
 * prints counts, costs and times only, never an answer.
 */
import { SEED_RECIPES } from "../src/db/seed";
import type { LlmKind, LlmRequest } from "../src/lib/adapters/llm/client";
import { type CuisineAnswer, cuisineRequest } from "../src/modules/recipes/cuisine";

export type EvalCase<T> = {
  name: string;
  request: LlmRequest<T>;
  /** Whether the answer is right; a failing case's name is printed, never its answer. */
  check: (value: T) => boolean;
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

/** Each kind's cases, built when asked for. */
export const EVAL_SUITES: Partial<Record<LlmKind, () => EvalCase<unknown>[]>> = {
  cuisine: cuisineCases as () => EvalCase<unknown>[],
};
