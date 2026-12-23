import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Bucket, MeResponse, Todo } from "@todo-app/shared";

import App from "../src/App";
import * as api from "../src/lib/api";
import * as cartRunsApi from "../src/lib/cartRunsApi";
import { reviewRun, run } from "./fixtures/cartRuns";

/** Build Kroger cart opens the cart view, which builds; a press left behind doesn't build later. */

vi.mock("../src/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/api")>();
  return {
    ...actual,
    getSession: vi.fn(),
    getKrogerChoice: vi.fn(),
    listBuckets: vi.fn(),
    listTodos: vi.fn(),
    listItemSettings: vi.fn(),
    listRecipes: vi.fn(),
    listMealPlanEntries: vi.fn(),
  };
});
vi.mock("../src/lib/cartRunsApi", () => ({
  getCurrentCartRun: vi.fn(),
  getCartRun: vi.fn(),
  buildCartRun: vi.fn(),
  updateCartLine: vi.fn(),
  searchCartLine: vi.fn(),
  discardCartRun: vi.fn(),
  sendCartRun: vi.fn(),
  markCartRunDone: vi.fn(),
}));

const mocked = vi.mocked(api);
const cartApi = vi.mocked(cartRunsApi);

const STAMP = "2026-11-01T00:00:00.000Z";
const signedIn: MeResponse = {
  authenticated: true,
  user: { id: "u1", email: "ada@example.com", displayName: "Ada", role: "member" },
  expiresAt: "2027-01-01T00:00:00.000Z",
  features: { kroger: true, llm: false, receiptPhotos: false, krogerCart: false },
};
const groceries: Bucket = {
  id: "b1",
  name: "Groceries",
  type: "general",
  color: "#F97316",
  sortOrder: 0,
  archivedAt: null,
  system: "groceries",
  createdAt: STAMP,
  updatedAt: STAMP,
};
const milk: Todo = {
  id: "t1",
  title: "Milk",
  notes: null,
  bucketId: groceries.id,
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

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  mocked.getSession.mockResolvedValue(signedIn);
  mocked.getKrogerChoice.mockResolvedValue({ krogerOptOut: false, krogerLocationId: "00000001" });
  mocked.listBuckets.mockResolvedValue({ buckets: [groceries] });
  mocked.listTodos.mockResolvedValue({ todos: [milk] });
  mocked.listItemSettings.mockResolvedValue({ settings: [] });
  mocked.listRecipes.mockResolvedValue({ recipes: [] });
  mocked.listMealPlanEntries.mockResolvedValue({ entries: [] });
});

afterEach(() => {
  vi.resetAllMocks();
});

async function pressBuild() {
  const user = userEvent.setup();
  render(<App />);
  const lists = await screen.findByRole("navigation", { name: "Lists" });
  await user.click(await within(lists).findByRole("button", { name: /Groceries/ }));
  await user.click(await screen.findByRole("button", { name: /Build Kroger cart/ }));
  expect(await screen.findByRole("heading", { level: 2, name: "Kroger cart" })).toBeInTheDocument();
  return user;
}

describe("Build Kroger cart", () => {
  it("opens the cart view, which builds", async () => {
    cartApi.getCurrentCartRun.mockResolvedValue(null);
    cartApi.buildCartRun.mockResolvedValue(run({ status: "building", lines: [] }));
    await pressBuild();
    await waitFor(() => expect(cartApi.buildCartRun).toHaveBeenCalledOnce());
  });

  it("doesn't build when the cart is opened later, after the press was left behind", async () => {
    // Left before the current run is known.
    cartApi.getCurrentCartRun.mockReturnValueOnce(new Promise(() => undefined));
    const user = await pressBuild();
    await waitFor(() => expect(cartApi.getCurrentCartRun).toHaveBeenCalledOnce());
    await user.click(screen.getByRole("button", { name: /Priorities/ }));
    expect(screen.getByRole("heading", { level: 2, name: "Priorities" })).toBeInTheDocument();

    cartApi.getCurrentCartRun.mockResolvedValue(reviewRun());
    await user.click(screen.getByRole("button", { name: /^Kroger cart/ }));
    expect(await screen.findByRole("heading", { name: "Example Market Exampleton" })).toBeInTheDocument();
    expect(cartApi.buildCartRun).not.toHaveBeenCalled();
  });
});
