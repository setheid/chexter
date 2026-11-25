/**
 * A purchase the user adds by hand in Purchase history (Phase 4 T9): what,
 * the brand if they want, and the day, today unless they say otherwise.
 */
import { useRef, useState } from "react";

import { type Day } from "@todo-app/shared";
import { ITEM_DISPLAY_NAME_MAX_LENGTH } from "@todo-app/shared/item-settings";
import { PURCHASE_BRAND_MAX_LENGTH, type AddPurchaseRequest, type PurchaseItem } from "@todo-app/shared/purchases";

import { useCanWrite } from "../hooks/useConnectivity";
import { useFormErrors } from "../hooks/useFormErrors";
import { useToday } from "../hooks/useToday";
import { addTarget, uniqueNames } from "../lib/purchaseSummary";
import { FormField } from "./FormField";

const FIELDS = ["name", "date"] as const;

/** Noon on `day`, on this machine's clock: a past day's purchase, well inside the day in every zone near this one. */
function noonOf(day: Day): string {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year, month - 1, date, 12).toISOString();
}

type Props = {
  /** The items already in the history: their names are suggested while typing. */
  items: readonly PurchaseItem[];
  /** The key a name counts under (`ItemStores.keyOf`). */
  keyOf: (name: string) => string;
  onAdd: (purchase: AddPurchaseRequest) => Promise<boolean>;
  onCancel: () => void;
};

export function AddPurchaseForm({ items, keyOf, onAdd, onCancel }: Props) {
  const today = useToday();
  const [name, setName] = useState("");
  const [brand, setBrand] = useState("");
  // Null until the user picks a day: today, whichever day that is when they
  // add it, so a form left open past midnight doesn't date it yesterday.
  const [pickedDay, setPickedDay] = useState<Day | null>(null);
  const day = pickedDay ?? today;
  const [isSaving, setIsSaving] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const dateRef = useRef<HTMLInputElement>(null);
  const { errors, showErrors, clearErrors } = useFormErrors(FIELDS, { name: nameRef, date: dateRef });
  const canWrite = useCanWrite();

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const found: Partial<Record<(typeof FIELDS)[number], string>> = {};
    if (!name.trim()) found.name = "Name what you bought";
    // A date field with text that isn't a date reports itself empty.
    if (!day || dateRef.current?.validity.badInput) found.date = "Pick a day";
    else if (day > today) found.date = "A purchase can't be in the future";
    if (Object.keys(found).length) {
      showErrors(found);
      return;
    }
    clearErrors();
    setIsSaving(true);
    const itemKey = addTarget(name, items, keyOf);
    const added = await onAdd({
      name: name.trim(),
      ...(itemKey ? { itemKey } : {}),
      brand: brand.trim() || null,
      // Today's is now, the server's default; an earlier day's is its noon.
      ...(day === today ? {} : { at: noonOf(day) }),
    });
    if (!added) setIsSaving(false);
  }

  return (
    <form
      className="composer-modal-form"
      noValidate
      onSubmit={(event) => void handleSubmit(event)}
      aria-busy={isSaving || undefined}
    >
      <div className="pref-form">
        {/* Cancel stays outside, so it works offline and while adding. */}
        <fieldset className="pref-form" disabled={isSaving || !canWrite}>
          <FormField
            ref={nameRef}
            id="purchase-add-name"
            label="What you bought"
            fieldClassName="field-stack"
            required
            list="purchase-add-names"
            autoComplete="off"
            maxLength={ITEM_DISPLAY_NAME_MAX_LENGTH}
            value={name}
            error={errors.name}
            data-autofocus
            onChange={(event) => setName(event.target.value)}
          />
          <datalist id="purchase-add-names">
            {uniqueNames(items).map((itemName) => (
              <option key={itemName} value={itemName} />
            ))}
          </datalist>
          <div className="purchase-fields">
            <FormField
              id="purchase-add-brand"
              label="Brand (optional)"
              fieldClassName="field-stack"
              maxLength={PURCHASE_BRAND_MAX_LENGTH}
              autoComplete="off"
              value={brand}
              onChange={(event) => setBrand(event.target.value)}
            />
            <FormField
              ref={dateRef}
              id="purchase-add-date"
              label="Date"
              fieldClassName="field-stack"
              type="date"
              max={today}
              value={day}
              error={errors.date}
              onChange={(event) => setPickedDay(event.target.value)}
            />
          </div>
        </fieldset>
        <div className="composer-actions">
          <button type="button" className="ghost-button" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="primary-button" disabled={isSaving || !canWrite}>
            {isSaving ? "Adding…" : "Add purchase"}
          </button>
        </div>
      </div>
    </form>
  );
}
