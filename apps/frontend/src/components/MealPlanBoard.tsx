import { useMemo, useState } from "react";

import type { MealPlanDay, MealPlanEntry, Recipe } from "@todo-app/shared";

type MealPlanBoardProps = {
  weekOf: string;
  entries: MealPlanEntry[];
  recipes: Recipe[];
  onWeekOfChange: (value: string) => void;
  onAddEntry: (input: { recipeId: string; dayOfWeek: MealPlanDay; servingsPlanned: number }) => Promise<void>;
  onDeleteEntry: (entryId: string) => Promise<void>;
  onGenerate: () => Promise<void>;
};

const dayOptions: MealPlanDay[] = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

function dayLabel(day: MealPlanDay) {
  return day[0].toUpperCase() + day.slice(1);
}

export function MealPlanBoard({ weekOf, entries, recipes, onWeekOfChange, onAddEntry, onDeleteEntry, onGenerate }: MealPlanBoardProps) {
  const [recipeId, setRecipeId] = useState("");
  const [dayOfWeek, setDayOfWeek] = useState<MealPlanDay>("monday");
  const [servingsPlanned, setServingsPlanned] = useState("4");

  const entriesForWeek = useMemo(() => {
    return entries.filter((entry) => entry.weekOf.slice(0, 10) === weekOf).sort((a, b) => {
      return dayOptions.indexOf(a.dayOfWeek) - dayOptions.indexOf(b.dayOfWeek);
    });
  }, [entries, weekOf]);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const servings = Number.parseInt(servingsPlanned, 10);
    if (!recipeId || Number.isNaN(servings) || servings <= 0) {
      return;
    }

    await onAddEntry({ recipeId, dayOfWeek, servingsPlanned: servings });
    setRecipeId("");
    setDayOfWeek("monday");
    setServingsPlanned("4");
  }

  return (
    <section className="card meal-section">
      <div className="meal-section-header">
        <h3>Weekly plan</h3>
        <button type="button" onClick={() => void onGenerate()}>
          Generate shopping list
        </button>
      </div>

      <label className="field-stack">
        <span>Week of</span>
        <input type="date" value={weekOf} onChange={(event) => onWeekOfChange(event.target.value)} />
      </label>

      <form className="stack-form" onSubmit={handleSubmit}>
        <select value={recipeId} onChange={(event) => setRecipeId(event.target.value)}>
          <option value="">Select recipe</option>
          {recipes.map((recipe) => (
            <option key={recipe.id} value={recipe.id}>
              {recipe.name}
            </option>
          ))}
        </select>

        <select value={dayOfWeek} onChange={(event) => setDayOfWeek(event.target.value as MealPlanDay)}>
          {dayOptions.map((day) => (
            <option key={day} value={day}>
              {dayLabel(day)}
            </option>
          ))}
        </select>

        <input
          type="number"
          min={1}
          value={servingsPlanned}
          onChange={(event) => setServingsPlanned(event.target.value)}
          placeholder="Servings planned"
        />
        <button type="submit">Add to week</button>
      </form>

      <div className="meal-entry-list">
        {entriesForWeek.map((entry) => {
          const recipe = recipes.find((item) => item.id === entry.recipeId);
          return (
            <article key={entry.id} className="meal-entry-card">
              <div>
                <strong>{recipe?.name ?? "Unknown recipe"}</strong>
                <p className="muted">
                  {dayLabel(entry.dayOfWeek)} · {entry.servingsPlanned} servings
                </p>
              </div>
              <button type="button" className="ghost-button inline-action-button" onClick={() => void onDeleteEntry(entry.id)}>
                Remove
              </button>
            </article>
          );
        })}
      </div>
    </section>
  );
}