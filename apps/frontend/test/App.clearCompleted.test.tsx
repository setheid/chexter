import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Bucket, MeResponse, Todo } from "@todo-app/shared";

import App from "../src/App";
import * as api from "../src/lib/api";

/** "Clear" on a list's Completed divider asks first, then clears in one request. */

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
    clearCompleted: vi.fn(),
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
const grace: MeResponse = {
  ...signedIn,
  user: { id: "u2", email: "grace@example.com", displayName: "Grace", role: "member" },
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

const groceries: Bucket = { ...errands, id: "b2", name: "Groceries", type: "shopping", system: "groceries" };

function task(id: string, title: string, extra: Partial<Todo> = {}): Todo {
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
    ...extra,
  };
}

const done = (id: string, title: string, bucketId = errands.id) =>
  task(id, title, { bucketId, status: "completed", completedAt: STAMP });

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  mocked.getSession.mockResolvedValue(signedIn);
  mocked.listBuckets.mockResolvedValue({ buckets: [errands, groceries] });
  mocked.listTodos.mockResolvedValue({
    todos: [
      task("t1", "Haircut"),
      done("t2", "Buy stamps"),
      done("t3", "Return books"),
      done("t4", "Milk", groceries.id),
    ],
  });
  mocked.listRecipes.mockResolvedValue({ recipes: [] });
  mocked.listMealPlanEntries.mockResolvedValue({ entries: [] });
  mocked.logout.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.resetAllMocks();
});

async function openList(name: string) {
  const user = userEvent.setup();
  render(<App />);
  const lists = await screen.findByRole("navigation", { name: "Lists" });
  await user.click(await within(lists).findByRole("button", { name: new RegExp(name) }));
  expect(await screen.findByRole("heading", { level: 2, name })).toBeInTheDocument();
  return user;
}

/** Logs out and signs Grace in. jsdom's modal leaves the page behind it clickable, which stands in for the session ending under it. */
async function signInAsGrace(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Log out" }));
  expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
  mocked.login.mockResolvedValue(grace);
  await user.type(screen.getByLabelText(/^Email/), "grace@example.com");
  await user.type(screen.getByLabelText(/^Password/), "correct horse battery");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  expect(await screen.findByText("Signed in as Grace")).toBeInTheDocument();
}

