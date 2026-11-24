import { useEffect, useRef } from "react";

import { useAnnouncer } from "../hooks/useAnnouncer";

/**
 * What shows while a lazy screen's code loads: a line of text, announced
 * once each time it is shown. The ref keeps the effect from announcing it
 * twice for one showing (StrictMode runs effects twice, and `announce` may
 * change); coming back to a screen that is still loading is a new showing,
 * and is announced again.
 */
export function LoadingNote({ text }: { text: string }) {
  const { announce } = useAnnouncer();
  const announced = useRef(false);
  useEffect(() => {
    if (!announced.current) {
      announced.current = true;
      announce(text);
    }
  }, [announce, text]);
  return <p className="empty-note">{text}</p>;
}
