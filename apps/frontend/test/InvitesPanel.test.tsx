import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { InviteSummary } from "@todo-app/shared";

import InvitesPanel from "../src/components/InvitesPanel";
import { LiveAnnouncer } from "../src/components/LiveAnnouncer";
import * as api from "../src/lib/api";
import { goOffline } from "./offline";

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

/** Presses a row's Revoke, then the confirmation dialog's "Revoke invite". */
async function revokeThrough(user: ReturnType<typeof userEvent.setup>, rowButton: HTMLElement) {
  await user.click(rowButton);
  const dialog = await screen.findByRole("dialog", { name: "Revoke this invite?" });
  await user.click(within(dialog).getByRole("button", { name: "Revoke invite" }));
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

    await revokeThrough(user, within(rows[0]).getByRole("button", { name: /Revoke invite/ }));

    expect(mocked.revokeInvite).toHaveBeenCalledWith("p1");
  });

  it("announces a new invite link and a revoked invite", async () => {
    const user = userEvent.setup();
    mocked.listInvites.mockResolvedValue({ invites: [makeInvite()] });
    renderPanel();

    await user.click(screen.getByRole("button", { name: "Create invite" }));
    await waitFor(() => expect(screen.getByTestId("announcer")).toHaveTextContent(/^Invite link ready$/));

    await revokeThrough(user, screen.getByRole("button", { name: /Revoke invite/ }));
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
    mocked.listInvites.mockResolvedValue({ invites: [makeInvite()] });
    renderPanel();

    await user.click(await screen.findByRole("button", { name: /Revoke invite/ }));
    const dialog = screen.getByRole("dialog", { name: "Revoke this invite?" });
    expect(dialog).toHaveAccessibleDescription("Its link stops working, and no one can sign up with it.");
    // Focus starts on the way out.
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.keyboard("{Enter}");

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mocked.revokeInvite).not.toHaveBeenCalled();
  });

  it("keeps the confirmation open, saying so, until the revoke and the list's refresh are done", async () => {
    const user = userEvent.setup();
    let finishRefresh!: (value: { invites: InviteSummary[] }) => void;
    mocked.listInvites
      .mockResolvedValueOnce({ invites: [makeInvite({ id: "p1" })] })
      .mockReturnValueOnce(new Promise((resolve) => (finishRefresh = resolve)));
    let finishRevoke!: () => void;
    mocked.revokeInvite.mockReturnValue(new Promise<void>((resolve) => (finishRevoke = resolve)));
    renderPanel();

    await revokeThrough(user, await screen.findByRole("button", { name: /Revoke invite/ }));
    const dialog = screen.getByRole("dialog", { name: "Revoke this invite?" });
    const busy = () => within(dialog).getByRole("button", { name: "Revoking…" });
    expect(busy()).toHaveAttribute("aria-disabled", "true");
    await user.click(busy());

    // The revoke is done and the refresh isn't: still busy, so a second press sends nothing.
    await act(() => Promise.resolve(finishRevoke()));
    expect(busy()).toHaveAttribute("aria-disabled", "true");
    await user.click(busy());
    expect(mocked.revokeInvite).toHaveBeenCalledTimes(1);

    await act(() => Promise.resolve(finishRefresh({ invites: [makeInvite({ id: "p1", status: "revoked" })] })));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.queryByRole("button", { name: /Revoke invite/ })).not.toBeInTheDocument();
    // The row's Revoke button is gone, so focus goes to the list's heading.
    expect(screen.getByRole("heading", { name: "Your invites" })).toHaveFocus();
  });

  it("can't be cancelled while the revoke runs", async () => {
    const user = userEvent.setup();
    mocked.listInvites.mockResolvedValue({ invites: [makeInvite({ id: "p1" })] });
    let finishRevoke!: () => void;
    mocked.revokeInvite.mockReturnValue(new Promise<void>((resolve) => (finishRevoke = resolve)));
    renderPanel();

    await revokeThrough(user, await screen.findByRole("button", { name: /Revoke invite/ }));
    const dialog = screen.getByRole("dialog", { name: "Revoke this invite?" });
    const cancel = within(dialog).getByRole("button", { name: "Cancel" });
    expect(cancel).toHaveAttribute("aria-disabled", "true");
    await user.click(cancel);
    await user.keyboard("{Escape}");
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.getByRole("dialog", { name: "Revoke this invite?" })).toBeInTheDocument();

    await act(() => Promise.resolve(finishRevoke()));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("reports a failed revoke only once the dialog has closed, since the page behind it is inert", async () => {
    const user = userEvent.setup();
    mocked.listInvites.mockResolvedValue({ invites: [makeInvite({ id: "p1" })] });
    mocked.revokeInvite.mockRejectedValue(new api.ApiError(500, "Server is down"));
    const onError = renderPanel();
    const dialogOpenAtReport: boolean[] = [];
    onError.mockImplementation((message: string | null) => {
      if (message !== null) {
        dialogOpenAtReport.push(document.querySelector("dialog")?.open ?? false);
      }
    });

    await revokeThrough(user, await screen.findByRole("button", { name: /Revoke invite/ }));

    await waitFor(() => expect(onError).toHaveBeenLastCalledWith("Server is down"));
    expect(dialogOpenAtReport).toEqual([false]);
  });

  it("keeps the dialog through going offline, and lands focus on the note when it's cancelled", async () => {
    const user = userEvent.setup();
    mocked.listInvites.mockResolvedValue({ invites: [makeInvite()] });
    renderPanel();

    await user.click(await screen.findByRole("button", { name: /Revoke invite/ }));
    goOffline();

    const dialog = screen.getByRole("dialog", { name: "Revoke this invite?" });
    expect(within(dialog).getByRole("button", { name: "Revoke invite" })).toBeDisabled();
    expect(screen.getByText("Invites need a connection.")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByText("Invites need a connection.")).toHaveFocus();
    expect(mocked.revokeInvite).not.toHaveBeenCalled();
  });

  it("closes the dialog when the refresh finds invites turned off, with focus on that news", async () => {
    const user = userEvent.setup();
    mocked.listInvites
      .mockResolvedValueOnce({ invites: [makeInvite({ id: "p1" })] })
      .mockRejectedValue(new api.ApiError(404, "Route GET:/invites not found"));
    renderPanel();

    await revokeThrough(user, await screen.findByRole("button", { name: /Revoke invite/ }));

    const heading = await screen.findByRole("heading", { name: "Invites are turned off" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(heading).toHaveFocus());
    await waitFor(() => expect(screen.getByTestId("announcer")).toHaveTextContent(/^Invite revoked$/));
  });

  it("stops asking when invites turn out to be off before the admin answers", async () => {
    const user = userEvent.setup();
    mocked.listInvites
      .mockResolvedValueOnce({ invites: [makeInvite({ id: "p1" })] })
      .mockRejectedValue(new api.ApiError(404, "Route GET:/invites not found"));
    renderPanel();

    await user.click(await screen.findByRole("button", { name: /Revoke invite/ }));
    // jsdom's modal leaves the page behind it clickable: a create's refresh finds invites turned off.
    await user.click(screen.getByRole("button", { name: "Create invite" }));

    const heading = await screen.findByRole("heading", { name: "Invites are turned off" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(heading).toHaveFocus());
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
    mocked.listInvites
      .mockResolvedValueOnce({ invites: [makeInvite({ id: "p1" })] })
      .mockResolvedValue({ invites: [] });
    mocked.revokeInvite.mockRejectedValue(new api.ApiError(404, "Invite not found"));
    const onError = renderPanel();

    await revokeThrough(user, await screen.findByRole("button", { name: /Revoke invite/ }));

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

    // jsdom's modal leaves the page behind it clickable, so this can start a create mid-revoke.
    await revokeThrough(user, screen.getByRole("button", { name: /Revoke invite created/ }));
    await user.click(screen.getByRole("button", { name: "Create invite" }));
    await waitFor(() => expect(screen.getByLabelText("Invite link")).toHaveValue(urlB));

    await act(() => Promise.resolve(finishRevoke()));

    expect(screen.getByLabelText("Invite link")).toHaveValue(urlB);
  });
});
