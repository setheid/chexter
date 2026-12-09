/**
 * "Your Kroger store" (Phase 5 T5): the first section of Preferences, shown
 * when the server's `features.kroger` is on. It also turns Kroger off for
 * someone with none near them, and back on: off, it says so, keeps the saved
 * store (turning Kroger on again brings it back) and looks nothing up. The chosen store's id is on the
 * profile, which the screen already loads; its name and address come from
 * `GET /api/kroger/store` each time, since Kroger's data isn't kept. That
 * reply also carries the id the profile holds now, which wins over the copy
 * here when they differ (a change on another device, or a stale cached
 * profile). Only `PUT` and `DELETE /api/kroger/store` change it, from here.
 */
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { zipCodeSchema, type KrogerStore } from "@todo-app/shared/kroger";

import { useAnnouncer } from "../hooks/useAnnouncer";
import { useCanWrite } from "../hooks/useConnectivity";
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
  /**
   * The server's `features.kroger`. Off, the section isn't shown, except
   * while its dialog is open: unmounting an open dialog would drop focus.
   */
  enabled: boolean;
  /** The profile's `krogerLocationId`. */
  locationId: string | null;
  /** The profile's `krogerOptOut`: the user turned Kroger off. */
  optOut: boolean;
  /** Saves `optOut`; resolves to whether it saved (a failure is reported). */
  onOptOutChange: (optOut: boolean) => Promise<boolean>;
  /** Called after a save or a removal, or a lookup that found the profile changed, with what it now holds. */
  onChange: (locationId: string | null) => void;
  onError: ErrorReporter;
};

