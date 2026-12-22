import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { Bucket } from "@todo-app/shared";

import { LiveAnnouncer } from "../src/components/LiveAnnouncer";
import { Sidebar } from "../src/components/Sidebar";
import { expectEveryFieldNamed } from "./fields";

const STAMP = "2026-11-01T00:00:00.000Z";

const created: Bucket = {
  id: "b2",
  name: "Errands",
  type: "general",
  color: "#F97316",
  sortOrder: 0,
  archivedAt: null,
  system: null,
  createdAt: STAMP,
  updatedAt: STAMP,
};

function renderSidebar({ krogerCart = false } = {}) {
  const onCreateBucket = vi.fn().mockResolvedValue(created);
  const onSelectBucket = vi.fn();
  render(
    <LiveAnnouncer>
      <Sidebar
        view="priorities"
        selectedBucketId={null}
        groupedByBucket={[]}
        onViewChange={vi.fn()}
        onSelectBucket={onSelectBucket}
        onCreateBucket={onCreateBucket}
        onLogout={vi.fn().mockResolvedValue(undefined)}
        userName="Ada"
        isAdmin={false}
        krogerCart={krogerCart}
        isMenuOpen={false}
        onCloseMenu={vi.fn()}
      />
    </LiveAnnouncer>,
  );
  return { user: userEvent.setup(), onCreateBucket, onSelectBucket };
}

describe("Sidebar views", () => {
  it("shows Kroger cart after Meal planning only while Kroger is on for the user (Phase 7 T6)", () => {
    renderSidebar();
    const views = () =>
      within(screen.getByRole("navigation", { name: "Views" }))
        .getAllByRole("button")
        .map((button) => button.textContent);
    expect(views()).not.toContain("Kroger cart");
    cleanup();
    renderSidebar({ krogerCart: true });
    expect(views()).toEqual([
      "Priorities",
      "Due date",
      "Meal planning",
      "Kroger cart",
      "Purchase history",
      "Preferences",
    ]);
  });
});

describe("Sidebar new-bucket form", () => {
  it("moves focus into the name field when it opens", async () => {
    const { user } = renderSidebar();
    await user.click(screen.getByRole("button", { name: "+ New list" }));
    expect(screen.getByRole("textbox", { name: "List name" })).toHaveFocus();
  });

  it("returns focus to + New bucket on Cancel", async () => {
    const { user } = renderSidebar();
    await user.click(screen.getByRole("button", { name: "+ New list" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "+ New list" })).toHaveFocus();
  });

  it("returns focus to + New bucket on Esc", async () => {
    const { user } = renderSidebar();
    await user.click(screen.getByRole("button", { name: "+ New list" }));
    await user.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "+ New list" })).toHaveFocus();
  });

  it("leaves focus to the new bucket's page after a save", async () => {
    // Saving opens the new bucket, and App moves focus to its page title.
    const { user, onCreateBucket, onSelectBucket } = renderSidebar();
    await user.click(screen.getByRole("button", { name: "+ New list" }));
    await user.type(screen.getByRole("textbox", { name: "List name" }), "Errands");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(onCreateBucket).toHaveBeenCalledWith("Errands", expect.any(String));
    expect(onSelectBucket).toHaveBeenCalledWith(created);
    expect(screen.getByRole("button", { name: "+ New list" })).not.toHaveFocus();
  });

  it("labels the name field and groups the swatches under Color, the chosen one checked", async () => {
    const { user } = renderSidebar();
    await user.click(screen.getByRole("button", { name: "+ New list" }));

    expect(screen.getByRole("textbox", { name: "List name" })).toBeRequired();
    expect(screen.getByText("(required)")).toHaveAttribute("aria-hidden", "true");
    const colors = screen.getByRole("group", { name: "Color" });
    await user.click(within(colors).getByRole("button", { name: "Green" }));
    expect(within(colors).getByRole("button", { name: "Green" })).toHaveAttribute("aria-pressed", "true");
    expect(within(colors).getByRole("button", { name: "Green" })).toHaveTextContent("✓");
    expect(within(colors).getByRole("button", { name: "Orange" })).toHaveTextContent("");
    expectEveryFieldNamed();
  });

  it("with no name, says so on the field and focuses it instead of saving", async () => {
    const { user, onCreateBucket } = renderSidebar();
    await user.click(screen.getByRole("button", { name: "+ New list" }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    const name = screen.getByRole("textbox", { name: "List name" });
    expect(name).toHaveFocus();
    expect(name).toHaveAccessibleDescription("Enter a list name");
    expect(onCreateBucket).not.toHaveBeenCalled();
  });

  it("saves with Enter, marking the form busy until the bucket exists", async () => {
    const { user, onCreateBucket, onSelectBucket } = renderSidebar();
    let finish: (bucket: Bucket) => void = () => {};
    onCreateBucket.mockImplementation(() => new Promise<Bucket>((resolve) => (finish = resolve)));
    await user.click(screen.getByRole("button", { name: "+ New list" }));
    await user.type(screen.getByRole("textbox", { name: "List name" }), "Errands{Enter}");

    expect(onCreateBucket).toHaveBeenCalledWith("Errands", expect.any(String));
    expect(screen.getByRole("button", { name: "Saving…" }).closest("form")).toHaveAttribute("aria-busy", "true");

    await act(async () => {
      finish(created);
      await Promise.resolve();
    });
    expect(onSelectBucket).toHaveBeenCalledWith(created);
    expect(screen.getByRole("button", { name: "+ New list" })).toBeInTheDocument();
  });
});
