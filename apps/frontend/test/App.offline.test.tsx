import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MeResponse, Todo } from "@todo-app/shared";

import App from "../src/App";
import * as api from "../src/lib/api";
import { reportResponseSource } from "../src/lib/connectivity";
import { OFFLINE_SIGN_IN_MESSAGE } from "../src/lib/errors";
import { goOffline, goOnline } from "./offline";

/**
 * The offline mode across the app (Phase 3 T6): the sign-in page's offline
 * text, the banner, Invites, and the reload on reconnect. Each board's write
 * controls are in offlineControls.test.tsx.
 */

vi.mock("../src/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/api")>();
  return {
    ...actual,
    getSession: vi.fn(),
    login: vi.fn(),
    logout: vi.fn(),
    listBuckets: vi.fn(),
    listTodos: vi.fn(),
    listItemSettings: vi.fn(() => Promise.resolve({ settings: [] })),
    listRecipes: vi.fn(),
    listMealPlanEntries: vi.fn(),
    listInvites: vi.fn(),
  };
});

const mocked = vi.mocked(api);

const signedOut: MeResponse = { authenticated: false, user: null, expiresAt: null };
const signedInAdmin: MeResponse = {
  authenticated: true,
  user: { id: "u1", email: "ada@example.com", displayName: "Ada", role: "admin" },
  expiresAt: "2026-12-01T00:00:00.000Z",
  features: { kroger: false, llm: false, receiptPhotos: false, krogerCart: false },
};

const STAMP = "2026-11-01T00:00:00.000Z";
function flagged(id: string, title: string): Todo {
  return {
    id,
    title,
    notes: null,
    bucketId: null,
    status: "active",
    isFlagged: true,
    source: "manual",
    dueDate: null,
    recurrence: null,
    priorityOrder: 0,
    completedAt: null,
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  mocked.logout.mockResolvedValue(undefined);
  mocked.listBuckets.mockResolvedValue({ buckets: [] });
  mocked.listTodos.mockResolvedValue({ todos: [flagged("t1", "Buy stamps")] });
  mocked.listRecipes.mockResolvedValue({ recipes: [] });
  mocked.listMealPlanEntries.mockResolvedValue({ entries: [] });
  mocked.listInvites.mockResolvedValue({ invites: [] });
});

afterEach(() => {
  vi.resetAllMocks();
});

describe("the sign-in page offline", () => {
  it("says so when the session check can't reach the server, rather than 'Unable to check your session'", async () => {
    mocked.getSession.mockRejectedValue(new api.OfflineError());
    render(<App />);
    expect(await screen.findByText(OFFLINE_SIGN_IN_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByText(/Unable to check your session/)).not.toBeInTheDocument();
  });

  it("says the same in the form when a sign-in can't be sent", async () => {
    const user = userEvent.setup();
    mocked.getSession.mockResolvedValue(signedOut);
    mocked.login.mockRejectedValue(new api.OfflineError());
    render(<App />);

    await user.type(await screen.findByLabelText(/^Email/), "ada@example.com");
    await user.type(screen.getByLabelText(/^Password/), "correct horse battery");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByText(OFFLINE_SIGN_IN_MESSAGE)).toHaveFocus();
  });

  it("checks the session again once back online, and signs in with a cookie that's still good", async () => {
    goOffline();
    mocked.getSession.mockRejectedValue(new api.OfflineError());
    render(<App />);
    expect(await screen.findByText(OFFLINE_SIGN_IN_MESSAGE)).toBeInTheDocument();

    mocked.getSession.mockResolvedValue(signedInAdmin);
    goOnline();
    expect(await screen.findByText("Buy stamps")).toBeInTheDocument();
    expect(screen.queryByText(OFFLINE_SIGN_IN_MESSAGE)).not.toBeInTheDocument();
  });

  it("drops the offline text once back online, even signed out", async () => {
    goOffline();
    mocked.getSession.mockRejectedValue(new api.OfflineError());
    render(<App />);
    expect(await screen.findByText(OFFLINE_SIGN_IN_MESSAGE)).toBeInTheDocument();

    mocked.getSession.mockResolvedValue(signedOut);
    goOnline();
    await waitFor(() => expect(screen.queryByText(OFFLINE_SIGN_IN_MESSAGE)).not.toBeInTheDocument());
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeInTheDocument();
  });

  it("says it again if the check once back online can't get through either", async () => {
    goOffline();
    mocked.getSession.mockRejectedValue(new api.OfflineError());
    render(<App />);
    expect(await screen.findByText(OFFLINE_SIGN_IN_MESSAGE)).toBeInTheDocument();

    goOnline();
    await waitFor(() => expect(mocked.getSession).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(OFFLINE_SIGN_IN_MESSAGE)).toBeInTheDocument();
  });

  it("shows no offline banner: the form's error says it", async () => {
    mocked.getSession.mockResolvedValue(signedOut);
    render(<App />);
    await screen.findByRole("heading", { name: "Sign in" });
    goOffline();
    expect(screen.queryByText(/Changes are off until you reconnect/)).not.toBeInTheDocument();
  });
});

