import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ConnectivityProvider, FIRST_PROBE_DELAYS_MS, PROBE_INTERVAL_MS } from "../src/components/ConnectivityProvider";
import { ANNOUNCE_DELAY_MS, LiveAnnouncer } from "../src/components/LiveAnnouncer";
import { OfflineBanner, formatCachedAt, offlineBannerText } from "../src/components/OfflineBanner";
import * as api from "../src/lib/api";
import { useCanWrite } from "../src/hooks/useConnectivity";
import { getConnectivity, listenForConnectivity, onReconnect, reportResponseSource } from "../src/lib/connectivity";
import { goOffline, goOnline, setBrowserOnline } from "./offline";

/**
 * The offline mode's state (Phase 3 T6): what puts the app offline and back
 * online, the banner's text, and the announcements. api.ts's half (refusing
 * writes, reporting each response) is in api.offline.test.ts.
 */

vi.mock("../src/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/api")>();
  return { ...actual, getSession: vi.fn() };
});

const mocked = vi.mocked(api);

const EARLIER = "2026-11-20T15:04:00.000Z";

/** The browser says it's offline, with no event and nothing read into the store: as on a page opened offline. */
function browserSaysOffline(): void {
  Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
}
const LATER = "2026-11-20T16:30:00.000Z";

describe("the connectivity state", () => {
  let stop: () => void;
  beforeEach(() => {
    stop = listenForConnectivity();
  });
  afterEach(() => stop());

  it("starts online", () => {
    expect(getConnectivity()).toEqual({ online: true, cachedAt: null });
  });

  it("is offline while the browser says so, and online again on the online event", () => {
    setBrowserOnline(false);
    expect(getConnectivity()).toEqual({ online: false, cachedAt: null });
    setBrowserOnline(true);
    expect(getConnectivity()).toEqual({ online: true, cachedAt: null });
  });

  it("is offline when a response came from the cache, though the browser says online", () => {
    reportResponseSource(EARLIER);
    expect(getConnectivity()).toEqual({ online: false, cachedAt: EARLIER });
  });

  it("is online again on the next response from the network", () => {
    reportResponseSource(EARLIER);
    reportResponseSource(null);
    expect(getConnectivity()).toEqual({ online: true, cachedAt: null });
  });

  it("is online again on the online event after a cached response", () => {
    reportResponseSource(EARLIER);
    window.dispatchEvent(new Event("online"));
    expect(getConnectivity()).toEqual({ online: true, cachedAt: null });
  });

  it("keeps the oldest cached time seen while offline", () => {
    reportResponseSource(LATER);
    reportResponseSource(EARLIER);
    reportResponseSource(LATER);
    expect(getConnectivity().cachedAt).toBe(EARLIER);
  });

  it("stays offline, keeping the time, if a network response comes while the browser says offline", () => {
    setBrowserOnline(false);
    reportResponseSource(EARLIER);
    reportResponseSource(null);
    expect(getConnectivity()).toEqual({ online: false, cachedAt: EARLIER });
  });

  it("forgets the cached time once back online", () => {
    reportResponseSource(EARLIER);
    reportResponseSource(null);
    reportResponseSource(LATER);
    expect(getConnectivity().cachedAt).toBe(LATER);
  });

  it("follows the browser from its first read, before any event", () => {
    browserSaysOffline();
    expect(getConnectivity()).toEqual({ online: false, cachedAt: null });
  });

  it("returns the same object until something changes", () => {
    const before = getConnectivity();
    reportResponseSource(null);
    expect(getConnectivity()).toBe(before);
  });
});

describe("onReconnect", () => {
  let stop: () => void;
  const reconnected = vi.fn();
  beforeEach(() => {
    stop = onReconnect(reconnected);
  });
  afterEach(() => {
    stop();
    reconnected.mockReset();
  });

  it("is told each time the state switches back to online, and only then", () => {
    reportResponseSource(EARLIER);
    reportResponseSource(LATER);
    expect(reconnected).not.toHaveBeenCalled();
    reportResponseSource(null);
    reportResponseSource(null);
    expect(reconnected).toHaveBeenCalledOnce();

    setBrowserOnline(false);
    setBrowserOnline(true);
    expect(reconnected).toHaveBeenCalledTimes(2);
  });

  it("is told when a network answer overtakes a cached one, though nothing rendered the offline spell", () => {
    // Two answers in one go: React would only ever render the last state.
    reportResponseSource(EARLIER);
    reportResponseSource(null);
    expect(getConnectivity().online).toBe(true);
    expect(reconnected).toHaveBeenCalledOnce();
  });
});

describe("the banner's text", () => {
  const now = new Date("2026-11-20T18:00:00");

  it("gives the time the lists are from", () => {
    const cachedAt = new Date("2026-11-20T15:04:00").toISOString();
    expect(offlineBannerText(cachedAt, now)).toBe(
      `You're offline. Showing your lists as of ${formatCachedAt(cachedAt, now)}. Changes are off until you reconnect.`,
    );
    expect(formatCachedAt(cachedAt, now)).toMatch(/^3:04\s?PM$/);
  });

  it("names the day for lists from an earlier day", () => {
    expect(formatCachedAt(new Date("2026-11-19T21:15:00").toISOString(), now)).toMatch(/^Thursday 9:15\s?PM$/);
  });

  it("ends at the essentials without a time", () => {
    expect(offlineBannerText(null, now)).toBe("You're offline. Changes are off until you reconnect.");
  });
});

