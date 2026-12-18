/**
 * One item in Purchase history (Phase 4 T9), inside its details dialog: its
 * name, product type and where it is bought, saved together; its products,
 * each rated for the Kroger cart (Phase 7 T3); its purchases, each
 * removable; and Remove item, confirmed in place.
 */
import { useEffect, useId, useRef, useState } from "react";

import { followMerges, savedStore } from "@todo-app/shared";
import { STORE_NAME_MAX_LENGTH, ITEM_DISPLAY_NAME_MAX_LENGTH } from "@todo-app/shared/item-settings";
import { PRODUCT_TYPES } from "@todo-app/shared/product-types";
import type { ItemSetting } from "@todo-app/shared/item-settings";
import type { PurchaseEvent, PurchaseItem } from "@todo-app/shared/purchases";

import { useCanWrite } from "../hooks/useConnectivity";
import { toErrorMessage } from "../lib/errors";
import { focusNearest } from "../lib/focus";
import { emptyStoreHint, type ItemStores } from "../lib/itemStores";
import { combineTarget, formatPurchaseDay, productTypeName, SOURCE_LABELS } from "../lib/purchaseSummary";
import { listPurchaseEvents } from "../lib/purchasesApi";
import { FormField, SelectField } from "./FormField";
import { PurchaseProducts, type ProductToRate, type Thumbs } from "./PurchaseProducts";

/** What Save sends: the fields that changed, or a combine. */
export type ItemChanges =
  | { kind: "combine"; into: PurchaseItem }
  | { kind: "update"; displayName?: string; productTypeKey?: string | null; store?: string | null };

type Props = {
  item: PurchaseItem;
  items: readonly PurchaseItem[];
  itemStores: ItemStores;
  onSave: (changes: ItemChanges) => Promise<boolean>;
  onCancel: () => void;
  onRemoveEvent: (event: PurchaseEvent) => Promise<boolean>;
  onRemoveItem: () => Promise<boolean>;
  /** Rates one of the item's products for the Kroger cart: the item's settings as saved, or null if it failed. */
  onRate: (product: ProductToRate, rating: Thumbs) => Promise<ItemSetting | null>;
  onError: (message: string | null) => void;
};

