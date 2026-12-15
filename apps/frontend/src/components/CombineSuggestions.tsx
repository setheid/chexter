/**
 * Suggested combines (Phase 6 T7), inside Purchase history's "Items to
 * combine" dialog. It asks the server for items the model takes to be the
 * same, and lists each pair with **Combine** (a combine as by hand, through
 * `onCombine`) and **Not the same** (a mark on the item, so the pair isn't
 * suggested again). Each pair handled can be undone while the dialog is
 * open.
 *
 * The page behind a modal dialog is inert, so the app's announcer can't be
 * heard from here: the dialog has its own status line, which says what was
 * found, and a hidden one for what each press did.
 */
import { useEffect, useRef, useState } from "react";

import type { CombineSuggestion } from "@todo-app/shared/combine-suggestions";

import { useCanWrite } from "../hooks/useConnectivity";
import { updateItemSetting } from "../lib/api";
import { toErrorMessage } from "../lib/errors";
import { findCombineSuggestions } from "../lib/purchasesApi";

type Props = {
  /**
   * Combines `pair.from` into `pair.into`, as a combine by hand does, and
   * loads the history again. Throws if the combine failed; answers a warning
   * for a combine that only partly saved, else null.
   */
  onCombine: (pair: CombineSuggestion) => Promise<string | null>;
  /**
   * Takes the combine back (`mergeInto: null`), puts back what it changed on
   * `pair.into`, and loads the history again. Throws if the uncombine failed;
   * answers a warning if only putting back did, else null.
   */
  onUncombine: (pair: CombineSuggestion) => Promise<string | null>;
  onDone: () => void;
};

type Finding =
  { status: "finding" } | { status: "failed"; message: string } | { status: "ready"; pairs: CombineSuggestion[] };

/** What the user did with a pair. */
type Handled = "combined" | "kept";

type Action = "combine" | "keep" | "undo";

/** "1 pair of items", "3 pairs of items". */
function pairCount(count: number): string {
  return `${count} ${count === 1 ? "pair" : "pairs"} of items`;
}

export const ALL_HANDLED_TEXT = "That's every suggestion.";

/** Not the same, or its undo: a mark on `pair.from`'s setting. */
async function markDistinct(pair: CombineSuggestion, change: { add: string } | { remove: string }): Promise<void> {
  await updateItemSetting({ itemKey: pair.from, distinctFrom: change });
}

