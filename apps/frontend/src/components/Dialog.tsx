import { useEffect, useId, useRef, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";

type DialogProps = {
  open: boolean;
  onClose: () => void;
  /** The dialog's heading, and its accessible name. */
  title: ReactNode;
  /** A small label above the title. */
  eyebrow?: ReactNode;
  /** A line under the title, read as the dialog's description. */
  description?: ReactNode;
  /** The id of the children's own text that describes the dialog, when it's more than a line under the title. */
  describedBy?: string;
  /** Maximum width in CSS pixels. Defaults to 720. */
  width?: number;
  /**
   * Where focus goes on close when the control that opened the dialog is gone
   * (its action moved or removed it). Called after the close; null, or no
   * prop, leaves focus where the browser put it.
   */
  returnFocus?: () => HTMLElement | null;
  /**
   * The header stays put and the children lay out in the space left, instead
   * of the whole dialog scrolling: for a long list between pinned controls
   * (the children scroll their own list; see .dialog-pinned in styles.css).
   */
  pinned?: boolean;
  children: ReactNode;
};

/**
 * A modal dialog: a native `<dialog>` opened with `showModal()`, portaled to
 * `<body>`. The browser traps focus inside it, makes the page behind inert,
 * closes it on Esc, and returns focus to whatever had it before it opened.
 * None of that is hand-rolled here. The one gap: when the dialog's action
 * removed that control (a card that moved to another column), or left it
 * inert (a Kroger cart line folding away), the browser leaves focus on
 * `<body>`, a dead end for Tab in WebKit. Then focus goes to `returnFocus()`.
 *
 * It is fully controlled: `open` alone opens and closes it. Esc, the Close
 * button and a backdrop click only call `onClose`, and the parent closes it by
 * setting `open` to false, or keeps it open (say, while a save is in flight)
 * by not doing so.
 *
 * Keep it mounted and drive it with `open`. If it unmounted while open, the
 * browser would not move focus back to the control that opened it. The
 * children only render while it's open.
 *
 * Initial focus goes to the first descendant marked `data-autofocus` (React
 * doesn't render the `autofocus` attribute, and jsx-a11y forbids `autoFocus`),
 * otherwise to the heading.
 *
 * A click that both starts and ends on the backdrop closes it, as a mouse
 * shortcut beside Esc and the Close button. Checking only the click's target
 * isn't enough: a press that starts inside the dialog (say, drag-selecting
 * text in a field) and is released over the backdrop is sent to the
 * `<dialog>`, and would throw away the open form.
 */
export function Dialog({
  open,
  onClose,
  title,
  eyebrow,
  description,
  describedBy,
  width,
  returnFocus,
  pinned,
  children,
}: DialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const onCloseRef = useRef(onClose);
  const returnFocusRef = useRef(returnFocus);
  // What had focus when the dialog opened, for the close to check.
  const openerRef = useRef<Element | null>(null);
  const titleId = useId();
  const descriptionId = useId();

  function show(dialog: HTMLDialogElement) {
    dialog.showModal();
    const initial = dialog.querySelector<HTMLElement>("[data-autofocus]") ?? headingRef.current;
    initial?.focus();
  }

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    if (open && !dialog.open) {
      openerRef.current = document.activeElement;
      show(dialog);
    } else if (!open && dialog.open) {
      dialog.close();
      const opener = openerRef.current;
      openerRef.current = null;
      if (opener && (!opener.isConnected || opener.closest("[inert]"))) {
        returnFocusRef.current?.()?.focus();
      }
    }
  }, [open]);

  useEffect(() => {
    onCloseRef.current = onClose;
    returnFocusRef.current = returnFocus;
  }, [onClose, returnFocus]);

  // Backdrop clicks. The <dialog> has no padding (.dialog-body has it), but
  // its border and its scrollbar are its own box too, so a pointer event
  // whose target is the <dialog> is on the ::backdrop only when it lands
  // outside that box. Listened to natively: as JSX handlers on a
  // non-interactive element, jsx-a11y would ask for a key handler, and Esc is
  // already native.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    function onBackdrop(event: MouseEvent) {
      if (!dialog || event.target !== dialog) {
        return false;
      }
      const box = dialog.getBoundingClientRect();
      const inside =
        event.clientX >= box.left &&
        event.clientX < box.right &&
        event.clientY >= box.top &&
        event.clientY < box.bottom;
      return !inside;
    }
    let pressStartedOnBackdrop = false;
    function handleMouseDown(event: MouseEvent) {
      pressStartedOnBackdrop = onBackdrop(event);
    }
    function handleClick(event: MouseEvent) {
      const startedOnBackdrop = pressStartedOnBackdrop;
      pressStartedOnBackdrop = false;
      if (startedOnBackdrop && onBackdrop(event)) {
        onCloseRef.current();
      }
    }
    dialog.addEventListener("mousedown", handleMouseDown);
    dialog.addEventListener("click", handleClick);
    return () => {
      dialog.removeEventListener("mousedown", handleMouseDown);
      dialog.removeEventListener("click", handleClick);
    };
  }, []);

  return createPortal(
    <dialog
      ref={dialogRef}
      className={pinned ? "dialog card dialog-pinned" : "dialog card"}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : describedBy}
      style={width ? ({ "--dialog-width": `${width}px` } as CSSProperties) : undefined}
      // Esc fires `cancel`. Stop the browser from closing the dialog and ask
      // the parent instead, so `open` stays the one source of truth.
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      // The browser can still close it on its own: Chromium ignores
      // preventDefault() on a second Esc with no other user input between.
      // If `open` is still true then, reopen it. (Our own `close()` above
      // fires this too, a task later, by when `open` is false or the dialog
      // is open again.)
      onClose={(event) => {
        const dialog = event.currentTarget;
        if (open && !dialog.open) {
          show(dialog);
        }
      }}
    >
      {open ? (
        <div className="dialog-body">
          <div className="dialog-header">
            <div>
              {eyebrow ? <p className="eyebrow">{eyebrow}</p> : null}
              <h2 id={titleId} ref={headingRef} tabIndex={-1} className="dialog-title">
                {title}
              </h2>
              {description ? (
                <p id={descriptionId} className="muted dialog-description">
                  {description}
                </p>
              ) : null}
            </div>
            <button type="button" className="modal-close-button" onClick={onClose} aria-label="Close">
              ×
            </button>
          </div>
          {children}
        </div>
      ) : null}
    </dialog>,
    document.body,
  );
}
