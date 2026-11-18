import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { InviteSummary } from "@todo-app/shared";

import { InvitesPanel } from "../src/components/InvitesPanel";
import { LiveAnnouncer } from "../src/components/LiveAnnouncer";
import * as api from "../src/lib/api";

vi.mock("../src/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/api")>();
  return { ...actual, listInvites: vi.fn(), createInvite: vi.fn(), revokeInvite: vi.fn() };
});

const mocked = vi.mocked(api);

const INVITE_URL = "http://localhost:5173/signup#invite=abc123";

function makeInvite(overrides: Partial<InviteSummary> = {}): InviteSummary {
  return {
    id: "inv1",
    status: "pending",
    createdAt: "2026-11-10T12:00:00.000Z",
    expiresAt: "2026-11-17T12:00:00.000Z",
    usedAt: null,
    usedByName: null,
    ...overrides,
  };
}

beforeEach(() => {
  mocked.listInvites.mockResolvedValue({ invites: [] });
  mocked.createInvite.mockResolvedValue({ id: "inv1", url: INVITE_URL, expiresAt: "2026-11-19T12:00:00.000Z" });
  mocked.revokeInvite.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

/** As App renders it: inside <main>, with the app-wide announcer outside it. Returns its `onError`, App's banner. */
function renderPanel() {
  const onError = vi.fn();
  render(
    <LiveAnnouncer>
      <main>
        <InvitesPanel onError={onError} />
      </main>
    </LiveAnnouncer>,
  );
  return onError;
}

/** The panel's own "Copied" line, not the app-wide announcer. */
const copyStatus = () => within(screen.getByRole("main")).getByRole("status");

describe("InvitesPanel", () => {
  it("creates an invite and shows its link", async () => {
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByRole("button", { name: "Create invite" }));

    expect(await screen.findByLabelText("Invite link")).toHaveValue(INVITE_URL);
    expect(mocked.listInvites).toHaveBeenCalledTimes(2);
  });

  it("copies the link with the keyboard and announces it", async () => {
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByRole("button", { name: "Create invite" }));
    const copyButton = await screen.findByRole("button", { name: "Copy link" });
    copyButton.focus();
    await user.keyboard("{Enter}");

    expect(await navigator.clipboard.readText()).toBe(INVITE_URL);
    expect(copyStatus()).toHaveTextContent("Copied");
    expect(copyStatus()).toHaveAttribute("aria-live", "polite");
  });

  it("falls back to selecting the link when the clipboard refuses", async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("denied"));
    renderPanel();

    await user.click(screen.getByRole("button", { name: "Create invite" }));
    await user.click(await screen.findByRole("button", { name: "Copy link" }));

    expect(copyStatus()).toHaveTextContent("Couldn't copy automatically");
    const input = screen.getByLabelText<HTMLInputElement>("Invite link");
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(INVITE_URL.length);
    // Ctrl+C copies from the focused element, so the link must have focus.
    expect(input).toHaveFocus();
  });

  it("lists invites with text statuses and lets only pending ones be revoked", async () => {
    const user = userEvent.setup();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    mocked.listInvites.mockResolvedValue({
      invites: [
        makeInvite({ id: "p1" }),
        makeInvite({ id: "u1", status: "used", usedAt: "2026-11-11T09:00:00.000Z", usedByName: "Friend" }),
        makeInvite({ id: "r1", status: "revoked" }),
      ],
    });
    renderPanel();

    const table = await screen.findByRole("table", { name: "Your invites" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.map((row) => within(row).getAllByRole("cell")[0].textContent)).toEqual(["Pending", "Used", "Revoked"]);
    expect(within(rows[1]).getByText("Friend")).toBeInTheDocument();
    expect(within(table).getAllByRole("button", { name: /Revoke invite/ })).toHaveLength(1);

    await user.click(within(rows[0]).getByRole("button", { name: /Revoke invite/ }));

    expect(mocked.revokeInvite).toHaveBeenCalledWith("p1");
  });

  it("announces a new invite link and a revoked invite", async () => {
    const user = userEvent.setup();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    mocked.listInvites.mockResolvedValue({ invites: [makeInvite()] });
    renderPanel();

    await user.click(screen.getByRole("button", { name: "Create invite" }));
    await waitFor(() => expect(screen.getByTestId("announcer")).toHaveTextContent(/^Invite link ready$/));

    await user.click(screen.getByRole("button", { name: /Revoke invite/ }));
    await waitFor(() => expect(screen.getByTestId("announcer")).toHaveTextContent(/^Invite revoked$/));
  });

  it("sends a failure to App's banner, with no alert of its own, and announces nothing", async () => {
    const user = userEvent.setup();
    mocked.createInvite.mockRejectedValue(new api.ApiError(500, "Server is down"));
    const onError = renderPanel();

    await user.click(screen.getByRole("button", { name: "Create invite" }));

    await waitFor(() => expect(onError).toHaveBeenLastCalledWith("Server is down"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByTestId("announcer")).toBeEmptyDOMElement();
  });

  it("doesn't revoke when the admin cancels the confirmation", async () => {
    const user = userEvent.setup();
    vi.spyOn(window, "confirm").mockReturnValue(false);
    mocked.listInvites.mockResolvedValue({ invites: [makeInvite()] });
    renderPanel();

    await user.click(await screen.findByRole("button", { name: /Revoke invite/ }));

    expect(mocked.revokeInvite).not.toHaveBeenCalled();
  });

  it("explains that invites are off when the backend returns 404", async () => {
    mocked.listInvites.mockRejectedValue(new api.ApiError(404, "Route GET:/invites not found"));
    renderPanel();

    expect(await screen.findByRole("heading", { name: "Invites are turned off" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create invite" })).not.toBeInTheDocument();
  });

  it("reports a revoke 404 as a missing invite, not as invites being off", async () => {
    const user = userEvent.setup();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    mocked.listInvites
      .mockResolvedValueOnce({ invites: [makeInvite({ id: "p1" })] })
      .mockResolvedValue({ invites: [] });
    mocked.revokeInvite.mockRejectedValue(new api.ApiError(404, "Invite not found"));
    const onError = renderPanel();

    await user.click(await screen.findByRole("button", { name: /Revoke invite/ }));

    await waitFor(() =>
      expect(onError).toHaveBeenCalledWith("That invite no longer exists. The list below is up to date."),
    );
    expect(screen.queryByRole("heading", { name: "Invites are turned off" })).not.toBeInTheDocument();
    expect(await screen.findByText("No invites yet.")).toBeInTheDocument();
  });

  it("ignores an older list response that arrives after a newer one", async () => {
    const user = userEvent.setup();
    let resolveInitial!: (value: { invites: InviteSummary[] }) => void;
    mocked.listInvites
      .mockReturnValueOnce(new Promise((resolve) => (resolveInitial = resolve)))
      .mockResolvedValue({ invites: [makeInvite({ id: "inv1" })] });
    renderPanel();

    await user.click(screen.getByRole("button", { name: "Create invite" }));
    expect(await screen.findByRole("button", { name: /Revoke invite/ })).toBeInTheDocument();

    // Async act, so the panel's promise callbacks run inside it.
    await act(() => Promise.resolve(resolveInitial({ invites: [] })));

    expect(screen.getByRole("button", { name: /Revoke invite/ })).toBeInTheDocument();
    expect(screen.queryByText("No invites yet.")).not.toBeInTheDocument();
  });

  it("keeps a newer invite's link when an older revoke finishes", async () => {
    const user = userEvent.setup();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const urlA = "http://localhost:5173/signup#invite=aaa";
    const urlB = "http://localhost:5173/signup#invite=bbb";
    mocked.createInvite
      .mockResolvedValueOnce({ id: "A", url: urlA, expiresAt: "2026-11-19T12:00:00.000Z" })
      .mockResolvedValueOnce({ id: "B", url: urlB, expiresAt: "2026-11-19T12:00:00.000Z" });
    mocked.listInvites.mockResolvedValue({ invites: [makeInvite({ id: "A" })] });
    let finishRevoke!: () => void;
    mocked.revokeInvite.mockReturnValue(new Promise<void>((resolve) => (finishRevoke = resolve)));
    renderPanel();

    await user.click(screen.getByRole("button", { name: "Create invite" }));
    expect(await screen.findByLabelText("Invite link")).toHaveValue(urlA);

    await user.click(screen.getByRole("button", { name: /Revoke invite/ }));
    await user.click(screen.getByRole("button", { name: "Create invite" }));
    await waitFor(() => expect(screen.getByLabelText("Invite link")).toHaveValue(urlB));

    await act(() => Promise.resolve(finishRevoke()));

    expect(screen.getByLabelText("Invite link")).toHaveValue(urlB);
  });
});
