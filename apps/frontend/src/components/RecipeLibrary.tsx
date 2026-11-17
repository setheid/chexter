import { useId, useState } from "react";
import { createPortal } from "react-dom";

import type { CreateRecipeRequest, MealSlot, Recipe, UpdateRecipeRequest } from "@todo-app/shared";

import { closeOnBackdropClick } from "../lib/backdrop";
import { SLOTS, slotLabel } from "../lib/mealPlanLabels";

type RecipeLibraryProps = {
  recipes: Recipe[];
  onCreateRecipe: (input: CreateRecipeRequest) => Promise<void>;
  onUpdateRecipe: (recipeId: string, input: UpdateRecipeRequest) => Promise<void>;
  onDeleteRecipe: (recipeId: string) => Promise<void>;
};

type IngredientDraft = {
  name: string;
  quantity: string;
  storeQuantity: string;
  bestStore: string;
  bulk: boolean;
};

type RecipeForm = {
  name: string;
  servings: string;
  slot: MealSlot | "";
  ingredients: IngredientDraft[];
  steps: string[];
};

const slotOptions: Array<{ value: MealSlot | ""; label: string }> = [
  { value: "", label: "No suggested slot" },
  ...SLOTS.map(({ slot, label }) => ({ value: slot, label })),
];

function emptyForm(): RecipeForm {
  return {
    name: "",
    servings: "4",
    slot: "",
    ingredients: [{ name: "", quantity: "", storeQuantity: "", bestStore: "", bulk: false }],
    steps: [""],
  };
}

function formFromRecipe(recipe: Recipe): RecipeForm {
  return {
    name: recipe.name,
    servings: String(recipe.servings),
    slot: recipe.slot ?? "",
    ingredients: recipe.ingredients.map((ingredient) => ({
      name: ingredient.name,
      quantity: ingredient.quantity,
      storeQuantity: ingredient.storeQuantity,
      bestStore: ingredient.bestStore ?? "",
      bulk: ingredient.bulk ?? false,
    })),
    steps: recipe.instructions.slice(),
  };
}

