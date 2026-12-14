import type { ReactNode } from "react";

import { useCanWrite } from "../hooks/useConnectivity";
import { Dialog } from "./Dialog";

type ConfirmDialogProps = {
  open: boolean;
  /** The question: "Delete Errands?" */
  title: ReactNode;
  /** What happens, read as the dialog's description: "Its 4 tasks are deleted too. This can't be undone." */
  description: ReactNode;
  /** The action's button: "Delete list". */
  confirmLabel: string;
  /** The way out. Defaults to "Cancel". */
  cancelLabel?: string;
  onConfirm: () => void;
  /** Esc, the Close button, a backdrop click and the cancel button. */
  onCancel: () => void;
  /** Where focus goes when the confirmed action removed the control that opened the dialog (see Dialog). */
  returnFocus?: () => HTMLElement | null;
  /**
   * Set while the action runs with the dialog still open ("Revoking…"): the
   * button says so, and it and every way out ignore presses, since the action
   * goes on whether the dialog closes or not. aria-disabled, not disabled, so
   * focus stays where it is.
   */
  busyLabel?: string | null;
};

/**
 * Asks before something that can't be undone, in place of `window.confirm`,
 * which the app can't style and which some browsers let a page silence.
 * Focus starts on the way out, so Enter on a dialog opened by mistake does
 * nothing harmful. The action is a write, so it's disabled offline. The
 * parent closes it, at once or when the action is done (`busyLabel`).
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = "Cancel",
  onConfirm,
  onCancel,
  returnFocus,
  busyLabel = null,
}: ConfirmDialogProps) {
  const canWrite = useCanWrite();
  const busy = busyLabel !== null;
  // Dialog lets its parent keep it open by not closing it.
  const cancel = busy ? () => undefined : onCancel;
  return (
    <Dialog open={open} onClose={cancel} title={title} description={description} width={460} returnFocus={returnFocus}>
      <div className="composer-actions">
        <button
          type="button"
          className="ghost-button"
          data-autofocus
          aria-disabled={busy || undefined}
          onClick={cancel}
        >
          {cancelLabel}
        </button>
        <button
          type="button"
          className="danger-button"
          disabled={!canWrite}
          aria-disabled={busy || undefined}
          onClick={busy ? undefined : onConfirm}
        >
          {busyLabel ?? confirmLabel}
        </button>
      </div>
    </Dialog>
  );
}
