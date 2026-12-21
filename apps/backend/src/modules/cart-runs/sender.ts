/**
 * Sending a cart run to the user's Kroger cart (Phase 7 T5), and the ledger
 * effects that follow. The service (service.ts) checks a send, marks its
 * lines `queued` in the write that starts it, and runs `runSend` in the
 * background while the run's heartbeat beats. This file picks the lines,
 * sends them, records each result, settles the run, and writes the effects.
 *
 * Sending never guesses:
 * - Lines go in chunks of CART_CHUNK_SIZE, one call at a time. Each chunk is
 *   marked `pending` and saved before its call, so a crash leaves an exact
 *   record.
 * - A 2xx marks the chunk `added`. A refusal of one line marks it `rejected`,
 *   with Kroger's code. A refusal of several marks them `unknown` and goes on
 *   (Kroger may have added the good ones), unless `rejectAddsNothing`
 *   (CART_REJECT_ADDS_NOTHING, which C2 confirms) lets it split the chunk in
 *   halves to find the bad line.
 * - A 401 refreshes the token and sends the chunk once more.
 * - A 429 or a spent budget, a link that needs signing in again, or a refresh
 *   Kroger didn't answer stops the send with the chunk not sent: nothing was
 *   added, so it can be sent later.
 * - A timeout, a 5xx or a dropped connection marks the chunk `unknown` and
 *   stops: the user checks those items in their Kroger cart. A cart call is
 *   never retried.
 * - Whenever it stops, lines still `queued` go back to not sent. A line sent
 *   again keeps `unknown` until its chunk's call, so a stop or a crash before
 *   then leaves it `unknown`, as it may still be in the cart.
 *
 * Every write filters on the run still `sending` under this send's request
 * id. A run repaired as stuck meanwhile (another process's read, during a
 * deploy) matches nothing, and the sender stops rather than write over it.
 *
 * The effects of each added chunk: the occurrence key on each task, then a
 * `cartRunSent` signal on that occurrence, then a `tried` mark for a product
 * the user hadn't approved. Each is idempotent, so the sweep writes them again
 * for a run whose sender died or failed to.
 *
 * Only counts and codes are logged: never a UPC, product, item, title or price.
 */
import type { FastifyBaseLogger } from "fastify";
import type { Filter, ObjectId } from "mongodb";

import { taskOccurrenceKey } from "@todo-app/shared";
import { selectedCandidate, wouldSend } from "@todo-app/shared/cart-picking";
import type { CartFailure, CartSendRefusalCode } from "@todo-app/shared/cart-runs";
import { productBrand } from "@todo-app/shared/deals";

import {
  cartRunsCollection,
  todosCollection,
  type CartRunDocument,
  type CartRunLineDocument,
  type TodoDocument,
} from "../../db/collections";
import type { CartAddOutcome, KrogerUserClient } from "../../lib/adapters/kroger";
import { markTried } from "../items/ratings";
import { isKrogerLinkError, type KrogerConnections } from "../kroger/connection";
import { recordSignal } from "../purchases/service";
import { toCartLine } from "./builder";

/** Lines a cart call carries (assumed accepted; C2 checks three in one call). */
export const CART_CHUNK_SIZE = 25;

/**
 * Whether a cart call Kroger refuses with a 4xx adds none of its items. Off
 * until C2 confirms it: while it's off, a refused chunk of several lines is
 * `unknown`, since splitting it and sending the halves again could add its
 * good items twice.
 */
export const CART_REJECT_ADDS_NOTHING = false;

export const NOTHING_TO_SEND_MESSAGE = "Nothing on this cart can be sent now.";
export const LINE_NOT_ON_CART_MESSAGE = "That item isn't on this cart.";
export const LINE_ALREADY_SENT_MESSAGE = "That item was already sent to Kroger.";
export const LINE_REJECTED_MESSAGE = "Kroger didn't accept that item, so it can't be sent again from this cart.";
export const LINE_UNSENDABLE_MESSAGE = "That item can't be sent: it has no product to send, or needs a look first.";

/** Why a send stopped with lines left not sent. */
export type SendStop = Extract<
  CartFailure,
  "rateLimited" | "needsRelink" | "unavailable" | "uncertain" | "interrupted"
>;

