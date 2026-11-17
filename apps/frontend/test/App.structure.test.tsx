import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Bucket, MeResponse, Todo, User } from "@todo-app/shared";

import App from "../src/App";
import * as api from "../src/lib/api";

vi.mock("../src/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/api")>();
  return {
    ...actual,
    getSession: vi.fn(),
    listBuckets: vi.fn(),
    listTodos: vi.fn(),
    listRecipes: vi.fn(),
    listMealPlanEntries: vi.fn(),
    listInvites: vi.fn(),
    getInviteStatus: vi.fn(),
  };
});

const mocked = vi.mocked(api);

const STAMP = "2026-11-01T00:00:00.000Z";

function signedInAs(role: User["role"]): MeResponse {
  return {
    authenticated: true,
    user: { id: "u1", email: "ada@example.com", displayName: "Ada", role },
    expiresAt: "2026-12-01T00:00:00.000Z",
  };
}

function makeBucket(overrides: Partial<Bucket>): Bucket {
  return {
    id: "b1",
    name: "Errands",
    type: "general",
    color: "#F97316",
    sortOrder: 0,
    archivedAt: null,
    system: null,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...overrides,
  };
}

function makeTodo(overrides: Partial<Todo>): Todo {
  return {
    id: "t1",
    title: "Task",
    notes: null,
    bucketId: "b1",
    status: "active",
    isFlagged: false,
    source: "manual",
    dueDate: null,
    priorityOrder: 0,
    completedAt: null,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...overrides,
  };
}

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  document.title = "Todo App";
  mocked.listBuckets.mockResolvedValue({
    buckets: [makeBucket({ id: "b1", name: "Errands" }), makeBucket({ id: "b2", name: "Garden", sortOrder: 1 })],
  });
  mocked.listTodos.mockResolvedValue({
    todos: [
      makeTodo({ id: "t1", title: "Buy stamps", isFlagged: true, priorityOrder: 0 }),
      makeTodo({ id: "t2", title: "Return library books", isFlagged: true, priorityOrder: 1 }),
      makeTodo({ id: "t3", title: "Prune roses", bucketId: "b2", priorityOrder: 2 }),
    ],
  });
  mocked.listRecipes.mockResolvedValue({ recipes: [] });
  mocked.listMealPlanEntries.mockResolvedValue({ entries: [] });
  mocked.listInvites.mockResolvedValue({ invites: [] });
});

afterEach(() => {
  vi.resetAllMocks();
});

/** Renders the signed-in app and waits for the buckets to load. */
async function renderApp(role: User["role"] = "member") {
  mocked.getSession.mockResolvedValue(signedInAs(role));
  render(<App />);
  await screen.findByRole("button", { name: /^Errands/ });
  return userEvent.setup();
}

function viewButton(name: string) {
  return within(screen.getByRole("navigation", { name: "Views" })).getByRole("button", { name });
}

function bucketButton(name: RegExp) {
  return within(screen.getByRole("navigation", { name: "Buckets" })).getByRole("button", { name });
}

describe("page title", () => {
  it("names the sign-in page", async () => {
    mocked.getSession.mockResolvedValue({ authenticated: false, user: null, expiresAt: null });
    render(<App />);

    // The title is set in an effect, which can land after the heading renders.
    await waitFor(() => expect(document.title).toBe("Sign in · Todo App"));
  });

  it("names the signup page", async () => {
    window.history.replaceState(null, "", "/signup");
    mocked.getSession.mockResolvedValue({ authenticated: false, user: null, expiresAt: null });
    mocked.getInviteStatus.mockResolvedValue({ valid: true });
    render(<App inviteToken="tok" />);

    await waitFor(() => expect(document.title).toBe("Create your account · Todo App"));
  });

  it("names the signup page's invalid-invite screen after its heading", async () => {
    window.history.replaceState(null, "", "/signup");
    mocked.getSession.mockResolvedValue({ authenticated: false, user: null, expiresAt: null });
    mocked.getInviteStatus.mockResolvedValue({ valid: false, reason: "expired" });
    render(<App inviteToken="tok" />);

    await waitFor(() => expect(document.title).toBe("This invite has expired · Todo App"));
  });

  it("names the already-signed-in page", async () => {
    window.history.replaceState(null, "", "/signup");
    mocked.getSession.mockResolvedValue(signedInAs("admin"));
    render(<App inviteToken="tok" />);

    await waitFor(() => expect(document.title).toBe("You're already signed in · Todo App"));
  });

  it("follows the view and the selected bucket", async () => {
    const user = await renderApp("admin");
    expect(document.title).toBe("Priorities · Todo App");

    await user.click(viewButton("Due date"));
    expect(document.title).toBe("Due date · Todo App");

    await user.click(viewButton("Meal planning"));
    expect(document.title).toBe("Meal planning · Todo App");

    await user.click(viewButton("Invites"));
    expect(document.title).toBe("Invites · Todo App");

    await user.click(bucketButton(/^Garden/));
    expect(document.title).toBe("Garden · Todo App");
  });
});

