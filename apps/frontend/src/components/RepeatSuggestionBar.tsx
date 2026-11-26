import { useRef, type RefObject } from "react";

import { useCanWrite } from "../hooks/useConnectivity";
import { describeOffer, type RepeatOffer } from "../hooks/useTodos";
import { focusNearest } from "../lib/focus";

type RepeatSuggestionBarProps = {
  offer: RepeatOffer | null;
  onAccept: (offer: RepeatOffer) => Promise<boolean>;
  onDismiss: (offer: RepeatOffer, forever: boolean) => Promise<boolean>;
  /** Where focus goes once an answer closes the bar: the page title. */
  pageTitleRef: RefObject<HTMLElement | null>;
};

/**
 * The offer a completion made to make its task repeat (Phase 4 T10), built
 * like the update bar: it heads `main`, and in the narrow layout is pinned to
 * the bottom of the screen. It never takes focus, and isn't a live region of
 * its own: useTodos reads it out once, with the completion. Make it repeat
 * and Don't ask again write, so they're off offline; Not now only closes it.
 */
export function RepeatSuggestionBar({ offer, onAccept, onDismiss, pageTitleRef }: RepeatSuggestionBarProps) {
  const canWrite = useCanWrite();
  const barRef = useRef<HTMLElement>(null);
  // One answer at a time: a second click while one is sent does nothing.
  const answering = useRef(false);

  if (!offer) {
    return null;
  }

  /**
   * Runs `answer`; once it closes the bar, focus that was in the bar goes to
   * the page title, not the first thing in `main` (the update bar's Reload,
   * when it shows), or the nearest place to it that can take focus.
   */
  async function respond(answer: () => Promise<boolean>) {
    if (answering.current) return;
    answering.current = true;
    const bar = barRef.current;
    const main = bar?.closest("main");
    const hadFocus = bar?.contains(document.activeElement) ?? false;
    const closed = await answer();
    answering.current = false;
    if (closed && hadFocus && main && bar) {
      focusNearest(pageTitleRef.current ?? main, bar);
    }
  }

  return (
    <section ref={barRef} className="repeat-suggestion" aria-label="Repeat suggestion">
      <p>{describeOffer(offer)}</p>
      <div className="repeat-suggestion-actions">
        <button
          type="button"
          className="primary-button"
          disabled={!canWrite}
          onClick={() => void respond(() => onAccept(offer))}
        >
          Make it repeat
        </button>
        <button type="button" className="ghost-button" onClick={() => void respond(() => onDismiss(offer, false))}>
          Not now
        </button>
        <button
          type="button"
          className="ghost-button"
          disabled={!canWrite}
          onClick={() => void respond(() => onDismiss(offer, true))}
        >
          Don&apos;t ask again
        </button>
      </div>
    </section>
  );
}