export function CombineSuggestions({ onCombine, onUncombine, onDone }: Props) {
  const [finding, setFinding] = useState<Finding>({ status: "finding" });
  // Bumped by Try again.
  const [attempt, setAttempt] = useState(0);
  const [handled, setHandled] = useState<ReadonlyMap<string, Handled>>(new Map());
  // The same, as of the last save to finish: saves on two pairs can overlap,
  // and each must start from the other's answer, not the render it began in.
  const latestHandled = useRef<ReadonlyMap<string, Handled>>(handled);
  const [note, setNote] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  // The control to focus once a press has changed its row: the one pressed is gone.
  const [focusNext, setFocusNext] = useState<{ from: string; action: Action } | null>(null);
  // The pairs with a save in flight, so a second press doesn't send it again.
  // A ref, not a disabled button: disabling the focused button drops its focus.
  const saving = useRef(new Set<string>());
  const listRef = useRef<HTMLUListElement>(null);
  // The ask for the current attempt. A ref, so StrictMode's dev-only second
  // effect run waits on the same ask rather than sending another, which the
  // server would refuse as busy and count against the hourly limit.
  const asked = useRef<{ attempt: number; pairs: Promise<CombineSuggestion[]> } | null>(null);
  const canWrite = useCanWrite();

  useEffect(() => {
    let current = true;
    if (asked.current?.attempt !== attempt) asked.current = { attempt, pairs: findCombineSuggestions() };
    asked.current.pairs.then(
      (pairs) => {
        if (current) setFinding({ status: "ready", pairs });
      },
      (error: unknown) => {
        if (current) {
          setFinding({ status: "failed", message: toErrorMessage(error, "Unable to look for items to combine") });
        }
      },
    );
    return () => {
      current = false;
    };
  }, [attempt]);

  useEffect(() => {
    if (!focusNext) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-pair="${CSS.escape(focusNext.from)}"] [data-action="${focusNext.action}"]`)
      ?.focus();
  }, [focusNext]);

  function retry() {
    setNote(null);
    setFinding({ status: "finding" });
    setAttempt((count) => count + 1);
  }

  const pairs = finding.status === "ready" ? finding.pairs : [];
  const allHandled = pairs.length > 0 && pairs.every((pair) => handled.has(pair.from));

  /** Runs one save for `pair`, once at a time; on success, records what it left and where focus goes. */
  async function act(
    pair: CombineSuggestion,
    save: () => Promise<string | null | void>,
    after: { handled: Handled | null; focus: Action; announce: string; failure: string },
  ) {
    if (saving.current.has(pair.from)) return;
    saving.current.add(pair.from);
    setNote(null);
    try {
      const warning = await save();
      const next = new Map(latestHandled.current);
      if (after.handled) next.set(pair.from, after.handled);
      else next.delete(pair.from);
      latestHandled.current = next;
      setHandled(next);
      setNote(warning ?? null);
      setFocusNext({ from: pair.from, action: after.focus });
      const done = pairs.every((other) => next.has(other.from));
      setAnnouncement(done ? `${after.announce} ${ALL_HANDLED_TEXT}` : after.announce);
    } catch (error) {
      setNote(toErrorMessage(error, after.failure));
    } finally {
      saving.current.delete(pair.from);
    }
  }

  function combine(pair: CombineSuggestion) {
    return act(pair, () => onCombine(pair), {
      handled: "combined",
      focus: "undo",
      announce: `${pair.fromName} combined with ${pair.intoName}.`,
      failure: "Unable to combine those items",
    });
  }

  function keepApart(pair: CombineSuggestion) {
    return act(pair, () => markDistinct(pair, { add: pair.into }), {
      handled: "kept",
      focus: "undo",
      announce: `${pair.fromName} and ${pair.intoName} kept apart.`,
      failure: "Unable to keep those items apart",
    });
  }

  function undo(pair: CombineSuggestion, was: Handled) {
    if (was === "combined") {
      return act(pair, () => onUncombine(pair), {
        handled: null,
        focus: "combine",
        announce: `${pair.fromName} is its own item again.`,
        failure: "Unable to undo that combine",
      });
    }
    return act(pair, () => markDistinct(pair, { remove: pair.into }), {
      handled: null,
      focus: "keep",
      announce: `${pair.fromName} and ${pair.intoName} may be suggested again.`,
      failure: "Unable to undo that",
    });
  }

  let status: string;
  if (finding.status === "finding") status = "Looking for items that may be the same…";
  else if (finding.status === "failed") status = "";
  else if (pairs.length === 0) status = "No items look alike.";
  else if (allHandled) status = ALL_HANDLED_TEXT;
  else status = `${pairCount(pairs.length)} may be the same.`;

  return (
    <div className="combine-suggestions" aria-busy={finding.status === "finding" || undefined}>
      <p role="status" className="combine-status">
        {status}
      </p>
      {pairs.length > 0 ? (
        <ul ref={listRef} className="combine-list" aria-label="Items that may be the same">
          {pairs.map((pair) => {
            const was = handled.get(pair.from);
            return (
              <li key={pair.from} data-pair={pair.from} className={was ? "handled" : undefined}>
                <p className="combine-pair-text">
                  {was === "combined" ? (
                    <>
                      Combined: <strong>{pair.fromName}</strong> now counts as <strong>{pair.intoName}</strong>.
                    </>
                  ) : was === "kept" ? (
                    <>
                      Kept apart: <strong>{pair.fromName}</strong> and <strong>{pair.intoName}</strong>.
                    </>
                  ) : (
                    <>
                      <strong>{pair.fromName}</strong> and <strong>{pair.intoName}</strong> may be the same item.
                    </>
                  )}
                </p>
                <div className="combine-pair-actions">
                  {was ? (
                    <button
                      key="undo"
                      type="button"
                      className="ghost-button pref-small-button"
                      data-action="undo"
                      disabled={!canWrite}
                      aria-label={
                        was === "combined"
                          ? `Undo combining ${pair.fromName} into ${pair.intoName}`
                          : `Undo keeping ${pair.fromName} and ${pair.intoName} apart`
                      }
                      onClick={() => void undo(pair, was)}
                    >
                      Undo
                    </button>
                  ) : (
                    <>
                      <button
                        key="combine"
                        type="button"
                        className="primary-button pref-small-button"
                        data-action="combine"
                        disabled={!canWrite}
                        aria-label={`Combine ${pair.fromName} into ${pair.intoName}`}
                        onClick={() => void combine(pair)}
                      >
                        Combine
                      </button>
                      <button
                        key="keep"
                        type="button"
                        className="ghost-button pref-small-button"
                        data-action="keep"
                        disabled={!canWrite}
                        aria-label={`Not the same: ${pair.fromName} and ${pair.intoName}`}
                        onClick={() => void keepApart(pair)}
                      >
                        Not the same
                      </button>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
      <div role="alert">
        {finding.status === "failed" ? (
          <p className="field-error">{finding.message}</p>
        ) : note ? (
          <p className="field-error">{note}</p>
        ) : null}
      </div>
      <p role="status" className="sr-only">
        {announcement}
      </p>
      <div className="composer-actions">
        {finding.status === "failed" ? (
          <button type="button" className="ghost-button" disabled={!canWrite} onClick={retry}>
            Try again
          </button>
        ) : null}
        <button type="button" className="primary-button" onClick={onDone}>
          Done
        </button>
      </div>
    </div>
  );
}