/** Whether a dialog was open each time `text` came into the page. */
function dialogOpenWhenShown(text: string): boolean[] {
  const seen: boolean[] = [];
  let shown = false;
  const observer = new MutationObserver(() => {
    const now = document.body.textContent?.includes(text) ?? false;
    if (now && !shown) {
      seen.push(document.querySelector("dialog[open]") !== null);
    }
    shown = now;
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  stopWatching.push(() => observer.disconnect());
  return seen;
}
const stopWatching: Array<() => void> = [];
afterEach(() => {
  for (const stop of stopWatching.splice(0)) {
    stop();
  }
});

describe("Clear on a list's Completed divider", () => {
  it("asks first, naming how many, and keeps them when cancelled", async () => {
    const user = await openList("Errands");

    await user.click(screen.getByRole("button", { name: "Clear 2 completed tasks" }));

    const dialog = screen.getByRole("dialog", { name: "Clear 2 completed tasks?" });
    expect(dialog).toHaveAccessibleDescription("They’re deleted from Errands. This can’t be undone.");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(mocked.clearCompleted).not.toHaveBeenCalled();
    expect(screen.getByText("Buy stamps")).toBeInTheDocument();
  });

  it("says Purchase history keeps what was bought, on Groceries", async () => {
    const user = await openList("Groceries");

    await user.click(screen.getByRole("button", { name: "Clear 1 completed task" }));

    expect(screen.getByRole("dialog", { name: "Clear 1 completed task?" })).toHaveAccessibleDescription(
      "They’re deleted from Groceries. Purchase history keeps what you bought.",
    );
  });

  it("clears in one request, saying so until it's done, then closes with them gone", async () => {
    let finish!: () => void;
    mocked.clearCompleted.mockReturnValue(
      new Promise((resolve) => (finish = () => resolve({ deletedIds: ["t2", "t3"] }))),
    );
    const user = await openList("Errands");

    await user.click(screen.getByRole("button", { name: "Clear 2 completed tasks" }));
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Clear completed" }));

    expect(mocked.clearCompleted).toHaveBeenCalledExactlyOnceWith("b1");
    const busy = within(dialog).getByRole("button", { name: "Clearing…" });
    expect(busy).toHaveAttribute("aria-disabled", "true");
    await user.click(busy);
    expect(mocked.clearCompleted).toHaveBeenCalledOnce();

    await act(() => Promise.resolve(finish()));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.queryByText("Buy stamps")).not.toBeInTheDocument();
    expect(screen.getByText("Haircut")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /^Completed/ })).not.toBeInTheDocument();
  });

  it("closes on a failure, with the reason in the banner and the tasks still there", async () => {
    mocked.clearCompleted.mockRejectedValue(new api.ApiError(500, "Server is down"));
    const user = await openList("Errands");

    await user.click(screen.getByRole("button", { name: "Clear 2 completed tasks" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Clear completed" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("alert")).toHaveTextContent("Server is down");
    expect(screen.getByText("Buy stamps")).toBeInTheDocument();
  });

  it("reports a failure once the dialog has closed, where a screen reader reads it", async () => {
    mocked.clearCompleted.mockRejectedValue(new api.ApiError(500, "Server is down"));
    const user = await openList("Errands");
    const openAtReport = dialogOpenWhenShown("Server is down");

    await user.click(screen.getByRole("button", { name: "Clear 2 completed tasks" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Clear completed" }));

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Server is down"));
    expect(openAtReport).toEqual([false]);
  });

  it("reloads the list when tasks it showed were already gone, and counts them as cleared", async () => {
    // Another tab cleared Errands: the server has nothing left to delete.
    mocked.clearCompleted.mockResolvedValue({ deletedIds: [] });
    const user = await openList("Errands");
    mocked.listTodos.mockResolvedValue({ todos: [task("t1", "Haircut"), done("t4", "Milk", groceries.id)] });

    await user.click(screen.getByRole("button", { name: "Clear 2 completed tasks" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Clear completed" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.queryByText("Buy stamps")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /^Completed/ })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("announcer")).toHaveTextContent("Cleared 2 completed tasks"));
  });

  it("doesn't ask again after the session ends and someone signs in", async () => {
    const user = await openList("Errands");
    await user.click(screen.getByRole("button", { name: "Clear 2 completed tasks" }));
    expect(screen.getByRole("dialog", { name: "Clear 2 completed tasks?" })).toBeInTheDocument();

    await signInAsGrace(user);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mocked.clearCompleted).not.toHaveBeenCalled();
  });

  it("leaves the next person's Clear alone when the previous session's clear ends", async () => {
    let finish!: () => void;
    mocked.clearCompleted.mockReturnValueOnce(
      new Promise((resolve) => (finish = () => resolve({ deletedIds: ["t2", "t3"] }))),
    );
    const user = await openList("Errands");
    await user.click(screen.getByRole("button", { name: "Clear 2 completed tasks" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Clear completed" }));
    expect(screen.getByRole("button", { name: "Clearing…" })).toBeInTheDocument();

    // Grace's lists are her own records: parsed afresh, as the API client does.
    mocked.listBuckets.mockResolvedValue({ buckets: [{ ...errands }, { ...groceries }] });
    await signInAsGrace(user);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const lists = screen.getByRole("navigation", { name: "Lists" });
    await user.click(within(lists).getByRole("button", { name: /Errands/ }));
    await user.click(await screen.findByRole("button", { name: "Clear 2 completed tasks" }));
    const dialog = screen.getByRole("dialog", { name: "Clear 2 completed tasks?" });
    expect(within(dialog).getByRole("button", { name: "Clear completed" })).not.toHaveAttribute("aria-disabled");

    await act(() => Promise.resolve(finish()));

    expect(screen.getByRole("dialog", { name: "Clear 2 completed tasks?" })).toBeInTheDocument();
    expect(screen.getByText("Buy stamps")).toBeInTheDocument();
  });
});

describe("the Completed divider, going from one list to another", () => {
  // jsdom lays nothing out and has no Web Animations: each keyed element
  // sits 100px below the one before it, and a glide is a recorded call.
  const animate = vi.fn();
  beforeEach(() => {
    Object.assign(Element.prototype, { animate, getAnimations: () => [] });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const keyed = this instanceof HTMLElement && this.dataset.flipKey !== undefined;
      const index = keyed && this.parentElement ? [...this.parentElement.children].indexOf(this) : 0;
      return new DOMRect(0, index * 100, 100, 100);
    });
  });
  afterEach(() => {
    const prototype = Element.prototype as Partial<Element>;
    delete prototype.animate;
    delete prototype.getAnimations;
  });

  it("stays put rather than gliding from where it was on the last list", async () => {
    mocked.listTodos.mockResolvedValue({
      todos: [
        task("t1", "Haircut"),
        task("t5", "Oil change"),
        task("t6", "Recycling"),
        done("t2", "Buy stamps"),
        done("t4", "Milk", groceries.id),
      ],
    });
    const user = await openList("Errands");
    // Below Errands' three tasks; on Groceries, below the all-done note.
    expect(screen.getByRole("heading", { name: "Completed (1)" }).parentElement?.getBoundingClientRect().top).toBe(300);

    const lists = screen.getByRole("navigation", { name: "Lists" });
    await user.click(within(lists).getByRole("button", { name: /Groceries/ }));
    expect(await screen.findByRole("heading", { level: 2, name: "Groceries" })).toBeInTheDocument();

    expect(animate).not.toHaveBeenCalled();
  });
});
