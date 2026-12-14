import { describe, expect, it } from "vitest";

import type { Todo } from "@todo-app/shared";

import { splitForList } from "../src/lib/listOrder";

const STAMP = "2026-11-01T00:00:00.000Z";

function todo(id: string, completedAt: string | null = null): Todo {
  return {
    id,
    title: id,
    notes: null,
    bucketId: "b1",
    status: completedAt ? "completed" : "active",
    isFlagged: false,
    source: "manual",
    dueDate: null,
    recurrence: null,
    priorityOrder: 0,
    completedAt,
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

describe("splitForList", () => {
  it("keeps what's left in the order given, and puts the latest completion first", () => {
    const todos = [
      todo("first-done", "2026-12-14T09:00:00.000Z"),
      todo("left-1"),
      todo("last-done", "2026-12-14T11:00:00.000Z"),
      todo("left-2"),
      todo("middle-done", "2026-12-14T10:00:00.000Z"),
    ];

    const { left, done } = splitForList(todos);

    expect(left.map((item) => item.id)).toEqual(["left-1", "left-2"]);
    expect(done.map((item) => item.id)).toEqual(["last-done", "middle-done", "first-done"]);
  });

  it("orders two done at the same moment by id, so the order never flickers", () => {
    const at = "2026-12-14T09:00:00.000Z";
    expect(splitForList([todo("b", at), todo("a", at)]).done.map((item) => item.id)).toEqual(["a", "b"]);
  });
});
