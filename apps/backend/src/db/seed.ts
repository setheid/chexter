import { createHash } from "node:crypto";

import { ObjectId, type Collection, type Document, type OptionalUnlessRequiredId } from "mongodb";

import { isOnlyDuplicateKeyErrors } from "../lib/mongo-errors";
import { recipesCollection, mealPlansCollection, type MealPlanEntryDocument, type RecipeDocument } from "./collections";

type SeedIngredient = { name: string; quantity: string; storeQuantity: string };
type SeedRecipe = {
  key: string;
  name: string;
  servings: number;
  slot: "breakfast" | "lunch" | "dinner";
  ingredients: SeedIngredient[];
  instructions: string[];
};
type SeedPlanEntry = {
  day: MealPlanEntryDocument["dayOfWeek"];
  slot: MealPlanEntryDocument["slot"];
  recipeKey: string;
  servingsPlanned: number;
};

// PRD §1: seed data so the feature is never seen empty — 6 realistic recipes
// plus a sample week, mirroring the design prototype.
const SEED_RECIPES: SeedRecipe[] = [
  {
    key: "sheet-pan-chicken",
    name: "Sheet-Pan Chicken Thighs",
    servings: 4,
    slot: "dinner",
    ingredients: [
      { name: "Chicken thighs", quantity: "8 thighs", storeQuantity: "2 lbs" },
      { name: "Baby potatoes", quantity: "1 lb", storeQuantity: "1 lb" },
      { name: "Olive oil", quantity: "3 tbsp", storeQuantity: "1 bottle" },
      { name: "Lemon", quantity: "1", storeQuantity: "2" },
      { name: "Rosemary", quantity: "2 sprigs", storeQuantity: "1 bunch" },
    ],
    instructions: [
      "Heat oven to 425°F (220°C).",
      "Toss potatoes with 2 tbsp olive oil, salt, and pepper on a sheet pan.",
      "Nestle chicken thighs skin-side up among the potatoes; drizzle with the rest of the oil and a squeeze of lemon.",
      "Roast 35–40 min until the chicken reaches 165°F and the skin is crisp.",
      "Scatter torn rosemary over the top and rest 5 min before serving.",
    ],
  },
  {
    key: "veggie-stir-fry",
    name: "Veggie Stir-Fry",
    servings: 2,
    slot: "dinner",
    ingredients: [
      { name: "Firm tofu", quantity: "14 oz", storeQuantity: "1 block" },
      { name: "Broccoli", quantity: "2 cups", storeQuantity: "1 head" },
      { name: "Soy sauce", quantity: "3 tbsp", storeQuantity: "1 bottle" },
      { name: "Bell pepper", quantity: "1", storeQuantity: "2" },
      { name: "Jasmine rice", quantity: "1 cup", storeQuantity: "1 bag" },
    ],
    instructions: [
      "Press and cube the tofu; start the rice.",
      "Sear tofu in a hot oiled wok until golden, then set aside.",
      "Stir-fry broccoli and pepper 3–4 min until crisp-tender.",
      "Return the tofu, add soy sauce, and toss 1 min.",
      "Serve over the rice.",
    ],
  },
  {
    key: "overnight-oats",
    name: "Overnight Oats",
    servings: 1,
    slot: "breakfast",
    ingredients: [
      { name: "Rolled oats", quantity: "1/2 cup", storeQuantity: "1 bag" },
      { name: "Milk", quantity: "1/2 cup", storeQuantity: "1 carton" },
      { name: "Chia seeds", quantity: "1 tbsp", storeQuantity: "1 bag" },
      { name: "Banana", quantity: "1", storeQuantity: "1 bunch" },
      { name: "Honey", quantity: "1 tsp", storeQuantity: "1 jar" },
    ],
    instructions: [
      "Combine oats, milk, and chia in a jar.",
      "Stir in honey and sliced banana.",
      "Cover and refrigerate overnight.",
      "Top with extra fruit before eating.",
    ],
  },
  {
    key: "greek-salad-bowl",
    name: "Greek Salad Bowl",
    servings: 2,
    slot: "lunch",
    ingredients: [
      { name: "Cucumber", quantity: "1", storeQuantity: "2" },
      { name: "Cherry tomatoes", quantity: "1 cup", storeQuantity: "1 lb" },
      { name: "Feta", quantity: "4 oz", storeQuantity: "8 oz" },
      { name: "Red onion", quantity: "1/2", storeQuantity: "1" },
      { name: "Kalamata olives", quantity: "1/4 cup", storeQuantity: "1 jar" },
    ],
    instructions: [
      "Chop the cucumber, tomatoes, and red onion.",
      "Combine in a bowl with the olives.",
      "Crumble feta over the top.",
      "Dress with olive oil, oregano, and a squeeze of lemon.",
    ],
  },
  {
    key: "turkey-chili",
    name: "Turkey Chili",
    servings: 6,
    slot: "dinner",
    ingredients: [
      { name: "Ground turkey", quantity: "1 lb", storeQuantity: "1 lb" },
      { name: "Kidney beans", quantity: "2 cans", storeQuantity: "2 cans" },
      { name: "Diced tomatoes", quantity: "1 can", storeQuantity: "1 can" },
      { name: "Onion", quantity: "1", storeQuantity: "2" },
      { name: "Chili powder", quantity: "2 tbsp", storeQuantity: "1 jar" },
    ],
    instructions: [
      "Brown the turkey with diced onion in a large pot.",
      "Stir in chili powder and cook 1 min until fragrant.",
      "Add beans and tomatoes; simmer 25 min.",
      "Season to taste and serve with your toppings.",
    ],
  },
  {
    key: "avocado-toast",
    name: "Avocado Toast",
    servings: 1,
    slot: "breakfast",
    ingredients: [
      { name: "Sourdough bread", quantity: "2 slices", storeQuantity: "1 loaf" },
      { name: "Avocado", quantity: "1", storeQuantity: "2" },
      { name: "Eggs", quantity: "2", storeQuantity: "1 dozen" },
      { name: "Chili flakes", quantity: "1 pinch", storeQuantity: "1 jar" },
    ],
    instructions: [
      "Toast the sourdough.",
      "Mash avocado with salt and lemon; spread on the toast.",
      "Fry or poach the eggs and place on top.",
      "Finish with chili flakes.",
    ],
  },
];

