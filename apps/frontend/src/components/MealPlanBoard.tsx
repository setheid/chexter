import { useMemo, useState } from "react";
import { createPortal } from "react-dom";

import type { MealPlanDay, MealPlanEntry, MealSlot, Recipe } from "@todo-app/shared";

import { closeOnBackdropClick } from "../lib/backdrop";
import { DAYS, SLOTS } from "../lib/mealPlanLabels";

type MealPlanBoardProps = {
  weekOf: string;
  entries: MealPlanEntry[];
  recipes: Recipe[];
  onWeekOfChange: (value: string) => void;
  onAddEntry: (input: {
    recipeId: string;
    dayOfWeek: MealPlanDay;
    slot: MealSlot;
    servingsPlanned: number;
  }) => Promise<void>;
  onUpdateEntry: (entryId: string, input: { servingsPlanned: number }) => Promise<void>;
  onDeleteEntry: (entryId: string) => Promise<void>;
};

export function MealPlanBoard({
  weekOf,
  entries,
  recipes,
  onWeekOfChange,
  onAddEntry,
  onUpdateEntry,
  onDeleteEntry,
}: MealPlanBoardProps) {
  const [picker, setPicker] = useState<{ day: MealPlanDay; slot: MealSlot } | null>(null);

  const recipeById = useMemo(() => new Map(recipes.map((recipe) => [recipe.id, recipe])), [recipes]);

  const entriesForWeek = useMemo(
    () => entries.filter((entry) => entry.weekOf.slice(0, 10) === weekOf),
    [entries, weekOf],
  );

  function mealsFor(day: MealPlanDay, slot: MealSlot) {
    return entriesForWeek.filter((entry) => entry.dayOfWeek === day && entry.slot === slot);
  }

  async function handlePick(recipe: Recipe) {
    if (!picker) {
      return;
    }
    await onAddEntry({
      recipeId: recipe.id,
      dayOfWeek: picker.day,
      slot: picker.slot,
      servingsPlanned: recipe.servings,
    });
    setPicker(null);
  }

  return (
    <div className="meal-tab-panel">
      <div className="meal-panel-header">
        <h3>Weekly plan</h3>
        <label className="field-stack" style={{ margin: 0 }}>
          <span>Week of</span>
          <input type="date" value={weekOf} onChange={(event) => onWeekOfChange(event.target.value)} />
        </label>
      </div>

      <div className="week-board">
        {DAYS.map(({ day, short, label: dayLabel }) => (
          <div key={day} className="week-day-column">
            <div className="week-day-head">{short}</div>
            {SLOTS.map(({ slot, label }) => (
              <div key={slot} className="week-slot">
                <div className="week-slot-label">{label}</div>
                {mealsFor(day, slot).map((entry) => {
                  const recipe = recipeById.get(entry.recipeId);
                  const recipeName = recipe?.name ?? "Unknown recipe";
                  // The same recipe can sit in several slots, so each name says which one.
                  const where = `${dayLabel} ${label}`;
                  return (
                    <div key={entry.id} className="meal-chip">
                      <span
                        className="meal-chip-stripe"
                        style={{ background: recipe?.color ?? "var(--muted)" }}
                        aria-hidden="true"
                      />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="meal-chip-name">{recipeName}</div>
                        <div className="meal-chip-stepper">
                          <button
                            type="button"
                            className="stepper-btn"
                            aria-label={`Fewer servings of ${recipeName} on ${where}`}
                            onClick={() =>
                              void onUpdateEntry(entry.id, { servingsPlanned: Math.max(1, entry.servingsPlanned - 1) })
                            }
                          >
                            −
                          </button>
                          <span className="stepper-num">{entry.servingsPlanned}</span>
                          <button
                            type="button"
                            className="stepper-btn"
                            aria-label={`More servings of ${recipeName} on ${where}`}
                            onClick={() => void onUpdateEntry(entry.id, { servingsPlanned: entry.servingsPlanned + 1 })}
                          >
                            +
                          </button>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="remove-row-button"
                        aria-label={`Remove ${recipeName} from ${where}`}
                        onClick={() => void onDeleteEntry(entry.id)}
                      >
                        ×
                      </button>
                    </div>
                  );
                })}
                <button
                  type="button"
                  className="add-slot-button"
                  aria-label={`Add a meal to ${dayLabel} ${label}`}
                  onClick={() => setPicker({ day, slot })}
                >
                  ＋
                </button>
              </div>
            ))}
          </div>
        ))}
      </div>

      {picker && typeof document !== "undefined"
        ? createPortal(
            <div className="modal-backdrop" role="presentation" {...closeOnBackdropClick(() => setPicker(null))}>
              <div className="composer-modal card" style={{ width: "min(420px, 100%)" }}>
                <div className="composer-modal-header">
                  <h3 style={{ margin: 0 }}>
                    Add to {DAYS.find((d) => d.day === picker.day)?.short} ·{" "}
                    {SLOTS.find((s) => s.slot === picker.slot)?.label}
                  </h3>
                  <button
                    type="button"
                    className="modal-close-button"
                    aria-label="Close"
                    onClick={() => setPicker(null)}
                  >
                    ×
                  </button>
                </div>
                <p className="muted">Pick a recipe for this slot.</p>
                <div className="picker-list">
                  {recipes.map((recipe) => (
                    <button
                      key={recipe.id}
                      type="button"
                      className="picker-row"
                      onClick={() => void handlePick(recipe)}
                    >
                      <span className="swatch-dot" style={{ background: recipe.color }} aria-hidden="true" />
                      <span style={{ flex: 1, minWidth: 0, fontWeight: 700, textAlign: "left" }}>{recipe.name}</span>
                      <span className="servings-pill">{recipe.servings} serv</span>
                    </button>
                  ))}
                  {recipes.length === 0 ? (
                    <p className="empty-note">No recipes yet — add one on the Recipes tab.</p>
                  ) : null}
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
