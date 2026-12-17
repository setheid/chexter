import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MeResponse } from "@todo-app/shared";

import App from "../src/App";
import * as api from "../src/lib/api";
import * as serviceWorker from "../src/lib/serviceWorker";

// The update flag as the real store keeps it, with a way to raise it.
const store = vi.hoisted(() => {
  let waiting = false;
  const listeners = new Set<() => void>();
  return {
    isUpdateWaiting: () => waiting,
    subscribeToUpdate: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next: boolean) {
      waiting = next;
      listeners.forEach((listener) => listener());
    },
  };
});

vi.mock("../src/lib/serviceWorker", () => ({
  isUpdateWaiting: store.isUpdateWaiting,
  subscribeToUpdate: store.subscribeToUpdate,
  applyUpdate: vi.fn(() => Promise.resolve()),
  setServiceWorkerSession: vi.fn(() => Promise.resolve()),
}));

vi.mock("../src/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/api")>();
  return {
    ...actual,
    getSession: vi.fn(),
    login: vi.fn(),
    listBuckets: vi.fn(),
    listTodos: vi.fn(),
    listItemSettings: vi.fn(() => Promise.resolve({ settings: [] })),
    listRecipes: vi.fn(),
    listMealPlanEntries: vi.fn(),
  };
});

const mocked = vi.mocked(api);

const signedOut: MeResponse = { authenticated: false, user: null, expiresAt: null };
const signedIn: MeResponse = {
  authenticated: true,
  user: { id: "u1", email: "ada@example.com", displayName: "Ada", role: "member" },
  expiresAt: "2026-12-01T00:00:00.000Z",
  features: { kroger: false, llm: false, receiptPhotos: false, krogerCart: false },
};

/** Every text the app-wide live region shows from now on. */
function recordAnnouncements(): string[] {
  const region = screen.getByTestId("announcer");
  const seen: string[] = [];
  new MutationObserver(() => {
    if (region.textContent) seen.push(region.textContent);
  }).observe(region, { childList: true, characterData: true, subtree: true });
  return seen;
}

/** Waits past "Checking session…" to the signed-in app, and returns its main. */
async function appShown(): Promise<HTMLElement> {
  await screen.findByRole("heading", { name: "Priorities", level: 2 });
  return screen.getByRole("main");
}

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  mocked.listBuckets.mockResolvedValue({ buckets: [] });
  mocked.listTodos.mockResolvedValue({ todos: [] });
  mocked.listRecipes.mockResolvedValue({ recipes: [] });
  mocked.listMealPlanEntries.mockResolvedValue({ entries: [] });
});

afterEach(() => {
  act(() => store.set(false));
  vi.clearAllMocks();
});

const message = "A new version of Chexter is ready.";

describe("update bar", () => {
  it("isn't there until a new version is waiting", async () => {
    mocked.getSession.mockResolvedValue(signedIn);
    render(<App />);
    await appShown();
    expect(screen.queryByText(message)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reload" })).not.toBeInTheDocument();
  });

  it("appears at the top of main, and Reload applies the update", async () => {
    const user = userEvent.setup();
    mocked.getSession.mockResolvedValue(signedIn);
    render(<App />);
    const main = await appShown();

    act(() => store.set(true));
    const bar = within(main).getByText(message).parentElement!;
    expect(main.firstElementChild).toBe(bar);

    await user.click(within(bar).getByRole("button", { name: "Reload" }));
    expect(serviceWorker.applyUpdate).toHaveBeenCalledTimes(1);
  });

  it("shows on the sign-in page too, inside the card", async () => {
    mocked.getSession.mockResolvedValue(signedOut);
    store.set(true);
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(within(screen.getByRole("main")).getByText(message)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
  });

  it("isn't a live region or an alert of its own, and has no close button", async () => {
    mocked.getSession.mockResolvedValue(signedIn);
    render(<App />);
    const main = await appShown();
    act(() => store.set(true));
    const bar = within(main).getByText(message).parentElement!;
    expect(bar).not.toHaveAttribute("role");
    expect(bar).not.toHaveAttribute("aria-live");
    expect(
      within(bar)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Reload"]);
  });

  it('says "Update available" once, even when the bar moves from the sign-in card to the app', async () => {
    const user = userEvent.setup();
    mocked.getSession.mockResolvedValue(signedOut);
    mocked.login.mockResolvedValue(signedIn);
    render(<App />);
    await screen.findByRole("heading", { name: "Sign in" });
    const announcements = recordAnnouncements();

    act(() => store.set(true));
    await waitFor(() => expect(announcements).toEqual(["Update available"]));

    await user.type(screen.getByLabelText(/^Email/), "ada@example.com");
    await user.type(screen.getByLabelText(/^Password/), "correct horse battery");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByText("Signed in as Ada");
    expect(within(screen.getByRole("main")).getByText(message)).toBeInTheDocument();

    // Whatever the sign-in itself says, the update isn't said again.
    expect(announcements.filter((text) => text === "Update available")).toHaveLength(1);
  });
});
