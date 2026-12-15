import { useEffect, useId, useRef, useState } from "react";

import {
  servingsCeiling,
  type CreateRecipeRequest,
  type Cuisine,
  type IdeaRef,
  type MealPlanDay,
  type RecipeType,
  type Recipe,
  type UpdateRecipeRequest,
} from "@todo-app/shared";
import { CUISINES, cuisineLabel } from "@todo-app/shared/cuisine-labels";
import { draftToRecipeRequest, type MealIdea } from "@todo-app/shared/meal-ideas";
import type { Deal } from "@todo-app/shared/recipe-deals";

import { useCanWrite } from "../hooks/useConnectivity";
import { useFormErrors } from "../hooks/useFormErrors";
import type { MealIdeas } from "../hooks/useMealIdeas";
import type { RecipeDealsState } from "../hooks/useRecipeDeals";
import { planDayLabel } from "../lib/ideaFormat";
import { DAYS, RECIPE_TYPES, dayLabel, slotLabel } from "../lib/mealPlanLabels";
import type { IdeaMarks, RecipeMarks } from "../lib/recipeMarks";
import { Dialog } from "./Dialog";
import { FormField, SelectField, TextAreaField } from "./FormField";
import { IngredientDeals } from "./IngredientDeals";
import { MealIdeasRow } from "./MealIdeas";
import { GoodThisWeek, SaleChip } from "./RecipeDeals";

/** Sales at the user's Kroger store (Phase 5 T7). */
export type RecipeLibraryDeals = {
  state: RecipeDealsState;
  /** By recipe id, in the answer's ranking; empty unless the state is ready. */
  marks: ReadonlyMap<string, RecipeMarks>;
  /** By item key: the deals behind each mark. */
  dealsByItem: Readonly<Record<string, Deal[]>>;
  onOpenPreferences: () => void;
  /** Turns Kroger off for the user, from the no-store line (GoodThisWeek). */
  onTurnOff?: () => Promise<boolean>;
  /** Kroger was turned off from that line this visit. */
  turnedOff?: boolean;
};

/** The week's meal ideas from the model (Phase 6 T8). */
export type RecipeLibraryIdeas = {
  ideas: MealIdeas;
  /** By idea id, for the batch shown. */
  marks: ReadonlyMap<string, IdeaMarks>;
  /** A store is chosen and Kroger is on. */
  storeChosen: boolean;
  /** The Monday of the week Weekly Plan shows: "Also plan it for" lists its days. */
  weekOf: string;
  /** Adds the saved recipe as that day's dinner in the week Weekly Plan shows. Resolves to whether it was added. */
  onPlan: (recipe: Recipe, day: MealPlanDay) => Promise<boolean>;
};

type RecipeLibraryProps = {
  recipes: Recipe[];
  /** Resolves to null when the save fails (the error is already reported). */
  onCreateRecipe: (input: CreateRecipeRequest) => Promise<Recipe | null>;
  onUpdateRecipe: (recipeId: string, input: UpdateRecipeRequest) => Promise<Recipe | null>;
  onDeleteRecipe: (recipeId: string) => Promise<void>;
  /** Absent: no sales are shown. */
  deals?: RecipeLibraryDeals;
  /** Absent: the model is off, and no ideas are shown. */
  ideas?: RecipeLibraryIdeas;
};

type IngredientDraft = {
  name: string;
  quantity: string;
  storeQuantity: string;
  bulk: boolean;
};

type RecipeForm = {
  name: string;
  servings: string;
  slot: RecipeType | "";
  /** A cuisine key, or "" for none. */
  cuisine: string;
  /** The cuisine when the editor opened: only a change is sent, since a cuisine sent becomes the user's. */
  cuisineAsOpened: string;
  ingredients: IngredientDraft[];
  steps: string[];
  /** Saving an idea (T8): the day of the week Weekly Plan shows to plan it for, or "" for not yet. */
  planDay: MealPlanDay | "";
};

