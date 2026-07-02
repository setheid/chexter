import { useEffect, useState } from "react";

import { claimSession, getSession, logout } from "../lib/api";
import { toErrorMessage } from "../lib/errors";

export type AuthState = "loading" | "authenticated" | "unauthenticated";

type ErrorReporter = (message: string | null) => void;

/**
 * Owns the session lifecycle. On mount it exchanges a `?pass=` query
 * parameter (the shared pass link) for a cookie session, then checks the
 * session cookie.
 */
export function useAuth(onError: ErrorReporter) {
  const [authState, setAuthState] = useState<AuthState>("loading");

  useEffect(() => {
    async function bootstrap() {
      try {
        const url = new URL(window.location.href);
        const pass = url.searchParams.get("pass");

        if (pass) {
          await claimSession(pass);
          url.searchParams.delete("pass");
          window.history.replaceState({}, document.title, url.toString());
        }

        const session = await getSession();
        setAuthState(session.authenticated ? "authenticated" : "unauthenticated");
        onError(null);
      } catch (error) {
        setAuthState("unauthenticated");
        onError(toErrorMessage(error, "Unable to authenticate"));
      }
    }

    void bootstrap();
    // Bootstrap runs exactly once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function claim(pass: string): Promise<void> {
    try {
      await claimSession(pass);
      setAuthState("authenticated");
      onError(null);
    } catch (error) {
      onError(toErrorMessage(error, "Unable to authenticate"));
    }
  }

  async function signOut(): Promise<void> {
    try {
      await logout();
    } catch (error) {
      onError(toErrorMessage(error, "Unable to log out"));
    } finally {
      setAuthState("unauthenticated");
    }
  }

  return { authState, claim, signOut };
}