const SEED_PLAN: SeedPlanEntry[] = [
  { day: "monday", slot: "breakfast", recipeKey: "overnight-oats", servingsPlanned: 1 },
  { day: "monday", slot: "dinner", recipeKey: "turkey-chili", servingsPlanned: 4 },
  { day: "tuesday", slot: "breakfast", recipeKey: "avocado-toast", servingsPlanned: 2 },
  { day: "tuesday", slot: "lunch", recipeKey: "greek-salad-bowl", servingsPlanned: 2 },
  { day: "tuesday", slot: "dinner", recipeKey: "sheet-pan-chicken", servingsPlanned: 6 },
  { day: "wednesday", slot: "dinner", recipeKey: "veggie-stir-fry", servingsPlanned: 3 },
  { day: "thursday", slot: "breakfast", recipeKey: "overnight-oats", servingsPlanned: 1 },
  { day: "friday", slot: "dinner", recipeKey: "turkey-chili", servingsPlanned: 6 },
];

function startOfWeekUtc(date: Date): Date {
  const day = date.getUTCDay();
  const distanceFromMonday = (day + 6) % 7;
  const monday = new Date(date);
  monday.setUTCDate(monday.getUTCDate() - distanceFromMonday);
  monday.setUTCHours(0, 0, 0, 0);
  return monday;
}

// The same id for the same user and seed key on every run, so a re-run
// inserts only what an earlier, interrupted run did not.
function seedId(userId: ObjectId, key: string): ObjectId {
  return new ObjectId(createHash("sha256").update(`${userId.toHexString()}:${key}`).digest().subarray(0, 12));
}

async function insertMissing<T extends Document>(collection: Collection<T>, docs: OptionalUnlessRequiredId<T>[]) {
  try {
    await collection.insertMany(docs, { ordered: false });
  } catch (error) {
    if (!isOnlyDuplicateKeyErrors(error)) throw error;
  }
}

/**
 * Seed one user's sample recipes and a sample week. Called while the account
 * is not yet usable (users/service.ts prepareNewUser), for signups and the
 * create-admin bootstrap alike.
 *
 * Idempotent and safe to retry or run concurrently: every document has an id
 * derived from the user and its seed key, and duplicates are skipped, so a
 * run after a partial one fills in exactly what is missing.
 */
export async function seedMealPlanningData(userId: ObjectId): Promise<void> {
  const now = new Date();
  const recipeIdByKey = new Map(SEED_RECIPES.map((recipe) => [recipe.key, seedId(userId, `recipe:${recipe.key}`)]));

  const recipes: RecipeDocument[] = SEED_RECIPES.map((seedRecipe) => {
    const recipeId = recipeIdByKey.get(seedRecipe.key)!;
    return {
      _id: recipeId,
      userId,
      name: seedRecipe.name,
      servings: seedRecipe.servings,
      instructions: seedRecipe.instructions,
      ingredients: seedRecipe.ingredients.map((ingredient, index) => ({
        id: `${seedRecipe.key}-ingredient-${index}`,
        recipeId: recipeId.toHexString(),
        name: ingredient.name,
        quantity: ingredient.quantity,
        bestStore: null,
        storeQuantity: ingredient.storeQuantity,
        bulk: false,
      })),
      slot: seedRecipe.slot,
      createdAt: now,
      updatedAt: now,
    };
  });

  const weekOf = startOfWeekUtc(now);
  const entries: MealPlanEntryDocument[] = SEED_PLAN.map((planEntry) => ({
    _id: seedId(userId, `plan:${planEntry.day}:${planEntry.slot}`),
    userId,
    recipeId: recipeIdByKey.get(planEntry.recipeKey)!,
    weekOf,
    dayOfWeek: planEntry.day,
    slot: planEntry.slot,
    servingsPlanned: planEntry.servingsPlanned,
    include: true,
    createdAt: now,
    updatedAt: now,
  }));

  // Recipes first, so no entry ever points at a recipe that isn't there yet.
  await insertMissing(recipesCollection(), recipes);
  await insertMissing(mealPlansCollection(), entries);
}

/** Remove a user's recipes and plan, for an account that will never become active. */
export async function deleteMealPlanningData(userId: ObjectId): Promise<void> {
  await mealPlansCollection().deleteMany({ userId });
  await recipesCollection().deleteMany({ userId });
}