export function PurchaseItemDetails({
  item,
  items,
  itemStores,
  onSave,
  onCancel,
  onRemoveEvent,
  onRemoveItem,
  onRate,
  onError,
}: Props) {
  const id = useId();
  const store = itemStores.storeOfKey(item.itemKey);
  // Ratings are saved under the item this one is merged into, as its store is.
  const ratingsKey = followMerges(item.itemKey, itemStores.settingOf);
  const [name, setName] = useState(item.displayName);
  const [type, setType] = useState(item.productTypeKey ?? "");
  const [storeText, setStoreText] = useState(store ?? "");
  const [nameError, setNameError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [events, setEvents] = useState<PurchaseEvent[] | null>(null);
  const [eventsFailed, setEventsFailed] = useState(false);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const eventsRef = useRef<HTMLElement>(null);
  const removeRef = useRef<HTMLButtonElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  // The removes in flight, so a second click on one doesn't send it again.
  // Refs, not disabled buttons: disabling a focused button drops its focus.
  const removingEvents = useRef(new Set<string>());
  const removingItem = useRef(false);
  const canWrite = useCanWrite();

  useEffect(() => {
    let current = true;
    listPurchaseEvents(item.itemKey).then(
      (loaded) => {
        if (current) setEvents(loaded);
      },
      (error: unknown) => {
        if (current) {
          setEventsFailed(true);
          onError(toErrorMessage(error, "Unable to load this item's purchases"));
        }
      },
    );
    return () => {
      current = false;
    };
  }, [item.itemKey, onError]);

  // The confirmation replaces the button that asked for it, and back: focus
  // follows, onto Keep it (the safe answer), then back to Remove item….
  const wasConfirming = useRef(false);
  useEffect(() => {
    if (confirmingRemove) keepRef.current?.focus();
    else if (wasConfirming.current) removeRef.current?.focus();
    wasConfirming.current = confirmingRemove;
  }, [confirmingRemove]);

  const combineWith = combineTarget(item, name, items, itemStores.keyOf);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setNameError("Name the item");
      nameRef.current?.focus();
      return;
    }
    setNameError(null);
    let changes: ItemChanges;
    if (combineWith) {
      changes = { kind: "combine", into: combineWith };
    } else {
      changes = { kind: "update" };
      if (trimmed !== item.displayName) changes.displayName = trimmed;
      if (type !== (item.productTypeKey ?? "")) changes.productTypeKey = type || null;
      const nextStore = savedStore(storeText);
      if (nextStore !== store) changes.store = nextStore;
    }
    setIsSaving(true);
    const saved = await onSave(changes);
    // Saved, the dialog closes and this goes; not saved, the form stays as typed.
    if (!saved) setIsSaving(false);
  }

  async function removeEvent(purchase: PurchaseEvent, button: HTMLElement) {
    if (removingEvents.current.has(purchase.id)) return;
    removingEvents.current.add(purchase.id);
    const removed = await onRemoveEvent(purchase);
    removingEvents.current.delete(purchase.id);
    if (!removed) return;
    // Its row goes: focus stays in the list, on the next row's Remove, else the dialog.
    const row = button.closest("li");
    const next = row?.nextElementSibling ?? row?.previousElementSibling;
    setEvents((current) => current?.filter((candidate) => candidate.id !== purchase.id) ?? null);
    const target = next?.querySelector("button") ?? eventsRef.current;
    if (target) focusNearest(target, row ?? undefined);
  }

  async function removeItem() {
    if (removingItem.current) return;
    removingItem.current = true;
    // Removed, the dialog closes and this goes; not removed, it can be asked again.
    if (!(await onRemoveItem())) removingItem.current = false;
  }

  const busy = isSaving || !canWrite;
  // "None" only for an item with no type (null is "the type its key gives");
  // a type that isn't a listed one (typed text) is offered as itself, so the
  // select shows it rather than the first option.
  const typeOptions = !item.productTypeKey
    ? [{ key: "", label: "None" }, ...PRODUCT_TYPES]
    : PRODUCT_TYPES.some((productType) => productType.key === item.productTypeKey)
      ? PRODUCT_TYPES
      : [
          { key: item.productTypeKey, label: productTypeName(item.productTypeKey) ?? item.productTypeKey },
          ...PRODUCT_TYPES,
        ];

  return (
    <div className="purchase-details">
      <form noValidate onSubmit={(event) => void handleSubmit(event)} aria-busy={isSaving || undefined}>
        <div className="pref-form">
          {/* Cancel stays outside, so it works offline and while saving. */}
          <fieldset className="pref-form" disabled={busy}>
            <div>
              <FormField
                ref={nameRef}
                id={`${id}-name`}
                label="Name"
                fieldClassName="field-stack"
                required
                maxLength={ITEM_DISPLAY_NAME_MAX_LENGTH}
                autoComplete="off"
                value={name}
                error={nameError}
                data-autofocus
                onChange={(event) => setName(event.target.value)}
              />
              {/* Always in the page, so the warning is read when it appears (as ErrorBanner's region). */}
              <div role="status">
                {combineWith ? (
                  <p className="purchase-merge-note">
                    This will combine it with <strong>{combineWith.displayName}</strong> (
                    {combineWith.totalPurchases.toLocaleString("en")}×). Its purchases will count there from now on.
                  </p>
                ) : null}
              </div>
            </div>
            <div className="purchase-fields">
              <SelectField
                id={`${id}-type`}
                label="Product type"
                fieldClassName="field-stack"
                value={type}
                disabled={Boolean(combineWith)}
                onChange={(event) => setType(event.target.value)}
              >
                {typeOptions.map((productType) => (
                  <option key={productType.key} value={productType.key}>
                    {productType.label}
                  </option>
                ))}
              </SelectField>
              <div>
                <FormField
                  id={`${id}-store`}
                  label="Where you buy it"
                  fieldClassName="field-stack"
                  list={`${id}-stores`}
                  autoComplete="off"
                  maxLength={STORE_NAME_MAX_LENGTH}
                  placeholder={itemStores.kroger ? "Kroger" : "Your usual store"}
                  value={storeText}
                  hint={emptyStoreHint(itemStores.kroger)}
                  disabled={Boolean(combineWith)}
                  onChange={(event) => setStoreText(event.target.value)}
                />
                <datalist id={`${id}-stores`}>
                  {itemStores.stores.map((suggestion) => (
                    <option key={suggestion} value={suggestion} />
                  ))}
                </datalist>
              </div>
            </div>
          </fieldset>
          <div className="composer-actions">
            <button type="button" className="ghost-button" onClick={onCancel}>
              Cancel
            </button>
            <button type="submit" className="primary-button" disabled={busy}>
              {isSaving ? "Saving…" : combineWith ? "Combine and save" : "Save"}
            </button>
          </div>
        </div>
      </form>

      {/* Ratings are for the Kroger cart: none while Kroger is off, on the server or for the user. */}
      {itemStores.kroger ? (
        <PurchaseProducts
          item={item}
          settingKey={ratingsKey}
          setting={itemStores.settingOf(ratingsKey)}
          onRate={onRate}
        />
      ) : null}

      <section className="purchase-events" aria-labelledby={`${id}-events`} ref={eventsRef} tabIndex={-1}>
        <h3 id={`${id}-events`} className="detail-section-label">
          Purchases
        </h3>
        {events === null ? (
          <p className="muted">{eventsFailed ? "These purchases couldn't load." : "Loading purchases…"}</p>
        ) : events.length ? (
          <ul>
            {events.map((purchase) => {
              const day = formatPurchaseDay(purchase.at);
              return (
                <li key={purchase.id}>
                  <span className="purchase-event-day">{day}</span>
                  <span className="purchase-event-what">
                    {SOURCE_LABELS[purchase.strongestSource]}
                    {purchase.brand ? <span className="muted"> · {purchase.brand}</span> : null}
                    {purchase.rawText !== item.displayName ? (
                      <span className="muted"> · as &ldquo;{purchase.rawText}&rdquo;</span>
                    ) : null}
                  </span>
                  <button
                    type="button"
                    className="ghost-button pref-small-button"
                    aria-label={`Remove the purchase on ${day}`}
                    disabled={!canWrite}
                    onClick={(click) => void removeEvent(purchase, click.currentTarget)}
                  >
                    Remove
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="muted">No purchases left.</p>
        )}
      </section>

      <section className="purchase-remove" aria-label="Remove item">
        {confirmingRemove ? (
          <div role="group" aria-labelledby={`${id}-remove-question`}>
            <p id={`${id}-remove-question`}>
              Remove <strong>{item.displayName}</strong> and its {item.totalPurchases.toLocaleString("en")}{" "}
              {item.totalPurchases === 1 ? "purchase" : "purchases"}? This can&apos;t be undone.
            </p>
            <div className="composer-actions">
              <button ref={keepRef} type="button" className="ghost-button" onClick={() => setConfirmingRemove(false)}>
                Keep it
              </button>
              <button type="button" className="danger-button" disabled={!canWrite} onClick={() => void removeItem()}>
                Remove item
              </button>
            </div>
          </div>
        ) : (
          <button
            ref={removeRef}
            type="button"
            className="danger-button"
            disabled={!canWrite}
            onClick={() => setConfirmingRemove(true)}
          >
            Remove item…
          </button>
        )}
      </section>
    </div>
  );
}
