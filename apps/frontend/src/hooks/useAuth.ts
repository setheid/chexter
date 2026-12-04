import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { LoginRequest, MeResponse, SessionFeatures, User } from "@todo-app/shared";

import { getSession, login, logout, OfflineError } from "../lib/api";
import { OFFLINE_SIGN_IN_MESSAGE, toErrorMessage } from "../lib/errors";
import { setServiceWorkerSession } from "../lib/serviceWorker";

/**
 * The signed-in user travels with the state, so it exists exactly when
 * authenticated, and so do the features the server has on for them.
 */
export type AuthSession =
  | { state: "loading" | "unauthenticated"; user: null }
  | { state: "authenticated"; user: User; features: SessionFeatures };

const SIGNED_OUT: AuthSession = { state: "unauthenticated", user: null };
const SIGNED_OUT_RESPONSE: MeResponse = { authenticated: false, user: null, expiresAt: null };

type ErrorReporter = (message: string | null) => void;

function toAuthSession(response: MeResponse): AuthSession {
  return response.authenticated
    ? { state: "authenticated", user: response.user, features: response.features }
    : SIGNED_OUT;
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

  // Session checks started so far, and the latest one whose answer was
  // applied. A newer check's answer always wins: the mount check landing
  // after a reconnect's check can't undo it.
  const checks = useRef({ started: 0, applied: 0 });

  /** What the sign-in page says when a check couldn't get an answer. */
  function sessionCheckFailure(error: unknown): string {
    // Offline with no cached session (none is kept signed out, or it's over
    // 24 hours old): the sign-in page says why.
    return error instanceof OfflineError
      ? OFFLINE_SIGN_IN_MESSAGE
      : toErrorMessage(error, "Unable to check your session");
  }

  // Check the session cookie on mount.
  useEffect(() => {
    let isCurrent = true;
    const thisCheck = ++checks.current.started;
    const isLatest = () => isCurrent && checks.current.applied < thisCheck;
    getSession().then(
      async (response) => {
        if (await applySession(response, isLatest)) {
          checks.current.applied = thisCheck;
          reportSessionCheck(null);
        }
      },
      (error: unknown) => {
        // The worker isn't told: a check that failed (offline, say) doesn't
        // mean signed out, and mustn't wipe the cache.
        if (isLatest()) {
          setSession(SIGNED_OUT);
          reportSessionCheck(sessionCheckFailure(error));
        }
      },
    );
    return () => {
      isCurrent = false;
    };
  }, []);

  /**
   * Checks the session again, back online (App): a session shown from the
   * worker's cache may have ended on the server meanwhile, and a check that
   * couldn't get through left the sign-in page up though the cookie may still
   * be good. Resolves to the server's answer once applied, or null if it
   * couldn't get one, which changes nothing (on the sign-in page, its error
   * says why again).
   */
  async function recheckSession(): Promise<MeResponse | null> {
    const thisCheck = ++checks.current.started;
    const isLatest = () => checks.current.applied < thisCheck;
    let response: MeResponse;
    try {
      response = await getSession();
    } catch (error) {
      if (isLatest() && session.state === "unauthenticated") {
        onError(sessionCheckFailure(error));
      }
      return null;
    }
    if (!(await applySession(response, isLatest))) {
      return null;
    }
    checks.current.applied = thisCheck;
    return response;
  }

  /** A session the user just made or ended: newer than any check still waiting for its answer. */
  function applyOwnSession(response: MeResponse): Promise<boolean> {
    checks.current.applied = ++checks.current.started;
    return applySession(response);
  }

  /** Throws on failure; the login form shows the message next to its fields. */
  async function signIn(credentials: LoginRequest): Promise<void> {
    await applyOwnSession(await login(credentials));
    onError(null);
  }

  /** Adopts the session a successful signup just created. */
  async function acceptSession(response: MeResponse): Promise<void> {
    await applyOwnSession(response);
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
      await applyOwnSession(SIGNED_OUT_RESPONSE);
    }
  }

  return { session, signIn, acceptSession, signOut, recheckSession };
}