describe("landmarks and skip link", () => {
  it("gives the sign-in page a main landmark", async () => {
    mocked.getSession.mockResolvedValue({ authenticated: false, user: null, expiresAt: null });
    render(<App />);

    await screen.findByRole("heading", { name: "Sign in" });
    expect(screen.getByRole("main")).toContainElement(screen.getByRole("form", { name: "Sign in" }));
  });

  it("labels the sidebar and its two navigation lists", async () => {
    await renderApp();

    expect(screen.getByRole("complementary", { name: "Navigation and buckets" })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Views" })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Buckets" })).toBeInTheDocument();
    // The page header sits inside <main>, so it is not a banner landmark.
    expect(screen.getByRole("main")).toContainElement(screen.getByRole("heading", { level: 2, name: "Priorities" }));
  });

  it("puts the skip link first, and it moves focus to main without changing the URL", async () => {
    const user = await renderApp();

    await user.tab();
    const skipLink = screen.getByRole("link", { name: "Skip to content" });
    expect(skipLink).toHaveFocus();

    await user.keyboard("{Enter}");
    expect(screen.getByRole("main")).toHaveFocus();
    expect(window.location.hash).toBe("");
  });
});

describe("current view and bucket", () => {
  it("marks the active view with aria-current=page", async () => {
    const user = await renderApp();
    expect(viewButton("Priorities")).toHaveAttribute("aria-current", "page");
    expect(viewButton("Due date")).not.toHaveAttribute("aria-current");

    await user.click(viewButton("Due date"));
    expect(viewButton("Due date")).toHaveAttribute("aria-current", "page");
    expect(viewButton("Priorities")).not.toHaveAttribute("aria-current");
  });

  it("marks the selected bucket, and only while its view is showing", async () => {
    const user = await renderApp();
    expect(bucketButton(/^Errands/)).not.toHaveAttribute("aria-current");

    await user.click(bucketButton(/^Errands/));
    expect(bucketButton(/^Errands/)).toHaveAttribute("aria-current", "true");
    expect(bucketButton(/^Garden/)).not.toHaveAttribute("aria-current");
    expect(viewButton("Priorities")).not.toHaveAttribute("aria-current");

    await user.click(viewButton("Priorities"));
    expect(bucketButton(/^Errands/)).not.toHaveAttribute("aria-current");
  });

  it("names the views without their icons and gives bucket counts a unit", async () => {
    await renderApp();

    expect(viewButton("Priorities")).toHaveAccessibleName("Priorities");
    expect(bucketButton(/^Errands/)).toHaveAccessibleName("Errands 2 tasks");
    expect(bucketButton(/^Garden/)).toHaveAccessibleName("Garden 1 task");
  });
});

describe("focus on view change", () => {
  it("leaves focus alone on the first view after sign-in", async () => {
    await renderApp();
    expect(screen.getByRole("heading", { level: 2, name: "Priorities" })).not.toHaveFocus();
  });

  it("moves focus to the new page title when the view or bucket changes", async () => {
    const user = await renderApp();

    viewButton("Due date").focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("heading", { level: 2, name: "Due date" })).toHaveFocus();

    bucketButton(/^Errands/).focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("heading", { level: 2, name: "Errands" })).toHaveFocus();

    bucketButton(/^Garden/).focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("heading", { level: 2, name: "Garden" })).toHaveFocus();
  });

  it("moves focus to the page title when leaving the already-signed-in page", async () => {
    window.history.replaceState(null, "", "/signup");
    mocked.getSession.mockResolvedValue(signedInAs("member"));
    render(<App inviteToken="tok" />);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Go to my to-dos" }));
    expect(screen.getByRole("heading", { level: 2, name: "Priorities" })).toHaveFocus();
  });
});

describe("Priorities cards", () => {
  it("carries the rank in the card's name, not a bare number", async () => {
    await renderApp();

    expect(screen.getByRole("article", { name: "1 of 2: Buy stamps" })).toBeInTheDocument();
    expect(screen.getByRole("article", { name: "2 of 2: Return library books" })).toBeInTheDocument();
  });
});
