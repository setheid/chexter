/**
 * The user's Kroger cart run (Phase 7 T6), from `/api/cart-runs`. Used only
 * by KrogerCartView, so it loads with the Kroger cart chunk.
 *
 * - It asks for the current run when the view opens (each visit mounts it
 *   again) and after a reconnect.
 * - While the run shown is `building` or `sending`, it asks for that run
 *   every `CART_POLL_INTERVAL_MS`. Leaving the view stops that; coming back
 *   finds the run still building and takes it up. Offline it still asks
 *   once, but every answer is `no-store`, so that fails: the run shown stays
 *   the last one fetched while the page is open, and the reconnect asks again.
 * - Only the newest `GET` applies: each takes a number, and an answer to an
 *   older one is dropped. A build's or a line action's answer is newer than
 *   any `GET` in flight, so those are dropped too.
 * - `build` (re)builds; `discard` deletes the run. `updateLine` and
 *   `searchLine` resolve to the server's answer, which the caller puts in
 *   place with `applyLine` in the same render as its own state about the line
 *   (where it shows while it folds away), so the line never jumps groups for
 *   a frame. A refusal that may mean the run changed (a rebuild started, the
 *   run was deleted) asks again, and comes back as its message.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import type { CartLineResponse, CartRun, UpdateCartLineRequest } from "@todo-app/shared/cart-runs";

import { ApiError } from "../lib/api";
import {
  buildCartRun,
  discardCartRun,
  getCartRun,
  getCurrentCartRun,
  searchCartLine,
  updateCartLine,
} from "../lib/cartRunsApi";
import { isOffline, onReconnect } from "../lib/connectivity";
import { toErrorMessage } from "../lib/errors";

/** How often a run that's building or sending is asked about. */
export const CART_POLL_INTERVAL_MS = 1500;

/** Statuses the server is still working on, so the run is asked about again. */
const WORKING = ["building", "sending"];

export type CartRunState =
  /** The first answer hasn't come. */
  | { status: "loading" }
  /** The first answer failed: offline, or the server didn't answer. */
  | { status: "error"; message: string }
  /** `run` is null when there's none to show. */
  | { status: "ready"; run: CartRun | null };

/** A line action's answer: the line as it now is and the run's estimated total, for the run it was asked of. */
export type LineAnswer = (CartLineResponse & { runId: string }) | { error: string };

export type CartRunHook = {
  state: CartRunState;
  /** Builds the Groceries list into a cart, or rebuilds the open one. Resolves to null once building, or to why not. */
  build: (weekOf: string, includeOtherStores: boolean) => Promise<string | null>;
  /** One review action: resolves to the server's answer, or to why it failed. */
  updateLine: (lineId: string, action: UpdateCartLineRequest) => Promise<LineAnswer>;
  /** A search from review: resolves to the line with its new candidates, or to why it failed. */
  searchLine: (lineId: string, term: string) => Promise<LineAnswer>;
  /** Puts a line answer in place, if its run is still the one shown. */
  applyLine: (answer: CartLineResponse & { runId: string }) => void;
  /** Deletes the run shown. Resolves to null once deleted, or to why not. */
  discard: () => Promise<string | null>;
  /** Asks again, after a failed first answer. */
  refresh: () => void;
};

/** Refusals whose message may mean the run changed underneath: worth asking for it again. */
const runMayHaveChanged = (error: unknown) =>
  error instanceof ApiError && (error.status === 404 || error.status === 409);

