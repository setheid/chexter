import { useEffect, useState } from "react";

import type { LoginRequest, MeResponse, User } from "@todo-app/shared";

import { getSession, login, logout } from "../lib/api";
import { toErrorMessage } from "../lib/errors";

/** The signed-in user travels with the state, so it exists exactly when authenticated. */
export type AuthSession =
  | { state: "loading" | "unauthenticated"; user: null }
  | { state: "authenticated"; user: User };

const SIGNED_OUT: AuthSession = { state: "unauthenticated", user: null };

type ErrorReporter = (message: string | null) => void;

/**
 * Owns the session lifecycle: checks the session cookie on mount, signs in
 * with email and password, and signs out.
 */
export function useAuth(onError: ErrorReporter) {
  const [session, setSession] = useState<AuthSession>({ state: "loading", user: null });

  function applySession(response: MeResponse) {
    setSession(response.authenticated ? { state: "authenticated", user: response.user } : SIGNED_OUT);
  }

  useEffect(() => {
    async function bootstrap() {
      try {
        applySession(await getSession());
        onError(null);
      } catch (error) {
        setSession(SIGNED_OUT);
        onError(toErrorMessage(error, "Unable to check your session"));
      }
    }

    void bootstrap();
    // Bootstrap runs exactly once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
