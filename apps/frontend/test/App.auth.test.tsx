import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MeResponse, User } from "@todo-app/shared";

import App from "../src/App";
import * as api from "../src/lib/api";
import { expectEveryFieldNamed } from "./fields";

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
    getInviteStatus: vi.fn(),
  };
});

const mocked = vi.mocked(api);

const signedOut: MeResponse = { authenticated: false, user: null, expiresAt: null };

function signedInAs(role: User["role"]): MeResponse {
  return {
    authenticated: true,
    user: { id: "u1", email: "ada@example.com", displayName: "Ada", role },
    expiresAt: "2026-12-01T00:00:00.000Z",
    features: { kroger: false, llm: false, receiptPhotos: false, krogerCart: false },
  };
}

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  mocked.logout.mockResolvedValue(undefined);
  mocked.listBuckets.mockResolvedValue({ buckets: [] });
  mocked.listTodos.mockResolvedValue({ todos: [] });
  mocked.listRecipes.mockResolvedValue({ recipes: [] });
  mocked.listMealPlanEntries.mockResolvedValue({ entries: [] });
  mocked.listInvites.mockResolvedValue({ invites: [] });
});

afterEach(() => {
  vi.resetAllMocks();
});

describe("login", () => {
  it("signs in with email and password and shows the app", async () => {
    const user = userEvent.setup();
    mocked.getSession.mockResolvedValue(signedOut);
    mocked.login.mockResolvedValue(signedInAs("member"));
    render(<App />);

    await user.type(await screen.findByLabelText(/^Email/), "ada@example.com");
    await user.type(screen.getByLabelText(/^Password/), "correct horse battery");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(mocked.login).toHaveBeenCalledWith({ email: "ada@example.com", password: "correct horse battery" });
    expect(await screen.findByText("Signed in as Ada")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Sign in" })).not.toBeInTheDocument();
  });

  it("shows the backend's generic message on failure, focuses it, and clears the password", async () => {
    const user = userEvent.setup();
    mocked.getSession.mockResolvedValue(signedOut);
    mocked.login.mockRejectedValue(new api.ApiError(401, "Invalid email or password"));
    render(<App />);

    await user.type(await screen.findByLabelText(/^Email/), "ada@example.com");
    await user.type(screen.getByLabelText(/^Password/), "wrong password!");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    const error = await screen.findByText("Invalid email or password");
    expect(error).toHaveFocus();
    expect(screen.getByLabelText(/^Password/)).toHaveValue("");
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeInTheDocument();
  });

  it("flags empty fields without calling the API and focuses the first one", async () => {
    const user = userEvent.setup();
    mocked.getSession.mockResolvedValue(signedOut);
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Sign in" }));

    const email = screen.getByLabelText(/^Email/);
    expect(email).toHaveFocus();
    expect(email).toHaveAttribute("aria-invalid", "true");
    expect(email).toHaveAccessibleDescription("Enter your email address");
    expect(screen.getByLabelText(/^Password/)).toHaveAccessibleDescription("Enter your password");
    expect(mocked.login).not.toHaveBeenCalled();
  });

  it("names both fields, marks them required, and marks the form busy while signing in", async () => {
    const user = userEvent.setup();
    mocked.getSession.mockResolvedValue(signedOut);
    let finish: (session: MeResponse) => void = () => {};
    mocked.login.mockImplementation(() => new Promise<MeResponse>((resolve) => (finish = resolve)));
    render(<App />);

    const email = await screen.findByRole("textbox", { name: "Email" });
    expect(email).toBeRequired();
    expect(screen.getByLabelText(/^Password/)).toBeRequired();
    expectEveryFieldNamed();

    await user.type(email, "ada@example.com");
    await user.type(screen.getByLabelText(/^Password/), "correct horse battery{Enter}");
    expect(screen.getByRole("form", { name: "Sign in" })).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "Signing in…" })).toBeDisabled();

    await act(async () => {
      finish(signedInAs("member"));
      await Promise.resolve();
    });
    expect(await screen.findByText("Signed in as Ada")).toBeInTheDocument();
  });

  it("returns to the sign-in form after logging out", async () => {
    const user = userEvent.setup();
    mocked.getSession.mockResolvedValue(signedInAs("member"));
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Log out" }));

    expect(mocked.logout).toHaveBeenCalled();
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
  });
});

