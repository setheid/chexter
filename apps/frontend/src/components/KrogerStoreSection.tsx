/**
 * "Your Kroger store" (Phase 5 T5): the first section of Preferences, shown
 * when the server's `features.kroger` is on. The chosen store's id is on the
 * profile, which the screen already loads; its name and address come from
 * `GET /api/kroger/store` each time, since Kroger's data isn't kept. Only
 * `PUT` and `DELETE /api/kroger/store` change it, from here.
 */
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { zipCodeSchema, type KrogerStore } from "@todo-app/shared/kroger";

import { useAnnouncer } from "../hooks/useAnnouncer";
import { useCanWrite } from "../hooks/useConnectivity";
import { ApiError } from "../lib/api";
import { isOffline, onReconnect } from "../lib/connectivity";
import { toErrorMessage } from "../lib/errors";
import { findStores, getStore, removeStore, setStore } from "../lib/krogerApi";
import { NO_PICKUP_NOTE, StoreAddress } from "./StoreAddress";
import { storeButtonId, StorePickerDialog, type StoreSearch } from "./StorePickerDialog";
import "./KrogerStoreSection.css";

type ErrorReporter = (message: string | null) => void;

/** What the lookup of the saved store found, for the lookup it answers (`key`). */
type Lookup = { key: string } & (
  { status: "found"; store: KrogerStore } | { status: "gone" } | { status: "error"; message: string }
);

type Props = {
  /** The profile's `krogerLocationId`. */
  locationId: string | null;
  /** Called after a save or a removal, with what the profile now holds. */
  onChange: (locationId: string | null) => void;
  onError: ErrorReporter;
};

