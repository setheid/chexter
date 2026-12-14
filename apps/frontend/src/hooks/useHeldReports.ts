import { useCallback, useEffect, useRef } from "react";

/** Sends what a report says (an error, an announcement) now, or later. */
export type Report = (send: () => void) => void;

/**
 * Holds reports while a modal dialog is open. showModal() makes everything
 * behind the dialog inert, App's error banner and the announcer's region
 * included, and a change there then isn't read, not even once the dialog
 * closes. So what's reported while `open` waits, in order, until the effect
 * below has seen the dialog closed.
 *
 * Call it in the dialog's parent, with the `open` it passes the dialog:
 * Dialog's own effect closes it first, since a child's effects run before its
 * parent's.
 */
export function useHeldReports(open: boolean): Report {
  const isShown = useRef(false);
  const held = useRef<Array<() => void>>([]);
  const report = useCallback<Report>((send) => {
    if (isShown.current) {
      held.current.push(send);
    } else {
      send();
    }
  }, []);
  useEffect(() => {
    isShown.current = open;
    if (!open) {
      for (const send of held.current.splice(0)) {
        send();
      }
    }
  }, [open]);
  return report;
}
