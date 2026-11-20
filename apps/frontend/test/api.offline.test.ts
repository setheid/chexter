import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  OFFLINE_MESSAGE,
  OFFLINE_READ_MESSAGE,
  OfflineError,
  createTodo,
  getInviteStatus,
  isOfflineMessage,
  listTodos,
  login,
} from "../src/lib/api";
import { getConnectivity } from "../src/lib/connectivity";
import { OFFLINE_SIGN_IN_MESSAGE, toErrorMessage } from "../src/lib/errors";
import { setBrowserOnline } from "./offline";

/**
 * api.ts's half of the offline mode (Phase 3 T6): writes are refused before
 * they're sent, a request that can't reach the server never shows the
 * browser's own text, and each response tells the connectivity state where
 * it came from.
 */

const fetchMock = vi.fn<typeof fetch>();

function json(body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json", ...headers } });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

describe("offline", () => {
  it("refuses a write with an OfflineError, before calling fetch", async () => {
    setBrowserOnline(false);
    const attempt = createTodo({ title: "Water plants", notes: null, bucketId: null, dueDate: null });
    await expect(attempt).rejects.toBeInstanceOf(OfflineError);
    await expect(attempt).rejects.toThrow(OFFLINE_MESSAGE);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a sign-in too", async () => {
    setBrowserOnline(false);
    await expect(login({ email: "ada@example.com", password: "secret" })).rejects.toBeInstanceOf(OfflineError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("still sends a read, which the service worker may answer from its cache", async () => {
    setBrowserOnline(false);
    fetchMock.mockResolvedValue(json({ todos: [] }, { "x-sw-cached-at": "2026-11-20T15:04:00.000Z" }));
    await expect(listTodos()).resolves.toEqual({ todos: [] });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("still sends the invite check, a POST that only asks, and says it couldn't load, not that changes can't be saved", async () => {
    setBrowserOnline(false);
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const attempt = getInviteStatus("token");
    await expect(attempt).rejects.toBeInstanceOf(OfflineError);
    await expect(attempt).rejects.toThrow(OFFLINE_READ_MESSAGE);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("refuses a write after a response came from the cache, though the browser says online", async () => {
    fetchMock.mockResolvedValue(json({ todos: [] }, { "x-sw-cached-at": "2026-11-20T15:04:00.000Z" }));
    await listTodos();
    fetchMock.mockClear();
    await expect(
      createTodo({ title: "Water plants", notes: null, bucketId: null, dueDate: null }),
    ).rejects.toBeInstanceOf(OfflineError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("a request that can't reach the server", () => {
  it.each([
    ["Chromium", "Failed to fetch"],
    ["Safari", "Load failed"],
  ])("is an OfflineError with the offline text, not %s's %j", async (_browser, message) => {
    fetchMock.mockRejectedValue(new TypeError(message));
    const attempt = listTodos();
    await expect(attempt).rejects.toBeInstanceOf(OfflineError);
    const error = await attempt.catch((caught: unknown) => caught);
    expect(toErrorMessage(error, "Unable to load app data")).toBe(OFFLINE_READ_MESSAGE);
    expect((error as Error).cause).toBeInstanceOf(TypeError);
  });

  it("says changes can't be saved for a write, which a read doesn't", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(createTodo({ title: "Water plants", notes: null, bucketId: null, dueDate: null })).rejects.toThrow(
      OFFLINE_MESSAGE,
    );
  });
});

describe("isOfflineMessage", () => {
  it("knows each offline text, and nothing else", () => {
    for (const message of [OFFLINE_MESSAGE, OFFLINE_READ_MESSAGE, OFFLINE_SIGN_IN_MESSAGE]) {
      expect(isOfflineMessage(message)).toBe(true);
    }
    expect(isOfflineMessage("Unable to update task")).toBe(false);
  });
});

describe("each response reports where it came from", () => {
  it("from the cache: offline, as of its time", async () => {
    fetchMock.mockResolvedValue(json({ todos: [] }, { "x-sw-cached-at": "2026-11-20T15:04:00.000Z" }));
    await listTodos();
    expect(getConnectivity()).toEqual({ online: false, cachedAt: "2026-11-20T15:04:00.000Z" });
  });

  it("from the network: online", async () => {
    fetchMock.mockResolvedValueOnce(json({ todos: [] }, { "x-sw-cached-at": "2026-11-20T15:04:00.000Z" }));
    await listTodos();
    fetchMock.mockResolvedValueOnce(json({ todos: [] }));
    await listTodos();
    expect(getConnectivity()).toEqual({ online: true, cachedAt: null });
  });

  it("an error response from the network counts as online", async () => {
    fetchMock.mockResolvedValueOnce(json({ todos: [] }, { "x-sw-cached-at": "2026-11-20T15:04:00.000Z" }));
    await listTodos();
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ message: "Nope" }), { status: 500 }));
    await expect(listTodos()).rejects.toThrow();
    expect(getConnectivity().online).toBe(true);
  });
});