describe("OfflineBanner", () => {
  it("shows only while offline, and isn't a live region", () => {
    const { container } = render(<OfflineBanner />);
    expect(container).toBeEmptyDOMElement();

    goOffline();
    const banner = screen.getByText("You're offline. Changes are off until you reconnect.");
    expect(banner.closest("[role], [aria-live]")).toBeNull();

    act(() => reportResponseSource(EARLIER));
    expect(screen.getByText(/^You're offline\. Showing your lists as of /)).toBeInTheDocument();

    goOnline();
    expect(container).toBeEmptyDOMElement();
  });
});

describe("ConnectivityProvider", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocked.getSession.mockResolvedValue({ authenticated: false, user: null, expiresAt: null });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.resetAllMocks();
  });

  function renderProvider() {
    render(
      <LiveAnnouncer>
        <ConnectivityProvider>
          <p>App</p>
        </ConnectivityProvider>
      </LiveAnnouncer>,
    );
  }

  function announced(): string {
    act(() => {
      vi.advanceTimersByTime(ANNOUNCE_DELAY_MS);
    });
    return screen.getByTestId("announcer").textContent ?? "";
  }

  it("says nothing about the state the page opened in", () => {
    browserSaysOffline();
    renderProvider();
    expect(announced()).toBe("");
  });

  it("says each change once, from the browser's events", () => {
    renderProvider();

    act(() => {
      Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
      window.dispatchEvent(new Event("offline"));
    });
    expect(announced()).toBe("You're offline");

    // More cached responses while offline change nothing.
    act(() => reportResponseSource(EARLIER));
    expect(announced()).toBe("You're offline");

    act(() => {
      Reflect.deleteProperty(navigator, "onLine");
      window.dispatchEvent(new Event("online"));
    });
    expect(announced()).toBe("Back online");
  });

  it("says so when a cached response puts it offline, and a network response back", () => {
    renderProvider();
    act(() => reportResponseSource(EARLIER));
    expect(announced()).toBe("You're offline");
    act(() => reportResponseSource(null));
    expect(announced()).toBe("Back online");
  });

  it("checks the network now and then while a working-looking connection answers from the cache", () => {
    renderProvider();
    act(() => {
      vi.advanceTimersByTime(PROBE_INTERVAL_MS);
    });
    expect(mocked.getSession).not.toHaveBeenCalled();

    act(() => reportResponseSource(EARLIER));
    // Soon at first, so one slow answer doesn't keep it read-only for long, then every interval.
    for (const [index, delay] of [...FIRST_PROBE_DELAYS_MS, PROBE_INTERVAL_MS, PROBE_INTERVAL_MS].entries()) {
      act(() => {
        vi.advanceTimersByTime(delay - 1);
      });
      expect(mocked.getSession).toHaveBeenCalledTimes(index);
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(mocked.getSession).toHaveBeenCalledTimes(index + 1);
    }
    const checks = FIRST_PROBE_DELAYS_MS.length + 2;

    // Back online: no more checks.
    act(() => reportResponseSource(null));
    act(() => {
      vi.advanceTimersByTime(PROBE_INTERVAL_MS * 3);
    });
    expect(mocked.getSession).toHaveBeenCalledTimes(checks);
  });

  it("doesn't check while the browser says it's offline: the online event will come", () => {
    renderProvider();
    goOffline();
    act(() => {
      vi.advanceTimersByTime(PROBE_INTERVAL_MS * 3);
    });
    expect(mocked.getSession).not.toHaveBeenCalled();
  });
});

describe("focus as the app goes offline", () => {
  function Controls() {
    const canWrite = useCanWrite();
    return (
      <>
        <h2 tabIndex={-1}>Buckets</h2>
        <div className="card">
          <button type="button">Details</button>
          <button type="button" disabled={!canWrite}>
            Delete
          </button>
        </div>
        <div className="card">
          <button type="button" disabled={!canWrite}>
            Prioritize
          </button>
        </div>
      </>
    );
  }

  function renderControls() {
    render(
      <LiveAnnouncer>
        <ConnectivityProvider>
          <main>
            <Controls />
          </main>
        </ConnectivityProvider>
      </LiveAnnouncer>,
    );
  }

  it("moves off a control it disables, to the nearest one still enabled", () => {
    renderControls();
    screen.getByRole("button", { name: "Delete" }).focus();
    goOffline();
    expect(screen.getByRole("button", { name: "Delete" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Details" })).toHaveFocus();
  });

  it("goes further out when nothing nearby is enabled: here, the page title", () => {
    renderControls();
    screen.getByRole("button", { name: "Prioritize" }).focus();
    goOffline();
    expect(screen.getByRole("heading", { name: "Buckets" })).toHaveFocus();
  });

  it("leaves focus alone on a control that stays enabled", () => {
    renderControls();
    screen.getByRole("button", { name: "Details" }).focus();
    goOffline();
    expect(screen.getByRole("button", { name: "Details" })).toHaveFocus();
  });

  it("moves it the same way when a cached answer puts the app offline", () => {
    renderControls();
    screen.getByRole("button", { name: "Delete" }).focus();
    act(() => reportResponseSource(EARLIER));
    expect(screen.getByRole("button", { name: "Details" })).toHaveFocus();
  });
});