export function useCartRun(): CartRunHook {
  const [state, setState] = useState<CartRunState>({ status: "loading" });
  // The run shown, for the actions, which run after a render has committed it.
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  const sequence = useRef(0);
  const active = useRef(false);
  const inFlight = useRef<AbortController | null>(null);
  const pollTimer = useRef<number | undefined>(undefined);

  /** Drops every GET in flight: an answer about to apply is newer. */
  const supersede = useCallback(() => {
    sequence.current += 1;
    inFlight.current?.abort();
    inFlight.current = null;
  }, []);

  // `runId` null asks for the current run; otherwise that run (a poll).
  const load = useCallback((runId: string | null = null) => {
    window.clearTimeout(pollTimer.current);
    if (!active.current) return;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    const thisRequest = ++sequence.current;
    const asked = runId === null ? getCurrentCartRun(controller.signal) : getCartRun(runId, controller.signal);
    asked.then(
      (run) => {
        if (sequence.current !== thisRequest) return;
        setState({ status: "ready", run });
      },
      (error: unknown) => {
        if (sequence.current !== thisRequest) return;
        // The run polled is gone (discarded elsewhere): there's none to show.
        if (runId !== null && error instanceof ApiError && error.status === 404) {
          setState({ status: "ready", run: null });
          return;
        }
        // A failed poll keeps what's showing, and the next poll asks again.
        setState((current) =>
          current.status === "ready"
            ? { ...current }
            : { status: "error", message: toErrorMessage(error, "Your Kroger cart couldn't load") },
        );
      },
    );
  }, []);

  // Poll while the run shown is being built or sent.
  const run = state.status === "ready" ? state.run : null;
  const working = run !== null && WORKING.includes(run.status);
  useEffect(() => {
    if (!working || run === null) return;
    // Offline the poll would only fail; the reconnect asks again instead.
    pollTimer.current = window.setTimeout(() => {
      if (!isOffline()) load(run.id);
    }, CART_POLL_INTERVAL_MS);
    return () => window.clearTimeout(pollTimer.current);
    // A new answer (even the same run, still building) sets the next poll.
  }, [working, run, state, load]);

  useEffect(() => {
    active.current = true;
    load();
    const stopListening = onReconnect(() => load());
    return () => {
      stopListening();
      active.current = false;
      sequence.current += 1;
      inFlight.current?.abort();
      inFlight.current = null;
      window.clearTimeout(pollTimer.current);
    };
  }, [load]);

  const build = useCallback(
    async (weekOf: string, includeOtherStores: boolean): Promise<string | null> => {
      try {
        const started = await buildCartRun(weekOf, includeOtherStores);
        if (!active.current) return null;
        supersede();
        setState({ status: "ready", run: started });
        return null;
      } catch (error) {
        if (active.current && runMayHaveChanged(error)) load();
        return toErrorMessage(error, "Your Kroger cart couldn't be built");
      }
    },
    [load, supersede],
  );

  const applyLine = useCallback(
    (answer: CartLineResponse & { runId: string }) => {
      supersede();
      setState((current) => {
        if (current.status !== "ready" || current.run?.id !== answer.runId) return current;
        const lines = current.run.lines.map((line) => (line.id === answer.line.id ? answer.line : line));
        return { status: "ready", run: { ...current.run, lines, estimatedTotal: answer.estimatedTotal } };
      });
    },
    [supersede],
  );

  const lineCall = useCallback(
    async (call: (runId: string) => Promise<CartLineResponse>, fallback: string): Promise<LineAnswer> => {
      const shown = stateRef.current;
      const runId = shown.status === "ready" ? shown.run?.id : undefined;
      if (runId === undefined) return { error: "This cart is gone. Build a new one." };
      try {
        return { ...(await call(runId)), runId };
      } catch (error) {
        if (active.current && runMayHaveChanged(error)) load();
        return { error: toErrorMessage(error, fallback) };
      }
    },
    [load],
  );

  const updateLine = useCallback(
    (lineId: string, action: UpdateCartLineRequest) =>
      lineCall((runId) => updateCartLine(runId, lineId, action), "That change couldn't be saved"),
    [lineCall],
  );

  const searchLine = useCallback(
    (lineId: string, term: string) =>
      lineCall((runId) => searchCartLine(runId, lineId, term), "Kroger couldn't be searched"),
    [lineCall],
  );

  const discard = useCallback(async (): Promise<string | null> => {
    const shown = stateRef.current;
    const runId = shown.status === "ready" ? shown.run?.id : undefined;
    if (runId === undefined) return null;
    try {
      await discardCartRun(runId);
      if (active.current) {
        supersede();
        setState({ status: "ready", run: null });
      }
      return null;
    } catch (error) {
      if (active.current && runMayHaveChanged(error)) load();
      return toErrorMessage(error, "This cart couldn't be discarded");
    }
  }, [load, supersede]);

  const refresh = useCallback(() => load(), [load]);

  return { state, build, updateLine, searchLine, applyLine, discard, refresh };
}
