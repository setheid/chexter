/**
 * Whether the user turned Kroger off (the profile's `krogerOptOut`), for the
 * whole app: Meal planning's sales and its "choose your store" note, the
 * store section in Preferences, and what an item with no store is called.
 * And whether they chose a store (`krogerLocationId`), for Build Kroger cart.
 *
 * - Loaded at sign-in, while the server has Kroger on (`userId` is null
 *   otherwise), and again on `refresh` (App calls it back online, and Meal
 *   planning when the server says Kroger is off, and Preferences when the
 *   store changes). Preferences loads the whole profile, and hands its copy
 *   in through `observe`.
 * - Null until the first answer. A load that fails, with nothing known for
 *   this user, reads as false, Kroger on, as it was before the setting existed.
 * - Of the loads' answers, the newest sent wins; one that arrives after a
 *   newer one is dropped.
 * - A save wins over every load sent before it finished: those answers may
 *   have been read before the write. Its own answer applies unless a newer
 *   save started. A save that fails loads again, since a load it dropped may
 *   have been the only one.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { getKrogerChoice, setKrogerOptOut, type KrogerChoiceFields } from "../lib/api";
import { toErrorMessage } from "../lib/errors";

type ErrorReporter = (message: string | null) => void;

export type KrogerChoice = {
  /** Null while loading, or while Kroger is off on the server. */
  optOut: boolean | null;
  /** Whether the user chose a Kroger store; null as `optOut` is. */
  storeChosen: boolean | null;
  /** Saves the choice; resolves to whether it saved. A failure is reported. */
  setOptOut: (optOut: boolean) => Promise<boolean>;
  /** Loads the choice again. */
  refresh: () => void;
  /**
   * For a `GET /api/profile` sent elsewhere: call it as the request goes out,
   * and what it returns with the answer. That answer counts as one of this
   * hook's loads.
   */
  observe: () => (profile: KrogerChoiceFields) => void;
};

export function useKrogerChoice(userId: string | null, onError: ErrorReporter): KrogerChoice {
  // Kept with the user it is for, so another user's answer never shows.
  const [state, setState] = useState<{ userId: string; optOut: boolean; storeChosen: boolean } | null>(null);
  const currentUser = useRef(userId);
  // Each load's number, in the order sent, and the newest whose answer applied.
  const loads = useRef(0);
  const appliedLoad = useRef(0);
  // Each save's number: a save's answer applies only if no newer one started.
  const saves = useRef(0);
  // Bumped when a save starts and when it ends, and how many are out: a load
  // applies only if none was out when it was sent and none started or ended since.
  const saveChanges = useRef(0);
  const savesOut = useRef(0);

  /** Starts a load for `forUser`; returns what applies its answer. */
  const begin = useCallback((forUser: string) => {
    const thisLoad = ++loads.current;
    const changesAtStart = saveChanges.current;
    const clean = savesOut.current === 0;
    return ({ krogerOptOut, krogerLocationId }: KrogerChoiceFields) => {
      if (currentUser.current !== forUser || !clean || saveChanges.current !== changesAtStart) return;
      if (thisLoad < appliedLoad.current) return;
      appliedLoad.current = thisLoad;
      setState({ userId: forUser, optOut: krogerOptOut, storeChosen: krogerLocationId !== null });
    };
  }, []);

  const load = useCallback(
    (forUser: string) => {
      const apply = begin(forUser);
      getKrogerChoice().then(apply, () => {
        if (currentUser.current !== forUser) return;
        // Kroger on, as before the setting existed, unless this user's choice is
        // already known; a store as good as chosen, so Build Kroger cart says so
        // and the build gives the server's reason. Back online loads it again.
        setState((current) =>
          current?.userId === forUser ? current : { userId: forUser, optOut: false, storeChosen: true },
        );
      });
    },
    [begin],
  );

  useEffect(() => {
    currentUser.current = userId;
    if (userId !== null) load(userId);
  }, [userId, load]);

  const refresh = useCallback(() => {
    if (currentUser.current !== null) load(currentUser.current);
  }, [load]);

  const observe = useCallback(() => {
    const forUser = currentUser.current;
    return forUser === null ? () => {} : begin(forUser);
  }, [begin]);

  const setOptOut = useCallback(
    async (optOut: boolean) => {
      const forUser = currentUser.current;
      if (forUser === null) return false;
      const thisSave = ++saves.current;
      saveChanges.current += 1;
      savesOut.current += 1;
      let result: { saved: boolean } | { error: unknown };
      try {
        result = { saved: await setKrogerOptOut(optOut) };
      } catch (error) {
        result = { error };
      }
      saveChanges.current += 1;
      savesOut.current -= 1;
      if (currentUser.current !== forUser) return false;
      // Past a newer save, that save's answer is the one to keep.
      const newest = saves.current === thisSave;
      if ("error" in result) {
        onError(toErrorMessage(result.error, optOut ? "Unable to turn Kroger off" : "Unable to turn Kroger on"));
        // Sent now this save has ended, so its answer applies.
        if (newest) load(forUser);
        return false;
      }
      if (newest)
        setState((current) => ({ userId: forUser, optOut: result.saved, storeChosen: current?.storeChosen ?? true }));
      onError(null);
      return true;
    },
    [onError, load],
  );

  const known = userId !== null && state?.userId === userId ? state : null;
  return { optOut: known?.optOut ?? null, storeChosen: known?.storeChosen ?? null, setOptOut, refresh, observe };
}
