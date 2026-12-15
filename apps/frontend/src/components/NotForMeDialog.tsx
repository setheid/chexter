/**
 * "What's not for you?" (Phase 6 T8): why an idea is passed on, and whether
 * never to suggest its ingredient or cuisine again. The choices are the
 * idea's own main ingredients (`mainIngredients`), the trait the server
 * checks. Anything it says while open is in its own status line: the app's
 * announcer is behind the inert page.
 */
import { useId, useRef, useState } from "react";

import { cuisineLabel, type MealIdea, type NotForMeReason } from "@todo-app/shared/meal-ideas";

import { Dialog } from "./Dialog";

export type NotForMeChoice =
  { reason: "ingredient" | "cuisine"; trait: string; never: boolean } | { reason: "tooLong" | "other" };

type NotForMeDialogProps = {
  /** Open while set. */
  idea: MealIdea | null;
  canWrite: boolean;
  onClose: () => void;
  /** Saves the choice; resolves to why it wasn't saved, or null (the parent then closes the dialog). */
  onDone: (choice: NotForMeChoice) => Promise<string | null>;
  /** Where focus goes when the control that opened it went with the card: its Undo. */
  returnFocus: () => HTMLElement | null;
};

export function NotForMeDialog({ idea, canWrite, onClose, onDone, returnFocus }: NotForMeDialogProps) {
  return (
    <Dialog
      open={idea !== null}
      onClose={onClose}
      returnFocus={returnFocus}
      width={460}
      title="What's not for you?"
      description={idea?.title}
    >
      {idea ? <NotForMeForm key={idea.id} idea={idea} canWrite={canWrite} onCancel={onClose} onDone={onDone} /> : null}
    </Dialog>
  );
}

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function NotForMeForm({
  idea,
  canWrite,
  onCancel,
  onDone,
}: {
  idea: MealIdea;
  canWrite: boolean;
  onCancel: () => void;
  onDone: (choice: NotForMeChoice) => Promise<string | null>;
}) {
  const id = useId();
  const [reason, setReason] = useState<NotForMeReason | null>(null);
  const [ingredient, setIngredient] = useState<string | null>(null);
  const [never, setNever] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  // Set at once, so a second press before the next render sends nothing.
  const savingRef = useRef(false);
  const cuisine = cuisineLabel(idea.cuisine);
  const ingredientName = idea.mainIngredients.find((main) => main.itemKey === ingredient)?.name;
  const neverTarget =
    reason === "ingredient" && ingredientName
      ? ingredientName.toLowerCase()
      : reason === "cuisine"
        ? `${cuisine} dishes`
        : null;

  async function done(event: React.FormEvent) {
    event.preventDefault();
    if (savingRef.current || !canWrite) return;
    if (!reason) return setError("Choose what isn't for you.");
    if (reason === "ingredient" && !ingredient) return setError("Choose the ingredient.");
    const choice: NotForMeChoice =
      reason === "ingredient"
        ? { reason, trait: ingredient!, never }
        : reason === "cuisine"
          ? { reason, trait: idea.cuisine, never }
          : { reason };
    savingRef.current = true;
    setSaving(true);
    setError("");
    const problem = await onDone(choice);
    savingRef.current = false;
    setSaving(false);
    if (problem) setError(problem);
  }

  function choose(value: NotForMeReason) {
    setReason(value);
    setError("");
  }

  const option = (value: NotForMeReason, label: string) => (
    <label className={reason === value ? "ideas-choice checked" : "ideas-choice"}>
      <input
        type="radio"
        name={`${id}-reason`}
        value={value}
        checked={reason === value}
        onChange={() => choose(value)}
      />
      {label}
    </label>
  );

  return (
    <form onSubmit={(event) => void done(event)} noValidate aria-busy={saving || undefined}>
      <fieldset className="ideas-choices">
        <legend className="sr-only">What&apos;s not for you?</legend>
        {idea.mainIngredients.length > 0 ? option("ingredient", "An ingredient") : null}
        {reason === "ingredient" ? (
          <fieldset className="ideas-choices ideas-subchoices">
            <legend className="ideas-sublegend">Which one?</legend>
            {idea.mainIngredients.map((main) => (
              <label
                key={main.itemKey}
                className={ingredient === main.itemKey ? "ideas-choice checked" : "ideas-choice"}
              >
                <input
                  type="radio"
                  name={`${id}-ingredient`}
                  value={main.itemKey}
                  checked={ingredient === main.itemKey}
                  onChange={() => {
                    setIngredient(main.itemKey);
                    setError("");
                  }}
                />
                {capitalized(main.name)}
              </label>
            ))}
          </fieldset>
        ) : null}
        {option("cuisine", `The cuisine: ${cuisine}`)}
        {option("tooLong", "Takes too long")}
        {option("other", "Something else")}
      </fieldset>

      {neverTarget ? (
        <label className="ideas-never">
          <input type="checkbox" checked={never} onChange={(event) => setNever(event.target.checked)} />
          Never suggest {neverTarget} again
        </label>
      ) : null}

      <div role="status" className="ideas-dialog-status">
        {error ? <p className="field-error">{error}</p> : null}
      </div>

      <div className="composer-actions">
        <button type="button" className="ghost-button" onClick={onCancel}>
          Cancel
        </button>
        {/* aria-disabled while it saves: focus stays on it. */}
        <button type="submit" className="primary-button" disabled={!canWrite} aria-disabled={saving || undefined}>
          {saving ? "Saving…" : "Done"}
        </button>
      </div>
    </form>
  );
}
