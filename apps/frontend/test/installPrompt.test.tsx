import { act, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as InstallAppButtonModule from "../src/components/InstallAppButton";
import type * as LiveAnnouncerModule from "../src/components/LiveAnnouncer";
import type * as UseInstallPromptModule from "../src/hooks/useInstallPrompt";
import type * as InstallPromptModule from "../src/lib/installPrompt";

/**
 * The install affordance (Phase 3 T5): which state each browser is in, and
 * the sidebar's Install app button in each. The prompt and the deferred event
 * live in module state, so each test gets fresh modules. Focus return from
 * the iOS dialog is the browser's, so e2e/pwa/install.spec.ts covers it.
 */

let lib: typeof InstallPromptModule;
let hook: typeof UseInstallPromptModule;
let button: typeof InstallAppButtonModule;
let announcer: typeof LiveAnnouncerModule;
let stopListening: () => void;

/** What the stubbed `(display-mode: standalone)` answers. */
let displayStandalone = false;

/**
 * `matchMedia`, which jsdom doesn't have. The module makes its query list
 * once, when it starts listening, so this goes in before that and reads
 * `displayStandalone` each time.
 */
function stubMatchMedia() {
  displayStandalone = false;
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      get matches() {
        return displayStandalone && query === "(display-mode: standalone)";
      },
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
}

function stubDisplayMode(standalone: boolean) {
  displayStandalone = standalone;
}

/** iOS Safari's `navigator.standalone`: present (false) in the browser, true in the installed app. */
function stubNavigatorStandalone(value: boolean) {
  Object.defineProperty(navigator, "standalone", { configurable: true, value });
}

const UA = {
  iphoneSafari:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  // iPadOS Safari asks for desktop sites, so it says Macintosh; only the touch points tell it from a Mac.
  ipadSafari:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  macSafari:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  iphoneChrome:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
  iphoneEdge:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 EdgiOS/131.0.2903.68 Mobile/15E148 Safari/605.1.15",
  // An in-app web view (Gmail, Instagram…): WebKit, but no Safari.
  iphoneInAppWebView:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
};

/** A WebKit browser with `navigator.standalone` (false: not installed), this user agent and touch points. */
function stubWebKit(userAgent: string, maxTouchPoints = 5) {
  stubNavigatorStandalone(false);
  Object.defineProperty(navigator, "userAgent", { configurable: true, value: userAgent });
  Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: maxTouchPoints });
}

/** iOS Safari, not installed. */
function stubIosSafari() {
  stubWebKit(UA.iphoneSafari);
}

/** Chromium's install offer, with a `prompt()` the user answers with `outcome`. */
function offerInstall(outcome: "accepted" | "dismissed" = "dismissed") {
  const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
    prompt: vi.fn(() => Promise.resolve()),
    userChoice: Promise.resolve({ outcome, platform: "web" }),
  });
  act(() => {
    window.dispatchEvent(event);
  });
  return event;
}

beforeEach(async () => {
  vi.resetModules();
  lib = await import("../src/lib/installPrompt");
  hook = await import("../src/hooks/useInstallPrompt");
  button = await import("../src/components/InstallAppButton");
  announcer = await import("../src/components/LiveAnnouncer");
  stubMatchMedia();
  stopListening = lib.listenForInstallPrompt();
});

afterEach(() => {
  stopListening();
  vi.unstubAllGlobals();
  for (const property of ["standalone", "userAgent", "maxTouchPoints"]) {
    Reflect.deleteProperty(navigator, property);
  }
});

function renderState() {
  return renderHook(() => hook.useInstallPrompt());
}

describe("useInstallPrompt", () => {
  it("is \"unavailable\" where the browser hasn't offered and isn't iOS Safari (Firefox desktop)", () => {
    stubDisplayMode(false);
    expect(renderState().result.current).toBe("unavailable");
  });

  it('is "prompt" once Chromium offers, and keeps Chromium\'s own banner from showing', () => {
    stubDisplayMode(false);
    const { result } = renderState();
    const event = offerInstall();

    expect(result.current).toBe("prompt");
    expect(event.defaultPrevented).toBe(true);
  });

  // One user agent per test: the module works out "is this iOS Safari" once.
  it.each([
    ["iPhone", UA.iphoneSafari],
    ["iPad", UA.ipadSafari],
  ])('is "ios" in Safari on %s, which has navigator.standalone but no prompt', (_name, userAgent) => {
    stubDisplayMode(false);
    stubWebKit(userAgent, 5);
    expect(renderState().result.current).toBe("ios");
  });

  it.each([
    ["Safari on a Mac, whose Add to Dock the iOS steps don't describe", UA.macSafari, 0],
    ["Chrome on iOS", UA.iphoneChrome, 5],
    ["Edge on iOS", UA.iphoneEdge, 5],
    ["an in-app web view on iOS", UA.iphoneInAppWebView, 5],
  ])('is "unavailable" in %s, though it has navigator.standalone', (_name, userAgent, maxTouchPoints) => {
    stubDisplayMode(false);
    stubWebKit(userAgent, maxTouchPoints);
    expect(renderState().result.current).toBe("unavailable");
  });

  it('is "installed" when running standalone', () => {
    stubDisplayMode(true);
    expect(renderState().result.current).toBe("installed");
  });

  it('is "installed" in the iOS home-screen app', () => {
    stubDisplayMode(false);
    stubNavigatorStandalone(true);
    expect(renderState().result.current).toBe("installed");
  });

  it('is "installed" once the app is installed from this page', () => {
    stubDisplayMode(false);
    const { result } = renderState();
    offerInstall();
    act(() => {
      window.dispatchEvent(new Event("appinstalled"));
    });
    expect(result.current).toBe("installed");
  });

  it('is "prompt" again when Chromium offers after an install from this page (the app was uninstalled)', () => {
    stubDisplayMode(false);
    const { result } = renderState();
    offerInstall();
    act(() => {
      window.dispatchEvent(new Event("appinstalled"));
    });
    expect(result.current).toBe("installed");

    offerInstall();
    expect(result.current).toBe("prompt");
  });

  it("shows the prompt once when asked twice while it is up (a double click)", async () => {
    stubDisplayMode(false);
    const { result } = renderState();
    let answer: (choice: { outcome: "accepted" | "dismissed" }) => void = () => {};
    const event = offerInstall();
    Object.defineProperty(event, "userChoice", {
      value: new Promise((resolve) => {
        answer = resolve;
      }),
    });

    let first: Promise<string | null> = Promise.resolve(null);
    let second: string | null = "not called";
    await act(async () => {
      first = lib.promptInstall();
      second = await lib.promptInstall();
    });
    expect(second).toBeNull();
    expect(event.prompt).toHaveBeenCalledTimes(1);
    expect(result.current).toBe("unavailable");

    answer({ outcome: "dismissed" });
    await expect(first).resolves.toBe("dismissed");
  });

  it('uses the prompt once: after an answer the state leaves "prompt"', async () => {
    stubDisplayMode(false);
    const { result } = renderState();
    const event = offerInstall("dismissed");

    let outcome: string | null = null;
    await act(async () => {
      outcome = await lib.promptInstall();
    });

    expect(event.prompt).toHaveBeenCalledTimes(1);
    expect(outcome).toBe("dismissed");
    expect(result.current).toBe("unavailable");
    await expect(lib.promptInstall()).resolves.toBeNull();
  });
});

