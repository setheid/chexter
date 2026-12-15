/**
 * The week's meal ideas (Phase 6 T8), from `GET /api/meal-ideas`. Used only
 * by MealPlanningView, so it loads with the Meal planning chunk.
 *
 * - It asks when the screen opens (each visit mounts it again), after a
 *   reconnect, and when `refresh` is called (a recipe saved from an idea, or
 *   deleted, changes an idea's `savedRecipeId`).
 * - While the batch shown is `writing`, it asks again every
 *   `POLL_INTERVAL_MS`. Leaving the screen stops that; coming back finds the
 *   batch still writing and takes it up. Offline it still asks once (the
 *   service worker answers the last batch it cached) but doesn't poll: the
 *   reconnect asks again.
 * - `requestBatch` writes a batch (Suggest meals, New ideas, Try again): the
 *   answer is the batch `writing`, shown at once, and polling follows. A
 *   refusal (one already writing, the week or the month spent) asks again,
 *   since the server's answer shows why, and is returned as its message.
 * - `sendFeedback` replaces the idea with the server's answer.
 * - Only the newest `GET` applies: each takes a number, and an answer to an
 *   older one is dropped, so a poll that lands after a newer write's answer
 *   can't put an older batch back.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import type { IdeaFeedbackRequest, MealIdea, MealIdeasResponse } from "@todo-app/shared/meal-ideas";

import { ApiError } from "../lib/api";
import { isOffline, onReconnect } from "../lib/connectivity";
import { toErrorMessage } from "../lib/errors";
import { getMealIdeas, requestMealIdeas, sendIdeaFeedback } from "../lib/mealIdeasApi";

/** How often a batch being written is asked about. */
export const POLL_INTERVAL_MS = 2000;

export type MealIdeasState =
  /** The model is off (`features.llm`): nothing shows. */
  | { status: "off" }
  /** The first answer hasn't come. */
  | { status: "loading" }
  /** The first answer failed (and the service worker had none). */
  | { status: "error" }
  | { status: "ready"; response: MealIdeasResponse };

export type MealIdeas = {
  state: MealIdeasState;
  /** Writes a batch. Resolves to null once it's being written, or to why it wasn't. */
  requestBatch: () => Promise<string | null>;
  /** Resolves to the idea as it now is, or to why the feedback wasn't saved. */
  sendFeedback: (ideaId: string, input: IdeaFeedbackRequest) => Promise<MealIdea | { error: string }>;
  /** Asks again (after a save from an idea, or a deletion), or after a failed first answer. */
  refresh: () => void;
};

export function useMealIdeas(enabled: boolean): MealIdeas {
  const [state, setState] = useState<MealIdeasState>({ status: "loading" });
  const sequence = useRef(0);
  const active = useRef(false);
  const inFlight = useRef<AbortController | null>(null);
  const pollTimer = useRef<number | undefined>(undefined);

  // State is set only in the promise callbacks, so the mount effect can call this.
  const load = useCallback(() => {
    window.clearTimeout(pollTimer.current);
    if (!active.current) return;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    const thisRequest = ++sequence.current;
    getMealIdeas(controller.signal).then(
      (response) => {
        if (sequence.current !== thisRequest) return;
        setState({ status: "ready", response });
      },
      () => {
        if (sequence.current !== thisRequest) return;
        // A failed poll keeps what's showing; it's asked again below.
        setState((current) => (current.status === "ready" ? current : { status: "error" }));
      },
    );
  }, []);

  // Poll while the batch shown is being written.
  const writing = state.status === "ready" && state.response.batch?.status === "writing";
  const batchId = state.status === "ready" ? (state.response.batch?.id ?? null) : null;
  useEffect(() => {
    if (!writing) return;
    // Offline the cached answer would say writing every time; the reconnect asks again instead.
    pollTimer.current = window.setTimeout(() => {
      if (!isOffline()) load();
    }, POLL_INTERVAL_MS);
    return () => window.clearTimeout(pollTimer.current);
    // A new answer (even the same batch, still writing) sets the next poll.
  }, [writing, batchId, state, load]);

  useEffect(() => {
    if (!enabled) return;
    active.current = true;
    load();
    const stopListening = onReconnect(load);
    return () => {
      stopListening();
      active.current = false;
      sequence.current += 1;
      inFlight.current?.abort();
      inFlight.current = null;
      window.clearTimeout(pollTimer.current);
    };
  }, [enabled, load]);

  const requestBatch = useCallback(async (): Promise<string | null> => {
    try {
      const batch = await requestMealIdeas();
      if (!active.current) return null;
      // Newer than any GET in flight: drop their answers.
      sequence.current += 1;
      inFlight.current?.abort();
      setState((current) =>
        current.status === "ready"
          ? { status: "ready", response: { ...current.response, batch, lastFailure: null } }
          : current,
      );
      return null;
    } catch (error) {
      // The server's answer shows why (writing, none left this week, budget spent).
      if (error instanceof ApiError && (error.status === 409 || error.status === 429)) load();
      return toErrorMessage(error, "New ideas couldn't be asked for");
    }
  }, [load]);

  const sendFeedback = useCallback(
    async (ideaId: string, input: IdeaFeedbackRequest) => {
      const current = state.status === "ready" ? state.response.batch : null;
      if (!current) return { error: "These ideas are gone. Ask for new ones." };
      try {
        const idea = await sendIdeaFeedback(current.id, ideaId, input);
        setState((now) => {
          if (now.status !== "ready" || now.response.batch?.id !== current.id) return now;
          const batch = now.response.batch;
          return {
            status: "ready",
            response: {
              ...now.response,
              batch: { ...batch, ideas: batch.ideas.map((each) => (each.id === idea.id ? idea : each)) },
            },
          };
        });
        return idea;
      } catch (error) {
        return { error: toErrorMessage(error, "That couldn't be saved") };
      }
    },
    [state],
  );

  return { state: enabled ? state : { status: "off" }, requestBatch, sendFeedback, refresh: load };
}
