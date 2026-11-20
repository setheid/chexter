import { useEffect, useEffectEvent, useState } from "react";

import type { LoginRequest, MeResponse, User } from "@todo-app/shared";

import { getSession, login, logout } from "../lib/api";
import { toErrorMessage } from "../lib/errors";
import { setServiceWorkerSession } from "../lib/serviceWorker";

/** The signed-in user travels with the state, so it exists exactly when authenticated. */
export type AuthSession = { state: "loading" | "unauthenticated"; user: null } | { state: "authenticated"; user: User };

const SIGNED_OUT: AuthSession = { state: "unauthenticated", user: null };
const SIGNED_OUT_RESPONSE: MeResponse = { authenticated: false, user: null, expiresAt: null };

type ErrorReporter = (message: string | null) => void;

function toAuthSession(response: MeResponse): AuthSession {
  return response.authenticated ? { state: "authenticated", user: response.user } : SIGNED_OUT;
}

/**
 * Owns the session lifecycle: checks the session cookie on mount, signs in
 * with email and password, and signs out.
 *
 * Every change of session is told to the service worker first, and the state
 * changes only once it has answered (`setServiceWorkerSession`, at most a
 * second). The data hooks fetch only when the state is authenticated, so the
 * worker always knows the user before their data requests go out, and caches
 * them as that user's (Phase 3 T4).
 */
export function useAuth(onError: ErrorReporter) {
  const [session, setSession] = useState<AuthSession>({ state: "loading", user: null });

  /**
   * Tells the worker, then changes state, unless `isCurrent` says the caller
   * no longer wants it (the mount check after unmount). Returns whether it did.
   */
  async function applySession(response: MeResponse, isCurrent: () => boolean = () => true): Promise<boolean> {
    await setServiceWorkerSession(response);
    if (!isCurrent()) {
      return false;
    }
    setSession(toAuthSession(response));
    return true;
  }

  // An Effect Event, so the session check below runs once on mount whatever
  // `onError`'s identity.
  const reportSessionCheck = useEffectEvent((message: string | null) => {
    onError(message);
  });

  // Check the session cookie on mount.
  useEffect(() => {
    let isCurrent = true;
    getSession().then(
      async (response) => {
        if (await applySession(response, () => isCurrent)) {
          reportSessionCheck(null);
        }
      },
      (error: unknown) => {
        // The worker isn't told: a check that failed (offline, say) doesn't
        // mean signed out, and mustn't wipe the cache.
        if (isCurrent) {
          setSession(SIGNED_OUT);
          reportSessionCheck(toErrorMessage(error, "Unable to check your session"));
        }
      },
    );
    return () => {
      isCurrent = false;
    };
  }, []);

  /** Throws on failure; the login form shows the message next to its fields. */
  async function signIn(credentials: LoginRequest): Promise<void> {
    await applySession(await login(credentials));
    onError(null);
  }

  /** Adopts the session a successful signup just created. */
  async function acceptSession(response: MeResponse): Promise<void> {
    await applySession(response);
    onError(null);
  }

  async function signOut(): Promise<void> {
    try {
      await logout();
      // Don't carry an app error (or the last user's) onto the sign-in form.
      onError(null);
    } catch (error) {
      onError(toErrorMessage(error, "Unable to log out"));
    } finally {
      // Even if the logout request failed: the page now shows signed out, so
      // the worker drops the user's cached data too.
      await applySession(SIGNED_OUT_RESPONSE);
    }
  }

  return { session, signIn, acceptSession, signOut };
}
