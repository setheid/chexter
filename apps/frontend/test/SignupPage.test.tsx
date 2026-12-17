import { StrictMode } from "react";

import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { MeResponse } from "@todo-app/shared";

import { SignupPage } from "../src/components/SignupPage";
import * as api from "../src/lib/api";
import { expectEveryFieldNamed } from "./fields";

vi.mock("../src/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/api")>();
  return { ...actual, getInviteStatus: vi.fn(), signup: vi.fn() };
});

const mocked = vi.mocked(api);

const session: MeResponse = {
  authenticated: true,
  user: { id: "u2", email: "friend@example.com", displayName: "Friend", role: "member" },
  expiresAt: "2026-12-01T00:00:00.000Z",
  features: { kroger: false, llm: false, receiptPhotos: false, krogerCart: false },
};

function renderSignup(inviteToken: string | null = "invite-token") {
  const onSignedUp = vi.fn();
  render(<SignupPage inviteToken={inviteToken} onSignedUp={onSignedUp} />);
  return { onSignedUp };
}

async function fillForm(user: ReturnType<typeof userEvent.setup>, password = "twelve chars!") {
  await user.type(screen.getByLabelText(/^Email/), " Friend@Example.com ");
  await user.type(screen.getByLabelText(/^Display name/), "Friend");
  await user.type(screen.getByLabelText(/^Password/), password);
}

afterEach(() => {
  vi.resetAllMocks();
});

describe("SignupPage invite states", () => {
  it("checks the token in a POST body and shows the form for a valid invite", async () => {
    mocked.getInviteStatus.mockResolvedValue({ valid: true });
    renderSignup();

    expect(screen.getByText("Checking your invite…")).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Create your account" })).toBeInTheDocument();
    expect(mocked.getInviteStatus).toHaveBeenCalledWith("invite-token");
    expect(screen.getByLabelText(/^Password/)).toHaveAccessibleDescription("At least 12 characters.");
  });

  it.each([
    ["used", "This invite has already been used"],
    ["expired", "This invite has expired"],
    ["revoked", "This invite was cancelled"],
    ["unknown", "We couldn't find this invite"],
  ] as const)("shows a distinct screen for a %s invite", async (reason, title) => {
    mocked.getInviteStatus.mockResolvedValue({ valid: false, reason });
    renderSignup();

    expect(await screen.findByRole("heading", { name: title })).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Password/)).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to sign in" })).toHaveAttribute("href", "/");
  });

  it("explains invites are needed when there is no token, without calling the API", () => {
    renderSignup(null);

    expect(screen.getByRole("heading", { name: "You need an invite to sign up" })).toBeInTheDocument();
    expect(mocked.getInviteStatus).not.toHaveBeenCalled();
  });

  it("says signups are closed when the backend has them switched off (404)", async () => {
    mocked.getInviteStatus.mockRejectedValue(new api.ApiError(404, "Route POST:/auth/invite-status not found"));
    renderSignup();

    expect(await screen.findByRole("heading", { name: "Signups are closed right now" })).toBeInTheDocument();
  });

  it("offers a retry when the status check fails", async () => {
    const user = userEvent.setup();
    mocked.getInviteStatus.mockRejectedValueOnce(new Error("Failed to fetch")).mockResolvedValueOnce({ valid: true });
    renderSignup();

    expect(await screen.findByRole("heading", { name: "We couldn't check your invite" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByRole("heading", { name: "Create your account" })).toBeInTheDocument();
  });
});

