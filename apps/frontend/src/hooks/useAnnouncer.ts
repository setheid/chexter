import { createContext, useContext, useMemo, useState } from "react";

export type Announce = (text: string) => void;

export type Announcer = {
  announce: Announce;
  /**
   * Empties the region if what it shows, or is about to show, came from this
   * caller. A message from anyone else is left alone, so clearing one hook's
   * messages on sign-out can't cancel a "Signed out" sent from elsewhere.
   */
  clear: () => void;
};

/** What `LiveAnnouncer` provides: every message is tagged with the `useAnnouncer` caller that sent it. */
export type AnnouncerRegion = {
  announce: (text: string, sender: object) => void;
  clear: (sender: object) => void;
};

export const AnnouncerContext = createContext<AnnouncerRegion | null>(null);

/**
 * Speaks a short message through the app's one polite live region
 * (`LiveAnnouncer`, rendered once in App.tsx). Use it for the result of an
 * action that changes the page without moving focus: "Moved Buy stamps to
 * position 2 of 5". A message identical to the last one is still read.
 * `clear` empties the region of this caller's message, e.g. on sign-out, so
 * one user's task titles don't linger in the DOM for the next.
 */
export function useAnnouncer(): Announcer {
  const region = useContext(AnnouncerContext);
  const [sender] = useState(() => ({}));
  const announcer = useMemo(
    () =>
      region && {
        announce: (text: string) => region.announce(text, sender),
        clear: () => region.clear(sender),
      },
    [region, sender],
  );
  if (!announcer) {
    throw new Error("useAnnouncer must be used inside <LiveAnnouncer>");
  }
  return announcer;
}
