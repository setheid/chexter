/**
 * The user's Kroger cart run (Phase 7 T6 and T7), from `/api/cart-runs`. Used only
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
 *   any `GET` in flight, so those are dropped too; after a line action's, the
 *   run is asked for again, since the `GET` was for more than that line (a
 *   reconnect, a refusal that may mean the run changed).
 * - `build` (re)builds; `discard` deletes the run, and opens on whichever is
 *   current then, as the view does: a cart sent before it may be. `updateLine` and
 *   `searchLine` resolve to the server's answer, which the caller puts in
 *   place with `applyLine` in the same render as its own state about the line
 *   (where it shows while it folds away), so the line never jumps groups for
 *   a frame. The run's total is worked out from the lines shown, not taken
 *   from the answer: two lines' answers can land in the other order, and each
 *   total is only as of its own write. A refusal that may mean the run changed
 *   (a rebuild started, the run was deleted) asks again, and comes back as its
 *   message, with `runChanged`.
 * - `send` starts a send, or a follow-up. Its request id is kept until the
 *   run is next heard about, so pressing Send again after an answer that
 *   never came retries the same send rather than starting another.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { localDay } from "@todo-app/shared";
import { estimatedTotal } from "@todo-app/shared/cart-picking";
import {
  cartSendRefusalSchema,
  type CartLineResponse,
  type CartRun,
  type UpdateCartLineRequest,
} from "@todo-app/shared/cart-runs";

import { ApiError, OfflineError } from "../lib/api";
import {
  buildCartRun,
  discardCartRun,
  getCartRun,
  getCurrentCartRun,
  markCartRunDone,
  searchCartLine,
  sendCartRun,
  updateCartLine,
} from "../lib/cartRunsApi";
import { isOffline, onReconnect } from "../lib/connectivity";
import { toErrorMessage } from "../lib/errors";

/** How often a run that's building or sending is asked about. */
export const CART_POLL_INTERVAL_MS = 1500;

/** Statuses the server is still working on, so the run is asked about again. */
const WORKING = ["building", "sending"];

export type CartRunState =
  /** The first answer hasn't come; `again`, the first since the view let go of a run (`reopen`). */
  | { status: "loading"; again?: true }
  /** The first answer failed: offline, or the server didn't answer. */
  | { status: "error"; message: string }
  /** `run` is null when there's none to show. */
  | { status: "ready"; run: CartRun | null };

/**
 * A line action's answer: the line as it now is, for the run it was asked of;
 * or why it failed. `runChanged`: the run may have changed underneath (a 404
 * or 409), and an item setting the action saves first may still be saved.
 */
export type LineAnswer = (CartLineResponse & { runId: string }) | { error: string; runChanged: boolean };

/**
 * What a send names (`sendCartRunRequestSchema`): nothing for a first send
 * and Send the rest; the unconfirmed lines, with `again`, for Send these
 * again. `again` and `sentBefore` are what the user has confirmed.
 */
export type SendChoices = { lineIds?: string[]; again?: true; sentBefore?: true };

/** Why a send didn't start. `code` (`CART_SEND_REFUSAL_CODES`) says what the screen can offer; null is only the message. */
export type SendRefusal = { message: string; code: string | null; count: number | null };

/** A send whose answer never came: it may have started, so it isn't "changes can't be saved". */
export const SEND_LOST_MESSAGE =
  "The connection dropped while sending. If your cart was sent, the Kroger cart screen shows it once you're back online.";

/** Mark these done whose answer never came, or a server error partway: some or all may be done. */
export const MARK_DONE_LOST_MESSAGE = "Couldn't tell whether these were marked done. Check your Groceries list.";

/** A request that reached the network, but whose answer didn't come back: what it asked for may have happened. */
const answerLost = (error: unknown) => error instanceof OfflineError && error.cause !== undefined;

/** `mayBeDone`: the answer was lost, or the server failed partway, so some of the tasks may be completed all the same. */
export type MarkDoneAnswer = { completed: number } | { error: string; mayBeDone: boolean };

