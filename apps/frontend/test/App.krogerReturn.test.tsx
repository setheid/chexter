/** Back from Kroger's sign-in (Phase 7 T7): the screen it was started from, and how it went, said once. */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MeResponse } from "@todo-app/shared";
import { emptyProfile } from "@todo-app/shared/profile";

import App from "../src/App";
import { ANNOUNCE_DELAY_MS } from "../src/components/LiveAnnouncer";
import * as api from "../src/lib/api";
import * as cartRunsApi from "../src/lib/cartRunsApi";
import * as connectionApi from "../src/lib/krogerConnectionApi";
import type { KrogerReturn } from "../src/lib/krogerReturn";
import * as profileApi from "../src/lib/profileApi";
import { run } from "./fixtures/cartRuns";

vi.mock("../src/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/api")>();
  return {
    ...actual,
    getSession: vi.fn(),
    login: vi.fn(),
    getKrogerChoice: vi.fn(),
    listBuckets: vi.fn(),
    listTodos: vi.fn(),
    listItemSettings: vi.fn(),
    listRecipes: vi.fn(),
    listMealPlanEntries: vi.fn(),
  };
});
vi.mock("../src/lib/profileApi", () => ({ getProfile: vi.fn(), updateProfile: vi.fn() }));
vi.mock("../src/lib/krogerConnectionApi", () => ({
  getKrogerConnection: vi.fn(),
  getKrogerSignIn: vi.fn(),
  leaveForKroger: vi.fn(),
  disconnectKroger: vi.fn(),
}));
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

const signedIn: MeResponse = {
  authenticated: true,
  user: { id: "u1", email: "ada@example.com", displayName: "Ada", role: "member" },
  expiresAt: "2027-01-01T00:00:00.000Z",
  features: { kroger: true, llm: false, receiptPhotos: false, krogerCart: true },
};
const CONNECTED: KrogerReturn = { view: "cart", message: "Kroger connected.", failed: false };
const DECLINED: KrogerReturn = { view: "preferences", message: "You didn't connect Kroger.", failed: false };
const FAILED: KrogerReturn = {
  view: "preferences",
  message: "Kroger couldn't be connected. Try again.",
  failed: true,
};

beforeEach(() => {
  mocked.getSession.mockResolvedValue(signedIn);
  mocked.getKrogerChoice.mockResolvedValue({ krogerOptOut: false, krogerLocationId: null });
  mocked.listBuckets.mockResolvedValue({ buckets: [] });
  mocked.listTodos.mockResolvedValue({ todos: [] });
  mocked.listItemSettings.mockResolvedValue({ settings: [] });
  mocked.listRecipes.mockResolvedValue({ recipes: [] });
  mocked.listMealPlanEntries.mockResolvedValue({ entries: [] });
  cartApi.getCurrentCartRun.mockResolvedValue(run());
  vi.mocked(profileApi).getProfile.mockResolvedValue(emptyProfile());
  vi.mocked(connectionApi).getKrogerConnection.mockResolvedValue({ status: "none", linkedAt: null });
});

afterEach(() => {
  vi.resetAllMocks();
});

const announcer = () => screen.getByTestId("announcer");

describe("App, back from Kroger's sign-in", () => {
  it("connected from the cart: opens the cart, and says so", async () => {
    // Slow enough that the view shows, and would announce, that it's loading after the shell has said the outcome.
    cartApi.getCurrentCartRun.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve(run()), ANNOUNCE_DELAY_MS)),
    );
    render(<App krogerReturn={CONNECTED} />);
    expect(await screen.findByRole("heading", { level: 2, name: "Kroger cart" })).toBeInTheDocument();
    await waitFor(() => expect(announcer()).toHaveTextContent("Kroger connected."));
    // The cart loading after it doesn't take its place.
    await new Promise((resolve) => setTimeout(resolve, ANNOUNCE_DELAY_MS * 2));
    expect(announcer()).toHaveTextContent("Kroger connected.");
    // Shown, not built.
    expect(await screen.findByRole("heading", { name: "Example Market Exampleton" })).toBeInTheDocument();
    expect(cartApi.buildCartRun).not.toHaveBeenCalled();
  });

  it("declined from Preferences: opens Preferences, and says so", async () => {
    render(<App krogerReturn={DECLINED} />);
    expect(await screen.findByRole("heading", { level: 2, name: "Preferences" })).toBeInTheDocument();
    await waitFor(() => expect(announcer()).toHaveTextContent("You didn't connect Kroger."));
    expect(await screen.findByText("Not connected")).toBeInTheDocument();
  });

  it("failed: the error banner says so, once the session check that clears it is over", async () => {
    render(<App krogerReturn={FAILED} />);
    expect(await screen.findByText(FAILED.message)).toHaveClass("banner");
    expect(await screen.findByRole("region", { name: "Kroger account" })).toBeInTheDocument();
    expect(screen.getByText(FAILED.message)).toBeInTheDocument();
  });

  it("signed out meanwhile: says it once they're back in", async () => {
    mocked.getSession.mockResolvedValue({ authenticated: false, user: null, expiresAt: null });
    mocked.login.mockResolvedValue(signedIn);
    const user = userEvent.setup();
    render(<App krogerReturn={FAILED} />);
    await user.type(await screen.findByLabelText(/^Email/), "ada@example.com");
    expect(screen.queryByText(FAILED.message)).not.toBeInTheDocument();
    await user.type(screen.getByLabelText(/^Password/), "correct horse battery");
    await user.click(screen.getByRole("button", { name: /Sign in/ }));
    expect(await screen.findByText(FAILED.message)).toHaveClass("banner");
    expect(screen.getByRole("heading", { level: 2, name: "Preferences" })).toBeInTheDocument();
  });

  it("any other load opens on Priorities and says nothing", async () => {
    render(<App />);
    expect(await screen.findByRole("heading", { level: 2, name: "Priorities" })).toBeInTheDocument();
    expect(announcer()).toBeEmptyDOMElement();
  });
});