export function RecipeLibrary({ recipes, onCreateRecipe, onUpdateRecipe, onDeleteRecipe }: RecipeLibraryProps) {
  const servesLabelId = useId();
  const [viewingId, setViewingId] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<RecipeForm>(emptyForm);

  const viewingRecipe = recipes.find((recipe) => recipe.id === viewingId) ?? null;

  function openCreate() {
    setForm(emptyForm());
    setEditingId(null);
    setEditorOpen(true);
  }

  function openEdit(recipe: Recipe) {
    setForm(formFromRecipe(recipe));
    setEditingId(recipe.id);
    setEditorOpen(true);
    setViewingId(null);
  }

  function updateIngredient(index: number, patch: Partial<IngredientDraft>) {
    setForm((current) => ({
      ...current,
      ingredients: current.ingredients.map((ingredient, i) => (i === index ? { ...ingredient, ...patch } : ingredient)),
    }));
  }

  function addIngredientRow() {
    setForm((current) => ({
      ...current,
      ingredients: [...current.ingredients, { name: "", quantity: "", storeQuantity: "", bestStore: "", bulk: false }],
    }));
  }

  function removeIngredientRow(index: number) {
    setForm((current) => ({ ...current, ingredients: current.ingredients.filter((_, i) => i !== index) }));
  }

  function updateStep(index: number, value: string) {
    setForm((current) => ({ ...current, steps: current.steps.map((step, i) => (i === index ? value : step)) }));
  }

  function addStepRow() {
    setForm((current) => ({ ...current, steps: [...current.steps, ""] }));
  }

  function removeStepRow(index: number) {
    setForm((current) => ({ ...current, steps: current.steps.filter((_, i) => i !== index) }));
  }

  function moveStep(index: number, direction: -1 | 1) {
    setForm((current) => {
      const target = index + direction;
      if (target < 0 || target >= current.steps.length) {
        return current;
      }
      const steps = current.steps.slice();
      [steps[index], steps[target]] = [steps[target], steps[index]];
      return { ...current, steps };
    });
  }

  async function handleSave() {
    const name = form.name.trim();
    if (!name) {
      return;
    }

    const servings = Math.max(1, Number.parseInt(form.servings, 10) || 1);
    const ingredients = form.ingredients
      .filter((ingredient) => ingredient.name.trim() && (ingredient.quantity.trim() || ingredient.storeQuantity.trim()))
      .map((ingredient) => ({
        name: ingredient.name.trim(),
        quantity: ingredient.quantity.trim() || ingredient.storeQuantity.trim(),
        storeQuantity: ingredient.storeQuantity.trim() || ingredient.quantity.trim(),
        bestStore: ingredient.bestStore.trim() ? ingredient.bestStore.trim() : null,
        ...(ingredient.bulk ? { bulk: true } : {}),
      }));
    const instructions = form.steps.map((step) => step.trim()).filter(Boolean);
    const payload = { name, servings, instructions, ingredients, slot: form.slot || null };

    if (editingId) {
      await onUpdateRecipe(editingId, payload);
    } else {
      await onCreateRecipe(payload);
    }
    setEditorOpen(false);
  }

  async function handleDelete(recipeId: string) {
    await onDeleteRecipe(recipeId);
    setViewingId(null);
  }

  const canSave = form.name.trim().length > 0;

  return (
    <div className="meal-tab-panel">
      <div className="meal-panel-header">
        <h3>Recipes</h3>
        <button type="button" className="primary-button" onClick={openCreate}>
          + New recipe
        </button>
      </div>

      <div className="recipe-grid">
        {recipes.map((recipe) => (
          <button key={recipe.id} type="button" className="recipe-card" onClick={() => setViewingId(recipe.id)}>
            <div className="recipe-card-top">
              <span className="swatch-dot" style={{ background: recipe.color }} aria-hidden="true" />
              <span className="slot-tag">{slotLabel(recipe.slot)}</span>
              <span className="servings-pill">{recipe.servings} serv</span>
            </div>
            <div className="recipe-card-name">{recipe.name}</div>
            <p className="recipe-card-meta">
              {recipe.ingredients.length} ingredients · {recipe.instructions.length} steps
            </p>
            <p className="recipe-card-ingredients">
              {recipe.ingredients
                .slice(0, 4)
                .map((ingredient) => ingredient.name)
                .join(" · ")}
              {recipe.ingredients.length > 4 ? " …" : ""}
            </p>
          </button>
        ))}
        {recipes.length === 0 ? <p className="empty-note">No recipes yet — create one to get started.</p> : null}
      </div>

      {viewingRecipe && typeof document !== "undefined"
        ? createPortal(
            <div className="modal-backdrop" role="presentation" {...closeOnBackdropClick(() => setViewingId(null))}>
              <div className="composer-modal card">
                <div className="composer-modal-header">
                  <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
                    <span
                      className="swatch-dot"
                      style={{ width: 16, height: 16, background: viewingRecipe.color }}
                      aria-hidden="true"
                    />
                    <div>
                      <h3 style={{ margin: 0 }}>{viewingRecipe.name}</h3>
                      <p className="muted" style={{ margin: "3px 0 0" }}>
                        {slotLabel(viewingRecipe.slot)} · serves {viewingRecipe.servings}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="modal-close-button"
                    aria-label="Close"
                    onClick={() => setViewingId(null)}
                  >
                    ×
                  </button>
                </div>

                <p className="detail-section-label">Ingredients</p>
                <div className="detail-ingredient-head">
                  <span style={{ flex: 1 }}>Item</span>
                  <span style={{ width: 90 }}>Recipe</span>
                  <span style={{ width: 90 }}>Buy</span>
                </div>
                {viewingRecipe.ingredients.map((ingredient) => (
                  <div key={ingredient.id} className="detail-ingredient-row">
                    <span style={{ flex: 1, minWidth: 0, fontWeight: 600 }}>
                      {ingredient.name}
                      {ingredient.bulk ? (
                        <span className="meta-chip" style={{ marginLeft: 6 }}>
                          Bulk
                        </span>
                      ) : null}
                    </span>
                    <span style={{ width: 90, color: "var(--muted)" }}>{ingredient.quantity}</span>
                    <span style={{ width: 90, fontWeight: 700 }}>{ingredient.storeQuantity}</span>
                  </div>
                ))}

                <p className="detail-section-label">Instructions</p>
                {viewingRecipe.instructions.map((step, index) => (
                  <div key={index} className="detail-step-row">
                    <span className="step-index">{index + 1}</span>
                    <span style={{ fontSize: "0.87rem", lineHeight: 1.45 }}>{step}</span>
                  </div>
                ))}

                <div className="detail-actions">
                  <button type="button" className="danger-button" onClick={() => void handleDelete(viewingRecipe.id)}>
                    Delete
                  </button>
                  <div style={{ flex: 1 }} />
                  <button type="button" className="primary-button" onClick={() => openEdit(viewingRecipe)}>
                    Edit recipe
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}

      {editorOpen && typeof document !== "undefined"
        ? createPortal(
            <div className="modal-backdrop" role="presentation" {...closeOnBackdropClick(() => setEditorOpen(false))}>
              <div className="composer-modal card">
                <div className="composer-modal-header">
                  <h3 style={{ margin: 0 }}>{editingId ? "Edit recipe" : "New recipe"}</h3>
                  <button
                    type="button"
                    className="modal-close-button"
                    aria-label="Close"
                    onClick={() => setEditorOpen(false)}
                  >
                    ×
                  </button>
                </div>

                <div className="composer-grid-modal composer-grid">
                  <label className="field-stack">
                    <span>Recipe name</span>
                    <input
                      value={form.name}
                      onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))}
                      placeholder="e.g. Sheet-pan chicken"
                    />
                  </label>
                  <div className="field-stack" role="group" aria-labelledby={servesLabelId}>
                    <span id={servesLabelId}>Serves</span>
                    <div className="servings-stepper">
                      <button
                        type="button"
                        className="stepper-btn"
                        aria-label="Fewer servings"
                        onClick={() =>
                          setForm((current) => ({
                            ...current,
                            servings: String(Math.max(1, (Number.parseInt(current.servings, 10) || 1) - 1)),
                          }))
                        }
                      >
                        −
                      </button>
                      <span className="stepper-num">{form.servings}</span>
                      <button
                        type="button"
                        className="stepper-btn"
                        aria-label="More servings"
                        onClick={() =>
                          setForm((current) => ({
                            ...current,
                            servings: String(Math.max(1, (Number.parseInt(current.servings, 10) || 1) + 1)),
                          }))
                        }
                      >
                        +
                      </button>
                    </div>
                  </div>
                  <label className="field-stack">
                    <span>Suggested slot</span>
                    <select
                      value={form.slot}
                      onChange={(event) =>
                        setForm((current) => ({ ...current, slot: event.target.value as MealSlot | "" }))
                      }
                    >
                      {slotOptions.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <p className="detail-section-label">Ingredients</p>
                {form.ingredients.map((ingredient, index) => (
                  <div key={index} className="ingredient-editor-row">
                    <input
                      value={ingredient.name}
                      onChange={(event) => updateIngredient(index, { name: event.target.value })}
                      placeholder="Chicken thighs"
                    />
                    <input
                      className="qty"
                      value={ingredient.quantity}
                      onChange={(event) => updateIngredient(index, { quantity: event.target.value })}
                      placeholder="8 thighs"
                    />
                    <input
                      className="qty"
                      value={ingredient.storeQuantity}
                      onChange={(event) => updateIngredient(index, { storeQuantity: event.target.value })}
                      placeholder="2 lbs"
                    />
                    <input
                      className="qty"
                      value={ingredient.bestStore}
                      onChange={(event) => updateIngredient(index, { bestStore: event.target.value })}
                      placeholder="Best store (optional)"
                    />
                    <label
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 5,
                        fontSize: "0.68rem",
                        fontWeight: 700,
                        color: "var(--muted)",
                        flex: "0 0 auto",
                      }}
                      title="Buy once regardless of how many recipes call for it (spices, oil, milk, etc.)"
                    >
                      <input
                        type="checkbox"
                        checked={ingredient.bulk}
                        onChange={(event) => updateIngredient(index, { bulk: event.target.checked })}
                      />
                      Bulk
                    </label>
                    <button
                      type="button"
                      className="remove-row-button"
                      onClick={() => removeIngredientRow(index)}
                      aria-label="Remove ingredient"
                    >
                      ×
                    </button>
                  </div>
                ))}
                <button type="button" className="dashed-add-line" onClick={addIngredientRow}>
                  + Add ingredient
                </button>

                <p className="detail-section-label">Instructions</p>
                {form.steps.map((step, index) => (
                  <div key={index} className="step-editor-row">
                    <span className="step-index" style={{ marginTop: 4 }}>
                      {index + 1}
                    </span>
                    <textarea
                      value={step}
                      onChange={(event) => updateStep(index, event.target.value)}
                      rows={1}
                      placeholder="Describe this step…"
                    />
                    <div className="step-move-col">
                      <button
                        type="button"
                        className="mini-icon-button"
                        onClick={() => moveStep(index, -1)}
                        aria-label="Move step up"
                      >
                        ▲
                      </button>
                      <button
                        type="button"
                        className="mini-icon-button"
                        onClick={() => moveStep(index, 1)}
                        aria-label="Move step down"
                      >
                        ▼
                      </button>
                    </div>
                    <button
                      type="button"
                      className="remove-row-button"
                      onClick={() => removeStepRow(index)}
                      aria-label="Remove step"
                    >
                      ×
                    </button>
                  </div>
                ))}
                <button type="button" className="dashed-add-line" onClick={addStepRow}>
                  + Add step
                </button>

                <div className="composer-actions" style={{ marginTop: 20 }}>
                  <button type="button" className="ghost-button" onClick={() => setEditorOpen(false)}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="primary-button"
                    disabled={!canSave}
                    onClick={() => void handleSave()}
                  >
                    {editingId ? "Save changes" : "Create recipe"}
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
