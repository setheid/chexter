import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { MeResponse } from "@todo-app/shared";

import { useAuth } from "../src/hooks/useAuth";
import * as api from "../src/lib/api";
import * as serviceWorker from "../src/lib/serviceWorker";

vi.mock("../src/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/api")>()),
  getSession: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
}));
vi.mock("../src/lib/serviceWorker", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/serviceWorker")>()),
  setServiceWorkerSession: vi.fn(),
}));

const mockedApi = vi.mocked(api);
const setServiceWorkerSession = vi.mocked(serviceWorker.setServiceWorkerSession);

const signedOut: MeResponse = { authenticated: false, user: null, expiresAt: null };
const signedIn: MeResponse = {
  authenticated: true,
  user: { id: "u1", email: "ada@example.com", displayName: "Ada", role: "member" },
  expiresAt: "2026-12-01T00:00:00.000Z",
  features: { kroger: false, llm: false, receiptPhotos: false, krogerCart: false },
};

/** setServiceWorkerSession calls that wait until the test lets them finish, as a worker's reply would. */
function heldWorkerReplies() {
  const replies: Array<() => void> = [];
  setServiceWorkerSession.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        replies.push(resolve);
      }),
  );
  return replies;
}

afterEach(() => {
  vi.resetAllMocks();
});

/**
 * Phase 3 T4: the service worker learns of every session change before the
 * page acts on it, so the data hooks (which fetch only when authenticated)
 * can't send a request the worker would cache under the previous user.
 */
describe("useAuth tells the service worker first", () => {
  it("the session check: authenticated only after the worker has the session", async () => {
    mockedApi.getSession.mockResolvedValue(signedIn);
    const replies = heldWorkerReplies();
    const { result } = renderHook(() => useAuth(vi.fn()));

    await waitFor(() => expect(setServiceWorkerSession).toHaveBeenCalledWith(signedIn));
    expect(result.current.session.state).toBe("loading");

    act(() => replies[0]());
    await waitFor(() => expect(result.current.session.state).toBe("authenticated"));
  });

  it("a failed session check isn't told: offline isn't signed out", async () => {
    mockedApi.getSession.mockRejectedValue(new TypeError("Failed to fetch"));
    const { result } = renderHook(() => useAuth(vi.fn()));

    await waitFor(() => expect(result.current.session.state).toBe("unauthenticated"));
    expect(setServiceWorkerSession).not.toHaveBeenCalled();
  });

  it("sign-in: authenticated only after the worker has the new session", async () => {
    mockedApi.getSession.mockResolvedValue(signedOut);
    setServiceWorkerSession.mockResolvedValue(undefined);
    const { result } = renderHook(() => useAuth(vi.fn()));
    await waitFor(() => expect(result.current.session.state).toBe("unauthenticated"));

    const replies = heldWorkerReplies();
    mockedApi.login.mockResolvedValue(signedIn);
    let signedInPromise!: Promise<void>;
    act(() => {
      signedInPromise = result.current.signIn({ email: "ada@example.com", password: "correct horse battery" });
    });

    await waitFor(() => expect(setServiceWorkerSession).toHaveBeenLastCalledWith(signedIn));
    expect(result.current.session.state).toBe("unauthenticated");

    await act(async () => {
      replies[0]();
      await signedInPromise;
    });
    expect(result.current.session.state).toBe("authenticated");
  });

  it("signup: the new session reaches the worker before it's adopted", async () => {
    mockedApi.getSession.mockResolvedValue(signedOut);
    setServiceWorkerSession.mockResolvedValue(undefined);
    const { result } = renderHook(() => useAuth(vi.fn()));
    await waitFor(() => expect(result.current.session.state).toBe("unauthenticated"));

    await act(() => result.current.acceptSession(signedIn));

    expect(setServiceWorkerSession).toHaveBeenLastCalledWith(signedIn);
    expect(result.current.session.state).toBe("authenticated");
  });

  it("sign-out tells the worker, even when the logout request fails", async () => {
    mockedApi.getSession.mockResolvedValue(signedIn);
    setServiceWorkerSession.mockResolvedValue(undefined);
    const onError = vi.fn();
    const { result } = renderHook(() => useAuth(onError));
    await waitFor(() => expect(result.current.session.state).toBe("authenticated"));

    mockedApi.logout.mockRejectedValue(new TypeError("Failed to fetch"));
    await act(() => result.current.signOut());

    expect(setServiceWorkerSession).toHaveBeenLastCalledWith(signedOut);
    expect(result.current.session.state).toBe("unauthenticated");
    expect(onError).toHaveBeenLastCalledWith("Failed to fetch");
  });
});