export type CartRunHook = {
  state: CartRunState;
  /** A build has been asked for, and its answer hasn't come: until then the run shown doesn't say so. */
  building: boolean;
  /** Builds the Groceries list into a cart, or rebuilds the open one. Resolves to null once building, or to why not. */
  build: (weekOf: string, includeOtherStores: boolean) => Promise<string | null>;
  /** One review action: resolves to the server's answer, or to why it failed. */
  updateLine: (lineId: string, action: UpdateCartLineRequest) => Promise<LineAnswer>;
  /** A search from review: resolves to the line with its new candidates, or to why it failed. */
  searchLine: (lineId: string, term: string) => Promise<LineAnswer>;
  /** Puts a line answer in place, if its run is still the one shown. Returns the run's estimated total with it. */
  applyLine: (answer: CartLineResponse & { runId: string }) => number;
  /** Deletes the run shown, then loads the current one. Resolves to null once deleted, or to why not. */
  discard: () => Promise<string | null>;
  /** Sends the run shown to the user's Kroger cart, or follows up a stopped send. Resolves to null once sending, or to why not. */
  send: (choices: SendChoices) => Promise<SendRefusal | null>;
  /** Mark these done: resolves to how many tasks it completed, or to why it failed. */
  markDone: () => Promise<MarkDoneAnswer>;
  /** Asks again, after a failed first answer. */
  refresh: () => void;
  /** Lets go of the run shown and loads the current one, as when the view opens. */
  reopen: () => void;
};

/** Refusals whose message may mean the run changed underneath: worth asking for it again. */
const runMayHaveChanged = (error: unknown) =>
  error instanceof ApiError && (error.status === 404 || error.status === 409);

