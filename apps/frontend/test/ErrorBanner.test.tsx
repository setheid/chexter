import { act, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ErrorBanner, useErrorReport } from "../src/components/ErrorBanner";

/** Renders the banner and hands back its `report`. */
function renderBanner() {
  let report!: (message: string | null) => void;
  function Harness() {
    const [error, reportError] = useErrorReport();
    report = reportError;
    return <ErrorBanner error={error} />;
  }
  render(<Harness />);
  return (message: string | null) => act(() => report(message));
}

describe("ErrorBanner", () => {
  it("is in the page, empty, before any message", () => {
    renderBanner();

    expect(screen.getByRole("alert")).toBeEmptyDOMElement();
  });

  it("puts a repeated message in a new node, so it is read again", () => {
    const report = renderBanner();

    report("Down");
    const first = screen.getByRole("alert").firstElementChild;
    report("Down");

    expect(screen.getByRole("alert")).toHaveTextContent(/^Down$/);
    expect(screen.getByRole("alert").firstElementChild).not.toBe(first);
  });

  it("empties on null", () => {
    const report = renderBanner();

    report("Down");
    report(null);

    expect(screen.getByRole("alert")).toBeEmptyDOMElement();
  });
});