/** A send refused before it started, as the route answers it. A 503 is the server closing: try again. */
export type SendRefusal = { status: 400 | 409 | 503; message: string; code?: CartSendRefusalCode; count?: number };

const errorName = (error: unknown) => (error instanceof Error ? error.name : typeof error);

// ---------------------------------------------------------------------------
// Which lines

/**
 * Whether a line could go in a send now, whatever its send result: Send's
 * rule (`wouldSend`: its task active, not skipped, a product, any review
 * reason looked at and not one confirming doesn't clear), with the product
 * there to send.
 */
export function canSend(line: CartRunLineDocument, taskActive: boolean): boolean {
  const cartLine = toCartLine(line, taskActive);
  return wouldSend({ ...cartLine, sendResult: null }) && selectedCandidate(cartLine) !== null;
}

/**
 * The lines a send sends, in the run's order, or why it's refused. With no
 * lines named: every line Send would send that no send has tried. Named: each
 * must be on the run, and not sent or `unknown`; an `unknown` one needs
 * `again`. A named line whose task isn't in `activeTodoIds` (completed or
 * deleted since, or reused by a newer week's list: `standingTodoIds`) is left
 * out, as Send leaves it out.
 */
export function selectSendLines(
  lines: readonly CartRunLineDocument[],
  activeTodoIds: ReadonlySet<string>,
  request: { lineIds?: readonly string[]; again: boolean },
): { lineIds: string[] } | SendRefusal {
  const active = (line: CartRunLineDocument) => activeTodoIds.has(line.todoId.toHexString());
  if (!request.lineIds) {
    const lineIds = lines.filter((line) => line.sendResult === null && canSend(line, active(line))).map((l) => l.id);
    return lineIds.length > 0 ? { lineIds } : { status: 409, message: NOTHING_TO_SEND_MESSAGE };
  }
  const named = new Set(request.lineIds);
  const onRun = new Set(lines.map((line) => line.id));
  if ([...named].some((id) => !onRun.has(id))) return { status: 400, message: LINE_NOT_ON_CART_MESSAGE };
  const lineIds: string[] = [];
  let unknown = 0;
  for (const line of lines) {
    if (!named.has(line.id) || !active(line)) continue;
    if (line.sendResult === "rejected") return { status: 400, message: LINE_REJECTED_MESSAGE };
    if (line.sendResult !== null && line.sendResult !== "unknown") {
      return { status: 400, message: LINE_ALREADY_SENT_MESSAGE };
    }
    if (!canSend(line, true)) return { status: 400, message: LINE_UNSENDABLE_MESSAGE };
    if (line.sendResult === "unknown") unknown++;
    lineIds.push(line.id);
  }
  if (lineIds.length === 0) return { status: 409, message: NOTHING_TO_SEND_MESSAGE };
  if (unknown > 0 && !request.again) {
    return {
      status: 409,
      code: "sendAgain",
      count: unknown,
      message: `Kroger didn't confirm ${unknown === 1 ? "1 of these items" : `${unknown} of these items`}. They may already be in your Kroger cart, and sending adds them again.`,
    };
  }
  return { lineIds };
}

/**
 * The run's lines as the write that starts a send saves them. The first send
 * copies each line's chosen product to `selected` and drops every line's
 * candidates. Each line to send is `queued` at `at`, except one sent again
 * (`unknown`), which stays so until its chunk's call; either way its
 * `queuedAt` is `at`, the `sentBefore` window.
 */
export function linesAtSendStart(
  lines: readonly CartRunLineDocument[],
  sendIds: ReadonlySet<string>,
  at: Date,
  first: boolean,
): CartRunLineDocument[] {
  return lines.map((line) => {
    const kept = first ? { ...line, selected: selectedCandidate(toCartLine(line, true)), candidates: [] } : line;
    if (!sendIds.has(line.id)) return kept;
    return { ...kept, sendResult: line.sendResult === "unknown" ? "unknown" : "queued", queuedAt: at };
  });
}

/** The estimated total of the lines `counts` picks, at the prices they were sent at, in dollars. */
export function totalOf(lines: readonly CartRunLineDocument[], counts: (line: CartRunLineDocument) => boolean): number {
  let cents = 0;
  for (const line of lines) {
    const price = line.selected?.price ?? null;
    if (price !== null && counts(line)) cents += Math.round(price * 100) * line.packageCount;
  }
  return cents / 100;
}