const typeOptions: Array<{ value: RecipeType | ""; label: string }> = [
  { value: "", label: "No type" },
  ...RECIPE_TYPES.map(({ type, label }) => ({ value: type, label })),
];

const cuisineOptions: Array<{ value: string; label: string }> = [...CUISINES]
  .sort((a, b) => a.label.localeCompare(b.label))
  .map(({ key, label }) => ({ value: key, label }));

/**
 * "Not set", then the cuisines by name. A cuisine this build doesn't know (a
 * newer server's) is listed too, so the select still shows what's saved.
 */
function cuisineOptionsFor(saved: string): Array<{ value: string; label: string }> {
  const known = saved === "" || cuisineOptions.some((option) => option.value === saved);
  return [
    { value: "", label: "Not set" },
    ...(known ? [] : [{ value: saved, label: cuisineLabel(saved) }]),
    ...cuisineOptions,
  ];
}

const FOCUS_ORDER = ["name", "ingredients"] as const;

/**
 * What a half-filled ingredient row is missing: a name, or an amount (either
 * one; it's used for both). The recipe can't keep it as it is, so a save
 * says so rather than dropping it. A row with neither is left out.
 */
function ingredientError(ingredient: IngredientDraft): { field: "name" | "quantity"; message: string } | null {
  const hasName = Boolean(ingredient.name.trim());
  const hasAmount = Boolean(ingredient.quantity.trim() || ingredient.storeQuantity.trim());
  if (hasName === hasAmount) {
    return null;
  }
  return hasName
    ? { field: "quantity", message: "Enter a recipe amount or an amount to buy" }
    : { field: "name", message: "Enter the ingredient, or clear its amounts" };
}

/**
 * For an ingredient's fields and Bulk box: Enter there would submit the recipe
 * with the row half-written, so it does nothing. Enter in the recipe name
 * still saves.
 */
function ignoreEnter(event: React.KeyboardEvent<HTMLInputElement>) {
  if (event.key === "Enter") {
    event.preventDefault();
  }
}

function emptyForm(): RecipeForm {
  return {
    name: "",
    servings: "4",
    slot: "",
    cuisine: "",
    cuisineAsOpened: "",
    ingredients: [{ name: "", quantity: "", storeQuantity: "", bulk: false }],
    steps: [""],
    planDay: "",
  };
}

/**
 * The editor's starting values for an idea (`draftToRecipeRequest`), with the
 * idea's cuisine chosen. Unlike an edit, a known cuisine is always sent: the
 * server keeps it as the model's while it's the idea's own.
 */
function formFromIdea(idea: MealIdea): RecipeForm {
  const draft = draftToRecipeRequest(idea);
  // A cuisine this build doesn't know (a newer server's) can't be sent: the editor starts with none, and none
  // left as it was isn't sent, so the server asks the model.
  const cuisine = CUISINES.some(({ key }) => key === idea.cuisine) ? idea.cuisine : "";
  return {
    name: draft.name,
    servings: String(draft.servings),
    slot: draft.slot ?? "",
    cuisine,
    cuisineAsOpened: cuisine,
    ingredients: draft.ingredients.map(({ name, quantity, storeQuantity, bulk }) => ({
      name,
      quantity,
      storeQuantity,
      bulk: bulk ?? false,
    })),
    steps: draft.instructions.length > 0 ? [...draft.instructions] : [""],
    planDay: "",
  };
}

function formFromRecipe(recipe: Recipe): RecipeForm {
  return {
    name: recipe.name,
    servings: String(recipe.servings),
    slot: recipe.slot ?? "",
    cuisine: recipe.cuisine ?? "",
    cuisineAsOpened: recipe.cuisine ?? "",
    ingredients: recipe.ingredients.map((ingredient) => ({
      name: ingredient.name,
      quantity: ingredient.quantity,
      storeQuantity: ingredient.storeQuantity,
      bulk: ingredient.bulk,
    })),
    steps: recipe.instructions.slice(),
    planDay: "",
  };
}

