import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { Bucket, Todo } from "@todo-app/shared";

import { BucketBoard } from "../src/components/BucketBoard";
import { DueDateBoard } from "../src/components/DueDateBoard";
import { PrioritiesBoard } from "../src/components/PrioritiesBoard";
import { itemStores } from "../src/lib/itemStores";

const STAMP = "2026-11-01T00:00:00.000Z";
const groceries: Bucket = {
  id: "g",
  name: "Groceries",
  type: "shopping",
  color: "#22C55E",
  sortOrder: 0,
  archivedAt: null,
  system: "groceries",
  createdAt: STAMP,
  updatedAt: STAMP,
};
const errands: Bucket = { ...groceries, id: "e", name: "Errands", type: "general", system: null };

function task(id: string, title: string, bucketId: string): Todo {
  return {
    id,
    title,
    notes: null,
    bucketId,
    status: "active",
    isFlagged: true,
    source: "manual",
    dueDate: "2026-11-25T00:00:00.000Z",
    recurrence: null,
    priorityOrder: 0,
    completedAt: null,
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

const milk = task("t1", "Milk", groceries.id);
const eggs = task("t2", "Eggs", groceries.id);
const bread = task("t3", "Bread", groceries.id);
// Not a Groceries task, though its item has a store.
const milkRun = task("t4", "Milk", errands.id);
const todos = [milk, eggs, bread, milkRun];

const stores = itemStores([
  {
    itemKey: "milk",
    store: "Costco",
    mergeInto: null,
    displayName: null,
    productTypeKey: null,
    distinctFrom: [],
    products: [],
    updatedAt: STAMP,
  },
  {
    itemKey: "egg",
    store: "King Soopers",
    mergeInto: null,
    displayName: null,
    productTypeKey: null,
    distinctFrom: [],
    products: [],
    updatedAt: STAMP,
  },
]);
const storeOfTodo = (todo: Todo) => (todo.bucketId === groceries.id ? stores.storeOf(todo.title) : null);
const bucketMap = new Map([groceries, errands].map((bucket) => [bucket.id, bucket]));

/** Each card's store label, by its Edit button's task. */
function labels(): Record<string, string | null> {
  return Object.fromEntries(
    screen.getAllByRole("button", { name: /^Edit / }).map((button): [string, string | null] => {
      const card = button.closest("article") as HTMLElement;
      const chip = within(card).queryByText(/^At /);
      return [button.dataset.edit ?? "", chip?.textContent ?? null];
    }),
  );
}

const expected = { t1: "At Costco", t2: null, t3: null, t4: null };

describe("store labels on cards", () => {
  it("label a Groceries task bought somewhere other than Kroger, in a bucket view", () => {
    render(
      <BucketBoard
        bucket={groceries}
        todos={[milk, eggs, bread]}
        onToggleComplete={vi.fn()}
        onToggleFlag={vi.fn()}
        onDeleteTodo={vi.fn()}
        onEditTodo={vi.fn()}
        onDeleteBucket={vi.fn()}
        onClearCompleted={vi.fn()}
        storeOfTodo={storeOfTodo}
      />,
    );
    expect(labels()).toEqual({ t1: "At Costco", t2: null, t3: null });
  });

  it("label them on the Due date board, and not a task outside Groceries", () => {
    render(
      <DueDateBoard
        sections={[{ label: "Today", todos }]}
        bucketMap={bucketMap}
        onToggleComplete={vi.fn()}
        onEditTodo={vi.fn()}
        storeOfTodo={storeOfTodo}
      />,
    );
    expect(labels()).toEqual(expected);
  });

  it("label them on Priorities", () => {
    render(
      <PrioritiesBoard
        flaggedTodos={todos}
        bucketMap={bucketMap}
        onToggleComplete={vi.fn()}
        onEditTodo={vi.fn()}
        onDragStart={vi.fn()}
        onDrop={vi.fn()}
        onMove={vi.fn()}
        isSaving={false}
        storeOfTodo={storeOfTodo}
      />,
    );
    expect(labels()).toEqual(expected);
  });
});