export function useCartRun(): CartRunHook {
  const [state, setState] = useState<CartRunState>({ status: "loading" });
  const [building, setBuilding] = useState(false);
  // The newest state, for the actions: two answers can land before a render commits the first.
  const stateRef = useRef(state);
  const show = useCallback((next: CartRunState) => {
    stateRef.current = next;
    setState(next);
  }, []);
  const sequence = useRef(0);
  const active = useRef(false);
  const inFlight = useRef<AbortController | null>(null);
  const pollTimer = useRef<number | undefined>(undefined);

  /** Drops the GET in flight, if there is one (then true): an answer about to apply is newer. */
  const supersede = useCallback((): boolean => {
    const asking = inFlight.current !== null;
    sequence.current += 1;
    inFlight.current?.abort();
    inFlight.current = null;
    return asking;
  }, []);

  // `runId` null asks for the current run; otherwise that run (a poll).
  const load = useCallback(
    (runId: string | null = null) => {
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
          inFlight.current = null;
          show({ status: "ready", run });
        },
        (error: unknown) => {
          if (sequence.current !== thisRequest) return;
          inFlight.current = null;
          // The run polled is gone (discarded elsewhere): there's none to show.
          if (runId !== null && error instanceof ApiError && error.status === 404) {
            show({ status: "ready", run: null });
            return;
          }
          // A failed poll keeps what's showing, and the next poll asks again.
          const current = stateRef.current;
          show(
            current.status === "ready"
              ? { ...current }
              : { status: "error", message: toErrorMessage(error, "Your Kroger cart couldn't load") },
          );
        },
      );
    },
    [show],
  );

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
      setBuilding(true);
      try {
        const started = await buildCartRun(weekOf, includeOtherStores);
        if (!active.current) return null;
        supersede();
        show({ status: "ready", run: started });
        return null;
      } catch (error) {
        if (active.current && runMayHaveChanged(error)) load();
        return toErrorMessage(error, "Your Kroger cart couldn't be built");
      } finally {
        setBuilding(false);
      }
    },
    [load, show, supersede],
  );

  const applyLine = useCallback(
    (answer: CartLineResponse & { runId: string }): number => {
      const shown = stateRef.current;
      if (shown.status !== "ready" || shown.run?.id !== answer.runId) return answer.estimatedTotal;
      const asking = supersede();
      const lines = shown.run.lines.map((line) => (line.id === answer.line.id ? answer.line : line));
      const total = estimatedTotal(lines);
      show({ status: "ready", run: { ...shown.run, lines, estimatedTotal: total } });
      if (asking) load();
      return total;
    },
    [load, show, supersede],
  );

  const lineCall = useCallback(
    async (call: (runId: string) => Promise<CartLineResponse>, fallback: string): Promise<LineAnswer> => {
      const shown = stateRef.current;
      const runId = shown.status === "ready" ? shown.run?.id : undefined;
      if (runId === undefined) return { error: "This cart is gone. Build a new one.", runChanged: true };
      try {
        return { ...(await call(runId)), runId };
      } catch (error) {
        const runChanged = runMayHaveChanged(error);
        if (active.current && runChanged) load();
        return { error: toErrorMessage(error, fallback), runChanged };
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

  const reopen = useCallback(() => {
    show({ status: "loading", again: true });
    load();
  }, [load, show]);

  const discard = useCallback(async (): Promise<string | null> => {
    const shown = stateRef.current;
    const runId = shown.status === "ready" ? shown.run?.id : undefined;
    if (runId === undefined) return null;
    try {
      await discardCartRun(runId);
      if (active.current) reopen();
      return null;
    } catch (error) {
      if (active.current && runMayHaveChanged(error)) load();
      return toErrorMessage(error, "This cart couldn't be discarded");
    }
  }, [load, reopen]);

  // The last send's request id, with the run it was pressed on, exactly as it was shown, and the lines it named. Once
  // the run is heard about again, that object is gone, and the next press is a send of its own.
  const lastSend = useRef<{ run: CartRun; lines: string; requestId: string } | null>(null);

  const send = useCallback(
    async (choices: SendChoices): Promise<SendRefusal | null> => {
      const shown = stateRef.current;
      const sentFrom = shown.status === "ready" ? shown.run : null;
      if (sentFrom === null) return { message: "This cart is gone. Build a new one.", code: null, count: null };
      const named = (choices.lineIds ?? []).join();
      const last = lastSend.current;
      const requestId = last?.run === sentFrom && last.lines === named ? last.requestId : crypto.randomUUID();
      lastSend.current = { run: sentFrom, lines: named, requestId };
      try {
        const started = await sendCartRun(sentFrom.id, { requestId, ...choices });
        lastSend.current = null;
        if (active.current) {
          supersede();
          show({ status: "ready", run: started });
        }
        return null;
      } catch (error) {
        // Too many presses, or the server restarting: nothing changed, and nothing started. Any other failure may
        // mean the run isn't as shown, a lost answer above all.
        const unchanged = error instanceof ApiError && (error.status === 429 || error.status === 503);
        if (active.current && !unchanged) load();
        const refusal = error instanceof ApiError ? cartSendRefusalSchema.safeParse(error.body) : null;
        return {
          message: answerLost(error) ? SEND_LOST_MESSAGE : toErrorMessage(error, "Your cart couldn't be sent"),
          code: refusal?.data?.code ?? null,
          count: refusal?.data?.count ?? null,
        };
      }
    },
    [load, show, supersede],
  );

  const markDone = useCallback(async (): Promise<MarkDoneAnswer> => {
    const shown = stateRef.current;
    const runId = shown.status === "ready" ? shown.run?.id : undefined;
    if (runId === undefined) return { error: "This cart is gone. Build a new one.", mayBeDone: false };
    try {
      const completed = await markCartRunDone(runId, localDay());
      // The lines' tasks are done now, which only the run says.
      if (active.current) load(runId);
      return { completed };
    } catch (error) {
      const mayBeDone = answerLost(error) || (error instanceof ApiError && error.status >= 500);
      if (active.current && mayBeDone) load(runId);
      else if (active.current && runMayHaveChanged(error)) load();
      return {
        error: mayBeDone ? MARK_DONE_LOST_MESSAGE : toErrorMessage(error, "These couldn't be marked done"),
        mayBeDone,
      };
    }
  }, [load]);

  const refresh = useCallback(() => load(), [load]);

  return {
    state,
    building,
    build,
    updateLine,
    searchLine,
    applyLine,
    discard,
    send,
    markDone,
    refresh,
    reopen,
  };
}
