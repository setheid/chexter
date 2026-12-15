import { useMemo, useState } from "react";

import { servingsCeiling, type MealPlanDay, type MealPlanEntry, type MealSlot, type Recipe } from "@todo-app/shared";

import { useCanWrite } from "../hooks/useConnectivity";
import { DAYS, SLOTS, dayShort, slotLabel } from "../lib/mealPlanLabels";
import type { RecipeMarks } from "../lib/recipeMarks";
import { Dialog } from "./Dialog";
import { SaleChip } from "./RecipeDeals";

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
  }) => Promise<unknown>;
  onUpdateEntry: (entryId: string, input: { servingsPlanned: number }) => Promise<void>;
  onDeleteEntry: (entryId: string) => Promise<void>;
  /** Sales by recipe id (Phase 5 T7): the picker shows each recipe's chip. Its order doesn't change. */
  marks?: ReadonlyMap<string, RecipeMarks>;
};

export function MealPlanBoard({
  weekOf,
  entries,
  recipes,
  onWeekOfChange,
  onAddEntry,
  onUpdateEntry,
  onDeleteEntry,
  marks,
}: MealPlanBoardProps) {
  const [picker, setPicker] = useState<{ day: MealPlanDay; slot: MealSlot } | null>(null);
  // Read-only offline (Phase 3 T6): every control that would write is
  // disabled. The week picker still moves between weeks already loaded.
  const canWrite = useCanWrite();

  const recipeById = useMemo(() => new Map(recipes.map((recipe) => [recipe.id, recipe])), [recipes]);

  const entriesForWeek = useMemo(
    () => entries.filter((entry) => entry.weekOf.slice(0, 10) === weekOf),
    [entries, weekOf],
  );

  function mealsFor(day: MealPlanDay, slot: MealSlot) {
    return entriesForWeek.filter((entry) => entry.dayOfWeek === day && entry.slot === slot);
  }

  async function handlePick(recipe: Recipe) {
    const target = picker;
    if (!target) {
      return;
    }
    await onAddEntry({
      recipeId: recipe.id,
      dayOfWeek: target.day,
      slot: target.slot,
      servingsPlanned: recipe.servings,
    });
    // The picker may have been closed, and another opened, while the add was in flight.
    setPicker((current) => (current === target ? null : current));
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
                  const servings = entry.servingsPlanned;
                  // Lowering is always allowed; raising stops at the cap, or at what the
                  // recipe makes if that is more (the server's rule, servingsCeiling).
                  const atFewest = servings <= 1;
                  const atMost = servings >= servingsCeiling(recipe?.servings);
                  return (
                    <div key={entry.id} className="meal-chip">
                      <span
                        className="meal-chip-stripe"
                        style={{ background: recipe?.color ?? "var(--muted)" }}
                        aria-hidden="true"
                      />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="meal-chip-name">{recipeName}</div>
                        <div
                          className="meal-chip-stepper"
                          role="group"
                          aria-label={`Servings of ${recipeName} on ${where}`}
                        >
                          {/* At a bound a button is aria-disabled, not disabled, so keyboard focus
                              stays on it, and a press sends nothing. */}
                          <button
                            type="button"
                            className="stepper-btn"
                            disabled={!canWrite}
                            aria-disabled={atFewest}
                            aria-label={`Fewer servings of ${recipeName} on ${where}`}
                            onClick={() => {
                              if (!atFewest) void onUpdateEntry(entry.id, { servingsPlanned: servings - 1 });
                            }}
                          >
                            −
                          </button>
                          {/* A polite live region: the new count is read once the server has it. */}
                          <output className="stepper-num">{servings}</output>
                          <button
                            type="button"
                            className="stepper-btn"
                            disabled={!canWrite}
                            aria-disabled={atMost}
                            aria-label={`More servings of ${recipeName} on ${where}`}
                            onClick={() => {
                              if (!atMost) void onUpdateEntry(entry.id, { servingsPlanned: servings + 1 });
                            }}
                          >
                            +
                          </button>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="remove-row-button"
                        disabled={!canWrite}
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
                  disabled={!canWrite}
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

      <Dialog
        open={picker !== null}
        onClose={() => setPicker(null)}
        width={420}
        title={picker ? `Add to ${dayShort(picker.day)} · ${slotLabel(picker.slot)}` : null}
        description="Pick a recipe for this slot."
      >
        <div className="picker-list">
          {recipes.map((recipe) => {
            const onSale = marks?.get(recipe.id)?.count;
            return (
              <button
                key={recipe.id}
                type="button"
                className="picker-row"
                disabled={!canWrite}
                onClick={() => void handlePick(recipe)}
              >
                <span className="swatch-dot" style={{ background: recipe.color }} aria-hidden="true" />
                <span style={{ flex: 1, minWidth: 0, fontWeight: 700, textAlign: "left" }}>{recipe.name}</span>
                {onSale ? <SaleChip count={onSale} /> : null}
                <span className="servings-pill">{recipe.servings} serv</span>
              </button>
            );
          })}
          {recipes.length === 0 ? <p className="empty-note">No recipes yet — add one on the Recipes tab.</p> : null}
        </div>
      </Dialog>
    </div>
  );
}
