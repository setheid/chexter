import { colorForRecipeId, recipeSchema, type Recipe } from "@todo-app/shared";

import type { RecipeDocument } from "../../db/collections";

export function mapRecipe(recipe: RecipeDocument): Recipe {
  const recipeId = recipe._id!.toHexString();
  return recipeSchema.parse({
    id: recipeId,
    name: recipe.name,
    servings: recipe.servings,
    instructions: recipe.instructions,
    ingredients: recipe.ingredients.map((ingredient) => ({
      ...ingredient,
      recipeId,
    })),
    slot: recipe.slot ?? null,
    color: colorForRecipeId(recipeId),
    createdAt: recipe.createdAt.toISOString(),
    updatedAt: recipe.updatedAt.toISOString(),
  });
}
