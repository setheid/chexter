/**
 * A pasted receipt's rows to check before they're added (Phase 4 T11): each
 * row's include box, its name and brand (both editable) and the receipt's
 * line it came from, with the quantity read from it.
 */
import { ITEM_DISPLAY_NAME_MAX_LENGTH } from "@todo-app/shared/item-settings";
import { PURCHASE_BRAND_MAX_LENGTH } from "@todo-app/shared/purchases";

import { quantityText, rowError, type EditableRow } from "../lib/addFromList";

type Props = {
  rows: readonly EditableRow[];
  /** Show each included row's error (after an Add with one). */
  showErrors: boolean;
  disabled: boolean;
  onChange: (id: number, change: Partial<EditableRow>) => void;
};

/** The id of a row's name field, to focus it. */
export function rowNameId(id: number): string {
  return `receipt-row-${id}-name`;
}

export function ReceiptRows({ rows, showErrors, disabled, onChange }: Props) {
  const included = rows.filter((row) => row.include).length;
  return (
    <fieldset className="add-list-rows-fieldset" disabled={disabled}>
      <legend className="add-list-rows-legend">
        Found {rows.length} {rows.length === 1 ? "item" : "items"} <span className="muted">· {included} ticked</span>
      </legend>
      <ul className="add-list-rows">
        {rows.map((row) => {
          const error = showErrors ? rowError(row) : null;
          const quantity = quantityText(row.quantity);
          const errorId = `receipt-row-${row.id}-error`;
          return (
            <li key={row.id} className={row.include ? "add-list-row" : "add-list-row excluded"}>
              <input
                id={`receipt-row-${row.id}-include`}
                type="checkbox"
                className="check-box"
                checked={row.include}
                aria-label={`Add ${row.name.trim() || row.rawText}`}
                onChange={(event) => onChange(row.id, { include: event.target.checked })}
              />
              <div className="add-list-row-fields">
                <label className="sr-only" htmlFor={rowNameId(row.id)}>
                  Name for {row.rawText}
                </label>
                <input
                  id={rowNameId(row.id)}
                  className="add-list-row-name"
                  autoComplete="off"
                  maxLength={ITEM_DISPLAY_NAME_MAX_LENGTH}
                  value={row.name}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? errorId : undefined}
                  onChange={(event) => onChange(row.id, { name: event.target.value })}
                />
                <label className="sr-only" htmlFor={`receipt-row-${row.id}-brand`}>
                  Brand for {row.rawText}
                </label>
                <input
                  id={`receipt-row-${row.id}-brand`}
                  className="add-list-row-brand"
                  placeholder="Brand"
                  autoComplete="off"
                  maxLength={PURCHASE_BRAND_MAX_LENGTH}
                  value={row.brand ?? ""}
                  onChange={(event) => onChange(row.id, { brand: event.target.value || null })}
                />
                <p className="add-list-row-raw muted">
                  {row.rawText}
                  {quantity ? <span> · {quantity}</span> : null}
                </p>
                {error ? (
                  <p id={errorId} className="field-error add-list-row-error">
                    {error}
                  </p>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}
