import { useMemo, useState } from "react";

import {
  compareMealPlanEntries,
  isGroceriesBucket,
  STORE_QUANTITY_MAX_LENGTH,
  type Bucket,
  type GenerateShoppingListRequest,
  type MealPlanEntry,
  type Recipe,
} from "@todo-app/shared";
// A subpath, not the index: the index is in the entry chunk, and this is only Meal planning's (Phase 5 T0).
import { aggregateShoppingList, type ShoppingSource } from "@todo-app/shared/shopping-list";

import { useCanWrite } from "../hooks/useConnectivity";
import { dayShort, slotLabel } from "../lib/mealPlanLabels";
import type { CartEntry } from "../lib/views";
import { StoreLabel } from "./TodoCardParts";

type ShoppingListPanelProps = {
  weekOf: string;
  entries: MealPlanEntry[];
  recipes: Recipe[];
  buckets: Bucket[];
  onToggleInclude: (entryId: string, include: boolean) => Promise<void>;
  onGenerate: (overrides: Omit<GenerateShoppingListRequest, "weekOf">) => Promise<void>;
  onNavigateToGroceries: (bucket: Bucket) => void;
  /** Where a line's item (by its `itemKey`) is bought, for its store label (Phase 4 T13), or null for Kroger. */
  storeOfKey?: (itemKey: string) => string | null;
  /** Build Kroger cart (Phase 7 T6): passed while Kroger is on and the Groceries list has something to buy. */
  krogerCart?: CartEntry;
};

export function ShoppingListPanel({
  weekOf,
  entries,
  recipes,
  buckets,
  onToggleInclude,
  onGenerate,
  onNavigateToGroceries,
  storeOfKey,
  krogerCart,
}: ShoppingListPanelProps) {
  const recipeById = useMemo(() => new Map(recipes.map((recipe) => [recipe.id, recipe])), [recipes]);
  const entriesForWeek = useMemo(
    () => entries.filter((entry) => entry.weekOf.slice(0, 10) === weekOf),
    [entries, weekOf],
  );
  const groceriesBucket = useMemo(() => buckets.find(isGroceriesBucket) ?? null, [buckets]);
  // Read-only offline (Phase 3 T6). A meal's include box saves to the server
  // at once, so it's disabled with Generate; the pending list's boxes and
  // amounts are local until Generate, so they stay.
  const canWrite = useCanWrite();

  // Ignore/override state lives here — it only shapes what Generate sends,
  // nothing is persisted until that button is pressed. Both are keyed by the
  // line's item key, which is what the server matches them against.
  const [ignoredKeys, setIgnoredKeys] = useState<Set<string>>(new Set());
  // A Map, not a plain object: an ingredient named "constructor" must not
  // read Object.prototype's member as its override.
  const [quantityOverrides, setQuantityOverrides] = useState<ReadonlyMap<string, string>>(new Map());

  function toggleIgnored(itemKey: string) {
    setIgnoredKeys((current) => {
      const next = new Set(current);
      if (next.has(itemKey)) {
        next.delete(itemKey);
      } else {
        next.add(itemKey);
      }
      return next;
    });
  }

  // Live preview: mirrors the backend's Generate algorithm exactly (shared
  // package), but nothing here is persisted until the Generate button below
  // is pressed — toggling include only changes this preview. Entries feed it
  // in Generate's order, so a line is named by the same spelling.
  const pending = useMemo(() => {
    const sources: ShoppingSource[] = entriesForWeek
      .filter((entry) => entry.include)
      .sort(compareMealPlanEntries)
      .map((entry): ShoppingSource | null => {
        const recipe = recipeById.get(entry.recipeId);
        if (!recipe) {
          return null;
        }
        return {
          recipeId: recipe.id,
          factor: entry.servingsPlanned / recipe.servings,
          ingredients: recipe.ingredients.map((ingredient) => ({
            name: ingredient.name,
            storeQuantity: ingredient.storeQuantity,
            bulk: ingredient.bulk,
          })),
        };
      })
      .filter((source): source is ShoppingSource => source !== null);

    return aggregateShoppingList(sources);
  }, [entriesForWeek, recipeById]);

  async function handleGenerateClick() {
    const ingredientQuantityOverrides = [...quantityOverrides]
      .filter(([, quantity]) => quantity.trim().length > 0)
      .map(([name, quantity]) => ({ name, quantity }));
    await onGenerate({ excludedIngredientNames: Array.from(ignoredKeys), ingredientQuantityOverrides });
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
              <label key={entry.id} className={entry.include ? "plan-select-row" : "plan-select-row excluded"}>
                <input
                  type="checkbox"
                  className="check-box"
                  checked={entry.include}
                  disabled={!canWrite}
                  onChange={(event) => void onToggleInclude(entry.id, event.target.checked)}
                />
                <span
                  className="swatch-dot"
                  style={{ background: recipe?.color ?? "var(--muted)" }}
                  aria-hidden="true"
                />
                <span className="plan-select-text">
                  <span className="plan-select-name">{recipe?.name ?? "Unknown recipe"}</span>{" "}
                  <span className="plan-select-when muted">
                    {dayShort(entry.dayOfWeek)} · {slotLabel(entry.slot)}
                  </span>
                </span>{" "}
                <span className="servings-pill">{entry.servingsPlanned} serv</span>
              </label>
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
              const isIgnored = ignoredKeys.has(line.itemKey);
              return (
                <div key={line.itemKey} className={isIgnored ? "pending-row ignored" : "pending-row"}>
                  <label className="pending-include">
                    <input
                      type="checkbox"
                      className="check-box"
                      checked={!isIgnored}
                      onChange={() => toggleIgnored(line.itemKey)}
                    />
                    <span className="pending-name">{line.name}</span>
                  </label>
                  <StoreLabel store={storeOfKey?.(line.itemKey)} />
                  <input
                    className="pending-qty-input"
                    value={quantityOverrides.get(line.itemKey) ?? ""}
                    maxLength={STORE_QUANTITY_MAX_LENGTH}
                    placeholder={line.display}
                    onChange={(event) =>
                      setQuantityOverrides((current) => new Map(current).set(line.itemKey, event.target.value))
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
            disabled={pending.length === 0 || !canWrite}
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
          {krogerCart ? (
            <button
              type="button"
              className="generate-button"
              disabled={krogerCart.storeChosen && !canWrite}
              onClick={krogerCart.onPress}
            >
              {krogerCart.storeChosen ? "Build Kroger cart →" : "Choose your Kroger store →"}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
