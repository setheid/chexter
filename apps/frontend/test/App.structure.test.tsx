import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Bucket, MeResponse, Todo, User } from "@todo-app/shared";

import App from "../src/App";
import { NARROW_LAYOUT_QUERY } from "../src/hooks/useNavMenu";
import * as api from "../src/lib/api";
import { PRESET_BUCKET_COLORS } from "../src/lib/constants";
import { goOffline, goOnline } from "./offline";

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
    features: { kroger: false, llm: false, receiptPhotos: false, krogerCart: false },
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
    recurrence: null,
    priorityOrder: 0,
    completedAt: null,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...overrides,
  };
}

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  document.title = "Chexter";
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
  return within(screen.getByRole("navigation", { name: "Lists" })).getByRole("button", { name });
}

describe("page title", () => {
  it("names the sign-in page", async () => {
    mocked.getSession.mockResolvedValue({ authenticated: false, user: null, expiresAt: null });
    render(<App />);

    // The title is set in an effect, which can land after the heading renders.
    await waitFor(() => expect(document.title).toBe("Sign in · Chexter"));
  });

  it("names the signup page", async () => {
    window.history.replaceState(null, "", "/signup");
    mocked.getSession.mockResolvedValue({ authenticated: false, user: null, expiresAt: null });
    mocked.getInviteStatus.mockResolvedValue({ valid: true });
    render(<App inviteToken="tok" />);

    await waitFor(() => expect(document.title).toBe("Create your account · Chexter"));
  });

  it("names the signup page's invalid-invite screen after its heading", async () => {
    window.history.replaceState(null, "", "/signup");
    mocked.getSession.mockResolvedValue({ authenticated: false, user: null, expiresAt: null });
    mocked.getInviteStatus.mockResolvedValue({ valid: false, reason: "expired" });
    render(<App inviteToken="tok" />);

    await waitFor(() => expect(document.title).toBe("This invite has expired · Chexter"));
  });

  it("names the already-signed-in page", async () => {
    window.history.replaceState(null, "", "/signup");
    mocked.getSession.mockResolvedValue(signedInAs("admin"));
    render(<App inviteToken="tok" />);

    await waitFor(() => expect(document.title).toBe("You're already signed in · Chexter"));
  });

  it("follows the view and the selected bucket", async () => {
    const user = await renderApp("admin");
    expect(document.title).toBe("Priorities · Chexter");

    await user.click(viewButton("Due date"));
    expect(document.title).toBe("Due date · Chexter");

    await user.click(viewButton("Meal planning"));
    expect(document.title).toBe("Meal planning · Chexter");

    await user.click(viewButton("Invites"));
    expect(document.title).toBe("Invites · Chexter");

    await user.click(bucketButton(/^Garden/));
    expect(document.title).toBe("Garden · Chexter");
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

    expect(screen.getByRole("complementary", { name: "Navigation and lists" })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Views" })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Lists" })).toBeInTheDocument();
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

  it("loads Meal planning's code when it's opened, and shows the screen", async () => {
    const user = await renderApp();

    await user.click(viewButton("Meal planning"));
    expect(await screen.findByRole("button", { name: "Weekly Plan" })).toBeInTheDocument();
    expect(screen.getByText("No recipes yet — create one to get started.")).toBeInTheDocument();
    expect(screen.queryByText("Loading meal planning…")).not.toBeInTheDocument();
  });

  it("names the views without their icons and gives list counts a unit", async () => {
    await renderApp();

    expect(viewButton("Priorities")).toHaveAccessibleName("Priorities");
    expect(bucketButton(/^Errands/)).toHaveAccessibleName("Errands 2 on the list");
    expect(bucketButton(/^Garden/)).toHaveAccessibleName("Garden 1 on the list");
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

    await user.click(await screen.findByRole("button", { name: "Go to my lists" }));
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

// The narrow layout's drawer (useNavMenu). jsdom applies no CSS, so these
// check the wiring: what's expanded, what's inert, and where focus goes.
// e2e/a11y/flows.spec.ts and the specs on the mobile-webkit project check it
// on a phone-sized screen.
describe("the narrow layout's menu", () => {
  const menuButton = () => screen.getByRole("button", { name: "Menu" });
  const closeButton = () => screen.getByRole("button", { name: "Close menu" });

  async function openMenu() {
    const user = await renderApp("admin");
    await user.click(menuButton());
    return user;
  }

  it("opens the sidebar as a drawer, Close focused and the rest of the page inert", async () => {
    const user = await renderApp();
    expect(menuButton()).toHaveAttribute("aria-expanded", "false");
    expect(menuButton()).toHaveAttribute("aria-controls", "app-sidebar");
    expect(screen.queryByRole("button", { name: "Close menu" })).not.toBeInTheDocument();

    await user.click(menuButton());
    // Its bar is inert now, so the button is out of the accessibility tree: find it by what it controls.
    expect(document.querySelector('[aria-controls="app-sidebar"]')).toHaveAttribute("aria-expanded", "true");
    expect(closeButton()).toHaveFocus();
    expect(document.getElementById("main")).toHaveAttribute("inert");
    expect(document.querySelector(".mobile-bar")).toHaveAttribute("inert");
    expect(screen.getByRole("complementary", { name: "Navigation and lists" })).not.toHaveAttribute("inert");
  });

  it("makes every other part of the shell inert, the offline banner included", async () => {
    await openMenu();
    goOffline();
    try {
      expect(screen.getByRole("region", { name: "Offline" })).toBeInTheDocument();
      const shell = document.querySelector(".app-shell")!;
      const notInert = [...shell.children]
        .filter((child) => !child.matches("#app-sidebar, .menu-backdrop") && !child.hasAttribute("inert"))
        .map((child) => child.outerHTML.slice(0, 80));
      expect(notInert).toEqual([]);
    } finally {
      goOnline();
    }
  });

  it.each([
    ["Close", async (user: ReturnType<typeof userEvent.setup>) => user.click(closeButton())],
    ["Esc", async (user: ReturnType<typeof userEvent.setup>) => user.keyboard("{Escape}")],
    [
      "the backdrop",
      async (user: ReturnType<typeof userEvent.setup>) => user.click(document.querySelector(".menu-backdrop")!),
    ],
  ])("closes on %s, focus back on Menu", async (_, close) => {
    const user = await openMenu();
    await close(user);

    expect(menuButton()).toHaveAttribute("aria-expanded", "false");
    expect(menuButton()).toHaveFocus();
    expect(document.getElementById("main")).not.toHaveAttribute("inert");
  });

  it("closes on picking another view, focus on its title", async () => {
    const user = await openMenu();
    await user.click(viewButton("Due date"));

    expect(menuButton()).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("heading", { level: 2, name: "Due date" })).toHaveFocus();
  });

  it("closes on picking the view already showing, focus back on Menu", async () => {
    const user = await openMenu();
    await user.click(viewButton("Priorities"));

    expect(menuButton()).toHaveAttribute("aria-expanded", "false");
    expect(menuButton()).toHaveFocus();
  });

  it("closes on picking a bucket, focus on its title", async () => {
    const user = await openMenu();
    await user.click(bucketButton(/^Garden/));

    expect(menuButton()).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("heading", { level: 2, name: "Garden" })).toHaveFocus();
  });

  it("stays open when Esc cancels the new-bucket form", async () => {
    const user = await openMenu();
    await user.click(screen.getByRole("button", { name: "+ New list" }));
    await user.keyboard("{Escape}");

    expect(screen.getByRole("button", { name: "+ New list" })).toHaveFocus();
    expect(closeButton()).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(menuButton()).toHaveFocus();
  });

  it("stays open when Esc cancels the new-bucket form from a control past the name", async () => {
    const user = await openMenu();
    await user.click(screen.getByRole("button", { name: "+ New list" }));
    await user.type(screen.getByRole("textbox", { name: /List name/ }), "Garage");
    screen.getByRole("button", { name: PRESET_BUCKET_COLORS[1].name }).focus();
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("textbox", { name: /List name/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+ New list" })).toHaveFocus();
    expect(closeButton()).toBeInTheDocument();
  });

  it("starts closed in the next shell when the session ends with it open", async () => {
    const user = await openMenu();
    // A pasted invite link: the already-signed-in page replaces the shell.
    act(() => {
      window.history.replaceState(null, "", "/signup#invite=abc");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await user.click(screen.getByRole("button", { name: "Go to my lists" }));

    expect(menuButton()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: "Close menu" })).not.toBeInTheDocument();
    expect(document.getElementById("main")).not.toHaveAttribute("inert");
  });

  describe("when the window grows past the breakpoint", () => {
    let narrow: { matches: boolean; listeners: Set<() => void> };

    beforeEach(() => {
      narrow = { matches: true, listeners: new Set() };
      vi.stubGlobal(
        "matchMedia",
        vi.fn((query: string) =>
          query === NARROW_LAYOUT_QUERY
            ? {
                get matches() {
                  return narrow.matches;
                },
                media: query,
                addEventListener: (_type: string, listener: () => void) => narrow.listeners.add(listener),
                removeEventListener: (_type: string, listener: () => void) => narrow.listeners.delete(listener),
              }
            : { matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() },
        ),
      );
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    function widen() {
      narrow.matches = false;
      act(() => narrow.listeners.forEach((listener) => listener()));
    }

    it("closes, and focus on Close moves to the sidebar's current page", async () => {
      await openMenu();
      expect(closeButton()).toHaveFocus();
      widen();

      expect(menuButton()).toHaveAttribute("aria-expanded", "false");
      expect(document.getElementById("main")).not.toHaveAttribute("inert");
      expect(viewButton("Priorities")).toHaveFocus();
    });

    it("leaves focus where it was on a control the sidebar keeps", async () => {
      await openMenu();
      bucketButton(/^Garden/).focus();
      widen();

      expect(menuButton()).toHaveAttribute("aria-expanded", "false");
      expect(bucketButton(/^Garden/)).toHaveFocus();
    });
  });
});

describe("the logo", () => {
  it("is the signed-in page's h1, named Chexter", async () => {
    await renderApp();
    // The sidebar's logo, and for the narrow layout, where the sidebar is a
    // closed drawer, a screen-reader-only one beside the Menu button. CSS
    // shows one at a time.
    expect(screen.getAllByRole("heading", { level: 1, name: "Chexter" })).toHaveLength(2);
    const sidebarHeading = within(screen.getByRole("complementary")).getByRole("heading", { level: 1 });
    expect(within(sidebarHeading).getByRole("img", { name: "Chexter" })).toBeInTheDocument();
    const menuBar = screen.getByRole("button", { name: "Menu" }).closest("header")!;
    expect(within(menuBar).getByRole("heading", { level: 1, name: "Chexter" })).toHaveClass("sr-only");
  });

  it("tops the sign-in card", async () => {
    mocked.getSession.mockResolvedValue({ authenticated: false, user: null, expiresAt: null });
    render(<App />);

    await screen.findByRole("heading", { name: "Sign in" });
    expect(within(screen.getByRole("main")).getByRole("img", { name: "Chexter" })).toBeInTheDocument();
  });
});
