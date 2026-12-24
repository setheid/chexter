/**
 * Whether the user's Kroger account is connected, and connecting it (Phase 7
 * T7): for Preferences' Kroger account section and the cart's Send. Each
 * screen has its own, asked for when it opens and after a reconnect.
 *
 * - The newest answer wins: each request takes a number, and Disconnect's
 *   answer, or a send refused because Kroger isn't connected (`noteRefused`),
 *   is newer than any `GET` still out.
 * - `connect` leaves the app once it has Kroger's address, unless the user
 *   has gone to another screen meanwhile: they may be typing there.
 * - `connecting` stays true until the page goes.
 *   It may not go, or may come back: Back from Kroger's page, as the browser
 *   kept this one; the sign-in closed over an installed app; a slow page
 *   stopped. Once this page is seen again, or after `CONNECT_WAIT_MS`, it
 *   stops waiting, and asks how the account is now.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import type { KrogerConnectionStatus, KrogerReturnTo } from "@todo-app/shared/kroger-connection";

import { onReconnect } from "../lib/connectivity";
import { toErrorMessage } from "../lib/errors";
import { disconnectKroger, getKrogerConnection, getKrogerSignIn, leaveForKroger } from "../lib/krogerConnectionApi";

/** How long the page is waited for, once on its way to Kroger's sign-in, before Connect can be pressed again. */
export const CONNECT_WAIT_MS = 10_000;

export type KrogerConnectionState =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; status: KrogerConnectionStatus; linkedAt: string | null };

export type KrogerConnectionHook = {
  connection: KrogerConnectionState;
  /** The page is on its way to Kroger's sign-in. */
  connecting: boolean;
  /**
   * Goes to Kroger's sign-in, to come back to `returnTo`. Resolves to why it couldn't; or null, as the page leaves or
   * once this screen has gone.
   */
  connect: (returnTo: KrogerReturnTo) => Promise<string | null>;
  /** Resolves to null once disconnected, or to why not. */
  disconnect: () => Promise<string | null>;
  /** A send was refused because the account isn't connected, or needs signing in again. */
  noteRefused: (status: "none" | "needsRelink") => void;
  refresh: () => void;
};

/** A status a newer server may add reads as not connected: Connect is what fixes it. */
const known = (status: string): KrogerConnectionStatus =>
  status === "linked" || status === "needsRelink" ? status : "none";

/** `enabled` false (the server or the user has Kroger off) asks nothing. */
export function useKrogerConnection(enabled: boolean): KrogerConnectionHook {
  const [connection, setConnection] = useState<KrogerConnectionState>({ state: "loading" });
  const [connecting, setConnecting] = useState(false);
  // Set at once, so a second press before the next render starts no second sign-in: `asking` for Kroger's address,
  // then `gone`, on the way to it.
  const leaving = useRef<"asking" | "gone" | null>(null);
  const waiting = useRef<number | undefined>(undefined);
  const active = useRef(false);
  const sequence = useRef(0);

  const load = useCallback(() => {
    const thisRequest = ++sequence.current;
    getKrogerConnection().then(
      ({ status, linkedAt }) => {
        if (sequence.current === thisRequest) setConnection({ state: "ready", status: known(status), linkedAt });
      },
      (error: unknown) => {
        if (sequence.current !== thisRequest) return;
        const message = toErrorMessage(error, "Try again in a moment.");
        // What's known stays: a failed refresh says nothing about the account.
        setConnection((current) => (current.state === "ready" ? current : { state: "error", message }));
      },
    );
  }, []);

  /** The page is still here, or here again. */
  const stay = useCallback(() => {
    window.clearTimeout(waiting.current);
    leaving.current = null;
    setConnecting(false);
    load();
  }, [load]);

  useEffect(() => {
    if (!enabled) return;
    active.current = true;
    load();
    const stopListening = onReconnect(load);
    const cameBack = (event: PageTransitionEvent) => {
      if (event.persisted) stay();
    };
    const seenAgain = () => {
      if (leaving.current === "gone" && document.visibilityState === "visible") stay();
    };
    window.addEventListener("pageshow", cameBack);
    window.addEventListener("focus", seenAgain);
    document.addEventListener("visibilitychange", seenAgain);
    return () => {
      active.current = false;
      stopListening();
      window.removeEventListener("pageshow", cameBack);
      window.removeEventListener("focus", seenAgain);
      document.removeEventListener("visibilitychange", seenAgain);
      window.clearTimeout(waiting.current);
      sequence.current += 1;
    };
  }, [enabled, load, stay]);

  const connect = useCallback(
    async (returnTo: KrogerReturnTo): Promise<string | null> => {
      if (leaving.current) return null;
      leaving.current = "asking";
      setConnecting(true);
      try {
        const authorizeUrl = await getKrogerSignIn(returnTo);
        if (!active.current) {
          leaving.current = null;
          setConnecting(false);
          return null;
        }
        leaveForKroger(authorizeUrl);
        leaving.current = "gone";
        waiting.current = window.setTimeout(stay, CONNECT_WAIT_MS);
        return null;
      } catch (error) {
        leaving.current = null;
        setConnecting(false);
        return toErrorMessage(error, "Kroger's sign-in couldn't open");
      }
    },
    [stay],
  );

  const disconnect = useCallback(async (): Promise<string | null> => {
    try {
      await disconnectKroger();
      sequence.current += 1;
      setConnection({ state: "ready", status: "none", linkedAt: null });
      return null;
    } catch (error) {
      return toErrorMessage(error, "Kroger couldn't be disconnected");
    }
  }, []);

  const noteRefused = useCallback((status: "none" | "needsRelink") => {
    sequence.current += 1;
    setConnection({ state: "ready", status, linkedAt: null });
  }, []);

  const refresh = useCallback(() => {
    setConnection({ state: "loading" });
    load();
  }, [load]);

  return { connection, connecting, connect, disconnect, noteRefused, refresh };
}
