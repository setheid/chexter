/**
 * A stored cart run as the API sends it (Phase 7 T4), with what's worked out
 * on read: whether each line's task is still active, whether the Groceries
 * list has changed since the build (`stale`), whether the prices are old
 * (`pricesStale`), the estimated total, a sent run's summary, and lines sent
 * by another run lately (`sentBefore`). The store comes from `getStore` on
 * each read: a run stores its id and nothing else about it.
 */
import { dayInZone } from "@todo-app/shared";
import { estimatedTotal, selectedCandidate, wouldSend } from "@todo-app/shared/cart-picking";
import { cartRunSchema, type CartLine, type CartRun, type CartRunStatus } from "@todo-app/shared/cart-runs";
import type { KrogerStore } from "@todo-app/shared/kroger";

import type { CartRunDocument } from "../../db/collections";
import { toCartLine } from "./builder";

/** How long a build's prices are taken as current: as long as the search cache keeps them. */
export const CART_PRICES_FRESH_MS = 60 * 60 * 1000;

/** Statuses of a run that a send has started. */
export const SENT_STATUSES: readonly CartRunStatus[] = ["sending", "sentToCart", "sendStopped"];

export type RunReadContext = {
  /**
   * The run's tasks, by id, that are active and still stand for their line
   * (`standingTodoIds`): any other line reads as done (`taskActive: false`).
   */
  standingTodoIds: ReadonlySet<string>;
  /** The Groceries list's hash now (`readGroceries`), for an open run's `stale`; null leaves it false. */
  sourceHash: string | null;
  /** The store as Kroger lists it now; null when it doesn't, or couldn't be asked. */
  store: KrogerStore | null;
  sentBefore: CartRun["sentBefore"];
  now: Date;
};

/**
 * Whether a run's prices are old enough to search again: its searches ran
 * more than an hour ago, or a candidate's promo has ended since (a repick
 * keeps each candidate's built price).
 */
export function arePricesStale(
  run: Pick<CartRunDocument, "pricesAsOf">,
  lines: readonly Pick<CartLine, "candidates">[],
  timezone: string | null,
  now: Date,
): boolean {
  if (run.pricesAsOf && now.getTime() - run.pricesAsOf.getTime() > CART_PRICES_FRESH_MS) return true;
  if (timezone === null) return false;
  const today = dayInZone(now, timezone);
  return lines.some((line) =>
    line.candidates.some((candidate) => candidate.promoEndsDay !== null && candidate.promoEndsDay < today),
  );
}

/**
 * A sent run's lines by result. `unknown` is the lines left to confirm:
 * `pending` counts (its call is out, or a restart left it so), but not a line
 * whose task is done or reused (`taskActive: false`), which Send can't send
 * again. `notSent` is the lines a send hasn't reached yet (`queued`), or that
 * one stopped before, that Send can still send: those left needing a look,
 * skipped or done aren't counted.
 */
function sendSummary(lines: readonly CartLine[]): CartRun["sendSummary"] {
  const summary = { added: 0, rejected: 0, unknown: 0, notSent: 0 };
  for (const line of lines) {
    if (line.sendResult === "added") summary.added++;
    else if (line.sendResult === "rejected") summary.rejected++;
    else if (line.sendResult === "unknown" || line.sendResult === "pending") {
      if (line.taskActive) summary.unknown++;
    } else if (wouldSend({ ...line, sendResult: null }) && selectedCandidate(line) !== null) summary.notSent++;
  }
  return summary;
}

export function mapCartRun(run: CartRunDocument, context: RunReadContext): CartRun {
  const lines = run.lines.map((line) => toCartLine(line, context.standingTodoIds.has(line.todoId.toHexString())));
  const open = run.status === "building" || run.status === "needsApproval";
  const sent = SENT_STATUSES.includes(run.status);
  return cartRunSchema.parse({
    id: run._id.toHexString(),
    status: run.status,
    weekIso: run.weekIso,
    store: context.store,
    includeOtherStores: run.includeOtherStores,
    leftOut: run.leftOut,
    builtAt: run.builtAt?.toISOString() ?? null,
    pricesAsOf: run.pricesAsOf?.toISOString() ?? null,
    pricesStale: open && arePricesStale(run, lines, context.store?.timezone ?? null, context.now),
    stale:
      run.status === "needsApproval" &&
      context.sourceHash !== null &&
      run.sourceHash !== null &&
      run.sourceHash !== context.sourceHash,
    lines,
    estimatedTotal: sent && typeof run.estimatedTotal === "number" ? run.estimatedTotal : estimatedTotal(lines),
    sentAt: run.sentAt?.toISOString() ?? null,
    sendSummary: sent ? sendSummary(lines) : null,
    sentBefore: open ? context.sentBefore : null,
    failure: run.failure,
  });
}
