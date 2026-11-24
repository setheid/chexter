/**
 * Occurrence keys: what makes two purchase signals the same purchase (Phase 4
 * T3, used by the ledger in T7 and the cart builder in Phase 7). Each kind has
 * one builder, so every writer spells a key the same way.
 */
import type { Day } from "./calendar";

/**
 * A generated grocery line: one item in one planned week, so completing the
 * week's task and sending it to a cart count as one purchase.
 */
export function groceryOccurrenceKey(weekIso: Day, itemKey: string): string {
  return `week:${weekIso}:${itemKey}`;
}

/** A Groceries task that isn't a generated line (added by hand, or its title edited). */
export function taskOccurrenceKey(todoId: string): string {
  return `task:${todoId}`;
}

/** A purchase the user added on Purchase history. */
export function manualOccurrenceKey(id: string): string {
  return `manual:${id}`;
}
