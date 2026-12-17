import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Todo } from "@todo-app/shared";

import App from "../src/App";
import { ANNOUNCE_DELAY_MS } from "../src/components/LiveAnnouncer";
import * as api from "../src/lib/api";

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
    reorderTodos: vi.fn(),
  };
});

const mocked = vi.mocked(api);

const STAMP = "2026-11-01T00:00:00.000Z";

function makeTodo(id: string, title: string, priorityOrder: number): Todo {
  return {
    id,
    title,
    notes: null,
    bucketId: null,
    status: "active",
    isFlagged: true,
    source: "manual",
    dueDate: null,
    recurrence: null,
    priorityOrder,
    completedAt: null,
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

const todos = [makeTodo("t1", "Buy stamps", 0), makeTodo("t2", "Return books", 1), makeTodo("t3", "Call mom", 2)];

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  mocked.getSession.mockResolvedValue({
    authenticated: true,
    user: { id: "u1", email: "ada@example.com", displayName: "Ada", role: "member" },
    expiresAt: "2026-12-01T00:00:00.000Z",
    features: { kroger: false, llm: false, receiptPhotos: false, krogerCart: false },
  });
  mocked.listBuckets.mockResolvedValue({ buckets: [] });
  mocked.listTodos.mockResolvedValue({ todos });
  mocked.listRecipes.mockResolvedValue({ recipes: [] });
  mocked.listMealPlanEntries.mockResolvedValue({ entries: [] });
  mocked.reorderTodos.mockResolvedValue();
});

async function renderBoard() {
  render(<App />);
  await screen.findByRole("article", { name: "1 of 3: Buy stamps" });
}

const cardTitles = () => screen.getAllByRole("article").map((card) => card.getAttribute("aria-label"));

describe("PrioritiesBoard reordering", () => {
  it("gives every card a Reorder group of Move buttons, disabled at the edges", async () => {
    await renderBoard();

    for (const card of screen.getAllByRole("article")) {
      expect(within(card).getByRole("group", { name: "Reorder" })).toBeInTheDocument();
    }
    expect(screen.getByRole("button", { name: 'Move "Buy stamps" up' })).toBeDisabled();
    expect(screen.getByRole("button", { name: 'Move "Buy stamps" down' })).toBeEnabled();
    expect(screen.getByRole("button", { name: 'Move "Return books" up' })).toBeEnabled();
    expect(screen.getByRole("button", { name: 'Move "Return books" down' })).toBeEnabled();
    expect(screen.getByRole("button", { name: 'Move "Call mom" up' })).toBeEnabled();
    expect(screen.getByRole("button", { name: 'Move "Call mom" down' })).toBeDisabled();
  });

  it("keeps focus on the pressed button, so Enter again moves the same task again", async () => {
    const user = userEvent.setup();
    await renderBoard();

    screen.getByRole("button", { name: 'Move "Call mom" up' }).focus();
    await user.keyboard("{Enter}");

    expect(cardTitles()).toEqual(["1 of 3: Buy stamps", "2 of 3: Call mom", "3 of 3: Return books"]);
    expect(screen.getByRole("button", { name: 'Move "Call mom" up' })).toHaveFocus();

    await user.keyboard("{Enter}");

    expect(cardTitles()).toEqual(["1 of 3: Call mom", "2 of 3: Buy stamps", "3 of 3: Return books"]);
    expect(mocked.reorderTodos).toHaveBeenLastCalledWith({ orderedIds: ["t3", "t1", "t2"] });
    // Move up is disabled at the top, so focus is on the same card's Move down.
    expect(screen.getByRole("button", { name: 'Move "Call mom" up' })).toBeDisabled();
    expect(screen.getByRole("button", { name: 'Move "Call mom" down' })).toHaveFocus();
  });

  it("puts focus back on the pressed button when a failed save moves the card back, and alerts the failure", async () => {
    let failSave!: (error: unknown) => void;
    mocked.reorderTodos.mockReturnValue(new Promise((_resolve, reject) => (failSave = reject)));
    const user = userEvent.setup();
    await renderBoard();

    const moveUp = screen.getByRole("button", { name: 'Move "Call mom" up' });
    moveUp.focus();
    await user.keyboard("{Enter}");
    expect(cardTitles()).toEqual(["1 of 3: Buy stamps", "2 of 3: Call mom", "3 of 3: Return books"]);

    // A browser drops focus to <body> when React moves the focused card's
    // node back; jsdom doesn't, so drop it here as the save fails.
    moveUp.blur();
    await act(async () => {
      failSave(new api.ApiError(500, "Server is down"));
      await Promise.resolve();
    });

    expect(cardTitles()).toEqual(["1 of 3: Buy stamps", "2 of 3: Return books", "3 of 3: Call mom"]);
    expect(moveUp).toHaveFocus();
    // Read once, from the alert banner, not also from the announcer.
    expect(screen.getByRole("alert")).toHaveTextContent(/^Server is down$/);
    await act(() => new Promise((resolve) => setTimeout(resolve, ANNOUNCE_DELAY_MS * 2)));
    expect(screen.getByTestId("announcer")).toBeEmptyDOMElement();
  });

  it("announces the move in the app's status region", async () => {
    const user = userEvent.setup();
    await renderBoard();

    await user.click(screen.getByRole("button", { name: 'Move "Buy stamps" down' }));

    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Moved Buy stamps to position 2 of 3"));
  });

  it("keeps the drag grip out of the accessibility tree and the Tab order", async () => {
    await renderBoard();

    for (const card of screen.getAllByRole("article")) {
      const grip = card.querySelector(".drag-handle")!;
      expect(grip).toHaveAttribute("aria-hidden", "true");
      expect(grip).not.toHaveAttribute("tabindex");
    }
  });
});
