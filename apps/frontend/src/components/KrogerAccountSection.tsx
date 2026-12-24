/**
 * "Kroger account" (Phase 7 T7): Preferences' section after the store's,
 * where the user connects the Kroger account whose cart Chexter adds to, or
 * disconnects it. Shown while the server has the cart sign-in on and the user
 * hasn't turned Kroger off (`enabled`).
 *
 * One button whose words and press change with the account, so focus stays on
 * it through Connecting… and Disconnecting….
 */
import { useRef, useState } from "react";

import { useAnnouncer } from "../hooks/useAnnouncer";
import { useCanWrite } from "../hooks/useConnectivity";
import { useKrogerConnection } from "../hooks/useKrogerConnection";
import { ConfirmDialog } from "./ConfirmDialog";
import "./KrogerAccountSection.css";

type Props = { enabled: boolean; onError: (message: string | null) => void };

/** "Dec 16", with the year when it isn't this one. */
function connectedDay(iso: string, now = new Date()): string {
  const at = new Date(iso);
  const year = at.getFullYear() === now.getFullYear() ? undefined : "numeric";
  return at.toLocaleDateString(undefined, { month: "short", day: "numeric", year });
}

export function KrogerAccountSection({ enabled, onError }: Props) {
  const { connection, connecting, connect, disconnect, refresh } = useKrogerConnection(enabled);
  const { announce } = useAnnouncer();
  const canWrite = useCanWrite();
  const [asking, setAsking] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // Kept while its dialog is open: unmounting an open dialog would drop focus.
  if (!enabled && !asking) return null;

  async function startConnecting() {
    const refused = await connect("preferences");
    if (refused) onError(refused);
  }

  async function confirmDisconnect() {
    // Closed first: behind an open dialog, neither the announcement nor the error banner is read.
    setAsking(false);
    setDisconnecting(true);
    const refused = await disconnect();
    setDisconnecting(false);
    onError(refused);
    if (!refused) announce("Kroger disconnected.");
  }

  const linked = connection.state === "ready" && connection.status === "linked";
  const relink = connection.state === "ready" && connection.status === "needsRelink";
  const working = connecting || disconnecting;
  return (
    <section
      className="card pref-section"
      aria-labelledby="pref-kroger-account"
      aria-busy={(connection.state === "loading" && canWrite) || undefined}
    >
      <h3 id="pref-kroger-account" ref={headingRef} tabIndex={-1}>
        Kroger account
      </h3>
      <p className="muted">
        Chexter adds items to your Kroger cart when you ask. It can&apos;t check out or see your orders.
      </p>
      {connection.state === "ready" ? (
        <div className="account-row">
          <p className={relink ? "account-status warn" : "account-status"}>
            {linked ? (
              <>
                <span aria-hidden="true">✓ </span>
                {connection.linkedAt ? `Connected on ${connectedDay(connection.linkedAt)}` : "Connected"}
              </>
            ) : relink ? (
              "Kroger needs you to sign in again"
            ) : (
              "Not connected"
            )}
          </p>
          <button
            type="button"
            className={linked ? "ghost-button" : "primary-button"}
            disabled={!canWrite}
            aria-disabled={working || undefined}
            onClick={() => {
              if (working) return;
              if (linked) setAsking(true);
              else void startConnecting();
            }}
          >
            {disconnecting
              ? "Disconnecting…"
              : connecting
                ? "Connecting…"
                : linked
                  ? "Disconnect"
                  : relink
                    ? "Reconnect Kroger"
                    : "Connect Kroger"}
          </button>
        </div>
      ) : !canWrite ? (
        <p className="muted">Account details need a connection.</p>
      ) : connection.state === "loading" ? (
        <p className="muted">Loading your Kroger account…</p>
      ) : (
        <div className="account-problem">
          <p>Your Kroger account couldn&apos;t load. {connection.message}</p>
          <button
            type="button"
            className="ghost-button pref-small-button"
            onClick={() => {
              // This button goes while it loads.
              headingRef.current?.focus();
              refresh();
            }}
          >
            Try again
          </button>
        </div>
      )}
      <ConfirmDialog
        open={asking}
        title="Disconnect Kroger?"
        description="Chexter can't add to your Kroger cart until you connect again. Your carts and ratings stay."
        confirmLabel="Disconnect"
        onConfirm={() => void confirmDisconnect()}
        onCancel={() => setAsking(false)}
        returnFocus={() => headingRef.current}
      />
    </section>
  );
}