export function RecipeLibrary({
  recipes,
  onCreateRecipe,
  onUpdateRecipe,
  onDeleteRecipe,
  deals,
  ideas,
}: RecipeLibraryProps) {
  const fieldId = useId();
  // Read-only offline (Phase 3 T6): New, Edit, Delete and Save are disabled.
  // An editor already open keeps its draft; the recipes can still be read.
  const canWrite = useCanWrite();
  const [viewingId, setViewingId] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  // Saving an idea as a recipe (T8): which idea, sent as `fromIdea`.
  const [fromIdea, setFromIdea] = useState<IdeaRef | null>(null);
  // Saved ideas planned this visit: idea id → "Wednesday".
  const [plannedDays, setPlannedDays] = useState<Record<string, string>>({});
  const [form, setForm] = useState<RecipeForm>(emptyForm);
  const [isSaving, setIsSaving] = useState(false);
  // Bumped on every opening of the editor, so a save still running from an
  // earlier opening can tell that it no longer owns the editor.
  const editorSession = useRef(0);
  const nameRef = useRef<HTMLInputElement>(null);
  const addIngredientRef = useRef<HTMLButtonElement>(null);
  const addStepRef = useRef<HTMLButtonElement>(null);
  // Adding or removing a row moves focus, once the rows have rendered: into a
  // new row's first field, or from a removed row (whose button is gone) to
  // its list's add button.
  const pendingFocus = useRef<(() => HTMLElement | null) | null>(null);
  const ingredientCount = form.ingredients.length;
  const stepCount = form.steps.length;

  useEffect(() => {
    const target = pendingFocus.current;
    pendingFocus.current = null;
    target?.()?.focus();
  }, [ingredientCount, stepCount]);

  // The first field of the first ingredient row with an error, for focus to go to.
  const ingredientErrorRef = useRef<HTMLElement | null>(null);
  const { errors, showErrors, clearErrors } = useFormErrors(FOCUS_ORDER, {
    name: nameRef,
    ingredients: ingredientErrorRef,
  });
  // After a save stopped by one, each ingredient row that was half-filled then
  // says what it's missing, as the row is now: filling it in clears its error.
  // A row added or started since says nothing until the next save looks at it.
  // Rows are by index, so removing one moves the later ones' marks up with them.
  const [refusedRows, setRefusedRows] = useState<ReadonlySet<number>>(new Set());
  const rowsWithErrors = errors.ingredients ? refusedRows : null;

  const viewingRecipe = recipes.find((recipe) => recipe.id === viewingId) ?? null;
  const viewingMarks = viewingRecipe ? deals?.marks.get(viewingRecipe.id) : undefined;
  // The most servings this form may save: the cap, or what the recipe being
  // edited already makes if that is more (it can keep or lower it).
  const maxServings = servingsCeiling(recipes.find((recipe) => recipe.id === editingId)?.servings);
  const servingsCount = Number.parseInt(form.servings, 10) || 1;
  const isViewing = viewingRecipe !== null;
  const newRecipeButtonRef = useRef<HTMLButtonElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const viewerBodyRef = useRef<HTMLParagraphElement>(null);
  // The recipe last opened in the viewer or the editor, for focus to return to.
  const lastRecipeId = useRef<string | null>(null);
  // The idea last opened in the editor; null when the editor was opened for a recipe.
  const lastIdeaId = useRef<string | null>(null);

  // When a dialog closes and the control that opened it is gone, the browser
  // leaves focus on <body>. That happens when a recipe is deleted (its card
  // goes), or when a "Good this week" row opened it and then left the band:
  // the recipe was saved (its marks wait for the next answer) or the app went
  // offline. Focus goes to the recipe's card, or "+ New recipe" if none.
  function returnFocus(): HTMLElement | null {
    // Saving an idea: back to its card, whose Save has become Open recipe.
    const ideaId = lastIdeaId.current;
    if (ideaId !== null) {
      const card = document.querySelector<HTMLElement>(`[data-idea-id="${CSS.escape(ideaId)}"] button`);
      if (card) return card;
    }
    const id = lastRecipeId.current;
    const cards = gridRef.current?.querySelectorAll<HTMLElement>("[data-recipe-id]") ?? [];
    const recipeCard = id === null ? undefined : Array.from(cards).find((card) => card.dataset.recipeId === id);
    return recipeCard ?? newRecipeButtonRef.current;
  }

  // A focused "See the deal" in the open viewer goes when its marks do (the
  // app went offline, or the recipe's marks wait for a new answer), and focus
  // falls to <body>. Put it on the viewer's heading instead.
  useEffect(() => {
    if (!isViewing || (document.activeElement !== null && document.activeElement !== document.body)) {
      return;
    }
    viewerBodyRef.current?.closest("dialog")?.querySelector<HTMLElement>(".dialog-title")?.focus();
  }, [isViewing, viewingMarks]);

  function openRecipe(recipeId: string) {
    lastRecipeId.current = recipeId;
    lastIdeaId.current = null;
    setViewingId(recipeId);
  }

  function openEditor() {
    editorSession.current += 1;
    setIsSaving(false);
    clearErrors();
    setEditorOpen(true);
  }

  function openCreate() {
    openEditor();
    setForm(emptyForm());
    setEditingId(null);
    setFromIdea(null);
    lastRecipeId.current = null;
    lastIdeaId.current = null;
  }

  function openEdit(recipe: Recipe) {
    openEditor();
    setForm(formFromRecipe(recipe));
    setEditingId(recipe.id);
    setFromIdea(null);
    lastRecipeId.current = recipe.id;
    lastIdeaId.current = null;
    setViewingId(null);
  }

  function openSaveIdea(idea: MealIdea, batchId: string) {
    openEditor();
    setForm(formFromIdea(idea));
    setEditingId(null);
    setFromIdea({ batchId, ideaId: idea.id });
    lastRecipeId.current = null;
    lastIdeaId.current = idea.id;
  }

  function updateIngredient(index: number, patch: Partial<IngredientDraft>) {
    setForm((current) => ({
      ...current,
      ingredients: current.ingredients.map((ingredient, i) => (i === index ? { ...ingredient, ...patch } : ingredient)),
    }));
  }

  function addIngredientRow() {
    const id = `${fieldId}-ingredient-${form.ingredients.length}-name`;
    pendingFocus.current = () => document.getElementById(id);
    setForm((current) => ({
      ...current,
      ingredients: [...current.ingredients, { name: "", quantity: "", storeQuantity: "", bulk: false }],
    }));
  }

  function removeIngredientRow(index: number) {
    pendingFocus.current = () => addIngredientRef.current;
    setForm((current) => ({ ...current, ingredients: current.ingredients.filter((_, i) => i !== index) }));
    setRefusedRows(
      (rows) => new Set([...rows].filter((row) => row !== index).map((row) => (row > index ? row - 1 : row))),
    );
  }

  function updateStep(index: number, value: string) {
    setForm((current) => ({ ...current, steps: current.steps.map((step, i) => (i === index ? value : step)) }));
  }

  function addStepRow() {
    const id = `${fieldId}-step-${form.steps.length}`;
    pendingFocus.current = () => document.getElementById(id);
    setForm((current) => ({ ...current, steps: [...current.steps, ""] }));
  }

  function removeStepRow(index: number) {
    pendingFocus.current = () => addStepRef.current;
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

  async function handleSave(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSaving) {
      return;
    }
    const name = form.name.trim();
    const badRow = form.ingredients.findIndex((ingredient) => ingredientError(ingredient));
    if (!name || badRow >= 0) {
      const bad = badRow >= 0 ? ingredientError(form.ingredients[badRow]) : null;
      ingredientErrorRef.current = bad && document.getElementById(`${fieldId}-ingredient-${badRow}-${bad.field}`);
      setRefusedRows(
        new Set(form.ingredients.flatMap((ingredient, index) => (ingredientError(ingredient) ? [index] : []))),
      );
      showErrors({
        name: name ? undefined : "Enter a recipe name",
        // Not shown itself: it turns on the refused rows' own errors (rowsWithErrors).
        ingredients: bad ? "An ingredient is missing its name or amount" : undefined,
      });
      return;
    }

    // A row with neither a name nor an amount is left out.
    const ingredients = form.ingredients
      .filter((ingredient) => ingredient.name.trim())
      .map((ingredient) => ({
        name: ingredient.name.trim(),
        quantity: ingredient.quantity.trim() || ingredient.storeQuantity.trim(),
        storeQuantity: ingredient.storeQuantity.trim() || ingredient.quantity.trim(),
        ...(ingredient.bulk ? { bulk: true } : {}),
      }));
    const instructions = form.steps.map((step) => step.trim()).filter(Boolean);
    // The stepper keeps servings from 1 to maxServings. A cuisine goes only when changed here: one sent is the
    // user's choice, which the model never replaces, so an untouched model tag stays the model's to redo. An
    // idea's cuisine goes too (the server keeps it as the model's), unless this build didn't know it: the
    // editor started with none, and sending that would be the user choosing none, so the model is asked.
    const payload = {
      name,
      servings: servingsCount,
      instructions,
      ingredients,
      slot: form.slot || null,
      ...(form.cuisine !== form.cuisineAsOpened || (fromIdea && form.cuisine)
        ? { cuisine: (form.cuisine || null) as Cuisine | null }
        : {}),
      ...(fromIdea ? { fromIdea } : {}),
    };
    const planDay = fromIdea ? form.planDay : "";

    clearErrors();
    setIsSaving(true);
    const startedIn = editorSession.current;
    let saved: Recipe | null;
    try {
      saved = editingId ? await onUpdateRecipe(editingId, payload) : await onCreateRecipe(payload);
    } finally {
      // A reopened editor has already reset this for its own opening.
      if (editorSession.current === startedIn) {
        setIsSaving(false);
      }
    }
    // A failed save keeps the editor open with the draft, to try again. A save
    // that finishes after the editor was closed and reopened leaves the new
    // opening alone.
    if (saved && editorSession.current === startedIn) {
      setEditorOpen(false);
    }
    if (saved && fromIdea && ideas) {
      // A failed plan is reported where it failed; the card says only what happened.
      if (planDay && (await ideas.onPlan(saved, planDay))) {
        setPlannedDays((current) => ({ ...current, [fromIdea.ideaId]: dayLabel(planDay) }));
      }
      // The idea now records the recipe: its card says Saved.
      ideas.ideas.refresh();
    }
  }

  async function handleDelete(recipeId: string) {
    await onDeleteRecipe(recipeId);
    setViewingId(null);
  }

  function changeServings(delta: -1 | 1) {
    setForm((current) => {
      const next = (Number.parseInt(current.servings, 10) || 1) + delta;
      return next < 1 || (delta > 0 && next > maxServings) ? current : { ...current, servings: String(next) };
    });
  }

  return (
    <div className="meal-tab-panel">
      <div className="meal-panel-header">
        <h3>Recipes</h3>
        <button
          ref={newRecipeButtonRef}
          type="button"
          className="primary-button"
          disabled={!canWrite}
          onClick={openCreate}
        >
          + New recipe
        </button>
      </div>

      {ideas ? (
        <MealIdeasRow
          ideas={ideas.ideas}
          storeChosen={ideas.storeChosen}
          marks={ideas.marks}
          dealsByItem={deals?.dealsByItem ?? {}}
          plannedDays={plannedDays}
          onSave={openSaveIdea}
          onOpenRecipe={openRecipe}
        />
      ) : null}

      {deals ? (
        <GoodThisWeek
          state={deals.state}
          recipes={recipes}
          marks={deals.marks}
          onOpenRecipe={openRecipe}
          onOpenPreferences={deals.onOpenPreferences}
          onTurnOff={deals.onTurnOff}
          turnedOff={deals.turnedOff}
        />
      ) : null}

      <div ref={gridRef} className="recipe-grid">
        {recipes.map((recipe) => {
          const onSale = deals?.marks.get(recipe.id)?.count;
          return (
            <button
              key={recipe.id}
              type="button"
              className="recipe-card"
              data-recipe-id={recipe.id}
              onClick={() => openRecipe(recipe.id)}
            >
              <div className="recipe-card-top">
                <span className="swatch-dot" style={{ background: recipe.color }} aria-hidden="true" />
                <span className="slot-tag">{slotLabel(recipe.slot)}</span>
                <span className="servings-pill">{recipe.servings} serv</span>
                {onSale ? <SaleChip count={onSale} /> : null}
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
          );
        })}
        {recipes.length === 0 ? <p className="empty-note">No recipes yet — create one to get started.</p> : null}
      </div>

      <Dialog
        open={viewingRecipe !== null}
        onClose={() => setViewingId(null)}
        returnFocus={returnFocus}
        title={
          viewingRecipe ? (
            <>
              <span className="swatch-dot" style={{ background: viewingRecipe.color }} aria-hidden="true" />
              {viewingRecipe.name}
            </>
          ) : null
        }
        description={
          viewingRecipe
            ? [
                slotLabel(viewingRecipe.slot),
                ...(viewingRecipe.cuisine ? [cuisineLabel(viewingRecipe.cuisine)] : []),
                `serves ${viewingRecipe.servings}`,
              ].join(" · ")
            : null
        }
      >
        {viewingRecipe ? (
          <>
            <p ref={viewerBodyRef} className="detail-section-label">
              Ingredients
            </p>
            <div className="detail-ingredient-head">
              <span style={{ flex: 1 }}>Item</span>
              <span style={{ width: 90 }}>Recipe</span>
              <span style={{ width: 90 }}>Buy</span>
            </div>
            {viewingRecipe.ingredients.map((ingredient) => {
              // Marked by id: the answer names the ingredient, not a name to match.
              const itemKey = viewingMarks?.itemByIngredient.get(ingredient.id);
              const itemDeals = itemKey === undefined ? undefined : deals?.dealsByItem[itemKey];
              return (
                <div key={ingredient.id} className="detail-ingredient-block">
                  <div className="detail-ingredient-row">
                    <span style={{ flex: 1, minWidth: 0, fontWeight: 600 }}>
                      {ingredient.name}
                      {ingredient.bulk ? (
                        <span className="meta-chip" style={{ marginLeft: 6 }}>
                          Bulk
                        </span>
                      ) : null}
                      {itemDeals ? <span className="on-sale-tag">On sale</span> : null}
                    </span>
                    <span style={{ width: 90, color: "var(--muted)" }}>{ingredient.quantity}</span>
                    <span style={{ width: 90, fontWeight: 700 }}>{ingredient.storeQuantity}</span>
                  </div>
                  {itemDeals ? <IngredientDeals ingredientName={ingredient.name} deals={itemDeals} /> : null}
                </div>
              );
            })}

            <p className="detail-section-label">Instructions</p>
            {viewingRecipe.instructions.map((step, index) => (
              <div key={index} className="detail-step-row">
                <span className="step-index">{index + 1}</span>
                <span style={{ fontSize: "0.87rem", lineHeight: 1.45 }}>{step}</span>
              </div>
            ))}

            <div className="detail-actions">
              <button
                type="button"
                className="danger-button"
                disabled={!canWrite}
                onClick={() => void handleDelete(viewingRecipe.id)}
              >
                Delete
              </button>
              <div style={{ flex: 1 }} />
              <button
                type="button"
                className="primary-button"
                disabled={!canWrite}
                onClick={() => openEdit(viewingRecipe)}
              >
                Edit recipe
              </button>
            </div>
          </>
        ) : null}
      </Dialog>

      <Dialog
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        returnFocus={returnFocus}
        title={editingId ? "Edit recipe" : fromIdea ? "Save idea as a recipe" : "New recipe"}
      >
        <form onSubmit={(event) => void handleSave(event)} noValidate aria-busy={isSaving || undefined}>
          <div className="composer-grid-modal composer-grid">
            <FormField
              ref={nameRef}
              id={`${fieldId}-name`}
              label="Recipe name"
              fieldClassName="field-stack"
              required
              data-autofocus
              value={form.name}
              error={errors.name}
              onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))}
              placeholder="e.g. Sheet-pan chicken"
            />
            <div className="field-stack" role="group" aria-labelledby={`${fieldId}-serves`}>
              <span id={`${fieldId}-serves`}>Serves</span>
              <div className="servings-stepper">
                {/* At a bound a button is aria-disabled, not disabled, so keyboard focus stays on it. */}
                <button
                  type="button"
                  className="stepper-btn"
                  aria-label="Fewer servings"
                  aria-disabled={servingsCount <= 1}
                  onClick={() => changeServings(-1)}
                >
                  −
                </button>
                {/* An <output> is a polite live region: a press of either button reads the new count. */}
                <output className="stepper-num">{form.servings}</output>
                <button
                  type="button"
                  className="stepper-btn"
                  aria-label="More servings"
                  aria-disabled={servingsCount >= maxServings}
                  onClick={() => changeServings(1)}
                >
                  +
                </button>
              </div>
            </div>
            <SelectField
              id={`${fieldId}-slot`}
              label="Type"
              fieldClassName="field-stack"
              value={form.slot}
              onChange={(event) => setForm((current) => ({ ...current, slot: event.target.value as RecipeType | "" }))}
            >
              {typeOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </SelectField>
            <SelectField
              id={`${fieldId}-cuisine`}
              label="Cuisine"
              fieldClassName="field-stack"
              value={form.cuisine}
              onChange={(event) => setForm((current) => ({ ...current, cuisine: event.target.value }))}
            >
              {cuisineOptionsFor(form.cuisineAsOpened).map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </SelectField>
            {fromIdea && ideas ? (
              <div className="ideas-plan-field">
                <SelectField
                  id={`${fieldId}-plan`}
                  label="Also plan it for"
                  fieldClassName="field-stack"
                  aria-describedby={`${fieldId}-plan-hint`}
                  value={form.planDay}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, planDay: event.target.value as MealPlanDay | "" }))
                  }
                >
                  <option value="">Not yet</option>
                  {DAYS.map(({ day }, index) => (
                    <option key={day} value={day}>
                      {planDayLabel(ideas.weekOf, index)}
                    </option>
                  ))}
                </SelectField>
                <p id={`${fieldId}-plan-hint`} className="field-hint">
                  {form.planDay
                    ? "Adds it as that day's dinner in Weekly Plan."
                    : "Or add it to a day later, from Weekly Plan."}
                </p>
              </div>
            ) : null}
          </div>

          <p id={`${fieldId}-ingredients`} className="detail-section-label">
            Ingredients
          </p>
          <p id={`${fieldId}-ingredients-help`} className="field-hint ingredient-help">
            The recipe amount is what the recipe calls for (3 tbsp); the amount to buy goes on the shopping list (1
            bottle). Fill in one and it&apos;s used for both. Tick Bulk for pantry staples like oil and spices, so the
            list doesn&apos;t add them up across recipes.
          </p>
          {/* Each field's label names its row too, for a screen reader; the visible part names the column. */}
          <div
            className="ingredient-editor-list"
            role="group"
            aria-labelledby={`${fieldId}-ingredients`}
            aria-describedby={`${fieldId}-ingredients-help`}
          >
            {form.ingredients.map((ingredient, index) => {
              const n = index + 1;
              const id = `${fieldId}-ingredient-${index}`;
              const problem = rowsWithErrors?.has(index) ? ingredientError(ingredient) : null;
              const errorId = `${id}-error`;
              const nameErrorId = problem?.field === "name" ? errorId : undefined;
              const amountErrorId = problem?.field === "quantity" ? errorId : undefined;
              return (
                <div key={index} className="ingredient-editor-row">
                  <FormField
                    id={`${id}-name`}
                    label={
                      <>
                        Ingredient <span className="sr-only">{n} name</span>
                      </>
                    }
                    fieldClassName="ingredient-field ingredient-name"
                    errorId={nameErrorId}
                    value={ingredient.name}
                    onChange={(event) => updateIngredient(index, { name: event.target.value })}
                    onKeyDown={ignoreEnter}
                  />
                  <FormField
                    id={`${id}-quantity`}
                    label={
                      <>
                        <span className="sr-only">Ingredient {n}</span> Recipe amount
                      </>
                    }
                    fieldClassName="ingredient-field ingredient-qty"
                    errorId={amountErrorId}
                    value={ingredient.quantity}
                    onChange={(event) => updateIngredient(index, { quantity: event.target.value })}
                    onKeyDown={ignoreEnter}
                  />
                  <FormField
                    id={`${id}-store-quantity`}
                    label={
                      <>
                        <span className="sr-only">Ingredient {n}</span> Amount to buy
                      </>
                    }
                    fieldClassName="ingredient-field ingredient-qty"
                    errorId={amountErrorId}
                    value={ingredient.storeQuantity}
                    onChange={(event) => updateIngredient(index, { storeQuantity: event.target.value })}
                    onKeyDown={ignoreEnter}
                  />
                  <label
                    className="bulk-toggle"
                    title="Buy once regardless of how many recipes call for it (spices, oil, milk, etc.)"
                  >
                    <input
                      type="checkbox"
                      checked={ingredient.bulk}
                      onChange={(event) => updateIngredient(index, { bulk: event.target.checked })}
                      onKeyDown={ignoreEnter}
                    />
                    <span className="sr-only">Ingredient {n}</span> Bulk
                  </label>
                  <button
                    type="button"
                    className="remove-row-button"
                    onClick={() => removeIngredientRow(index)}
                    aria-label={`Remove ingredient ${n}`}
                  >
                    ×
                  </button>
                  {/* Under the whole row: a missing amount is either field's to fix. */}
                  {problem ? (
                    <p id={errorId} className="field-error ingredient-row-error">
                      {problem.message}
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>
          <button ref={addIngredientRef} type="button" className="dashed-add-line" onClick={addIngredientRow}>
            + Add ingredient
          </button>

          <p className="detail-section-label">Instructions</p>
          {form.steps.map((step, index) => {
            const n = index + 1;
            return (
              <div key={index} className="step-editor-row">
                <span className="step-index" style={{ marginTop: 4 }} aria-hidden="true">
                  {n}
                </span>
                <TextAreaField
                  id={`${fieldId}-step-${index}`}
                  label={`Step ${n}`}
                  hideLabel
                  fieldClassName="step-field"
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
                    aria-label={`Move step ${n} up`}
                  >
                    ▲
                  </button>
                  <button
                    type="button"
                    className="mini-icon-button"
                    onClick={() => moveStep(index, 1)}
                    aria-label={`Move step ${n} down`}
                  >
                    ▼
                  </button>
                </div>
                <button
                  type="button"
                  className="remove-row-button"
                  onClick={() => removeStepRow(index)}
                  aria-label={`Remove step ${n}`}
                >
                  ×
                </button>
              </div>
            );
          })}
          <button ref={addStepRef} type="button" className="dashed-add-line" onClick={addStepRow}>
            + Add step
          </button>

          <div className="composer-actions" style={{ marginTop: 20 }}>
            <button type="button" className="ghost-button" onClick={() => setEditorOpen(false)}>
              Cancel
            </button>
            <button type="submit" className="primary-button" disabled={isSaving || !canWrite}>
              {isSaving ? "Saving…" : editingId ? "Save changes" : fromIdea ? "Save recipe" : "Create recipe"}
            </button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
