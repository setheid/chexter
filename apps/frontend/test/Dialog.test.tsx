import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { Dialog } from "../src/components/Dialog";

/** A page with a button that opens a dialog, as the app's callers do. */
function Harness({
  onClose = () => {},
  autofocus = false,
  keepOpen = false,
}: {
  onClose?: () => void;
  autofocus?: boolean;
  /** Ignore close requests, as a caller might while a save is in flight. */
  keepOpen?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <Dialog
        open={open}
        onClose={() => {
          onClose();
          if (!keepOpen) {
            setOpen(false);
          }
        }}
        title="Edit recipe"
        description="Changes save when you press Save."
      >
        <label>
          Name
          <input data-autofocus={autofocus || undefined} />
        </label>
        <button type="button">Save</button>
      </Dialog>
    </>
  );
}

/** Lays the dialog's box out at 100,100 to 500,400; jsdom has no layout. */
function placeDialog(dialog: HTMLElement) {
  dialog.getBoundingClientRect = () => new DOMRect(100, 100, 400, 300);
}

/** A press and release at one point, targeting the <dialog> itself. */
function clickDialogAt(dialog: HTMLElement, clientX: number, clientY: number) {
  fireEvent.mouseDown(dialog, { clientX, clientY });
  fireEvent.mouseUp(dialog, { clientX, clientY });
  fireEvent.click(dialog, { clientX, clientY });
}

async function openDialog(props: Parameters<typeof Harness>[0] = {}) {
  const user = userEvent.setup();
  const onClose = vi.fn();
  render(<Harness onClose={onClose} {...props} />);
  await user.click(screen.getByRole("button", { name: "Open" }));
  return { user, onClose, dialog: screen.getByRole("dialog") };
}

describe("Dialog", () => {
  it("renders nothing visible until opened", () => {
    render(<Harness />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("is a modal dialog named by its title and described by its description", async () => {
    const { dialog } = await openDialog();

    expect(dialog).toHaveAttribute("open");
    expect(dialog).toHaveAccessibleName("Edit recipe");
    expect(dialog).toHaveAccessibleDescription("Changes save when you press Save.");
    expect(screen.getByRole("heading", { name: "Edit recipe" })).toBeInTheDocument();
    // Portaled out of the component tree, so it sits outside every landmark the caller is in.
    expect(dialog.parentElement).toBe(document.body);
  });

  it("focuses the heading when nothing is marked data-autofocus", async () => {
    await openDialog();
    expect(screen.getByRole("heading", { name: "Edit recipe" })).toHaveFocus();
  });

  it("focuses the element marked data-autofocus", async () => {
    await openDialog({ autofocus: true });
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveFocus();
  });

  it("closes on Esc", async () => {
    const { user, onClose, dialog } = await openDialog();

    await user.keyboard("{Escape}");

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(dialog).not.toHaveAttribute("open");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("closes from its Close button", async () => {
    const { user, onClose, dialog } = await openDialog();

    await user.click(screen.getByRole("button", { name: "Close" }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(dialog).not.toHaveAttribute("open");
  });

  it("closes on a click on the backdrop", async () => {
    const { onClose, dialog } = await openDialog();
    placeDialog(dialog);

    // Outside the dialog's box, the event still targets the <dialog>: that's its ::backdrop.
    clickDialogAt(dialog, 20, 20);

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("stays open on a click on its own border or scrollbar", async () => {
    const { onClose, dialog } = await openDialog();
    placeDialog(dialog);

    // Those target the <dialog> too, but land inside its box.
    clickDialogAt(dialog, 101, 200);
    clickDialogAt(dialog, 495, 200);

    expect(onClose).not.toHaveBeenCalled();
    expect(dialog).toHaveAttribute("open");
  });

  it("stays open on a click inside", async () => {
    const { user, onClose, dialog } = await openDialog();

    await user.click(screen.getByRole("textbox", { name: "Name" }));
    await user.click(screen.getByRole("heading", { name: "Edit recipe" }));

    expect(onClose).not.toHaveBeenCalled();
    expect(dialog).toHaveAttribute("open");
  });

  it("stays open when a press starts inside and is released over the backdrop", async () => {
    const { onClose, dialog } = await openDialog();

    placeDialog(dialog);

    fireEvent.mouseDown(screen.getByRole("textbox", { name: "Name" }));
    // The browser sends the click to the common ancestor: the <dialog>.
    fireEvent.mouseUp(dialog, { clientX: 20, clientY: 20 });
    fireEvent.click(dialog, { clientX: 20, clientY: 20 });

    expect(onClose).not.toHaveBeenCalled();
  });

  it("stays open on Esc and Close when the parent keeps it open", async () => {
    const { user, onClose, dialog } = await openDialog({ keepOpen: true });

    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Close" }));

    expect(onClose).toHaveBeenCalledTimes(2);
    expect(dialog).toHaveAttribute("open");
  });

  it("reopens if the browser closes it while the parent keeps it open", async () => {
    const { onClose, dialog } = await openDialog({ keepOpen: true });

    // As Chromium does on a repeated Esc, ignoring preventDefault().
    act(() => (dialog as HTMLDialogElement).close());
    expect(dialog).not.toHaveAttribute("open");

    await waitFor(() => expect(dialog).toHaveAttribute("open"));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("stays open when the parent closes and reopens it before the close event fires", async () => {
    const onClose = vi.fn();
    const dialogFor = (open: boolean) => (
      <Dialog open={open} onClose={onClose} title="Edit recipe">
        <p>Body</p>
      </Dialog>
    );
    const { rerender } = render(dialogFor(true));
    rerender(dialogFor(false));
    rerender(dialogFor(true));

    // Let the queued close event fire.
    await act(() => new Promise((resolve) => setTimeout(resolve)));

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toHaveAttribute("open");
  });
});

/** A dialog whose close removes the button that opened it, as an edit that moves its card does. */
function RemovesOpener({ removes, returnFocus }: { removes: boolean; returnFocus: () => HTMLElement | null }) {
  const [open, setOpen] = useState(false);
  const [gone, setGone] = useState(false);
  return (
    <>
      {gone ? null : (
        <button type="button" onClick={() => setOpen(true)}>
          Open
        </button>
      )}
      <Dialog
        open={open}
        onClose={() => {
          setGone(removes);
          setOpen(false);
        }}
        title="Edit task"
        returnFocus={returnFocus}
      >
        <button type="button">Save</button>
      </Dialog>
    </>
  );
}

function Elsewhere({ removes, onReturn }: { removes: boolean; onReturn?: () => void }) {
  const target = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button type="button" ref={target}>
        Where the card is now
      </button>
      <RemovesOpener
        removes={removes}
        returnFocus={() => {
          onReturn?.();
          return target.current;
        }}
      />
    </>
  );
}

describe("Dialog focus on close", () => {
  it("goes to returnFocus() when the control that opened it is gone", async () => {
    const user = userEvent.setup();
    render(<Elsewhere removes />);
    await user.click(screen.getByRole("button", { name: "Open" }));
    await user.click(screen.getByRole("button", { name: "Close" }));

    expect(screen.queryByRole("button", { name: "Open" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Where the card is now" })).toHaveFocus();
  });

  it("is left to the browser while that control is still there", async () => {
    const user = userEvent.setup();
    const onReturn = vi.fn();
    render(<Elsewhere removes={false} onReturn={onReturn} />);
    await user.click(screen.getByRole("button", { name: "Open" }));
    await user.click(screen.getByRole("button", { name: "Close" }));

    expect(onReturn).not.toHaveBeenCalled();
  });
});
