import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { Bucket } from "@todo-app/shared";

import { Sidebar } from "../src/components/Sidebar";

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

function renderSidebar() {
  const onCreateBucket = vi.fn().mockResolvedValue(created);
  const onSelectBucket = vi.fn();
  render(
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
    />,
  );
  return { user: userEvent.setup(), onCreateBucket, onSelectBucket };
}

describe("Sidebar new-bucket form", () => {
  it("moves focus into the name field when it opens", async () => {
    const { user } = renderSidebar();
    await user.click(screen.getByRole("button", { name: "+ New bucket" }));
    expect(screen.getByPlaceholderText("Bucket name")).toHaveFocus();
  });

  it("returns focus to + New bucket on Cancel", async () => {
    const { user } = renderSidebar();
    await user.click(screen.getByRole("button", { name: "+ New bucket" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "+ New bucket" })).toHaveFocus();
  });

  it("returns focus to + New bucket on Esc", async () => {
    const { user } = renderSidebar();
    await user.click(screen.getByRole("button", { name: "+ New bucket" }));
    await user.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "+ New bucket" })).toHaveFocus();
  });

  it("leaves focus to the new bucket's page after a save", async () => {
    // Saving opens the new bucket, and App moves focus to its page title.
    const { user, onCreateBucket, onSelectBucket } = renderSidebar();
    await user.click(screen.getByRole("button", { name: "+ New bucket" }));
    await user.type(screen.getByPlaceholderText("Bucket name"), "Errands");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(onCreateBucket).toHaveBeenCalledWith("Errands", expect.any(String));
    expect(onSelectBucket).toHaveBeenCalledWith(created);
    expect(screen.getByRole("button", { name: "+ New bucket" })).not.toHaveFocus();
  });
});