describe("the app offline", () => {
  async function renderSignedIn() {
    mocked.getSession.mockResolvedValue(signedInAdmin);
    render(<App />);
    expect(await screen.findByText("Buy stamps")).toBeInTheDocument();
  }

  it("shows the banner while offline, and not after", async () => {
    await renderSignedIn();
    goOffline();
    expect(screen.getByText("You're offline. Changes are off until you reconnect.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+ Add" })).toBeDisabled();
    goOnline();
    expect(screen.queryByText(/You're offline/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+ Add" })).toBeEnabled();
  });

  it("says Invites need a connection, and loads them once back", async () => {
    const user = userEvent.setup();
    await renderSignedIn();
    goOffline();
    await user.click(screen.getByRole("button", { name: "Invites" }));
    expect(await screen.findByText("Invites need a connection.")).toBeInTheDocument();
    expect(mocked.listInvites).not.toHaveBeenCalled();

    goOnline();
    await waitFor(() => expect(mocked.listInvites).toHaveBeenCalledOnce());
    expect(screen.queryByText("Invites need a connection.")).not.toBeInTheDocument();
  });

  it("reloads the lists and the meal plan once back online", async () => {
    await renderSignedIn();
    goOffline();
    mocked.listTodos.mockResolvedValue({ todos: [flagged("t1", "Buy stamps"), flagged("t2", "Post letter")] });
    mocked.listRecipes.mockClear();

    goOnline();

    expect(await screen.findByText("Post letter")).toBeInTheDocument();
    expect(mocked.listRecipes).toHaveBeenCalledOnce();
    expect(mocked.listMealPlanEntries).toHaveBeenCalledTimes(2);
  });

  it("drops an error that only said the app was offline, once back", async () => {
    await renderSignedIn();
    goOffline();
    // A load that failed mid-flight, before the browser noticed.
    mocked.listTodos.mockRejectedValueOnce(new api.OfflineError());
    goOnline();
    expect(await screen.findByText(api.OFFLINE_MESSAGE)).toBeInTheDocument();

    // This time the reload gets through.
    goOffline();
    goOnline();
    expect(screen.queryByText(api.OFFLINE_MESSAGE)).not.toBeInTheDocument();
    expect(await screen.findByText("Buy stamps")).toBeInTheDocument();
  });

  it("signs out once back online if the session shown from the cache has ended on the server", async () => {
    await renderSignedIn();
    goOffline();
    mocked.getSession.mockResolvedValue(signedOut);
    goOnline();
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    // The lists aren't asked for again for a session that's gone.
    expect(mocked.listTodos).toHaveBeenCalledOnce();
  });

  it("reloads after a network answer overtakes a cached one, though React never rendered the offline spell", async () => {
    await renderSignedIn();
    mocked.listTodos.mockResolvedValue({ todos: [flagged("t1", "Buy stamps"), flagged("t2", "Post letter")] });
    act(() => {
      reportResponseSource("2026-11-19T09:00:00.000Z");
      reportResponseSource(null);
    });
    expect(await screen.findByText("Post letter")).toBeInTheDocument();
  });

  it("keeps Log out disabled offline: it couldn't end the session on the server", async () => {
    await renderSignedIn();
    goOffline();
    expect(screen.getByRole("button", { name: "Log out" })).toBeDisabled();
    await act(async () => {});
    expect(mocked.logout).not.toHaveBeenCalled();
  });
});