describe("invites screen visibility", () => {
  it("shows the Invites view to an admin", async () => {
    const user = userEvent.setup();
    mocked.getSession.mockResolvedValue(signedInAs("admin"));
    render(<App />);

    await user.click(await screen.findByRole("button", { name: /Invites/ }));

    expect(await screen.findByRole("button", { name: "Create invite" })).toBeInTheDocument();
    expect(mocked.listInvites).toHaveBeenCalled();
  });

  it("hides it from a member", async () => {
    mocked.getSession.mockResolvedValue(signedInAs("member"));
    render(<App />);

    expect(await screen.findByText("Signed in as Ada")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Invites/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create invite" })).not.toBeInTheDocument();
    expect(mocked.listInvites).not.toHaveBeenCalled();
  });

  it("doesn't carry an admin's Invites view over to the next user", async () => {
    const user = userEvent.setup();
    mocked.getSession.mockResolvedValue(signedInAs("admin"));
    mocked.login.mockResolvedValue(signedInAs("member"));
    render(<App />);

    await user.click(await screen.findByRole("button", { name: /Invites/ }));
    await user.click(screen.getByRole("button", { name: "Log out" }));
    await user.type(await screen.findByLabelText(/^Email/), "bob@example.com");
    await user.type(screen.getByLabelText(/^Password/), "a long password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("heading", { name: "Priorities" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create invite" })).not.toBeInTheDocument();
  });
});

describe("/signup path", () => {
  it("shows the signup page when signed out", async () => {
    window.history.replaceState(null, "", "/signup");
    mocked.getSession.mockResolvedValue(signedOut);
    mocked.getInviteStatus.mockResolvedValue({ valid: true });
    render(<App inviteToken="tok" />);

    expect(await screen.findByRole("heading", { name: "Create your account" })).toBeInTheDocument();
    expect(mocked.getInviteStatus).toHaveBeenCalledWith("tok");
  });

  it("asks a signed-in user to log out first, then shows the signup page", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/signup");
    mocked.getSession.mockResolvedValue(signedInAs("admin"));
    mocked.getInviteStatus.mockResolvedValue({ valid: true });
    render(<App inviteToken="tok" />);

    expect(await screen.findByRole("heading", { name: "You're already signed in" })).toBeInTheDocument();
    expect(mocked.getInviteStatus).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Log out" }));

    expect(await screen.findByRole("heading", { name: "Create your account" })).toBeInTheDocument();
    await waitFor(() => expect(mocked.getInviteStatus).toHaveBeenCalledWith("tok"));
  });

  it("shows the signup page on /signup/ too", async () => {
    window.history.replaceState(null, "", "/signup/");
    mocked.getSession.mockResolvedValue(signedOut);
    mocked.getInviteStatus.mockResolvedValue({ valid: true });
    render(<App inviteToken="tok" />);

    expect(await screen.findByRole("heading", { name: "Create your account" })).toBeInTheDocument();
  });

  it("takes a new invite pasted into an open tab (fragment-only change)", async () => {
    window.history.replaceState(null, "", "/signup");
    mocked.getSession.mockResolvedValue(signedOut);
    mocked.getInviteStatus.mockImplementation((token) =>
      Promise.resolve(token === "old" ? { valid: false, reason: "expired" } : { valid: true }),
    );
    render(<App inviteToken="old" />);
    expect(await screen.findByRole("heading", { name: "This invite has expired" })).toBeInTheDocument();

    act(() => {
      window.history.replaceState(null, "", "/signup#invite=new");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });

    expect(await screen.findByRole("heading", { name: "Create your account" })).toBeInTheDocument();
    expect(mocked.getInviteStatus).toHaveBeenLastCalledWith("new");
    expect(window.location.hash).toBe("");
  });

  it("drops the old invite when a blank invite link is pasted", async () => {
    window.history.replaceState(null, "", "/signup");
    mocked.getSession.mockResolvedValue(signedOut);
    mocked.getInviteStatus.mockResolvedValue({ valid: true });
    render(<App inviteToken="old" />);
    expect(await screen.findByRole("heading", { name: "Create your account" })).toBeInTheDocument();

    act(() => {
      window.history.replaceState(null, "", "/signup#invite=%20");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });

    expect(await screen.findByRole("heading", { name: "You need an invite to sign up" })).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Password/)).not.toBeInTheDocument();
    expect(window.location.hash).toBe("");
  });

  it("keeps the invite on a hashchange without an invite parameter", async () => {
    window.history.replaceState(null, "", "/signup");
    mocked.getSession.mockResolvedValue(signedOut);
    mocked.getInviteStatus.mockResolvedValue({ valid: true });
    render(<App inviteToken="tok" />);
    expect(await screen.findByRole("heading", { name: "Create your account" })).toBeInTheDocument();

    act(() => {
      window.history.replaceState(null, "", "/signup#section");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });

    expect(screen.getByRole("heading", { name: "Create your account" })).toBeInTheDocument();
    expect(mocked.getInviteStatus).toHaveBeenCalledTimes(1);
  });
});

describe("logout", () => {
  it("doesn't carry an app error onto the sign-in form", async () => {
    const user = userEvent.setup();
    mocked.getSession.mockResolvedValue(signedInAs("member"));
    mocked.listTodos.mockRejectedValue(new Error("Unable to load tasks"));
    render(<App />);

    expect(await screen.findByText("Unable to load tasks")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Log out" }));

    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.queryByText("Unable to load tasks")).not.toBeInTheDocument();
  });
});
