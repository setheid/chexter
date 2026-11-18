import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { AnnouncerContext, type AnnouncerRegion } from "../hooks/useAnnouncer";

/**
 * How long the region stays empty before the new text goes in. Screen readers
 * read a live region when its content changes, so setting the same text twice
 * in a row would be silent; emptying it first, in a separate render, makes a
 * repeated message a change again.
 */
export const ANNOUNCE_DELAY_MS = 100;

/**
 * Provides `useAnnouncer()` to everything inside it and renders the visually
 * hidden `role="status"` region the messages go to. Render it once, around the
 * whole app.
 */
export function LiveAnnouncer({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState("");
  const timer = useRef<number | undefined>(undefined);
  // Who sent the message shown or waiting to go in; only they can clear it.
  const sender = useRef<object | null>(null);

  const announce = useCallback((text: string, from: object) => {
    window.clearTimeout(timer.current);
    sender.current = from;
    setMessage("");
    timer.current = window.setTimeout(() => setMessage(text), ANNOUNCE_DELAY_MS);
  }, []);

  const clear = useCallback((from: object) => {
    if (sender.current !== from) {
      return;
    }
    window.clearTimeout(timer.current);
    sender.current = null;
    setMessage("");
  }, []);

  const announcer = useMemo<AnnouncerRegion>(() => ({ announce, clear }), [announce, clear]);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  return (
    <AnnouncerContext value={announcer}>
      {children}
      <div role="status" className="sr-only" data-testid="announcer">
        {message}
      </div>
    </AnnouncerContext>
  );
}
