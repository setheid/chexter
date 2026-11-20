import { colorForRecipeId, recipeSchema, type Recipe } from "@todo-app/shared";

import type { IngredientDocument, RecipeDocument } from "../../db/collections";

/** A stored recipe with the defaults for fields it may lack (see RecipeDocument). */
export function withRecipeDefaults<T extends RecipeDocument>(
  recipe: T,
): T & Required<Pick<RecipeDocument, "slot">> & { ingredients: Required<IngredientDocument>[] } {
  return {
    ...recipe,
    slot: recipe.slot ?? null,
    ingredients: recipe.ingredients.map((ingredient) => ({ ...ingredient, bulk: ingredient.bulk ?? false })),
  };
}

/**
 * A stored recipe as the API sends it. Throws if it fails the schema even with
 * defaults (see lib/stored-documents). Every read of a stored recipe goes
 * through here, so a recipe the list leaves out is left out everywhere,
 * shopping-list generation included.
 */
export function mapRecipe(stored: RecipeDocument): Recipe {
  const recipe = withRecipeDefaults(stored);
  const recipeId = recipe._id!.toHexString();
  return recipeSchema.parse({
    id: recipeId,
    name: recipe.name,
    servings: recipe.servings,
    instructions: recipe.instructions,
    ingredients: recipe.ingredients.map((ingredient) => ({ ...ingredient, recipeId })),
    slot: recipe.slot,
    color: colorForRecipeId(recipeId),
    createdAt: recipe.createdAt.toISOString(),
    updatedAt: recipe.updatedAt.toISOString(),
  });
}