function chunksOf<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += size) chunks.push(items.slice(start, start + size));
  return chunks;
}

// ---------------------------------------------------------------------------
// Effects

/**
 * `standsFor` (staleness.ts) as a query on a task: whether it still stands
 * for the line's purchase. The two must agree. A filter, so a write can check
 * it in the same step: a late write of the line's key (the sweep, after a
 * failed one) can't put back the old week's on a task a new week's list has
 * reused, and Mark these done can't complete that task.
 */
export function standsForFilter(line: Pick<CartRunLineDocument, "todoId" | "occurrenceKey">): Filter<TodoDocument> {
  const key = line.occurrenceKey;
  return {
    $or:
      key === taskOccurrenceKey(line.todoId.toHexString())
        ? [{ cartOccurrenceKey: key }, { "shopping.occurrenceKey": { $exists: false } }]
        : [{ cartOccurrenceKey: key }, { "shopping.occurrenceKey": key }, { shopping: { $type: "null" } }],
  };
}

/** Which task a line's occurrence key may be written onto: the user's, while it still stands for that purchase. */
function keyOwnerFilter(userId: ObjectId, line: CartRunLineDocument): Filter<TodoDocument> {
  return { ...standsForFilter(line), _id: line.todoId, userId };
}

/**
 * The ledger effects of the lines Kroger added, at `at`: each task's
 * `cartOccurrenceKey`, so its completion lands on the same event even after a
 * rename; then a `cartRunSent` signal on the line's occurrence; then a `tried`
 * mark on the item for a product the user hadn't approved, nor another size
 * of. Idempotent, and never refused by the record limits: they record what
 * already happened. Lines not `added` are ignored.
 */
export async function writeSendEffects(
  userId: ObjectId,
  lines: readonly CartRunLineDocument[],
  at: Date,
): Promise<void> {
  const added = lines.filter((line) => line.sendResult === "added" && line.selected !== null);
  if (added.length === 0) return;
  // Not `updatedAt`: the key isn't the user's edit, and moving it would make an open run read as stale.
  await todosCollection().bulkWrite(
    added.map((line) => ({
      updateOne: {
        filter: keyOwnerFilter(userId, line),
        update: { $set: { cartOccurrenceKey: line.occurrenceKey } },
      },
    })),
    { ordered: false },
  );
  for (const line of added) {
    const product = line.selected!;
    const brand = productBrand(product);
    await recordSignal(userId, {
      source: "cartRunSent",
      ref: line.id,
      at,
      occurrenceKey: line.occurrenceKey,
      rawText: line.title,
      itemKey: line.baseItemKey,
      upc: product.upc,
      brand,
      description: product.description,
      quantity: line.purchaseQuantity,
    });
    if (product.approval !== "approved" && product.approval !== "sizeApproved") {
      await markTried(userId, line.itemKey, { upc: product.upc, brand, description: product.description });
    }
  }
}

// ---------------------------------------------------------------------------
// A send

export type SendDeps = {
  connections: KrogerConnections;
  user: KrogerUserClient;
  chunkSize: number;
  rejectAddsNothing: boolean;
  now: () => Date;
  /** When a run settled at `at` expires. */
  expiresAt: (at: Date) => Date;
};

export type SendJob = {
  /** The run as the write that started the send saved it. */
  run: CartRunDocument;
  /** The lines to send, in the run's order. */
  sendIds: readonly string[];
  /** Lines an earlier send left not sent and this one doesn't send: the run can't settle as sent while any is left. */
  leftBefore: number;
  /**
   * The run's failure before this send started, kept when only an earlier
   * send's leftovers remain, unless it was `uncertain`: that described lines
   * no longer unknown, so the lines left settle as `interrupted`.
   */
  previousFailure: CartFailure | null;
  /** An earlier send's effects were still pending when this one started: only the sweep, which writes every line's, clears them. */
  inheritedEffects: boolean;
  /** Stops the send before its next call (the server closing). A call already out runs to its answer. */
  signal: AbortSignal;
  log: FastifyBaseLogger;
};

export type SendReport = {
  outcome: "sentToCart" | "sendStopped" | "superseded";
  failure: CartFailure | null;
  /** Cart calls by outcome. */
  calls: Record<string, number>;
  /** This send's lines by result, once settled. */
  results: Record<string, number>;
  /** Kroger's codes for the lines it refused, by code. */
  rejectCodes: Record<string, number>;
  effectsFailed: boolean;
};

