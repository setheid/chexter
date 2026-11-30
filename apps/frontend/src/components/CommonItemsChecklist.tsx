/**
 * The common items (Phase 4 T11) as a checklist, a fieldset per group. A
 * ticked item shows a field for its brand; an item already in the history
 * says so, and ticking it adds one more purchase.
 */
import { COMMON_ITEMS } from "@todo-app/shared/common-items";
import { PURCHASE_BRAND_MAX_LENGTH } from "@todo-app/shared/purchases";

type Props = {
  /** Each ticked item's name, and the brand typed for it ("" for none). */
  ticked: Readonly<Record<string, string>>;
  /** Whether an item of this name is already in the history. */
  isBought: (name: string) => boolean;
  /** Initial focus goes to the first checkbox. */
  autofocus: boolean;
  disabled: boolean;
  onChange: (ticked: Record<string, string>) => void;
};

function idOf(name: string): string {
  return `common-item-${name.replace(/\W+/g, "-").toLowerCase()}`;
}

export function CommonItemsChecklist({ ticked, isBought, autofocus, disabled, onChange }: Props) {
  function toggle(name: string, on: boolean) {
    const next = { ...ticked };
    if (on) next[name] = "";
    else delete next[name];
    onChange(next);
  }

  return (
    <fieldset className="add-list-groups" disabled={disabled}>
      <legend className="sr-only">Common items</legend>
      {COMMON_ITEMS.map((group, groupIndex) => (
        <fieldset key={group.name} className="add-list-group">
          <legend>{group.name}</legend>
          <ul className="add-list-checklist">
            {group.items.map((name, index) => {
              const id = idOf(name);
              const on = Object.hasOwn(ticked, name);
              return (
                <li key={name} className="add-list-check">
                  <label htmlFor={id}>
                    <input
                      id={id}
                      type="checkbox"
                      className="check-box"
                      checked={on}
                      data-autofocus={autofocus && groupIndex === 0 && index === 0 ? true : undefined}
                      onChange={(event) => toggle(name, event.target.checked)}
                    />
                    {name}
                    {isBought(name) ? (
                      <>
                        {" "}
                        <span className="add-list-bought muted">in your history</span>
                      </>
                    ) : null}
                  </label>
                  {on ? (
                    <>
                      <label className="sr-only" htmlFor={`${id}-brand`}>
                        Brand of {name} (optional)
                      </label>
                      <input
                        id={`${id}-brand`}
                        className="add-list-check-brand"
                        placeholder="Brand (optional)"
                        autoComplete="off"
                        maxLength={PURCHASE_BRAND_MAX_LENGTH}
                        value={ticked[name]}
                        onChange={(event) => onChange({ ...ticked, [name]: event.target.value })}
                      />
                    </>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </fieldset>
      ))}
    </fieldset>
  );
}