describe("SignupPage form", () => {
  it("names every field, marks them required, and marks the form busy while creating the account", async () => {
    const user = userEvent.setup();
    mocked.getInviteStatus.mockResolvedValue({ valid: true });
    let finish: (value: MeResponse) => void = () => {};
    mocked.signup.mockImplementation(() => new Promise<MeResponse>((resolve) => (finish = resolve)));
    renderSignup();
    await screen.findByRole("heading", { name: "Create your account" });

    for (const name of ["Email", "Display name"]) {
      expect(screen.getByRole("textbox", { name })).toBeRequired();
    }
    expect(screen.getByLabelText(/^Password/)).toBeRequired();
    expectEveryFieldNamed();

    await fillForm(user, "a long enough password");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(screen.getByRole("form", { name: "Create your account" })).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "Creating account…" })).toBeDisabled();

    await act(async () => {
      finish(session);
      await Promise.resolve();
    });
    expect(screen.getByRole("form", { name: "Create your account" })).not.toHaveAttribute("aria-busy");
  });

  it("submits the normalized details with the in-memory token", async () => {
    const user = userEvent.setup();
    mocked.getInviteStatus.mockResolvedValue({ valid: true });
    mocked.signup.mockResolvedValue(session);
    const { onSignedUp } = renderSignup();

    await screen.findByRole("heading", { name: "Create your account" });
    await fillForm(user);
    await user.click(screen.getByRole("button", { name: "Create account" }));

    expect(mocked.signup).toHaveBeenCalledWith({
      inviteToken: "invite-token",
      email: "friend@example.com",
      displayName: "Friend",
      password: "twelve chars!",
    });
    expect(onSignedUp).toHaveBeenCalledWith(session);
  });

  it("enforces the 12-character rule before calling the API and focuses the field", async () => {
    const user = userEvent.setup();
    mocked.getInviteStatus.mockResolvedValue({ valid: true });
    renderSignup();

    await screen.findByRole("heading", { name: "Create your account" });
    await fillForm(user, "elevenchars");
    await user.click(screen.getByRole("button", { name: "Create account" }));

    const password = screen.getByLabelText(/^Password/);
    expect(password).toHaveFocus();
    expect(password).toHaveAttribute("aria-invalid", "true");
    expect(password).toHaveAccessibleDescription("Password must be at least 12 characters At least 12 characters.");
    expect(mocked.signup).not.toHaveBeenCalled();
  });

  it("focuses the first invalid field when several are wrong", async () => {
    const user = userEvent.setup();
    mocked.getInviteStatus.mockResolvedValue({ valid: true });
    renderSignup();

    await screen.findByRole("heading", { name: "Create your account" });
    await user.type(screen.getByLabelText(/^Email/), "not-an-email");
    await user.click(screen.getByRole("button", { name: "Create account" }));

    expect(screen.getByLabelText(/^Email/)).toHaveFocus();
    expect(screen.getByLabelText(/^Email/)).toHaveAccessibleDescription(
      "Enter a valid email address, like name@example.com",
    );
    expect(screen.getByLabelText(/^Display name/)).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText(/^Password/)).toHaveAttribute("aria-invalid", "true");
  });

  it("puts a duplicate-email error on the email field and keeps the form", async () => {
    const user = userEvent.setup();
    mocked.getInviteStatus.mockResolvedValue({ valid: true });
    mocked.signup.mockRejectedValue(new api.ApiError(409, "That email is already in use"));
    renderSignup();

    await screen.findByRole("heading", { name: "Create your account" });
    await fillForm(user);
    await user.click(screen.getByRole("button", { name: "Create account" }));

    const email = await screen.findByLabelText(/^Email/);
    expect(email).toHaveFocus();
    expect(email).toHaveAccessibleDescription("That email is already in use");
  });

  it("switches to the right screen when the invite dies while the form is open", async () => {
    const user = userEvent.setup();
    mocked.getInviteStatus
      .mockResolvedValueOnce({ valid: true })
      .mockResolvedValueOnce({ valid: false, reason: "revoked" });
    mocked.signup.mockRejectedValue(new api.ApiError(410, "This invite is no longer valid"));
    renderSignup();

    await screen.findByRole("heading", { name: "Create your account" });
    await fillForm(user);
    await user.click(screen.getByRole("button", { name: "Create account" }));

    expect(await screen.findByRole("heading", { name: "This invite was cancelled" })).toHaveFocus();
  });

  it("shows other failures as a focused form-level error", async () => {
    const user = userEvent.setup();
    mocked.getInviteStatus.mockResolvedValue({ valid: true });
    mocked.signup.mockRejectedValue(new api.ApiError(429, "Rate limit exceeded, retry in 1 minute"));
    renderSignup();

    await screen.findByRole("heading", { name: "Create your account" });
    await fillForm(user);
    await user.click(screen.getByRole("button", { name: "Create account" }));

    expect(await screen.findByText("Rate limit exceeded, retry in 1 minute")).toHaveFocus();
  });
});

describe("SignupPage under StrictMode", () => {
  it("checks the invite once, even though effects run twice in dev", async () => {
    mocked.getInviteStatus.mockResolvedValue({ valid: true });
    render(
      <StrictMode>
        <SignupPage inviteToken="invite-token" onSignedUp={vi.fn()} />
      </StrictMode>,
    );

    expect(await screen.findByRole("heading", { name: "Create your account" })).toBeInTheDocument();
    expect(mocked.getInviteStatus).toHaveBeenCalledTimes(1);
  });

  it("doesn't move focus on the first screen", () => {
    render(
      <StrictMode>
        <SignupPage inviteToken={null} onSignedUp={vi.fn()} />
      </StrictMode>,
    );

    expect(screen.getByRole("heading", { name: "You need an invite to sign up" })).not.toHaveFocus();
  });
});
