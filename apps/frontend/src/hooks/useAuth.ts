import { useEffect, useState } from "react";

import type { LoginRequest, MeResponse, User } from "@todo-app/shared";

import { getSession, login, logout } from "../lib/api";
import { toErrorMessage } from "../lib/errors";

export type AuthState = "loading" | "authenticated" | "unauthenticated";

type ErrorReporter = (message: string | null) => void;

/**
 * Owns the session lifecycle: checks the session cookie on mount, signs in
 * with email and password, and signs out.
 *
 * `user` is null when signed out, and also for a leftover legacy passcode
 * session (authenticated, but with no user); those stop working in T9.
 */
export function useAuth(onError: ErrorReporter) {
  const [authState, setAuthState] = useState<AuthState>("loading");
  const [user, setUser] = useState<User | null>(null);

  function applySession(session: MeResponse) {
    setUser(session.user);
    setAuthState(session.authenticated ? "authenticated" : "unauthenticated");
  }

  useEffect(() => {
    async function bootstrap() {
      try {
        applySession(await getSession());
        onError(null);
      } catch (error) {
        setAuthState("unauthenticated");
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
  function acceptSession(session: MeResponse): void {
    applySession(session);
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
      setUser(null);
      setAuthState("unauthenticated");
    }
  }

  return { authState, user, signIn, acceptSession, signOut };
}