export function KrogerStoreSection({ enabled, locationId, optOut, onOptOutChange, onChange, onError }: Props) {
  const canWrite = useCanWrite();
  const { announce } = useAnnouncer();
  // The ref mirrors the state, for the lookup effect to see what's already known.
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const lookupRef = useRef<Lookup | null>(null);
  // Bumped to look the store up again: Try again, or back online. The ref holds
  // the latest value, for a save that finishes after a bump during its request.
  const [attempt, setAttempt] = useState(0);
  const attemptRef = useRef(0);
  // Each lookup's number. An answer is dropped once a later lookup started, or a
  // save or removal finished after it was sent: those know better.
  const lookups = useRef(0);
  const [removing, setRemoving] = useState(false);
  const [switching, setSwitching] = useState(false);
  // Set at once, so a second press before the next render sends nothing.
  const switchingRef = useRef(false);
  // After a switch saved: the choice it saved, until the section shows it and focus moves.
  const focusAfterSwitch = useRef<boolean | null>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const removeRef = useRef<HTMLButtonElement>(null);
  const turnOnRef = useRef<HTMLButtonElement>(null);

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

  function settle(next: Lookup | null) {
    lookupRef.current = next;
    setLookup(next);
  }

  // The profile's copy was out of date: the server's id wins.
  const catchUp = useEffectEvent((serverId: string | null) => onChange(serverId));

  useEffect(() => {
    if (!enabled || optOut || !locationId) return;
    const lookupKey = `${locationId}:${attempt}`;
    // Already known: a save answered with it, or a lookup found the profile had moved to it.
    if (lookupRef.current?.key === lookupKey) return;
    // Offline: no lookup (its reply is never cached); back online looks it up.
    if (isOffline()) return;
    let current = true;
    const run = ++lookups.current;
    const show = (next: Lookup | null) => {
      lookupRef.current = next;
      setLookup(next);
    };
    getStore().then(
      (saved) => {
        if (!current || run !== lookups.current) return;
        if (saved.locationId === null) {
          show(null);
        } else {
          const savedKey = `${saved.locationId}:${attempt}`;
          show(
            saved.store ? { key: savedKey, status: "found", store: saved.store } : { key: savedKey, status: "gone" },
          );
        }
        if (saved.locationId !== locationId) catchUp(saved.locationId);
      },
      (error: unknown) => {
        if (!current || run !== lookups.current) return;
        show({ key: lookupKey, status: "error", message: toErrorMessage(error, "Kroger didn't answer") });
      },
    );
    return () => {
      current = false;
    };
  }, [enabled, optOut, locationId, attempt]);

  function lookUpStore() {
    attemptRef.current += 1;
    setAttempt(attemptRef.current);
  }

  function tryAgain() {
    // This button goes while the lookup runs: focus moves to Change store, which stays.
    primaryRef.current?.focus();
    lookUpStore();
  }

  // Back online: look the store up again unless it's already showing.
  const lookUpAgain = useEffectEvent(() => {
    if (enabled && !optOut && locationId && !(lookup?.key === key && lookup.status === "found")) lookUpStore();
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
    // Autofill can give a ZIP+4; the search takes its first five digits.
    const parsed = zipCodeSchema.safeParse(zip.trim().replace(/^(\d{5})-\d{4}$/, "$1"));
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
      // A lookup still running asked before this save: drop its answer.
      lookups.current++;
      settle({ key: `${store.locationId}:${attemptRef.current}`, status: "found", store });
      onChange(store.locationId);
      onError(null);
      setOpen(false);
      announce(`Your store is now ${store.name}`);
    } catch (error) {
      // The button was disabled while saving, which took focus off it: render it
      // enabled now, so it can take focus back.
      flushSync(() => {
        setSavingId(null);
        setFormError(toErrorMessage(error, "Unable to save your store"));
      });
      document.getElementById(storeButtonId(id))?.focus();
    } finally {
      setSavingId(null);
    }
  }

  async function remove() {
    setRemoving(true);
    try {
      await removeStore();
      lookups.current++;
      // Rendered now, so the primary button (off while removing) can take focus.
      flushSync(() => {
        setRemoving(false);
        settle(null);
        onChange(null);
      });
      onError(null);
      announce("Store removed");
      // Remove went with the store.
      primaryRef.current?.focus();
    } catch (error) {
      // Remove was off while removing, which took focus off it: give it back.
      flushSync(() => setRemoving(false));
      onError(toErrorMessage(error, "Unable to remove your store"));
      removeRef.current?.focus();
    } finally {
      setRemoving(false);
    }
  }

  /**
   * Turns Kroger off or on. aria-disabled, not disabled, while it saves, so
   * focus stays on the button; then focus goes to the button that takes its
   * place (Turn Kroger on, or the store's own button), once the effect below
   * sees `optOut` show the saved choice. That comes from the app's state,
   * which may render after this resumes.
   */
  async function switchKroger(next: boolean) {
    if (switchingRef.current) return;
    switchingRef.current = true;
    setSwitching(true);
    let saved = false;
    try {
      saved = await onOptOutChange(next);
    } finally {
      switchingRef.current = false;
      setSwitching(false);
    }
    if (!saved) return;
    announce(next ? "Kroger is off" : "Kroger is on");
    focusAfterSwitch.current = next;
  }

  // After every render: the switch's new button may come with this one, or a later one.
  useEffect(() => {
    if (focusAfterSwitch.current === null || focusAfterSwitch.current !== optOut || open) return;
    focusAfterSwitch.current = null;
    (optOut ? turnOnRef : primaryRef).current?.focus();
  });

  if (!enabled && !open) return null;

  if (optOut && !open) {
    return (
      <section className="card pref-section" aria-labelledby="pref-store-heading">
        <h3 id="pref-store-heading">Kroger</h3>
        <p className="muted">
          Kroger is off: Meal planning doesn&apos;t check sales, and an item with no store set is bought at your usual
          store. Turn it on to choose a Kroger store.
        </p>
        <div className="store-actions">
          <button
            ref={turnOnRef}
            type="button"
            className="primary-button"
            disabled={!canWrite}
            aria-disabled={switching || undefined}
            onClick={() => void switchKroger(false)}
          >
            {switching ? "Turning Kroger on…" : "Turn Kroger on"}
          </button>
        </div>
      </section>
    );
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
          <button type="button" className="ghost-button pref-small-button" onClick={tryAgain}>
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
          <button
            ref={removeRef}
            type="button"
            className="ghost-button"
            disabled={!canWrite || removing}
            onClick={() => void remove()}
          >
            {removing ? "Removing…" : "Remove"}
          </button>
        ) : null}
      </div>
      <p className="muted store-opt-out">
        No Kroger near you?{" "}
        <button
          type="button"
          className="text-link"
          disabled={!canWrite || removing}
          aria-disabled={switching || undefined}
          onClick={() => void switchKroger(true)}
        >
          {switching ? "Turning Kroger off…" : "Turn Kroger off"}
        </button>
      </p>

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
