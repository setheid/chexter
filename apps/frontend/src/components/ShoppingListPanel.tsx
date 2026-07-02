import { useMemo } from "react";

import { aggregateShoppingList, type Bucket, type MealPlanEntry, type Recipe, type ShoppingSource, type Todo } from "@todo-app/shared";

import { dayShort, slotLabel } from "../lib/mealPlanLabels";

type ShoppingListPanelProps = {
  weekOf: string;
  entries: MealPlanEntry[];
  recipes: Recipe[];
  buckets: Bucket[];
  todos: Todo[];
  onToggleInclude: (entryId: string, include: boolean) => Promise<void>;
  onGenerate: () => Promise<void>;
  onToggleGroceryDone: (todo: Todo) => Promise<void>;
  onClearGroceries: (todos: Todo[]) => Promise<void>;
};

export function ShoppingListPanel({
  weekOf,
  entries,
  recipes,
  buckets,
  todos,
  onToggleInclude,
  onGenerate,
  onToggleGroceryDone,
  onClearGroceries,
}: ShoppingListPanelProps) {
  const recipeById = useMemo(() => new Map(recipes.map((recipe) => [recipe.id, recipe])), [recipes]);
  const entriesForWeek = useMemo(() => entries.filter((entry) => entry.weekOf.slice(0, 10) === weekOf), [entries, weekOf]);

  const groceriesBucket = useMemo(() => buckets.find((bucket) => bucket.name === "Groceries" && bucket.type === "shopping") ?? null, [buckets]);
  const groceryTodos = useMemo(
    () => (groceriesBucket ? todos.filter((todo) => todo.bucketId === groceriesBucket.id && todo.source === "mealPlan") : []),
    [groceriesBucket, todos],
  );

  // Live preview: mirrors the backend's Generate algorithm exactly (shared
  // package), but nothing here is persisted until the Generate button below
  // is pressed — toggling include only changes this preview.
  const pending = useMemo(() => {
    const sources: ShoppingSource[] = entriesForWeek
      .filter((entry) => entry.include)
      .map((entry) => {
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
          })),
        };
      })
      .filter((source): source is ShoppingSource => source !== null);

    return aggregateShoppingList(sources);
  }, [entriesForWeek, recipeById]);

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
                <span className="swatch-dot" style={{ background: recipe?.color ?? "var(--muted)" }} />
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
          {entriesForWeek.length === 0 ? <p className="empty-note">No meals planned yet — add some on the Weekly Plan tab.</p> : null}
        </div>

        <div className="shopping-panel">
          <div className="meal-panel-header">
            <h3>
              Pending list <span className="servings-pill">{pending.length}</span>
            </h3>
          </div>
          <p className="muted" style={{ margin: "-6px 0 0" }}>
            Scaled to your servings and merged across recipes.
          </p>
          <div className="pending-box">
            {pending.map((line) => (
              <div key={line.normalizedName} className="pending-row">
                <div style={{ fontWeight: 700, fontSize: "0.85rem" }}>{line.name}</div>
                <div className="pending-row-detail">{line.detail}</div>
              </div>
            ))}
            {pending.length === 0 ? <p className="empty-note">Nothing selected.</p> : null}
          </div>
          <button type="button" className="generate-button" disabled={pending.length === 0} onClick={() => void onGenerate()}>
            Generate shopping list →
          </button>

          <div className="groceries-head">
            <span className="swatch-dot" style={{ width: 13, height: 13, background: "var(--groc)" }} />
            <span style={{ flex: 1, minWidth: 0, fontWeight: 800, fontFamily: "'Bricolage Grotesque', sans-serif" }}>Groceries bucket</span>
            <span className="servings-pill">{groceryTodos.length}</span>
            {groceryTodos.length > 0 ? (
              <button
                type="button"
                className="ghost-button"
                style={{ margin: 0, padding: "4px 8px", fontSize: "0.7rem" }}
                onClick={() => void onClearGroceries(groceryTodos)}
              >
                Clear
              </button>
            ) : null}
          </div>
          <div style={{ display: "grid", gap: 7, marginTop: 10 }}>
            {groceryTodos.map((todo) => (
              <div key={todo.id} className="groceries-row">
                <button
                  type="button"
                  aria-pressed={todo.status === "completed"}
                  aria-label={`Mark "${todo.title}" as ${todo.status === "completed" ? "not done" : "done"}`}
                  className={todo.status === "completed" ? "check-box checked groc" : "check-box"}
                  onClick={() => void onToggleGroceryDone(todo)}
                >
                  {todo.status === "completed" ? "✓" : ""}
                </button>
                <span className={todo.status === "completed" ? "groceries-row-name done" : "groceries-row-name"}>{todo.title}</span>
                <span className="groceries-row-detail">{todo.notes}</span>
              </div>
            ))}
            {groceryTodos.length === 0 ? <p className="empty-note">Empty — generate a list to fill it.</p> : null}
          </div>
        </div>
      </div>
    </div>
  );
}
