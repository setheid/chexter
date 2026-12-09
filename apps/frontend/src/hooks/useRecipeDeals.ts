/**
 * Which of the user's recipes have ingredients on sale at their Kroger store
 * (Phase 5 T7), from `GET /api/recipe-deals`. Used only by MealPlanningView,
 * so it loads with the Meal planning chunk.
 *
 * - It asks when the screen opens (each visit mounts it again) and again when
 *   `refresh` is called: after a recipe is created, edited or deleted, whose
 *   saved ingredients get new ids. Back online, it asks again.
 * - The screen never waits on it: the marks appear when the answer arrives.
 *   A request made while an answer is shown keeps that answer until the new
 *   one replaces it; the marks of a recipe saved since are hidden by
 *   `marksByRecipe`, which matches each recipe's `updatedAt`. If that request
 *   fails, the answer stays: it is still right for every recipe not saved
 *   since. Only a 409 (no store any more) takes it away.
 * - A 409 saying the user turned Kroger off (a tab that hasn't heard, or a
 *   choice that couldn't be loaded) shows nothing, and calls `onTurnedOff`
 *   so the app loads the choice again, which turns this hook off.
 * - Asking again with no answer showing (after an error, or with no store)
 *   shows "loading" until the reply, not the old line.
 * - Only the newest request applies: each takes a number, and an answer to an
 *   older one is dropped. A newer request aborts the one before it, and
 *   leaving the screen aborts what's in flight.
 * - Nothing is kept beyond the visit. The reply is `no-store`, so the service
 *   worker doesn't keep it either; the server's hour-long cache makes the next
 *   visit's request cheap.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { KROGER_TURNED_OFF_MESSAGE, type RecipeDealsResponse } from "@todo-app/shared/recipe-deals";

import { ApiError } from "../lib/api";
import { isOffline, onReconnect } from "../lib/connectivity";
import { getRecipeDeals } from "../lib/recipeDealsApi";
import { useConnectivity } from "./useConnectivity";

export type RecipeDealsState =
  /** The server's `features.kroger` is off: nothing shows. */
  | { status: "off" }
  /** Offline: no marks; the app's offline banner says why. */
  | { status: "offline" }
  /** A 409: no store saved, or one Kroger no longer lists. */
  | { status: "no-store" }
  /** A 409: the user turned Kroger off, which this screen hadn't heard. Nothing shows. */
  | { status: "opted-out" }
  | { status: "loading" }
  /** Sales couldn't be checked: a 503 or 502 (Kroger busy or down), or any other failure. */
  | { status: "error" }
  | { status: "ready"; response: RecipeDealsResponse };

/** What a request settles to: the states a reply can produce. */
type Settled = Extract<RecipeDealsState, { status: "loading" | "no-store" | "opted-out" | "error" | "ready" }>;

export function useRecipeDeals(
  enabled: boolean,
  onTurnedOff?: () => void,
): { state: RecipeDealsState; refresh: () => void } {
  const { online } = useConnectivity();
  // The latest callback, for a reply to call.
  const turnedOff = useRef(onTurnedOff);
  useEffect(() => {
    turnedOff.current = onTurnedOff;
  });
  const [settled, setSettled] = useState<Settled>({ status: "loading" });
  // The newest request's number; bumped on unmount, so nothing lands after it.
  const sequence = useRef(0);
  // Whether the screen is open and asking: false before the effect and after its cleanup.
  const active = useRef(false);
  // The request in flight, aborted when a newer one starts or the screen closes.
  const inFlight = useRef<AbortController | null>(null);

  // State is set only in the promise callbacks, never synchronously, so the
  // mount effect can call this.
  const request = useCallback(() => {
    if (isOffline() || !active.current) {
      return;
    }
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    const thisRequest = ++sequence.current;
    getRecipeDeals(controller.signal)
      .then(
        (response) => {
          if (sequence.current === thisRequest) {
            setSettled({ status: "ready", response });
          }
        },
        (error: unknown) => {
          if (sequence.current !== thisRequest) {
            return;
          }
          if (error instanceof ApiError && error.status === 409 && error.message === KROGER_TURNED_OFF_MESSAGE) {
            setSettled({ status: "opted-out" });
            turnedOff.current?.();
          } else if (error instanceof ApiError && error.status === 409) {
            setSettled({ status: "no-store" });
          } else {
            // A failed refresh keeps an answer that's showing.
            setSettled((current) => (current.status === "ready" ? current : { status: "error" }));
          }
        },
      )
      .finally(() => {
        if (inFlight.current === controller) {
          inFlight.current = null;
        }
      });
  }, []);

  // Asking again after a save or a reconnect: with no answer showing, the
  // old line ("couldn't be checked", "choose your store") gives way to
  // "loading" while the new request runs.
  const askAgain = useCallback(() => {
    if (isOffline() || !active.current) {
      return;
    }
    setSettled((current) => (current.status === "ready" ? current : { status: "loading" }));
    request();
  }, [request]);

  useEffect(() => {
    if (!enabled) {
      return;
    }
    active.current = true;
    request();
    const stopListening = onReconnect(askAgain);
    return () => {
      stopListening();
      active.current = false;
      sequence.current += 1;
      inFlight.current?.abort();
      inFlight.current = null;
    };
  }, [enabled, request, askAgain]);

  const state: RecipeDealsState = !enabled ? { status: "off" } : !online ? { status: "offline" } : settled;
  return { state, refresh: askAgain };
}
