import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { closeOnBackdropClick } from "../src/lib/backdrop";

function renderModal(close: () => void) {
  render(
    <div data-testid="backdrop" role="presentation" {...closeOnBackdropClick(close)}>
      <section role="dialog" aria-label="Editor">
        <input aria-label="Name" />
      </section>
    </div>,
  );
}

describe("closeOnBackdropClick", () => {
  it("closes on a click on the backdrop", async () => {
    const close = vi.fn();
    renderModal(close);
    await userEvent.click(screen.getByTestId("backdrop"));
    expect(close).toHaveBeenCalledOnce();
  });

  it("stays open on a click inside the dialog", async () => {
    const close = vi.fn();
    renderModal(close);
    await userEvent.click(screen.getByLabelText("Name"));
    expect(close).not.toHaveBeenCalled();
  });

  it("stays open when a press starts inside the dialog and is released over the backdrop", () => {
    const close = vi.fn();
    renderModal(close);
    const backdrop = screen.getByTestId("backdrop");
    // The browser sends the click to the common ancestor: the backdrop.
    fireEvent.mouseDown(screen.getByLabelText("Name"));
    fireEvent.mouseUp(backdrop);
    fireEvent.click(backdrop);
    expect(close).not.toHaveBeenCalled();
  });
});
