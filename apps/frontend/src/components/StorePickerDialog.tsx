import type { Ref } from "react";

import type { KrogerStoreChoice } from "@todo-app/shared/kroger";

import { useCanWrite } from "../hooks/useConnectivity";
import { Dialog } from "./Dialog";
import { FormField } from "./FormField";
import { NO_PICKUP_NOTE, StoreAddress } from "./StoreAddress";

export type StoreSearch =
  { status: "idle" } | { status: "searching" } | { status: "done"; zip: string; stores: KrogerStoreChoice[] };

type Props = {
  open: boolean;
  onClose: () => void;
  zip: string;
  zipError: string | null;
  zipRef?: Ref<HTMLInputElement>;
  onZipChange: (zip: string) => void;
  onSearch: () => void;
  search: StoreSearch;
  /** The saved store's id: marked "Your store" in the results, with no button. */
  currentId: string | null;
  /** Saves the store whose button was pressed. */
  onSave: (locationId: string) => void;
  /** The store being saved; every button waits while one is. */
  savingId: string | null;
  /** A failed search or a refused save. The app's error banner is behind the modal, so it shows here. */
  formError: string | null;
};

/** A store's "Use this store" button, by id, for focus to return to after a refused save. */
export function storeButtonId(locationId: string): string {
  return `store-use-${locationId}`;
}

/** Why a store can't be chosen, or our note about it; null when there's nothing to say. */
function noteFor(store: KrogerStoreChoice): string | null {
  if (!store.selectable) return store.reason;
  return store.pickup === false ? NO_PICKUP_NOTE : null;
}

/**
 * The store picker (Phase 5 T5): a ZIP search, then the stores near it, each
 * with its own "Use this store" button. One click saves; the owner chose
 * that over a radio group and a confirm button (see the phase doc's T5).
 */
export function StorePickerDialog(props: Props) {
  const { open, onClose, zip, zipError, zipRef, onZipChange, onSearch, search, formError, savingId } = props;

  return (
    <Dialog open={open} onClose={onClose} title="Choose your Kroger store" width={560} pinned>
      <div className="store-dialog">
        <form
          className="store-search"
          noValidate
          role="search"
          aria-label="Find stores by ZIP code"
          aria-busy={search.status === "searching" || undefined}
          onSubmit={(event) => {
            event.preventDefault();
            onSearch();
          }}
        >
          <FormField
            ref={zipRef}
            id="store-zip"
            label="ZIP code"
            fieldClassName="field-stack"
            inputMode="numeric"
            autoComplete="postal-code"
            maxLength={10}
            value={zip}
            error={zipError}
            data-autofocus
            onChange={(event) => onZipChange(event.target.value)}
          />
          <button
            type="submit"
            className="ghost-button store-search-button"
            disabled={search.status === "searching" || savingId !== null}
          >
            {search.status === "searching" ? "Searching…" : "Search"}
          </button>
        </form>

        <div className="store-results-area">
          <div role="alert">{formError ? <p className="form-error">{formError}</p> : null}</div>
          {search.status === "idle" ? (
            <p className="muted">Search by ZIP code to see the Kroger stores near you.</p>
          ) : null}
          {search.status === "searching" ? <p className="muted">Finding stores…</p> : null}
          {search.status === "done" && search.stores.length === 0 ? (
            <p className="empty-note">No Kroger stores found near {search.zip}</p>
          ) : null}
          {search.status === "done" && search.stores.length > 0 ? (
            <StoreResults {...props} zip={search.zip} stores={search.stores} />
          ) : null}
        </div>
      </div>
    </Dialog>
  );
}

type ResultsProps = Props & { zip: string; stores: KrogerStoreChoice[] };

function StoreResults({ zip, stores, currentId, onSave, savingId }: ResultsProps) {
  const canWrite = useCanWrite();
  return (
    <section className="store-results" aria-labelledby="store-results-heading">
      <h3 id="store-results-heading" className="store-results-heading">
        Stores near {zip}
      </h3>
      <ul>
        {stores.map((store) => {
          const note = noteFor(store);
          const id = `store-${store.locationId}`;
          const buttonId = storeButtonId(store.locationId);
          const isCurrent = store.locationId === currentId;
          return (
            <li key={store.locationId} className={store.selectable ? "store-option" : "store-option is-disabled"}>
              <span className="store-option-text">
                <StoreAddress store={store} as="span" nameId={`${id}-name`} addressId={`${id}-address`} />
                {isCurrent ? <span className="store-tag">Your store</span> : null}
                {note ? (
                  <span id={`${id}-note`} className="store-note">
                    {note}
                  </span>
                ) : null}
              </span>
              {store.selectable && !isCurrent ? (
                // Named "Use this store {name}", its own text first (for voice control), and described by the
                // address and any note: a list of these buttons read on its own still says which store each saves.
                <button
                  type="button"
                  id={buttonId}
                  className="ghost-button pref-small-button store-use-button"
                  aria-labelledby={`${buttonId} ${id}-name`}
                  aria-describedby={note ? `${id}-address ${id}-note` : `${id}-address`}
                  disabled={savingId !== null || !canWrite}
                  onClick={() => onSave(store.locationId)}
                >
                  {savingId === store.locationId ? "Saving…" : "Use this store"}
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