/** The run left this send's hands: repaired as stuck, by another process. */
class SendSuperseded extends Error {
  constructor() {
    super("The cart run is no longer this send's");
    this.name = "SendSuperseded";
  }
}

type CallOutcome = Exclude<CartAddOutcome, { outcome: "unauthorized" }> | { outcome: "stop"; failure: SendStop };

/** Sends the job's lines, chunk by chunk, and settles the run. */
export async function runSend(deps: SendDeps, job: SendJob): Promise<SendReport> {
  const { run, log } = job;
  const lines = run.lines.map((line) => ({ ...line }));
  const index = new Map(lines.map((line, at) => [line.id, at]));
  const calls: Record<string, number> = {};
  let effectsFailed = false;
  let version = run.updatedAt;

  const lineOf = (id: string) => lines[index.get(id)!];
  const set = (ids: readonly string[], change: Partial<CartRunLineDocument>) => {
    for (const id of ids) lines[index.get(id)!] = { ...lineOf(id), ...change };
  };
  const count = (outcome: string) => {
    calls[outcome] = (calls[outcome] ?? 0) + 1;
  };
  // What each line to send goes back to when no call is made for it: not sent, or `unknown` for one sent again.
  const before = new Map(
    job.sendIds.map((id) => {
      const line = lineOf(id);
      return [id, line.sendResult === "unknown" ? { sendResult: "unknown", rejectCode: line.rejectCode } : null];
    }),
  );
  const putBack = (ids: readonly string[]) => {
    for (const id of ids) set([id], before.get(id) ?? { sendResult: null, rejectCode: null });
  };

  /** The run's next `updatedAt`: every write to its lines moves it. */
  const nextVersion = () => new Date(Math.max(deps.now().getTime(), version.getTime() + 1));
  const ours = { _id: run._id, status: "sending" as const, sendRequestId: run.sendRequestId };

  /** Saves the lines while the run is still this send's; throws SendSuperseded once it isn't. */
  async function save(): Promise<void> {
    const at = nextVersion();
    const saved = await cartRunsCollection().updateOne(ours, { $set: { lines, updatedAt: at } });
    if (saved.matchedCount === 0) throw new SendSuperseded();
    version = at;
  }

  async function effects(ids: readonly string[]): Promise<void> {
    try {
      await writeSendEffects(run.userId, ids.map(lineOf), deps.now());
    } catch (error) {
      // Left pending for the sweep, which writes them again.
      effectsFailed = true;
      log.error({ errName: errorName(error) }, "A cart send's effects failed; left for the sweep");
    }
  }

  /** One cart call for `ids`, with the token refreshed and the call made once more after a 401. */
  async function call(ids: readonly string[]): Promise<CallOutcome> {
    const items = ids.map((id) => ({ upc: lineOf(id).selected!.upc, quantity: lineOf(id).packageCount }));
    const add = (token: string) => deps.user.addToCart(token, items);
    try {
      let outcome = await deps.connections.withAccessToken(run.userId, add, { log });
      if (outcome.outcome === "unauthorized") {
        count("unauthorized");
        outcome = await deps.connections.withAccessToken(run.userId, add, { forceRefresh: true, log });
      }
      // Refused again with a token just refreshed: only signing in again can help. Nothing was added.
      if (outcome.outcome === "unauthorized") return { outcome: "stop", failure: "needsRelink" };
      return outcome;
    } catch (error) {
      if (isKrogerLinkError(error)) {
        // No link, one that needs signing in again, or a refresh Kroger didn't answer: no call was made.
        return { outcome: "stop", failure: error.kind === "unavailable" ? "unavailable" : "needsRelink" };
      }
      // addToCart throws only when nothing was sent: a usage counter that failed, or items it refused.
      log.error({ errName: errorName(error) }, "A cart call failed before it was sent");
      return { outcome: "stop", failure: "interrupted" };
    }
  }

  /** Sends `ids`, already `pending` and saved: null to go on, or why the send stops. */
  async function sendPart(ids: string[]): Promise<SendStop | null> {
    const outcome = await call(ids);
    switch (outcome.outcome) {
      case "added":
        count("added");
        set(ids, { sendResult: "added", rejectCode: null });
        await save();
        await effects(ids);
        return null;
      case "rejected":
        if (ids.length === 1) {
          count("rejected");
          set(ids, { sendResult: "rejected", rejectCode: outcome.code });
          await save();
          return null;
        }
        if (deps.rejectAddsNothing) {
          // Kroger added none of them: send each half again, down to the line it refuses.
          count("split");
          const half = Math.ceil(ids.length / 2);
          const parts = [ids.slice(0, half), ids.slice(half)];
          for (const [at, part] of parts.entries()) {
            if (job.signal.aborted) {
              putBack(parts.slice(at).flat());
              return "interrupted";
            }
            const stop = await sendPart(part);
            if (stop) {
              putBack(parts.slice(at + 1).flat());
              return stop;
            }
          }
          return null;
        }
        // Kroger may have added the good ones, so they can't be sent again unasked. A 4xx isn't an outage: go on.
        count("refused");
        set(ids, { sendResult: "unknown", rejectCode: outcome.code });
        await save();
        return null;
      case "rateLimited":
        count("stopped");
        putBack(ids);
        return "rateLimited";
      case "unknown":
        count("unknown");
        set(ids, { sendResult: "unknown", rejectCode: null });
        return "uncertain";
      case "stop":
        count("stopped");
        putBack(ids);
        return outcome.failure;
    }
  }

  function report(outcome: SendReport["outcome"], failure: CartFailure | null): SendReport {
    const results: Record<string, number> = {};
    const rejectCodes: Record<string, number> = {};
    for (const id of job.sendIds) {
      const line = lineOf(id);
      const result = line.sendResult ?? "notSent";
      results[result] = (results[result] ?? 0) + 1;
      if (line.rejectCode) rejectCodes[line.rejectCode] = (rejectCodes[line.rejectCode] ?? 0) + 1;
    }
    return { outcome, failure, calls, results, rejectCodes, effectsFailed };
  }

  async function settle(stop: SendStop | null): Promise<SendReport> {
    // Lines still queued had no call: back to not sent.
    putBack(job.sendIds.filter((id) => lineOf(id).sendResult === "queued"));
    const unconfirmed = lines.some((line) => line.sendResult === "unknown" || line.sendResult === "pending");
    const left = job.leftBefore > 0 || job.sendIds.some((id) => lineOf(id).sendResult === null);
    // Lines left with none unknown: an earlier stop's code still says why they were left, except `uncertain`, which
    // was about lines this send has since confirmed.
    const leftFailure =
      job.previousFailure !== null && job.previousFailure !== "uncertain" ? job.previousFailure : "interrupted";
    const failure: CartFailure | null = stop ?? (unconfirmed ? "uncertain" : left ? leftFailure : null);
    const status = failure === null ? "sentToCart" : "sendStopped";
    const at = deps.now();
    const updatedAt = nextVersion();
    const clearEffects = !effectsFailed && !job.inheritedEffects;
    const inc = Object.fromEntries(Object.entries(calls).map(([outcome, n]) => [`sendCalls.${outcome}`, n]));
    const settled = await cartRunsCollection().updateOne(ours, {
      $set: {
        lines,
        status,
        failure,
        sentAt: at,
        expiresAt: deps.expiresAt(at),
        estimatedTotal: totalOf(lines, (line) => line.sendResult === "added"),
        heartbeatAt: at,
        updatedAt,
        ...(clearEffects ? { effectsPendingSince: null } : {}),
      },
      ...(Object.keys(inc).length > 0 ? { $inc: inc } : {}),
    });
    if (settled.matchedCount === 0) throw new SendSuperseded();
    return report(status, failure);
  }

  try {
    let stop: SendStop | null = null;
    for (const ids of chunksOf(job.sendIds, deps.chunkSize)) {
      if (job.signal.aborted) {
        stop = "interrupted";
        break;
      }
      set(ids, { sendResult: "pending", rejectCode: null });
      await save();
      stop = await sendPart(ids);
      if (stop) break;
    }
    return await settle(stop);
  } catch (error) {
    if (!(error instanceof SendSuperseded)) throw error;
    log.warn({}, "A cart send stopped: its run was repaired as interrupted meanwhile");
    return report("superseded", null);
  }
}
