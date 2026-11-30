import { act, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Bucket } from "@todo-app/shared";

import { LiveAnnouncer } from "../src/components/LiveAnnouncer";
import { Sidebar } from "../src/components/Sidebar";
import { useFocusOnChange } from "../src/hooks/useFocusOnChange";
import { focusNearest } from "../src/lib/focus";
import { listenForInstallPrompt } from "../src/lib/installPrompt";
import { goOffline } from "./offline";

describe("focusNearest", () => {
  it("focuses the target when it can take focus", () => {
    render(
      <div>
        <button type="button">Edit</button>
        <button type="button">Delete</button>
      </div>,
    );
    expect(focusNearest(screen.getByRole("button", { name: "Delete" }))).toBe(true);
    expect(screen.getByRole("button", { name: "Delete" })).toHaveFocus();
  });

  it("otherwise the first enabled control in its nearest container that has one", () => {
    render(
      <main>
        <h2 tabIndex={-1}>Buckets</h2>
        <div>
          <button type="button" disabled>
            Prioritize
          </button>
          <button type="button">Details</button>
          <button type="button" disabled>
            Delete
          </button>
        </div>
      </main>,
    );
    focusNearest(screen.getByRole("button", { name: "Delete" }));
    expect(screen.getByRole("button", { name: "Details" })).toHaveFocus();
  });

  it("skips what's on its way out, and what isn't shown", () => {
    render(
      <aside>
        <dialog>
          <button type="button">Got it</button>
        </dialog>
        <button type="button">Priorities</button>
        <div>
          <button type="button">Install app</button>
          <button type="button" disabled>
            Log out
          </button>
        </div>
      </aside>,
    );
    focusNearest(screen.getByRole("button", { name: "Log out" }), screen.getByRole("button", { name: "Install app" }));
    expect(screen.getByRole("button", { name: "Priorities" })).toHaveFocus();
  });
});

describe("the sidebar's Install app, removed with focus", () => {
  let stopListening = () => {};
  afterEach(() => {
    stopListening();
    vi.unstubAllGlobals();
  });

  const bucket: Bucket = {
    id: "b1",
    name: "Errands",
    type: "general",
    color: "#F97316",
    sortOrder: 0,
    archivedAt: null,
    system: null,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
  };

  function renderWithInstallOffer() {
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
    stopListening = listenForInstallPrompt();
    render(
      <LiveAnnouncer>
        <Sidebar
          view="priorities"
          selectedBucketId={null}
          groupedByBucket={[{ bucket, todos: [] }]}
          onViewChange={vi.fn()}
          onSelectBucket={vi.fn()}
          onCreateBucket={vi.fn().mockResolvedValue(null)}
          onLogout={vi.fn().mockResolvedValue(undefined)}
          userName="Ada"
          isAdmin={false}
          isMenuOpen={false}
          onCloseMenu={vi.fn()}
        />
      </LiveAnnouncer>,
    );
    act(() => {
      window.dispatchEvent(
        Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
          prompt: vi.fn(() => Promise.resolve()),
          userChoice: Promise.resolve({ outcome: "dismissed", platform: "web" }),
        }),
      );
    });
    screen.getByRole("button", { name: "Install app" }).focus();
  }

  it("passes focus to Log out", () => {
    renderWithInstallOffer();
    act(() => {
      window.dispatchEvent(new Event("appinstalled"));
    });
    expect(screen.getByRole("button", { name: "Log out" })).toHaveFocus();
  });

  it("offline, where Log out is disabled, to the nearest control that isn't", () => {
    renderWithInstallOffer();
    goOffline();
    act(() => {
      window.dispatchEvent(new Event("appinstalled"));
    });
    expect(screen.queryByRole("button", { name: "Install app" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Priorities" })).toHaveFocus();
  });
});

describe("useFocusOnChange", () => {
  function Page({ page }: { page: string }) {
    const titleRef = useRef<HTMLHeadingElement>(null);
    useFocusOnChange(page, titleRef);
    return (
      <>
        <button type="button">Menu</button>
        <h2 ref={titleRef} tabIndex={-1}>
          {page}
        </h2>
      </>
    );
  }

  /** A stylesheet still loading, as a lazy screen's is; and the title refusing focus meanwhile, as mobile WebKit does. */
  function loadingStylesheet() {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "/assets/screen.css";
    document.head.append(link);
    const refuse = vi.spyOn(HTMLElement.prototype, "focus").mockImplementationOnce(() => {});
    return {
      async load() {
        refuse.mockRestore();
        await act(async () => {
          link.dispatchEvent(new Event("load"));
          await Promise.resolve();
        });
        link.remove();
      },
    };
  }

  it("moves focus to the title when the page changes", () => {
    const { rerender } = render(<Page page="Priorities" />);
    rerender(<Page page="Purchase history" />);
    expect(screen.getByRole("heading", { name: "Purchase history" })).toHaveFocus();
  });

  it("tries again once a loading stylesheet has loaded, when focus was refused", async () => {
    const { rerender } = render(<Page page="Priorities" />);
    const sheet = loadingStylesheet();
    rerender(<Page page="Purchase history" />);
    expect(screen.getByRole("heading", { name: "Purchase history" })).not.toHaveFocus();

    await sheet.load();
    expect(screen.getByRole("heading", { name: "Purchase history" })).toHaveFocus();
  });

  it("leaves focus that moved meanwhile where it is", async () => {
    const { rerender } = render(<Page page="Priorities" />);
    const sheet = loadingStylesheet();
    rerender(<Page page="Purchase history" />);
    screen.getByRole("button", { name: "Menu" }).focus();

    await sheet.load();
    expect(screen.getByRole("button", { name: "Menu" })).toHaveFocus();
  });
});
