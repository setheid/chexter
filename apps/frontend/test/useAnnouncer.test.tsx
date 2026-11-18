import { act, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ANNOUNCE_DELAY_MS, LiveAnnouncer } from "../src/components/LiveAnnouncer";
import { useAnnouncer, type Announce } from "../src/hooks/useAnnouncer";

/** Renders the announcer and hands back its `announce`. */
function renderAnnouncer(): Announce {
  let announce: Announce | null = null;
  function Probe() {
    announce = useAnnouncer().announce;
    return null;
  }
  render(
    <LiveAnnouncer>
      <Probe />
    </LiveAnnouncer>,
  );
  return (text) => announce!(text);
}

describe("useAnnouncer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("puts the message in one polite, visually hidden status region", () => {
    const announce = renderAnnouncer();
    const region = screen.getByRole("status");
    expect(region).toHaveClass("sr-only");
    expect(region).toBeEmptyDOMElement();

    act(() => announce("Moved Buy stamps to position 1 of 2"));
    act(() => {
      vi.advanceTimersByTime(ANNOUNCE_DELAY_MS);
    });

    expect(region).toHaveTextContent("Moved Buy stamps to position 1 of 2");
  });

  it("empties the region before a repeated message, so it is read again", () => {
    const announce = renderAnnouncer();
    const region = screen.getByRole("status");

    act(() => announce("Moved Buy stamps to position 1 of 2"));
    act(() => {
      vi.advanceTimersByTime(ANNOUNCE_DELAY_MS);
    });
    expect(region).toHaveTextContent("Moved Buy stamps to position 1 of 2");

    act(() => announce("Moved Buy stamps to position 1 of 2"));
    // The empty region is committed to the DOM on its own render…
    expect(region).toBeEmptyDOMElement();
    act(() => {
      vi.advanceTimersByTime(ANNOUNCE_DELAY_MS);
    });
    // …and then the same text goes back in: a change a screen reader reads.
    expect(region).toHaveTextContent("Moved Buy stamps to position 1 of 2");
  });

  it("keeps only the latest of messages sent in quick succession", () => {
    const announce = renderAnnouncer();

    act(() => {
      announce("Moved A to position 2 of 3");
      announce("Moved A to position 1 of 3");
    });
    act(() => {
      vi.advanceTimersByTime(ANNOUNCE_DELAY_MS);
    });

    expect(screen.getByRole("status")).toHaveTextContent(/^Moved A to position 1 of 3$/);
  });

  it("clear empties the region and cancels a message still waiting to go in", () => {
    let announcer: ReturnType<typeof useAnnouncer> | null = null;
    function Probe() {
      announcer = useAnnouncer();
      return null;
    }
    render(
      <LiveAnnouncer>
        <Probe />
      </LiveAnnouncer>,
    );
    const region = screen.getByRole("status");

    act(() => announcer!.announce("Moved Buy stamps to position 1 of 2"));
    act(() => {
      vi.advanceTimersByTime(ANNOUNCE_DELAY_MS);
    });
    act(() => announcer!.announce("Moved Buy stamps to position 2 of 2"));
    act(() => announcer!.clear());
    act(() => {
      vi.advanceTimersByTime(ANNOUNCE_DELAY_MS);
    });

    expect(region).toBeEmptyDOMElement();
  });

  it("clear leaves a message from another caller alone", () => {
    const announcers: Array<ReturnType<typeof useAnnouncer>> = [];
    function Probe() {
      announcers.push(useAnnouncer());
      return null;
    }
    render(
      <LiveAnnouncer>
        <Probe />
        <Probe />
      </LiveAnnouncer>,
    );
    const [first, second] = announcers;

    act(() => second.announce("Signed out"));
    act(() => first.clear());
    act(() => {
      vi.advanceTimersByTime(ANNOUNCE_DELAY_MS);
    });

    expect(screen.getByRole("status")).toHaveTextContent("Signed out");
  });

  it("throws outside a LiveAnnouncer, so a missing region can't drop messages silently", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => renderHook(() => useAnnouncer())).toThrow(/inside <LiveAnnouncer>/);
  });
});