export function KrogerStoreSection({ locationId, onChange, onError }: Props) {
  const canWrite = useCanWrite();
  const { announce } = useAnnouncer();
  const [lookup, setLookup] = useState<Lookup | null>(null);
  // Bumped to look the store up again: Try again, or back online. The ref holds
  // the latest value, for a save that finishes after a bump during its request.
  const [attempt, setAttempt] = useState(0);
  const attemptRef = useRef(0);
  const [removing, setRemoving] = useState(false);
  const primaryRef = useRef<HTMLButtonElement>(null);
  // A store a save just returned: already known, so it isn't looked up again.
  const justSaved = useRef<string | null>(null);

  const [open, setOpen] = useState(false);
  const [zip, setZip] = useState("");
  const [zipError, setZipError] = useState<string | null>(null);
  const [search, setSearch] = useState<StoreSearch>({ status: "idle" });
  const [savingId, setSavingId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const zipRef = useRef<HTMLInputElement>(null);
  // Each search's number: an answer for an earlier one is dropped. Opening or
  // closing the dialog bumps it too, so a search from before then is dropped.
  const searches = useRef(0);

  const key = `${locationId}:${attempt}`;

  useEffect(() => {
    if (!locationId || justSaved.current === locationId) return;
    // Offline: no lookup (its reply is never cached); back online looks it up.
    if (isOffline()) return;
    let current = true;
    const lookupKey = `${locationId}:${attempt}`;
    getStore().then(
      (store) => {
        if (current) setLookup({ key: lookupKey, status: "found", store });
      },
      (error: unknown) => {
        if (!current) return;
        if (error instanceof ApiError && error.status === 404) setLookup({ key: lookupKey, status: "gone" });
        else setLookup({ key: lookupKey, status: "error", message: toErrorMessage(error, "Kroger didn't answer") });
      },
    );
    return () => {
      current = false;
    };
  }, [locationId, attempt]);

  // Back online: look the store up again unless it's already showing.
  function lookUpStore() {
    justSaved.current = null;
    attemptRef.current += 1;
    setAttempt(attemptRef.current);
  }

  const lookUpAgain = useEffectEvent(() => {
    if (locationId && !(lookup?.key === key && lookup.status === "found")) lookUpStore();
  });
  useEffect(() => onReconnect(() => lookUpAgain()), []);

  function openDialog() {
    searches.current++;
    setZip("");
    setZipError(null);
    setSearch({ status: "idle" });
    setFormError(null);
    setOpen(true);
  }

  async function runSearch() {
    const parsed = zipCodeSchema.safeParse(zip);
    if (!parsed.success) {
      setZipError(parsed.error.issues[0]?.message ?? "Enter a 5-digit ZIP code");
      zipRef.current?.focus();
      return;
    }
    const run = ++searches.current;
    setZipError(null);
    setFormError(null);
    setSearch({ status: "searching" });
    try {
      const stores = await findStores(parsed.data);
      if (run !== searches.current) return;
      setSearch({ status: "done", zip: parsed.data, stores });
      announce(
        stores.length
          ? `${stores.length} ${stores.length === 1 ? "store" : "stores"} found`
          : `No Kroger stores found near ${parsed.data}`,
      );
    } catch (error) {
      if (run !== searches.current) return;
      setSearch({ status: "idle" });
      setFormError(toErrorMessage(error, "Store search failed"));
    }
  }

  async function save(id: string) {
    setFormError(null);
    setSavingId(id);
    try {
      const store = await setStore(id);
      justSaved.current = store.locationId;
      setLookup({ key: `${store.locationId}:${attemptRef.current}`, status: "found", store });
      onChange(store.locationId);
      onError(null);
      setOpen(false);
      announce(`Your store is now ${store.name}`);
    } catch (error) {
      setFormError(toErrorMessage(error, "Unable to save your store"));
      // The button was disabled while saving, which took focus off it.
      requestAnimationFrame(() => document.getElementById(storeButtonId(id))?.focus());
    } finally {
      setSavingId(null);
    }
  }

  async function remove() {
    setRemoving(true);
    try {
      await removeStore();
      justSaved.current = null;
      // Rendered now, so the primary button (off while removing) can take focus.
      flushSync(() => {
        setRemoving(false);
        setLookup(null);
        onChange(null);
      });
      onError(null);
      announce("Store removed");
      // Remove went with the store.
      primaryRef.current?.focus();
    } catch (error) {
      onError(toErrorMessage(error, "Unable to remove your store"));
    } finally {
      setRemoving(false);
    }
  }

  const shown = lookup?.key === key ? lookup : null;
  const offline = !canWrite;
  // A store Kroger no longer lists reads as none: the user chooses again.
  const showsStore = locationId !== null && shown?.status !== "gone";

  return (
    <section
      className="card pref-section"
      aria-labelledby="pref-store-heading"
      aria-busy={(locationId !== null && !offline && !shown) || undefined}
    >
      <h3 id="pref-store-heading">Your Kroger store</h3>

      {locationId && offline ? (
        <p className="muted">Store details need a connection.</p>
      ) : locationId && !shown ? (
        <p className="muted">Loading your store…</p>
      ) : shown?.status === "found" ? (
        <div className="store-chosen">
          <StoreAddress store={shown.store} />
          {shown.store.pickup === false ? <p className="store-note">{NO_PICKUP_NOTE}</p> : null}
        </div>
      ) : shown?.status === "error" ? (
        <div className="store-problem">
          <p>Your store&apos;s details couldn&apos;t load. {shown.message}</p>
          <button type="button" className="ghost-button pref-small-button" onClick={lookUpStore}>
            Try again
          </button>
        </div>
      ) : shown?.status === "gone" ? (
        <p className="store-problem">
          Kroger no longer lists the store you chose. Choose your store again to see its sales.
        </p>
      ) : null}

      {shown?.status === "gone" ? null : (
        <p className="muted">
          {showsStore
            ? "Meal planning checks this store's sales for your recipes."
            : "Choose the Kroger store you shop at to see its sales."}
        </p>
      )}

      <div className="store-actions">
        {/* One button whose label changes, so focus stays on it when a save turns "Choose" into "Change".
            Off while a removal runs, so a save can't land before the removal's reply clears it. */}
        <button
          ref={primaryRef}
          type="button"
          className="primary-button"
          disabled={!canWrite || removing}
          onClick={openDialog}
        >
          {showsStore ? "Change store" : "Choose a store"}
        </button>
        {locationId ? (
          <button type="button" className="ghost-button" disabled={!canWrite || removing} onClick={() => void remove()}>
            {removing ? "Removing…" : "Remove"}
          </button>
        ) : null}
      </div>

      <StorePickerDialog
        open={open}
        onClose={() => {
          if (savingId !== null) return;
          searches.current++;
          setOpen(false);
        }}
        zip={zip}
        zipError={zipError}
        zipRef={zipRef}
        onZipChange={(value) => {
          setZip(value);
          if (zipError) setZipError(null);
        }}
        onSearch={() => void runSearch()}
        search={search}
        currentId={locationId}
        onSave={(id) => void save(id)}
        savingId={savingId}
        formError={formError}
      />
    </section>
  );
}
