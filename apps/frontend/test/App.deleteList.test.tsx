import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Bucket, MeResponse, Todo } from "@todo-app/shared";

import App from "../src/App";
import * as api from "../src/lib/api";
import { goOffline } from "./offline";

/** "Delete list" asks in the app's own dialog, not the browser's confirm(). */

vi.mock("../src/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/api")>();
  return {
    ...actual,
    getSession: vi.fn(),
    listBuckets: vi.fn(),
    listTodos: vi.fn(),
    listItemSettings: vi.fn(() => Promise.resolve({ settings: [] })),
    listRecipes: vi.fn(),
    listMealPlanEntries: vi.fn(),
    deleteBucket: vi.fn(),
    login: vi.fn(),
    logout: vi.fn(),
  };
});

const mocked = vi.mocked(api);

const signedIn: MeResponse = {
  authenticated: true,
  user: { id: "u1", email: "ada@example.com", displayName: "Ada", role: "member" },
  expiresAt: "2026-12-01T00:00:00.000Z",
  features: { kroger: false, llm: false, receiptPhotos: false, krogerCart: false },
};

const STAMP = "2026-11-01T00:00:00.000Z";
const errands: Bucket = {
  id: "b1",
  name: "Errands",
  type: "general",
  color: "#F97316",
  sortOrder: 0,
  archivedAt: null,
  system: null,
  createdAt: STAMP,
  updatedAt: STAMP,
};

function task(id: string, title: string): Todo {
  return {
    id,
    title,
    notes: null,
    bucketId: errands.id,
    status: "active",
    isFlagged: false,
    source: "manual",
    dueDate: null,
    recurrence: null,
    priorityOrder: 0,
    completedAt: null,
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  mocked.getSession.mockResolvedValue(signedIn);
  mocked.listBuckets.mockResolvedValue({ buckets: [errands] });
  mocked.listTodos.mockResolvedValue({ todos: [task("t1", "Buy stamps"), task("t2", "Return books")] });
  mocked.listRecipes.mockResolvedValue({ recipes: [] });
  mocked.listMealPlanEntries.mockResolvedValue({ entries: [] });
  mocked.deleteBucket.mockResolvedValue(undefined);
  mocked.logout.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

async function openErrands() {
  const user = userEvent.setup();
  render(<App />);
  const lists = await screen.findByRole("navigation", { name: "Lists" });
  await user.click(await within(lists).findByRole("button", { name: /Errands/ }));
  expect(await screen.findByText("Buy stamps")).toBeInTheDocument();
  return user;
}

describe("Delete list", () => {
  it("asks first, saying how many tasks go with it, with focus on Cancel", async () => {
    const confirmSpy = vi.spyOn(window, "confirm");
    const user = await openErrands();

    await user.click(screen.getByRole("button", { name: "Delete list" }));

    const dialog = screen.getByRole("dialog", { name: "Delete the list “Errands”?" });
    expect(dialog).toHaveAccessibleDescription("Its 2 tasks will be deleted too. This can’t be undone.");
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("keeps the list when cancelled", async () => {
    const user = await openErrands();

    await user.click(screen.getByRole("button", { name: "Delete list" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mocked.deleteBucket).not.toHaveBeenCalled();
    expect(screen.getByText("Buy stamps")).toBeInTheDocument();
  });

  it("deletes the list when confirmed, and goes to Priorities", async () => {
    const user = await openErrands();

    await user.click(screen.getByRole("button", { name: "Delete list" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete list" }));

    expect(mocked.deleteBucket).toHaveBeenCalledWith("b1");
    expect(await screen.findByRole("heading", { level: 2, name: "Priorities" })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("doesn't ask again after the session ends and someone signs in", async () => {
    const user = await openErrands();
    await user.click(screen.getByRole("button", { name: "Delete list" }));
    expect(screen.getByRole("dialog", { name: "Delete the list “Errands”?" })).toBeInTheDocument();

    // jsdom's modal leaves the page behind it clickable, which stands in for the session ending under it.
    await user.click(screen.getByRole("button", { name: "Log out" }));
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    mocked.login.mockResolvedValue({
      ...signedIn,
      user: { id: "u2", email: "grace@example.com", displayName: "Grace", role: "member" },
    });
    await user.type(screen.getByLabelText(/^Email/), "grace@example.com");
    await user.type(screen.getByLabelText(/^Password/), "correct horse battery");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByText("Signed in as Grace")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mocked.deleteBucket).not.toHaveBeenCalled();
  });

  it("disables the delete if the connection goes while it asks", async () => {
    const user = await openErrands();

    await user.click(screen.getByRole("button", { name: "Delete list" }));
    goOffline();

    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete list" })).toBeDisabled();
  });
});
