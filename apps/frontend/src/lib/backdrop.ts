import type { MouseEvent } from "react";

// The backdrop the current press started on, if it started on one.
let pressedBackdrop: EventTarget | null = null;

/**
 * Props for a modal backdrop: close on a click that both starts and ends on
 * the backdrop itself. Checking only the click's target isn't enough: a press
 * that starts inside the dialog (say, drag-selecting text in a field) and is
 * released over the backdrop sends the click to the backdrop, and would throw
 * away the open form. The backdrop is `role="presentation"`; keyboard users
 * close with the dialog's Close button. Phase 2 T5 replaces the backdrops with
 * the shared native-`<dialog>` component.
 */
export function closeOnBackdropClick(close: () => void) {
  return {
    onMouseDown: (event: MouseEvent<HTMLElement>) => {
      pressedBackdrop = event.target === event.currentTarget ? event.currentTarget : null;
    },
    onClick: (event: MouseEvent<HTMLElement>) => {
      const startedHere = pressedBackdrop === event.currentTarget;
      pressedBackdrop = null;
      if (startedHere && event.target === event.currentTarget) {
        close();
      }
    },
  };
}
