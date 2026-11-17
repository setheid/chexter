import { useEffect, useEffectEvent, useState } from "react";

import type { LoginRequest, MeResponse, User } from "@todo-app/shared";

import { getSession, login, logout } from "../lib/api";
import { toErrorMessage } from "../lib/errors";

/** The signed-in user travels with the state, so it exists exactly when authenticated. */
export type AuthSession = { state: "loading" | "unauthenticated"; user: null } | { state: "authenticated"; user: User };

const SIGNED_OUT: AuthSession = { state: "unauthenticated", user: null };

type ErrorReporter = (message: string | null) => void;

function toAuthSession(response: MeResponse): AuthSession {
  return response.authenticated ? { state: "authenticated", user: response.user } : SIGNED_OUT;
}

/**
 * Owns the session lifecycle: checks the session cookie on mount, signs in
 * with email and password, and signs out.
 */
export function useAuth(onError: ErrorReporter) {
  const [session, setSession] = useState<AuthSession>({ state: "loading", user: null });

  function applySession(response: MeResponse) {
    setSession(toAuthSession(response));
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
      (response) => {
        if (isCurrent) {
          setSession(toAuthSession(response));
          reportSessionCheck(null);
        }
      },
      (error: unknown) => {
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
    applySession(await login(credentials));
    onError(null);
  }

  /** Adopts the session a successful signup just created. */
  function acceptSession(response: MeResponse): void {
    applySession(response);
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
      setSession(SIGNED_OUT);
    }
  }

  return { session, signIn, acceptSession, signOut };
}