describe("Install app button", () => {
  function renderButton(onFocusLost = vi.fn()) {
    render(
      <announcer.LiveAnnouncer>
        <button.InstallAppButton onFocusLost={onFocusLost} />
      </announcer.LiveAnnouncer>,
    );
    return { onFocusLost };
  }

  it("isn't there when installing isn't possible from here, or the app is installed", () => {
    stubDisplayMode(false);
    renderButton();
    expect(screen.queryByRole("button", { name: "Install app" })).not.toBeInTheDocument();
  });

  it("isn't there in the installed app", () => {
    stubDisplayMode(false);
    stubNavigatorStandalone(true);
    renderButton();
    expect(screen.queryByRole("button", { name: "Install app" })).not.toBeInTheDocument();
  });

  it("shows Chromium's prompt; a dismissal says nothing, and focus moves on", async () => {
    const user = userEvent.setup();
    stubDisplayMode(false);
    const { onFocusLost } = renderButton();
    const event = offerInstall("dismissed");

    await user.click(screen.getByRole("button", { name: "Install app" }));

    expect(event.prompt).toHaveBeenCalledTimes(1);
    expect(onFocusLost).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Install app" })).not.toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, announcer.ANNOUNCE_DELAY_MS + 50));
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("passes focus on when the prompt fails, and when an install from the browser's menu removes it", async () => {
    const user = userEvent.setup();
    stubDisplayMode(false);
    const { onFocusLost } = renderButton();
    const event = offerInstall();
    event.prompt.mockRejectedValueOnce(new DOMException("Already shown", "InvalidStateError"));

    await user.click(screen.getByRole("button", { name: "Install app" }));

    expect(screen.queryByRole("button", { name: "Install app" })).not.toBeInTheDocument();
    expect(onFocusLost).toHaveBeenCalledTimes(1);

    offerInstall();
    screen.getByRole("button", { name: "Install app" }).focus();
    act(() => {
      window.dispatchEvent(new Event("appinstalled"));
    });

    expect(screen.queryByRole("button", { name: "Install app" })).not.toBeInTheDocument();
    expect(onFocusLost).toHaveBeenCalledTimes(2);
  });

  it("leaves focus alone when the button goes without it", () => {
    stubDisplayMode(false);
    const { onFocusLost } = renderButton();
    offerInstall();
    act(() => {
      window.dispatchEvent(new Event("appinstalled"));
    });

    expect(onFocusLost).not.toHaveBeenCalled();
  });

  it('says "App installed" once the install happens', async () => {
    const user = userEvent.setup();
    stubDisplayMode(false);
    renderButton();
    offerInstall("accepted");

    await user.click(screen.getByRole("button", { name: "Install app" }));
    act(() => {
      window.dispatchEvent(new Event("appinstalled"));
    });

    // Generous: the announcer waits before writing, and a loaded CI runner is slow.
    expect(await screen.findByText("App installed", {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Install app" })).not.toBeInTheDocument();
  });

  it("doesn't announce anything when the page opens as the installed app", async () => {
    stubDisplayMode(true);
    renderButton();
    await new Promise((resolve) => setTimeout(resolve, announcer.ANNOUNCE_DELAY_MS + 50));
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("on iOS, opens the Install Chexter steps, which close with Got it", async () => {
    const user = userEvent.setup();
    stubDisplayMode(false);
    stubIosSafari();
    renderButton();

    await user.click(screen.getByRole("button", { name: "Install app" }));

    const dialog = screen.getByRole("dialog", { name: "Install Chexter" });
    expect(dialog).toHaveTextContent("Add to Home Screen");
    expect(dialog).toHaveTextContent("its own sign-in, separate from Safari's");
    await user.click(screen.getByRole("button", { name: "Got it" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
