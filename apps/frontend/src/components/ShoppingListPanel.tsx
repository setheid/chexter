import { useMemo, useState } from "react";

import {
  aggregateShoppingList,
  isGroceriesBucket,
  type Bucket,
  type GenerateShoppingListRequest,
  type MealPlanEntry,
  type Recipe,
  type ShoppingSource,
} from "@todo-app/shared";

import { dayShort, slotLabel } from "../lib/mealPlanLabels";

type ShoppingListPanelProps = {
  weekOf: string;
  entries: MealPlanEntry[];
  recipes: Recipe[];
  buckets: Bucket[];
  onToggleInclude: (entryId: string, include: boolean) => Promise<void>;
  onGenerate: (overrides: Omit<GenerateShoppingListRequest, "weekOf">) => Promise<void>;
  onNavigateToGroceries: (bucket: Bucket) => void;
};

export function ShoppingListPanel({
  weekOf,
  entries,
  recipes,
  buckets,
  onToggleInclude,
  onGenerate,
  onNavigateToGroceries,
}: ShoppingListPanelProps) {
  const recipeById = useMemo(() => new Map(recipes.map((recipe) => [recipe.id, recipe])), [recipes]);
  const entriesForWeek = useMemo(
    () => entries.filter((entry) => entry.weekOf.slice(0, 10) === weekOf),
    [entries, weekOf],
  );
  const groceriesBucket = useMemo(() => buckets.find(isGroceriesBucket) ?? null, [buckets]);

  // Ignore/override state lives here — it only shapes what Generate sends,
  // nothing is persisted until that button is pressed.
  const [ignoredNames, setIgnoredNames] = useState<Set<string>>(new Set());
  const [quantityOverrides, setQuantityOverrides] = useState<Record<string, string>>({});

  function toggleIgnored(normalizedName: string) {
    setIgnoredNames((current) => {
      const next = new Set(current);
      if (next.has(normalizedName)) {
        next.delete(normalizedName);
      } else {
        next.add(normalizedName);
      }
      return next;
    });
  }

  // Live preview: mirrors the backend's Generate algorithm exactly (shared
  // package), but nothing here is persisted until the Generate button below
  // is pressed — toggling include only changes this preview.
  const pending = useMemo(() => {
    const sources: ShoppingSource[] = entriesForWeek
      .filter((entry) => entry.include)
      .map((entry): ShoppingSource | null => {
        const recipe = recipeById.get(entry.recipeId);
        if (!recipe) {
          return null;
        }
        return {
          factor: entry.servingsPlanned / recipe.servings,
          ingredients: recipe.ingredients.map((ingredient) => ({
            name: ingredient.name,
            bestStore: ingredient.bestStore,
            storeQuantity: ingredient.storeQuantity,
            bulk: ingredient.bulk ?? false,
          })),
        };
      })
      .filter((source): source is ShoppingSource => source !== null);

    return aggregateShoppingList(sources);
  }, [entriesForWeek, recipeById]);

  async function handleGenerateClick() {
    const ingredientQuantityOverrides = Object.fromEntries(
      Object.entries(quantityOverrides).filter(([, value]) => value.trim().length > 0),
    );
    await onGenerate({ excludedIngredientNames: Array.from(ignoredNames), ingredientQuantityOverrides });
  }

  return (
    <div className="meal-tab-panel">
      <div className="shopping-panels">
        <div className="shopping-panel">
          <div className="meal-panel-header">
            <h3>Plan selection</h3>
          </div>
          <p className="muted" style={{ margin: "-6px 0 0" }}>
            Uncheck a meal to leave it out of this list.
          </p>
          {entriesForWeek.map((entry) => {
            const recipe = recipeById.get(entry.recipeId);
            return (
              <button
                key={entry.id}
                type="button"
                aria-pressed={entry.include}
                className={entry.include ? "plan-select-row" : "plan-select-row excluded"}
                onClick={() => void onToggleInclude(entry.id, !entry.include)}
              >
                <span className={entry.include ? "check-box checked" : "check-box"} aria-hidden="true">
                  {entry.include ? "✓" : ""}
                </span>
                <span
                  className="swatch-dot"
                  style={{ background: recipe?.color ?? "var(--muted)" }}
                  aria-hidden="true"
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 700, fontSize: "0.85rem" }}>{recipe?.name ?? "Unknown recipe"}</div>
                  <div className="muted" style={{ fontSize: "0.68rem", fontWeight: 600 }}>
                    {dayShort(entry.dayOfWeek)} · {slotLabel(entry.slot)}
                  </div>
                </div>
                <span className="servings-pill">{entry.servingsPlanned} serv</span>
              </button>
            );
          })}
          {entriesForWeek.length === 0 ? (
            <p className="empty-note">No meals planned yet — add some on the Weekly Plan tab.</p>
          ) : null}
        </div>

        <div className="shopping-panel">
          <div className="meal-panel-header">
            <h3>
              Pending list <span className="servings-pill">{pending.length}</span>
            </h3>
          </div>
          <p className="muted" style={{ margin: "-6px 0 0" }}>
            Scaled to your servings and merged across recipes. Ignore an item or edit its amount before generating.
          </p>
          <div className="pending-box">
            {pending.map((line) => {
              const isIgnored = ignoredNames.has(line.normalizedName);
              return (
                <div key={line.normalizedName} className={isIgnored ? "pending-row ignored" : "pending-row"}>
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={!isIgnored}
                    aria-label={`Include ${line.name}`}
                    className={isIgnored ? "check-box" : "check-box checked"}
                    onClick={() => toggleIgnored(line.normalizedName)}
                  >
                    {isIgnored ? "" : "✓"}
                  </button>
                  <div style={{ flex: 1, minWidth: 0, fontWeight: 700, fontSize: "0.85rem" }}>{line.name}</div>
                  <input
                    className="pending-qty-input"
                    value={quantityOverrides[line.normalizedName] ?? ""}
                    placeholder={line.detail}
                    onChange={(event) =>
                      setQuantityOverrides((current) => ({ ...current, [line.normalizedName]: event.target.value }))
                    }
                    aria-label={`Amount for ${line.name}`}
                  />
                </div>
              );
            })}
            {pending.length === 0 ? <p className="empty-note">Nothing selected.</p> : null}
          </div>
          <button
            type="button"
            className="generate-button"
            disabled={pending.length === 0}
            onClick={() => void handleGenerateClick()}
          >
            Generate shopping list →
          </button>

          {groceriesBucket ? (
            <button
              type="button"
              className="groceries-link-button"
              onClick={() => onNavigateToGroceries(groceriesBucket)}
            >
              Go to Groceries List →
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
