import { useCallback, useEffect, useRef, useState } from "react";

import type { CreateInviteResponse, InviteListStatus, InviteSummary } from "@todo-app/shared";

import { useAnnouncer } from "../hooks/useAnnouncer";
import { useConnectivity } from "../hooks/useConnectivity";
import { ConfirmDialog } from "./ConfirmDialog";
import { ApiError, createInvite, listInvites, revokeInvite } from "../lib/api";
import { toErrorMessage } from "../lib/errors";
import { formatDateTime } from "../lib/format";

const STATUS_LABELS: Record<InviteListStatus, string> = {
  pending: "Pending",
  used: "Used",
  expired: "Expired",
  revoked: "Revoked",
};

/**
 * Admin-only: create one-time invite links, copy them, see what happened to
 * each, and revoke unused ones. Rendered only for admins; the backend enforces
 * that too (403 for members). Creating and revoking are announced through
 * `useAnnouncer`; "Copied" has the panel's own status line, next to the link.
 * Failures go to `onError`, App's error banner, so the page has one alert.
 * Offline it says invites need a connection (invite requests are never
 * cached, Phase 3 T4), and loads them again once back. It stays mounted
 * meanwhile, so an open revoke dialog does too (see Dialog).
 */
export default function InvitesPanel({ onError }: { onError: (message: string | null) => void }) {
  const [invites, setInvites] = useState<InviteSummary[] | null>(null);
  // 404 from the invite routes: SIGNUP_ENABLED is off on the backend.
  const [isUnavailable, setIsUnavailable] = useState(false);
  const [created, setCreated] = useState<CreateInviteResponse | null>(null);
  const [copyStatus, setCopyStatus] = useState("");
  const [isCreating, setIsCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  // The invite Revoke asks about. The dialog stays open, and busy, until the
  // revoke and the refresh after it are done, by when the row's Revoke button
  // is gone.
  const [confirmingRevoke, setConfirmingRevoke] = useState<InviteSummary | null>(null);
  const linkInputRef = useRef<HTMLInputElement>(null);
  // Where focus goes when the revoke dialog closes and the row's Revoke
  // button is gone: the heading or note of whichever state the panel shows.
  const landingRef = useRef<HTMLElement | null>(null);
  const setLanding = useCallback((element: HTMLElement | null) => {
    landingRef.current = element;
  }, []);
  // Refreshes can overlap (mount, create, revoke); only the newest may update the panel.
  const latestRefresh = useRef(0);
  const { announce } = useAnnouncer();
  const { online } = useConnectivity();
  // Offline the dialog stays open with its action disabled (ConfirmDialog).
  // With invites turned off there's nothing left to revoke.
  const isConfirmOpen = confirmingRevoke !== null && !isUnavailable;

  // showModal() makes everything behind the dialog inert, App's error banner
  // and the announcer's region included, and a change there then isn't read,
  // not even once the dialog closes. So what the panel says while the dialog
  // is open waits, in order, until the effect below has seen it closed.
  // Dialog's own effect closes it first: a child's effects run before its
  // parent's.
  const isConfirmShown = useRef(false);
  const heldReports = useRef<Array<() => void>>([]);
  const report = useCallback((send: () => void) => {
    if (isConfirmShown.current) {
      heldReports.current.push(send);
    } else {
      send();
    }
  }, []);
  useEffect(() => {
    isConfirmShown.current = isConfirmOpen;
    if (!isConfirmOpen) {
      for (const send of heldReports.current.splice(0)) {
        send();
      }
    }
  }, [isConfirmOpen]);

  // Only for list and create: when the switch is off those routes don't exist.
  // DELETE /invites/:id also returns 404 for an invite that's gone or not
  // yours, so revoke handles its own errors (and the refresh after it would
  // still catch the switch being off).
  const handleError = useCallback(
    (error: unknown, fallback: string) => {
      if (error instanceof ApiError && error.status === 404) {
        setIsUnavailable(true);
        return;
      }
      const message = toErrorMessage(error, fallback);
      report(() => onError(message));
    },
    [onError, report],
  );

  // State is set only in the promise callbacks, never synchronously, so the
  // mount effect below can call this directly.
  const refresh = useCallback(() => {
    const request = ++latestRefresh.current;
    return listInvites().then(
      (response) => {
        if (request === latestRefresh.current) {
          setInvites(response.invites);
        }
      },
      (error: unknown) => {
        if (request === latestRefresh.current) {
          handleError(error, "Unable to load invites");
        }
      },
    );
  }, [handleError]);

  // On mount, and again on coming back online.
  useEffect(() => {
    if (online) {
      void refresh();
    }
  }, [online, refresh]);

  async function handleCreate() {
    if (isCreating) {
      return;
    }
    setIsCreating(true);
    report(() => onError(null));
    setCopyStatus("");
    try {
      setCreated(await createInvite());
      report(() => announce("Invite link ready"));
      await refresh();
    } catch (error) {
      handleError(error, "Unable to create an invite");
    } finally {
      setIsCreating(false);
    }
  }

  async function handleCopy() {
    if (!created) {
      return;
    }
    try {
      if (!navigator.clipboard) {
        throw new Error("Clipboard unavailable");
      }
      await navigator.clipboard.writeText(created.url);
      setCopyStatus("Copied");
    } catch {
      // Clipboard access can be refused (permissions, insecure context).
      // Select the text so a manual copy is one keystroke away.
      // select() alone doesn't move focus, and Ctrl+C copies from the focused element.
      linkInputRef.current?.focus();
      linkInputRef.current?.select();
      setCopyStatus("Couldn't copy automatically. The link is selected: press Ctrl+C or ⌘C to copy it.");
    }
  }

  async function handleRevoke() {
    const invite = confirmingRevoke;
    if (!invite || revokingId) {
      return;
    }
    setRevokingId(invite.id);
    report(() => onError(null));
    try {
      await revokeInvite(invite.id);
      // Check the current link, not the one captured when Revoke was clicked:
      // a newer invite may have been created meanwhile, and its link is shown
      // only once. The copy status is hidden along with the link.
      setCreated((current) => (current?.id === invite.id ? null : current));
      report(() => announce("Invite revoked"));
    } catch (error) {
      const message =
        error instanceof ApiError && error.status === 404
          ? "That invite no longer exists. The list below is up to date."
          : toErrorMessage(error, "Unable to revoke the invite");
      report(() => onError(message));
    }
    // Busy until the list shows the result: the dialog closes and its button
    // stops saying "Revoking…" in the same render, so it can't be pressed
    // again in between. refresh() reports its own failures; it never rejects.
    await refresh();
    setRevokingId(null);
    setConfirmingRevoke(null);
  }

  // The dialog is a sibling of every state the panel shows, so a switch from
  // one to another (offline, invites turned off) never unmounts it while open.
  return (
    <>
      {!online ? (
        <p ref={setLanding} className="empty-note" tabIndex={-1}>
          Invites need a connection.
        </p>
      ) : isUnavailable ? (
        <section className="board single-column">
          <div className="card invites-card">
            <h3 ref={setLanding} tabIndex={-1}>
              Invites are turned off
            </h3>
            <p className="muted">
              The backend has signups switched off (<code>SIGNUP_ENABLED</code> is not <code>true</code>), so invite
              links can&apos;t be created or used.
            </p>
          </div>
        </section>
      ) : (
        <section className="board single-column">
          <div className="card invites-card">
            <h3>Invite someone</h3>
            <p className="muted">
              Each link works for one signup, then stops working. Copy it now: it&apos;s shown only once.
            </p>
            <button type="button" className="primary-button" disabled={isCreating} onClick={() => void handleCreate()}>
              {isCreating ? "Creating…" : "Create invite"}
            </button>

            {created ? (
              <div className="invite-link">
                <label htmlFor="invite-link-url">Invite link</label>
                <div className="invite-link-row">
                  <input
                    ref={linkInputRef}
                    id="invite-link-url"
                    readOnly
                    value={created.url}
                    aria-describedby="invite-link-expiry"
                    onFocus={(event) => event.target.select()}
                  />
                  <button type="button" className="primary-button" onClick={() => void handleCopy()}>
                    Copy link
                  </button>
                </div>
                <p id="invite-link-expiry" className="field-hint">
                  Expires {formatDateTime(created.expiresAt)}.
                </p>
              </div>
            ) : null}

            {/* Always rendered so assistive tech is already watching it when the text changes. */}
            <p role="status" aria-live="polite" className="copy-status">
              {created ? copyStatus : ""}
            </p>
          </div>

          <div className="card invites-card">
            {/* Focus comes here after a revoke, which takes the row's Revoke button away. */}
            <h3 id="invites-heading" ref={setLanding} tabIndex={-1}>
              Your invites
            </h3>
            {invites === null ? (
              <p className="muted">Loading invites…</p>
            ) : invites.length === 0 ? (
              <p className="muted">No invites yet.</p>
            ) : (
              <div className="table-scroll">
                <table className="invites-table" aria-labelledby="invites-heading">
                  <thead>
                    <tr>
                      <th scope="col">Status</th>
                      <th scope="col">Created</th>
                      <th scope="col">Expires</th>
                      <th scope="col">Used by</th>
                      <th scope="col">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {invites.map((invite) => (
                      <tr key={invite.id}>
                        <td>
                          <span className={`invite-status invite-status-${invite.status}`}>
                            {STATUS_LABELS[invite.status]}
                          </span>
                        </td>
                        <td>{formatDateTime(invite.createdAt)}</td>
                        <td>{formatDateTime(invite.expiresAt)}</td>
                        <td>
                          {invite.usedByName ?? (invite.usedAt ? "Unknown" : <span className="muted">Not used</span>)}
                          {invite.usedAt ? <span className="muted"> · {formatDateTime(invite.usedAt)}</span> : null}
                        </td>
                        <td>
                          {invite.status === "pending" ? (
                            <button
                              type="button"
                              className="ghost-button table-button"
                              disabled={revokingId !== null}
                              aria-label={`Revoke invite created ${formatDateTime(invite.createdAt)}`}
                              onClick={() => setConfirmingRevoke(invite)}
                            >
                              {revokingId === invite.id ? "Revoking…" : "Revoke"}
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      )}

      <ConfirmDialog
        open={isConfirmOpen}
        title="Revoke this invite?"
        description="Its link stops working, and no one can sign up with it."
        confirmLabel="Revoke invite"
        busyLabel={revokingId !== null ? "Revoking…" : null}
        onConfirm={() => void handleRevoke()}
        onCancel={() => setConfirmingRevoke(null)}
        returnFocus={() => landingRef.current}
      />
    </>
  );
}
