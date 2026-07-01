import { useState } from "react";

import type { CreateRecipeRequest, Recipe } from "@todo-app/shared";

type RecipeLibraryProps = {
  recipes: Recipe[];
  onCreateRecipe: (input: CreateRecipeRequest) => Promise<void>;
  onDeleteRecipe: (recipeId: string) => Promise<void>;
};

type IngredientDraft = {
  name: string;
  quantity: string;
  unit: string;
  storeQuantity: string;
  bestStore: string;
};

const emptyIngredient: IngredientDraft = {
  name: "",
  quantity: "",
  unit: "",
  storeQuantity: "",
  bestStore: "",
};

export function RecipeLibrary({ recipes, onCreateRecipe, onDeleteRecipe }: RecipeLibraryProps) {
  const [name, setName] = useState("");
  const [servings, setServings] = useState("4");
  const [instructionsText, setInstructionsText] = useState("");
  const [ingredientDraft, setIngredientDraft] = useState<IngredientDraft>(emptyIngredient);
  const [ingredients, setIngredients] = useState<CreateRecipeRequest["ingredients"]>([]);

  function addIngredient() {
    const quantity = Number.parseFloat(ingredientDraft.quantity);
    if (!ingredientDraft.name.trim() || !ingredientDraft.unit.trim() || !ingredientDraft.storeQuantity.trim() || Number.isNaN(quantity)) {
      return;
    }

    setIngredients((current) => [
      ...current,
      {
        name: ingredientDraft.name.trim(),
        quantity,
        unit: ingredientDraft.unit.trim(),
        storeQuantity: ingredientDraft.storeQuantity.trim(),
        bestStore: ingredientDraft.bestStore.trim() ? ingredientDraft.bestStore.trim() : null,
      },
    ]);
    setIngredientDraft(emptyIngredient);
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsedServings = Number.parseInt(servings, 10);
    if (!name.trim() || Number.isNaN(parsedServings) || parsedServings <= 0 || !ingredients.length) {
      return;
    }

    const instructions = instructionsText
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);

    await onCreateRecipe({
      name: name.trim(),
      servings: parsedServings,
      instructions,
      ingredients,
    });

    setName("");
    setServings("4");
    setInstructionsText("");
    setIngredients([]);
  }

  return (
    <section className="card meal-section">
      <div className="meal-section-header">
        <h3>Recipes</h3>
        <span className="muted">{recipes.length} saved</span>
      </div>

      <form className="stack-form" onSubmit={handleSubmit}>
        <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Recipe name" />
        <input
          type="number"
          min={1}
          value={servings}
          onChange={(event) => setServings(event.target.value)}
          placeholder="Servings"
        />
        <textarea
          value={instructionsText}
          onChange={(event) => setInstructionsText(event.target.value)}
          placeholder="Instructions (one step per line)"
          rows={4}
        />

        <div className="meal-subsection">
          <strong>Ingredients</strong>
          <div className="ingredient-grid">
            <input
              value={ingredientDraft.name}
              onChange={(event) => setIngredientDraft((current) => ({ ...current, name: event.target.value }))}
              placeholder="Name"
            />
            <input
              value={ingredientDraft.quantity}
              onChange={(event) => setIngredientDraft((current) => ({ ...current, quantity: event.target.value }))}
              placeholder="Qty"
            />
            <input
              value={ingredientDraft.unit}
              onChange={(event) => setIngredientDraft((current) => ({ ...current, unit: event.target.value }))}
              placeholder="Unit"
            />
            <input
              value={ingredientDraft.storeQuantity}
              onChange={(event) => setIngredientDraft((current) => ({ ...current, storeQuantity: event.target.value }))}
              placeholder="Store qty"
            />
            <input
              value={ingredientDraft.bestStore}
              onChange={(event) => setIngredientDraft((current) => ({ ...current, bestStore: event.target.value }))}
              placeholder="Best store (optional)"
            />
            <button type="button" onClick={addIngredient}>
              Add ingredient
            </button>
          </div>

          {ingredients.length ? (
            <ul className="ingredient-list">
              {ingredients.map((ingredient, index) => (
                <li key={`${ingredient.name}-${index}`}>{ingredient.name} · {ingredient.storeQuantity}</li>
              ))}
            </ul>
          ) : null}
        </div>

        <button type="submit">Save recipe</button>
      </form>

      <div className="recipe-list">
        {recipes.map((recipe) => (
          <article key={recipe.id} className="recipe-card">
            <div>
              <strong>{recipe.name}</strong>
              <p className="muted">{recipe.servings} servings · {recipe.ingredients.length} ingredients</p>
            </div>
            <button type="button" className="ghost-button inline-action-button" onClick={() => void onDeleteRecipe(recipe.id)}>
              Delete
            </button>
          </article>
        ))}
      </div>
    </section>
  );
}