/**
 * Cart runs (Phase 7 T4 and T5), decorated as `app.cartRuns`: building the
 * user's Groceries list into a run of products at their Kroger store,
 * reading it, every review action, and sending it to their Kroger cart
 * (sender.ts) with the ledger effects that follow.
 *
 * - **One open run per user, rebuilt in place** (a partial unique index on
 *   `open: true`). A build runs in the background of the request that asked
 *   for it (202, then the screen polls `get`), under a `buildId`: a newer
 *   build takes a new one, so an older build's save matches nothing.
 * - **Stuck work is told apart from slow work by a heartbeat**: while a
 *   build or send runs, it bumps `heartbeatAt` every CART_HEARTBEAT_MS, and
 *   this process keeps the ids of the runs it's working on. A `building` or
 *   `sending` run neither here nor beating for CART_STUCK_MS is repaired on
 *   read (and a send by the effects sweep too).
 * - **A rebuild that fails keeps the review**: the previous lines stay, with
 *   the week, store and include choice they were built with
 *   (`linesBuiltWith`), the run goes back to `needsApproval`, and `failure`
 *   shows as a banner. A first build with nothing to show is `failed`, and
 *   the next build deletes it.
 * - **Review actions** each work the line out again with T1's `repickLine`
 *   and write it with one conditional update, retried if another write lands
 *   in between. Buy elsewhere, a rating, and unskipping a line bought
 *   elsewhere write an item setting first, after every check of the run and
 *   the line (CLAUDE.md: the record limit comes last), through the items
 *   service.
 * - **A send starts in one conditional write** (on the status, and for the
 *   first send the version its lines were read at), so two tabs or a double
 *   press can't both send. It marks the lines to send `queued`, and the first
 *   send copies each product to `selected`, drops the candidates and unsets
 *   `open`. The send itself runs in the background, as a build does.
 *
 * Only counts and codes are logged: never a term, item, product, UPC or price.
 */
import type { FastifyBaseLogger } from "fastify";
import { ObjectId } from "mongodb";

import { ITEM_KEY_MAX_LENGTH } from "@todo-app/shared/item-settings";
import { mondayOf, type Day } from "@todo-app/shared";
import { estimatedTotal, findCandidate, isSendable, repickLine, type PickContext } from "@todo-app/shared/cart-picking";
import {
  cartLabel,
  CART_UNAVAILABLE_REASONS,
  type CartCandidate,
  type CartFailure,
  type CartLine,
  type CartLineAction,
  type CartLineResponse,
  type CartRun,
  type CartRunStatus,
  type SendCartRunRequest,
} from "@todo-app/shared/cart-runs";
import { searchTermFor } from "@todo-app/shared/deals";
import type { ItemSetting } from "@todo-app/shared/item-settings";
import type { KrogerStore } from "@todo-app/shared/kroger";
import type { Profile } from "@todo-app/shared/profile";
import { sameUpc } from "@todo-app/shared/purchases";

import {
  cartRunsCollection,
  todosCollection,
  type CartRunBuiltWith,
  type CartRunDocument,
  type CartRunLineDocument,
} from "../../db/collections";
import { isKrogerError, KrogerError, type KrogerClient, type KrogerUserClient } from "../../lib/adapters/kroger";
import { untilAborted } from "../../lib/adapters/kroger/util";
import type { FieldRefusal } from "../../lib/http";
import { isDuplicateKeyError } from "../../lib/mongo-errors";
import type { OnSkipped } from "../../lib/stored-documents";
import { startSweep, type SweepLogger } from "../../lib/sweep";
import { listItemSettings, updateItemSetting } from "../items/service";
import { rateProduct } from "../items/ratings";
import type { KrogerConnections } from "../kroger/connection";
import type { ProductChecks } from "../kroger/product-checks";
import type { SaleChecks } from "../kroger/sale-checks";
import { getProfile } from "../profile/service";
import { completeActiveTodo } from "../todos/effects";
import {
  buildLines,
  CART_SEARCH_TIME_LIMIT_MS,
  comparableTerm,
  contextFor,
  loadItemData,
  searchOneLine,
  toCartLine,
  toLineDocument,
  type BuildResult,
  type BuildStats,
} from "./builder";
import { mapCartRun, SENT_STATUSES } from "./mapper";
import {
  canSend,
  CART_CHUNK_SIZE,
  CART_REJECT_ADDS_NOTHING,
  linesAtSendStart,
  runSend,
  selectSendLines,
  standsForFilter,
  totalOf,
  writeSendEffects,
  type SendDeps,
  type SendJob,
  type SendRefusal,
  type SendReport,
} from "./sender";
import {
  CART_STUCK_MS,
  isStuck,
  readGroceries,
  SENT_BEFORE_DAYS,
  sentBefore,
  sentBeforeSummary,
  standingTodoIds,
  type GroceriesSource,
} from "./staleness";

/** How often a running build bumps its run's heartbeat. */
export const CART_HEARTBEAT_MS = 30_000;

/** How long a built or sent run is kept (open question 5). */
export const CART_RUN_KEEP_DAYS = 180;
/** How long a failed first build is kept, unless the next build deletes it first. */
export const FAILED_RUN_KEEP_DAYS = 7;
/** How long after its send starts a run is still what the screen opens on (`GET /current`). */
export const RECENT_SEND_DAYS = 7;
/** How long a search from review waits for Kroger. */
export const CART_LINE_SEARCH_TIME_LIMIT_MS = 15_000;
/** How many times a line action reads the run again after another write landed first. */
const LINE_WRITE_ATTEMPTS = 5;
/** How long a send's effects may take before the sweep writes them again (T5). */
export const CART_EFFECTS_GRACE_MS = 60 * 1000;
export const CART_EFFECTS_SWEEP_INTERVAL_MS = 60 * 1000;
/** Runs one sweep pass takes; the next pass takes the rest. */
const CART_EFFECTS_SWEEP_BATCH = 100;

const DAY_MS = 24 * 60 * 60 * 1000;

export const RUN_NOT_FOUND_MESSAGE = "Cart not found";
export const LINE_NOT_FOUND_MESSAGE = "That item isn't on this cart";
export const REBUILDING_MESSAGE = "Your cart is being rebuilt. Try again in a moment.";
export const SAVED_REBUILDING_MESSAGE = "Your choice was saved, and your cart is being rebuilt with it.";
export const SAVED_DELETED_MESSAGE = "Your choice was saved, but this cart was deleted.";
export const ALREADY_SENT_MESSAGE = "This cart was already sent to Kroger.";
export const FAILED_RUN_MESSAGE = "This cart couldn't be built. Build it again.";
export const CHANGED_MESSAGE = "Your cart changed meanwhile. Try again.";
export const NOT_A_CANDIDATE_MESSAGE = "Choose one of this item's products.";
export const NOT_RATEABLE_MESSAGE = "Rate one of this item's products.";
export const NOTHING_TO_CONFIRM_MESSAGE = "There's no product to confirm on this item.";
export const NO_PRODUCT_MESSAGE = "Choose a product first.";
export const UNSAVABLE_ITEM_MESSAGE = "This item can't be saved with a store.";
export const SENDING_MESSAGE = "This cart is being sent to Kroger.";
export const NOT_SENT_MESSAGE = "This cart hasn't been sent to Kroger.";
export const STILL_SENDING_MESSAGE = "This cart is still being sent to Kroger. Try again once it's done.";
export const CLOSING_MESSAGE = "Chexter is restarting. Try sending your cart again in a moment.";
export const FIRST_SEND_NAMES_LINES_MESSAGE =
  "A cart's first send sends every item that's ready. Skip the items to leave out instead.";

/** A refusal of a line action, as the route answers it. */
export type LineRefusal = { status: 400 | 404 | 409; message: string };

export type LineResult =
  CartLineResponse | "not-found" | "line-not-found" | "limit-reached" | LineRefusal | FieldRefusal;

export type SendResult = { run: CartRun } | "not-found" | SendRefusal;

export type MarkDoneResult = { completed: number } | "not-found" | LineRefusal;

export type EffectsSweepSummary = { ran: number; failed: number };

export type StartBuild = {
  weekOf: Day;
  includeOtherStores: boolean;
  /** The user's profile and store, as the route's checks read them. */
  profile: Profile;
  store: KrogerStore;
};

export type CartRuns = {
  /**
   * Starts a build of the user's open run, or answers the one already
   * building at the same store with the same `includeOtherStores`. "nothing"
   * when no task on the Groceries list is bought at Kroger (or at all, with
   * other stores).
   */
  start(userId: ObjectId, build: StartBuild, log: FastifyBaseLogger): Promise<{ run: CartRun } | "nothing">;
  get(userId: ObjectId, runId: ObjectId, log: FastifyBaseLogger): Promise<CartRun | null>;
  /**
   * The run the cart view opens on: the open one; else the newest sent one,
   * when its send started in the last RECENT_SEND_DAYS; else a failed first
   * build; else null. A failed build comes after the sent cart, which may
   * still have items to check, send or mark done.
   */
  current(userId: ObjectId, log: FastifyBaseLogger): Promise<CartRun | null>;
  updateLine(
    userId: ObjectId,
    runId: ObjectId,
    lineId: string,
    action: CartLineAction,
    log: FastifyBaseLogger,
  ): Promise<LineResult>;
  /** Searches the line's term at the store and replaces its candidates. Throws a KrogerError when Kroger fails. */
  searchLine(
    userId: ObjectId,
    runId: ObjectId,
    lineId: string,
    term: string,
    log: FastifyBaseLogger,
  ): Promise<LineResult>;
  /** Deletes a run no send has started; "sent" for one a send has. */
  remove(userId: ObjectId, runId: ObjectId): Promise<"deleted" | "not-found" | "sent">;
  /**
   * Starts sending the run to the user's Kroger cart (T5), or answers the
   * send a retry with the same `requestId` started, as it stands. A run under
   * review gets its first send, of every line Send would send (naming lines
   * is refused); a stopped one a follow-up. Refused while the cart sign-in is
   * off (no such route), while the server is closing (503), for a run in any
   * other state, and for lines that may already be in the Kroger cart unless
   * `again`.
   */
  send(userId: ObjectId, runId: ObjectId, request: SendCartRunRequest, log: FastifyBaseLogger): Promise<SendResult>;
  /**
   * Completes the tasks of the lines Kroger added that are still active and
   * still stand for the purchase sent, through the todos service.
   */
  markDone(userId: ObjectId, runId: ObjectId, today: Day, log: FastifyBaseLogger): Promise<MarkDoneResult>;
  /**
   * A send's or Mark these done's refusals that need no body, for the
   * route's `onRequest` (CLAUDE.md, "Refuse before reading the body"): the
   * run not there, the server closing (a send), or a run in a state the
   * request can't act on whatever its body says. A run `sending` or sent
   * isn't refused for a send here: a retry with its request id, which is in
   * the body, answers it. Stuck work is repaired first, as on read. `send`
   * and `markDone` check again as they run.
   */
  refusalBeforeBody(
    userId: ObjectId,
    runId: ObjectId,
    request: "send" | "markDone",
    log: FastifyBaseLogger,
  ): Promise<"not-found" | SendRefusal | null>;
  /**
   * One pass of the effects sweep (T5): for each run whose send effects are
   * still pending after CART_EFFECTS_GRACE_MS, a stuck send repaired first,
   * writes them again, unless the run is still sending (its sender writes
   * its own). Across all users.
   */
  sweepEffects(signal?: AbortSignal): Promise<EffectsSweepSummary>;
  /** Whether this process is building or sending the run. */
  isWorking(runId: string): boolean;
  /** Stops the builds running here, which save as `interrupted`, the sends before their next call, and any started after. */
  close(): void;
  /** Settles once every build and send running here has saved. */
  idle(): Promise<void>;
};

export type CartRunsOptions = {
  kroger: KrogerClient;
  saleChecks: SaleChecks;
  productChecks: ProductChecks | null;
  /** The cart sign-in (T2), which sends need; null while it's off, and no run can be sent. */
  connections?: KrogerConnections | null;
  krogerUser?: KrogerUserClient | null;
  log: FastifyBaseLogger;
  /** Test seams. */
  now?: () => Date;
  searchTimeLimitMs?: number;
  heartbeatMs?: number;
  stuckMs?: number;
  /** CART_CHUNK_SIZE by default. */
  chunkSize?: number;
  /** CART_REJECT_ADDS_NOTHING by default. */
  rejectAddsNothing?: boolean;
  /** CART_EFFECTS_GRACE_MS by default. */
  effectsGraceMs?: number;
};

const addDays = (date: Date, days: number) => new Date(date.getTime() + days * DAY_MS);

function skippedTo(log: FastifyBaseLogger): OnSkipped {
  return ({ kind, id }) => {
    log.warn({ kind, id }, `Left a stored ${kind} that fails its schema out of a cart run`);
  };
}

/** The error's name only: a message could quote a document. */
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

/** Why a run takes no review action now, or null when it does. */
function reviewRefusal(run: Pick<CartRunDocument, "status">): LineRefusal | null {
  switch (run.status) {
    case "needsApproval":
      return null;
    case "building":
      return { status: 409, message: REBUILDING_MESSAGE };
    case "failed":
      return { status: 409, message: FAILED_RUN_MESSAGE };
    default:
      return { status: 409, message: ALREADY_SENT_MESSAGE };
  }
}

/** Why a run can't start a send now, or null when it can (a run under review, or a stopped one). */
function sendStateRefusal(run: Pick<CartRunDocument, "status">): SendRefusal | null {
  switch (run.status) {
    case "needsApproval":
    case "sendStopped":
      return null;
    case "building":
      return { status: 409, message: REBUILDING_MESSAGE };
    case "failed":
      return { status: 409, message: FAILED_RUN_MESSAGE };
    case "sending":
      return { status: 409, message: SENDING_MESSAGE };
    default:
      return { status: 409, message: ALREADY_SENT_MESSAGE };
  }
}

/** Why Mark these done can't act on a run now, or null when it can (a run a send has settled). */
function markDoneRefusal(run: Pick<CartRunDocument, "status">): { status: 409; message: string } | null {
  if (run.status === "sending") return { status: 409, message: STILL_SENDING_MESSAGE };
  if (run.status !== "sentToCart" && run.status !== "sendStopped") return { status: 409, message: NOT_SENT_MESSAGE };
  return null;
}

/** The words of a `sentBefore` refusal. */
function sentBeforeMessage(count: number): string {
  const which = count === 1 ? "1 of these items was" : `${count} of these items were`;
  return `${which} sent to your Kroger cart in the last ${SENT_BEFORE_DAYS} days. Your Kroger cart doesn't sync with Chexter, so sending adds them again.`;
}

/** A run's next `updatedAt`: every write to its lines moves it, even within one millisecond. */
function nextVersion(run: Pick<CartRunDocument, "updatedAt">, at: Date): Date {
  return new Date(Math.max(at.getTime(), run.updatedAt.getTime() + 1));
}

/**
 * Why a line action whose item setting was written leaves the line as it is,
 * saying the setting was saved: the next build reads it.
 */
function savedRefusal(run: Pick<CartRunDocument, "status"> | null): LineRefusal {
  if (!run) return { status: 404, message: SAVED_DELETED_MESSAGE };
  if (run.status === "building") return { status: 409, message: SAVED_REBUILDING_MESSAGE };
  const refusal = reviewRefusal(run) ?? { status: 409, message: CHANGED_MESSAGE };
  return { status: refusal.status, message: `Your choice was saved. ${refusal.message}` };
}

/** What a run's lines were built with, as `linesBuiltWith` keeps it. */
function builtWith(run: CartRunBuiltWith): CartRunBuiltWith {
  return { weekIso: run.weekIso, locationId: run.locationId, includeOtherStores: run.includeOtherStores };
}

/** For a rebuild that failed or was interrupted: the fields that put back what its kept lines were built with. */
function keptLinesBuild(run: Pick<CartRunDocument, "linesBuiltWith">): Partial<CartRunBuiltWith> {
  return run.linesBuiltWith ? builtWith(run.linesBuiltWith) : {};
}

/**
 * Why the user can't choose a candidate, in the screen's words: it can't be
 * sent. One the user turned down or a rule avoids can be chosen, for this
 * cart only (Pick this time, T6).
 */
function cannotChoose(candidate: Pick<CartCandidate, "unavailableReason">): string {
  const reason = candidate.unavailableReason;
  if (reason !== null && (CART_UNAVAILABLE_REASONS as readonly string[]).includes(reason)) {
    return `That product can't be added: ${cartLabel("unavailable", reason).toLowerCase()}.`;
  }
  return "That product can't be added.";
}

/** A line action worked out on the line, or why it's refused. Buy elsewhere and a rating have written their setting. */
function applyAction(line: CartLine, action: CartLineAction, context: PickContext): CartLine | LineRefusal {
  if ("choose" in action) {
    const candidate = findCandidate(line, action.choose.upc);
    if (!candidate) return { status: 400, message: NOT_A_CANDIDATE_MESSAGE };
    if (!isSendable(candidate)) return { status: 400, message: cannotChoose(candidate) };
    const next = repickLine(line, { kind: "choose", upc: candidate.upc }, context);
    // Unchanged only when the choice can't be sent after all.
    if (next === line) return { status: 400, message: cannotChoose(candidate) };
    return next;
  }
  if ("keepUsual" in action) return repickLine(line, { kind: "keepUsual" }, context);
  if ("skip" in action) return repickLine(line, { kind: "skip", reason: action.skip }, context);
  if ("unskip" in action) return repickLine(line, { kind: "unskip" }, context);
  if ("buyElsewhere" in action) return repickLine(line, { kind: "skip", reason: "elsewhere" }, context);
  if ("packageCount" in action) {
    if (line.selectedUpc === null) return { status: 400, message: NO_PRODUCT_MESSAGE };
    return repickLine(line, { kind: "count", packageCount: action.packageCount }, context);
  }
  if ("confirm" in action) {
    if (line.selectedUpc === null) return { status: 400, message: NOTHING_TO_CONFIRM_MESSAGE };
    return repickLine(line, { kind: "confirm" }, context);
  }
  // A rating, already saved: the line worked out with the new ratings, and a thumbs down on the user's own choice
  // takes it back.
  return repickLine(line, { kind: "rate", upc: action.rate.upc, rating: action.rate.rating }, context);
}

/** What a line action logs: its kind only. */
function actionKind(action: CartLineAction): string {
  return Object.keys(action)[0] ?? "unknown";
}

export function createCartRuns(options: CartRunsOptions): CartRuns {
  const { kroger, saleChecks, productChecks } = options;
  const now = options.now ?? (() => new Date());
  const searchTimeLimitMs = options.searchTimeLimitMs ?? CART_SEARCH_TIME_LIMIT_MS;
  const heartbeatMs = options.heartbeatMs ?? CART_HEARTBEAT_MS;
  const stuckMs = options.stuckMs ?? CART_STUCK_MS;
  const effectsGraceMs = options.effectsGraceMs ?? CART_EFFECTS_GRACE_MS;
  const sendDeps: SendDeps | null =
    options.connections && options.krogerUser
      ? {
          connections: options.connections,
          user: options.krogerUser,
          chunkSize: options.chunkSize ?? CART_CHUNK_SIZE,
          rejectAddsNothing: options.rejectAddsNothing ?? CART_REJECT_ADDS_NOTHING,
          now,
          expiresAt: (at) => addDays(at, CART_RUN_KEEP_DAYS),
        }
      : null;

  // Runs this process is building or sending, by id, with how many jobs of each (a superseded build may still be
  // stopping).
  const working = new Map<string, number>();
  // Each running build's stop, by build id.
  const stops = new Map<string, AbortController>();
  // Each running send's stop: it stops before its next call.
  const sendStops = new Set<AbortController>();
  const jobs = new Set<Promise<void>>();
  let closed = false;

  const isWorking = (runId: string) => (working.get(runId) ?? 0) > 0;

  /** Counts a job on the run as this process's, until the returned release. */
  function hold(runId: ObjectId): () => void {
    const key = runId.toHexString();
    working.set(key, (working.get(key) ?? 0) + 1);
    return () => {
      const left = (working.get(key) ?? 1) - 1;
      if (left > 0) working.set(key, left);
      else working.delete(key);
    };
  }

  function track(job: Promise<void>) {
    jobs.add(job);
    void job.finally(() => jobs.delete(job));
  }

  function stopBuild(buildId: ObjectId) {
    stops.get(buildId.toHexString())?.abort();
  }

  /**
   * A `sending` run whose sender is gone, repaired from what it saved: its
   * `pending` lines (a call was out) become `unknown`, its `queued` ones (no
   * call yet) go back to not sent, and it `sendStopped` as `interrupted`, its
   * total the added lines', as a send that settles leaves it. It keeps its
   * `sendStartedAt` and its lines' `queuedAt`, so its `unknown` lines still
   * count for `sentBefore`, and it never settles, so it expires
   * CART_RUN_KEEP_DAYS after the send started. Written only over the version
   * read and the heartbeat read, so a beat or a save landing meanwhile wins.
   * Stuck, unless `force`: its own sender failed and saves nothing more, so
   * only the version is checked, and a beat still in flight can't make the
   * repair miss.
   */
  async function repairedSend(run: CartRunDocument, log: FastifyBaseLogger, force = false): Promise<CartRunDocument> {
    if (run.status !== "sending" || (!force && !isStuck(run, isWorking, now(), stuckMs))) return run;
    const at = now();
    let pending = 0;
    let queued = 0;
    const lines = run.lines.map((line) => {
      if (line.sendResult === "pending") {
        pending++;
        return { ...line, sendResult: "unknown" };
      }
      if (line.sendResult === "queued") {
        queued++;
        return { ...line, sendResult: null };
      }
      return line;
    });
    const startedAt = run.sendStartedAt instanceof Date ? run.sendStartedAt : at;
    const fixed = await cartRunsCollection().findOneAndUpdate(
      {
        _id: run._id,
        status: "sending",
        sendRequestId: run.sendRequestId ?? null,
        updatedAt: run.updatedAt,
        ...(force ? {} : { heartbeatAt: run.heartbeatAt }),
      },
      {
        $set: {
          lines,
          status: "sendStopped",
          failure: "interrupted",
          estimatedTotal: totalOf(lines, (line) => line.sendResult === "added"),
          updatedAt: nextVersion(run, at),
          expiresAt: addDays(startedAt, CART_RUN_KEEP_DAYS),
        },
      },
      { returnDocument: "after" },
    );
    if (fixed) log.warn({ pending, queued }, "Repaired an interrupted cart send");
    return fixed ?? (await cartRunsCollection().findOne({ _id: run._id })) ?? run;
  }

  /**
   * A stuck run repaired: a send by `repairedSend`; a `building` one to
   * `failed: "interrupted"`, or, with lines from an earlier build, back to
   * `needsApproval` with them, what they were built with, and that failure,
   * so its review works again. A build is written only while the run is
   * still under the same build.
   */
  async function repaired(run: CartRunDocument, log: FastifyBaseLogger): Promise<CartRunDocument> {
    if (run.status === "sending") return repairedSend(run, log);
    if (run.status !== "building" || !isStuck(run, isWorking, now(), stuckMs)) return run;
    const at = now();
    const fixed = await cartRunsCollection().findOneAndUpdate(
      { _id: run._id, buildId: run.buildId, status: "building" },
      run.lines.length > 0
        ? {
            $set: { status: "needsApproval", failure: "interrupted", updatedAt: at, ...keptLinesBuild(run) },
            $unset: { linesBuiltWith: "" },
          }
        : {
            $set: {
              status: "failed",
              failure: "interrupted",
              updatedAt: at,
              expiresAt: addDays(at, FAILED_RUN_KEEP_DAYS),
            },
            $unset: { open: "" },
          },
      { returnDocument: "after" },
    );
    if (fixed) log.warn({ rebuild: run.lines.length > 0 }, "Repaired an interrupted cart build");
    return fixed ?? (await cartRunsCollection().findOne({ _id: run._id })) ?? run;
  }

  async function storeOf(locationId: string, log: FastifyBaseLogger): Promise<KrogerStore | null> {
    try {
      return await kroger.getStore(locationId);
    } catch (error) {
      if (!isKrogerError(error)) throw error;
      log.warn({ krogerError: error.kind }, "Kroger store lookup failed for a cart run");
      return null;
    }
  }

  /** The run as the API sends it, with what's worked out on read. */
  async function present(
    run: CartRunDocument,
    log: FastifyBaseLogger,
    known: { source?: GroceriesSource; store?: KrogerStore | null } = {},
  ): Promise<CartRun> {
    const source =
      known.source ??
      (await readGroceries(run.userId, await listItemSettings(run.userId, skippedTo(log)), run.includeOtherStores));
    const store = known.store !== undefined ? known.store : await storeOf(run.locationId, log);
    const at = now();
    const open = run.status === "building" || run.status === "needsApproval";
    const found = open
      ? await sentBefore(
          run.userId,
          run._id,
          run.lines.map((line) => line.occurrenceKey),
          at,
        )
      : new Map<string, Date>();
    return mapCartRun(run, {
      standingTodoIds: standingTodoIds(run.lines, source),
      sourceHash: source.sourceHash,
      store,
      sentBefore: sentBeforeSummary(run.lines, found),
      now: at,
    });
  }

  async function saveFailure(run: CartRunDocument, failure: CartFailure): Promise<void> {
    const at = now();
    await cartRunsCollection().updateOne(
      { _id: run._id, buildId: run.buildId },
      run.lines.length > 0
        ? // A rebuild: the previous lines stay, with the user's choices and what they were built with, and
          // `expiresAt` isn't touched.
          {
            $set: { status: "needsApproval", failure, heartbeatAt: at, updatedAt: at, ...keptLinesBuild(run) },
            $unset: { linesBuiltWith: "" },
          }
        : {
            $set: { status: "failed", failure, updatedAt: at, expiresAt: addDays(at, FAILED_RUN_KEEP_DAYS) },
            $unset: { open: "" },
          },
    );
  }

  function logBuilt(
    log: FastifyBaseLogger,
    outcome: string,
    run: CartRunDocument,
    result: BuildResult | null,
    startedAt: number,
  ) {
    const stats: BuildStats | null = result?.stats ?? null;
    const picks: Record<string, number> = {};
    const reasons: Record<string, number> = {};
    if (result?.ok) {
      for (const line of result.lines) {
        if (line.pick) picks[line.pick] = (picks[line.pick] ?? 0) + 1;
        if (line.reviewReason) reasons[line.reviewReason] = (reasons[line.reviewReason] ?? 0) + 1;
      }
    }
    // Counts and codes only: never a term, an item, a product or a price.
    log.info(
      {
        outcome,
        failure: result && !result.ok ? result.failure : null,
        rebuild: run.lines.length > 0,
        lines: result?.ok ? result.lines.length : 0,
        picks,
        reasons,
        termsAsked: stats?.termsAsked ?? 0,
        termsChecked: stats?.termsChecked ?? 0,
        termsSkipped: stats?.termsSkipped ?? 0,
        notSearched: stats?.notSearched ?? 0,
        lookupsTried: stats?.lookups.tried ?? 0,
        lookupsFound: stats?.lookups.found ?? 0,
        checkPairs: stats?.checkPairs ?? 0,
        durationMs: Math.round(performance.now() - startedAt),
      },
      "Cart run built",
    );
  }

  /** Runs a build of `run` in the background, beating its heartbeat until it has saved. */
  function launch(
    run: CartRunDocument,
    source: GroceriesSource,
    { profile, store, settings }: { profile: Profile; store: KrogerStore; settings: readonly ItemSetting[] },
    log: FastifyBaseLogger,
  ) {
    const buildKey = run.buildId.toHexString();
    const stop = new AbortController();
    if (closed) stop.abort();
    stops.set(buildKey, stop);
    const release = hold(run._id);
    const heartbeat = setInterval(() => {
      cartRunsCollection()
        .updateOne({ _id: run._id, buildId: run.buildId }, { $set: { heartbeatAt: now() } })
        .catch((error: unknown) => log.warn({ errName: errorName(error) }, "A cart build's heartbeat failed"));
    }, heartbeatMs);
    heartbeat.unref();
    const startedAt = performance.now();

    const job = (async () => {
      let result: BuildResult | "aborted" | null = null;
      try {
        const data = await loadItemData(
          run.userId,
          profile,
          settings,
          source.lines.map((line) => line.itemKey),
        );
        result = await buildLines({
          userId: run.userId,
          kroger,
          saleChecks,
          productChecks,
          locationId: store.locationId,
          timezone: store.timezone,
          lines: source.lines,
          previous: new Map(run.lines.map((line) => [line.todoId.toHexString(), line])),
          data,
          now,
          searchTimeLimitMs,
          signal: stop.signal,
          log,
        });
        if (result === "aborted") {
          // Closing, or a newer build took the run (its save then matches nothing).
          await saveFailure(run, "interrupted");
          logBuilt(log, "interrupted", run, null, startedAt);
          return;
        }
        if (!result.ok) {
          await saveFailure(run, result.failure);
          logBuilt(log, run.lines.length > 0 ? "rebuildFailed" : "failed", run, result, startedAt);
          return;
        }
        const builtAt = now();
        const saved = await cartRunsCollection().updateOne(
          { _id: run._id, buildId: run.buildId },
          {
            $set: {
              status: "needsApproval",
              lines: result.lines,
              builtAt,
              pricesAsOf: result.pricesAsOf,
              sourceHash: source.sourceHash,
              leftOut: source.leftOut,
              failure: null,
              heartbeatAt: builtAt,
              updatedAt: builtAt,
              expiresAt: addDays(builtAt, CART_RUN_KEEP_DAYS),
            },
            $unset: { linesBuiltWith: "" },
          },
        );
        logBuilt(log, saved.matchedCount > 0 ? "needsApproval" : "superseded", run, result, startedAt);
      } catch (error) {
        log.error({ errName: errorName(error) }, "A cart build failed");
        await saveFailure(run, "interrupted").catch((saveError: unknown) =>
          log.error({ errName: errorName(saveError) }, "A failed cart build couldn't be saved"),
        );
      } finally {
        clearInterval(heartbeat);
        stops.delete(buildKey);
        release();
      }
    })();
    track(job);
  }

  async function start(userId: ObjectId, build: StartBuild, log: FastifyBaseLogger) {
    const { includeOtherStores, store, profile } = build;
    const settings = await listItemSettings(userId, skippedTo(log));
    const source = await readGroceries(userId, settings, includeOtherStores);
    if (source.lines.length === 0) return "nothing" as const;
    const weekIso = mondayOf(build.weekOf);

    for (let attempt = 0; attempt < 3; attempt++) {
      const at = now();
      let open = await cartRunsCollection().findOne({ userId, open: true });
      if (open) open = await repaired(open, log);
      if (open && open.open !== true) open = null;
      // A double press starts one build. A press after the store changed starts one at the new store.
      if (
        open?.status === "building" &&
        open.includeOtherStores === includeOtherStores &&
        open.locationId === store.locationId
      ) {
        return { run: await present(open, log, { source, store }) };
      }
      // Retries of a failed first build don't pile up.
      await cartRunsCollection().deleteMany({ userId, status: "failed" });
      const buildId = new ObjectId();
      let run: CartRunDocument | null;
      if (open) {
        // A rebuild, or a build superseding one at another store or with the other `includeOtherStores`: the same
        // document, a new build.
        run = await cartRunsCollection().findOneAndUpdate(
          { _id: open._id, buildId: open.buildId, open: true },
          {
            $set: {
              status: "building",
              buildId,
              heartbeatAt: at,
              weekIso,
              locationId: store.locationId,
              includeOtherStores,
              failure: null,
              updatedAt: at,
              // What the lines were built with, for a failure to put back. A superseded build already kept it.
              ...(open.status === "needsApproval" ? { linesBuiltWith: builtWith(open) } : {}),
            },
          },
          { returnDocument: "after" },
        );
        if (!run) continue;
        stopBuild(open.buildId);
      } else {
        run = {
          _id: new ObjectId(),
          userId,
          open: true,
          status: "building",
          buildId,
          heartbeatAt: at,
          weekIso,
          locationId: store.locationId,
          includeOtherStores,
          leftOut: 0,
          lines: [],
          sourceHash: null,
          builtAt: null,
          pricesAsOf: null,
          failure: null,
          createdAt: at,
          updatedAt: at,
          // Until the build saves: an open run nobody builds goes with the TTL.
          expiresAt: addDays(at, CART_RUN_KEEP_DAYS),
        };
        try {
          await cartRunsCollection().insertOne(run);
        } catch (error) {
          // Another request opened the user's run first.
          if (isDuplicateKeyError(error)) continue;
          throw error;
        }
      }
      launch(run, source, { profile, store, settings }, log);
      return { run: await present(run, log, { source, store }) };
    }
    throw new Error("A cart build lost every race to another request");
  }

  async function get(userId: ObjectId, runId: ObjectId, log: FastifyBaseLogger) {
    const run = await cartRunsCollection().findOne({ _id: runId, userId });
    return run ? present(await repaired(run, log), log) : null;
  }

  async function current(userId: ObjectId, log: FastifyBaseLogger) {
    const found = await cartRunsCollection().findOne({ userId, open: true });
    // A stuck first build is repaired to `failed`, which isn't open.
    const open = found && (await repaired(found, log));
    if (open?.open === true) return present(open, log);
    const newest = (statuses: readonly CartRunStatus[]) =>
      cartRunsCollection()
        .find({ userId, status: { $in: statuses } })
        .sort({ createdAt: -1 })
        .limit(1)
        .next();
    const sent = await newest(SENT_STATUSES);
    if (
      sent?.sendStartedAt instanceof Date &&
      now().getTime() - sent.sendStartedAt.getTime() <= RECENT_SEND_DAYS * DAY_MS
    ) {
      return present(await repaired(sent, log), log);
    }
    const failed = await newest(["failed"]);
    return failed ? present(failed, log) : null;
  }

  /**
   * Writes the line `change` works out, on the run as it is now: read again
   * and worked out again while another write lands between the read and the
   * write. Refused when the run is no longer under `buildId`, or not
   * `needsApproval`.
   *
   * With `saved`, the action's item setting was written: a run rebuilt since
   * takes the action on its own line (the build may have read the setting
   * before it was written), and a refusal says the setting was saved.
   * `storeBefore` gives the line's store before Buy elsewhere, from the line
   * as stored; otherwise the stored line's is kept.
   */
  async function writeLine(
    userId: ObjectId,
    runId: ObjectId,
    lineId: string,
    buildId: ObjectId,
    change: (line: CartLine) => CartLine | LineRefusal | Promise<CartLine | LineRefusal>,
    {
      saved = false,
      storeBefore,
    }: { saved?: boolean; storeBefore?: (stored: CartRunLineDocument) => string | null } = {},
  ): Promise<LineResult> {
    let build = buildId;
    for (let attempt = 0; attempt < LINE_WRITE_ATTEMPTS; attempt++) {
      const run = await cartRunsCollection().findOne({ _id: runId, userId });
      if (!run) return saved ? savedRefusal(null) : "not-found";
      if (saved && run.status === "needsApproval") build = run.buildId;
      if (!run.buildId.equals(build) || run.status !== "needsApproval") {
        return saved ? savedRefusal(run) : (reviewRefusal(run) ?? { status: 409, message: CHANGED_MESSAGE });
      }
      const stored = run.lines.find((line) => line.id === lineId);
      if (!stored) {
        // Only a rebuild drops a line: the task was done, or its item is bought elsewhere now.
        return saved ? { status: 404, message: `Your choice was saved. ${LINE_NOT_FOUND_MESSAGE}.` } : "line-not-found";
      }
      const next = await change(toCartLine(stored, true));
      if ("status" in next && "message" in next) return next;
      const line = toLineDocument(next, {
        todoId: stored.todoId,
        baseItemKey: stored.baseItemKey,
        occurrenceKey: stored.occurrenceKey,
        purchaseQuantity: stored.purchaseQuantity,
        queuedAt: stored.queuedAt,
        storeBefore: storeBefore ? storeBefore(stored) : stored.storeBefore,
        builtStore: stored.builtStore,
      });
      // updatedAt is the run's version: every write to its lines moves it (the heartbeat doesn't).
      const at = new Date(Math.max(now().getTime(), run.updatedAt.getTime() + 1));
      const written = await cartRunsCollection().findOneAndUpdate(
        { _id: run._id, userId, buildId: build, status: "needsApproval", updatedAt: run.updatedAt },
        { $set: { "lines.$[line]": line, updatedAt: at } },
        { arrayFilters: [{ "line.id": lineId }], returnDocument: "after" },
      );
      if (!written) continue;
      const source = await readGroceries(userId, await listItemSettings(userId, () => {}), written.includeOtherStores);
      const standing = standingTodoIds(written.lines, source);
      const lines = written.lines.map((each) => toCartLine(each, standing.has(each.todoId.toHexString())));
      return { line: lines.find((each) => each.id === lineId)!, estimatedTotal: estimatedTotal(lines) };
    }
    return { status: 409, message: CHANGED_MESSAGE };
  }

  /** The run and line a review action is for, checked, or why it's refused. */
  async function reviewable(
    userId: ObjectId,
    runId: ObjectId,
    lineId: string,
    log: FastifyBaseLogger,
  ): Promise<
    { run: CartRunDocument; line: CartLine; stored: CartRunLineDocument } | Exclude<LineResult, CartLineResponse>
  > {
    const found = await cartRunsCollection().findOne({ _id: runId, userId });
    if (!found) return "not-found";
    const run = await repaired(found, log);
    const refusal = reviewRefusal(run);
    if (refusal) return refusal;
    const stored = run.lines.find((line) => line.id === lineId);
    if (!stored) return "line-not-found";
    return { run, line: toCartLine(stored, true), stored };
  }

  /** The store saved for an item, by its key after merges; null for Kroger. */
  async function itemStore(userId: ObjectId, itemKey: string, log: FastifyBaseLogger): Promise<string | null> {
    const settings = await listItemSettings(userId, skippedTo(log));
    return settings.find((setting) => setting.itemKey === itemKey)?.store ?? null;
  }

  async function updateLine(
    userId: ObjectId,
    runId: ObjectId,
    lineId: string,
    action: CartLineAction,
    log: FastifyBaseLogger,
  ): Promise<LineResult> {
    const checked = await reviewable(userId, runId, lineId, log);
    if (typeof checked === "string" || !("run" in checked)) return checked;
    const { run, line, stored } = checked;

    // The actions that write an item setting, after every other check (CLAUDE.md, "Record limits").
    let saved = false;
    let storeBefore: ((stored: CartRunLineDocument) => string | null) | undefined;
    if ("buyElsewhere" in action) {
      if (line.itemKey.length > ITEM_KEY_MAX_LENGTH) return { status: 400, message: UNSAVABLE_ITEM_MESSAGE };
      const before = await itemStore(userId, line.itemKey, log);
      const setting = await updateItemSetting(userId, { itemKey: line.itemKey, store: action.buyElsewhere.store }, log);
      if (setting === "limit-reached") return "limit-reached";
      if ("error" in setting) return setting;
      saved = true;
      const asked = action.buyElsewhere.store;
      storeBefore = (current) => {
        // A line already bought elsewhere keeps the store its item had before the first time.
        if (current.skipReason === "elsewhere") return current.storeBefore ?? null;
        // The setting already names this store, yet the line isn't skipped: most likely an earlier press saved it
        // and its line write was refused (the run was rebuilding). The store before it is the one the line was built
        // with; read live, unskipping would "put back" the store just asked for.
        if (before === asked && current.builtStore !== undefined) return current.builtStore;
        return before;
      };
    } else if ("unskip" in action && line.skipReason === "elsewhere") {
      // Undoing Buy elsewhere puts the item's store back: left saved, the next build would leave the item out.
      const restore = stored.storeBefore ?? null;
      if ((await itemStore(userId, line.itemKey, log)) !== restore) {
        const setting = await updateItemSetting(userId, { itemKey: line.itemKey, store: restore }, log);
        if (setting === "limit-reached") return "limit-reached";
        if ("error" in setting) return setting;
        saved = true;
      }
    } else if ("rate" in action) {
      const upc = action.rate.upc;
      const target = findCandidate(line, upc) ?? (line.rate && sameUpc(line.rate.upc, upc) ? line.rate : null);
      if (!target) return { status: 400, message: NOT_RATEABLE_MESSAGE };
      if (line.itemKey.length > ITEM_KEY_MAX_LENGTH) return { status: 400, message: UNSAVABLE_ITEM_MESSAGE };
      const rated = await rateProduct(
        userId,
        line.itemKey,
        {
          upc: target.upc,
          brand: target.brand?.trim() || null,
          description: target.description?.trim() || null,
          rating: action.rate.rating,
          from: "cart",
        },
        log,
      );
      if (rated === "limit-reached") return "limit-reached";
      saved = true;
    }

    const profile = await getProfile(userId, skippedTo(log));
    const result = await writeLine(
      userId,
      runId,
      lineId,
      run.buildId,
      async (current) => {
        const settings = await listItemSettings(userId, skippedTo(log));
        const data = await loadItemData(userId, profile, settings, [current.itemKey]);
        return applyAction(current, action, contextFor(current, data));
      },
      { saved, storeBefore },
    );
    log.info(
      {
        action: actionKind(action),
        outcome: typeof result === "string" ? result : "status" in result ? result.status : "ok",
      },
      "Cart line changed",
    );
    return result;
  }

  async function searchLine(
    userId: ObjectId,
    runId: ObjectId,
    lineId: string,
    term: string,
    log: FastifyBaseLogger,
  ): Promise<LineResult> {
    const checked = await reviewable(userId, runId, lineId, log);
    if (typeof checked === "string" || !("run" in checked)) return checked;
    const { run, line } = checked;
    const words = term.trim();
    // The item's own term, searched again (a line Kroger didn't answer in time), picks as a build does (owner, 2026-12-18).
    const userTerm = comparableTerm(words) === searchTermFor(line.itemKey) ? null : words;

    const timeLimit = AbortSignal.timeout(CART_LINE_SEARCH_TIME_LIMIT_MS);
    let products;
    try {
      products = await untilAborted(
        kroger.searchProducts({ term: words, locationId: run.locationId }, timeLimit),
        timeLimit,
      );
    } catch (error) {
      if (!isKrogerError(error) && timeLimit.aborted) throw new KrogerError("unavailable", { cause: error });
      throw error;
    }
    const store = await storeOf(run.locationId, log);
    const profile = await getProfile(userId, skippedTo(log));
    const settings = await listItemSettings(userId, skippedTo(log));
    const data = await loadItemData(userId, profile, settings, [line.itemKey]);
    const pick = await searchOneLine({
      userId,
      kroger,
      productChecks,
      locationId: run.locationId,
      timezone: store?.timezone ?? null,
      products,
      userTerm,
      context: contextFor(line, data),
      now,
      signal: timeLimit,
      log,
    });
    const result = await writeLine(userId, runId, lineId, run.buildId, (current) =>
      repickLine(current, { kind: "search", term: userTerm, result: pick }, contextFor(current, data)),
    );
    log.info(
      {
        ownTerm: userTerm !== null,
        found: products.length,
        candidates: pick.candidates.length,
        outcome: typeof result === "string" ? result : "status" in result ? result.status : "ok",
      },
      "Cart line searched",
    );
    return result;
  }

  /**
   * Deletes a run no send has started, and stops the build it was deleted
   * under: the delete is conditional on the `buildId` read, so a build
   * started between the read and the delete is read again and stopped, not
   * left calling Kroger for a run that's gone.
   */
  async function remove(userId: ObjectId, runId: ObjectId) {
    let missed = false;
    for (let attempt = 0; attempt < LINE_WRITE_ATTEMPTS; attempt++) {
      const run = await cartRunsCollection().findOne({ _id: runId, userId });
      // Gone after a miss: another delete landed first, which is what this one asked for.
      if (!run) return missed ? ("deleted" as const) : ("not-found" as const);
      if (SENT_STATUSES.includes(run.status) || run.sendStartedAt instanceof Date) return "sent" as const;
      const deleted = await cartRunsCollection().deleteOne({
        _id: runId,
        userId,
        buildId: run.buildId,
        status: { $in: ["building", "needsApproval", "failed"] },
        sendStartedAt: { $not: { $type: "date" } },
      });
      if (deleted.deletedCount === 0) {
        // A new build, a send, or another delete landed meanwhile.
        missed = true;
        continue;
      }
      stopBuild(run.buildId);
      return "deleted" as const;
    }
    throw new Error("A cart delete lost every race to another request");
  }

  function logSent(
    log: FastifyBaseLogger,
    run: CartRunDocument,
    job: Pick<SendJob, "sendIds">,
    report: SendReport,
    startedAt: number,
  ) {
    const first = (run.sendCount ?? 1) <= 1;
    // Counts and codes only: never a product, an item, a title or a price.
    log.info(
      {
        outcome: report.outcome,
        failure: report.failure,
        followUp: !first,
        lines: job.sendIds.length,
        results: report.results,
        calls: report.calls,
        rejectCodes: report.rejectCodes,
        effectsFailed: report.effectsFailed,
        durationMs: Math.round(performance.now() - startedAt),
        sinceBuildMs:
          first && run.builtAt && run.sendStartedAt ? run.sendStartedAt.getTime() - run.builtAt.getTime() : null,
      },
      "Cart run sent",
    );
  }

  /** Runs a send of `run` (as its start saved it) in the background, beating its heartbeat until it settles. */
  function launchSend(
    deps: SendDeps,
    run: CartRunDocument,
    job: Omit<SendJob, "run" | "signal" | "log">,
    log: FastifyBaseLogger,
  ) {
    const stop = new AbortController();
    if (closed) stop.abort();
    sendStops.add(stop);
    const release = hold(run._id);
    const beat = () =>
      cartRunsCollection()
        .updateOne(
          { _id: run._id, status: "sending", sendRequestId: run.sendRequestId },
          { $set: { heartbeatAt: now() } },
        )
        .catch((error: unknown) => log.warn({ errName: errorName(error) }, "A cart send's heartbeat failed"));
    const heartbeat = setInterval(() => void beat(), heartbeatMs);
    heartbeat.unref();
    const startedAt = performance.now();

    const task = (async () => {
      try {
        const report = await runSend(deps, { ...job, run, signal: stop.signal, log });
        logSent(log, run, job, report, startedAt);
      } catch (error) {
        // A database write failed. What was saved is exact (each chunk is saved before its call), so the run stops
        // as a restart would leave it, now rather than once its heartbeat is old.
        log.error({ errName: errorName(error) }, "A cart send failed");
        clearInterval(heartbeat);
        try {
          const saved = await cartRunsCollection().findOne({ _id: run._id });
          if (saved && saved.sendRequestId === run.sendRequestId) await repairedSend(saved, log, true);
        } catch (repairError) {
          log.error({ errName: errorName(repairError) }, "A failed cart send couldn't be stopped; left for a read");
        }
      } finally {
        clearInterval(heartbeat);
        sendStops.delete(stop);
        release();
      }
    })();
    track(task);
  }

  async function send(
    userId: ObjectId,
    runId: ObjectId,
    request: SendCartRunRequest,
    log: FastifyBaseLogger,
  ): Promise<SendResult> {
    if (!sendDeps) return "not-found";
    for (let attempt = 0; attempt < LINE_WRITE_ATTEMPTS; attempt++) {
      const found = await cartRunsCollection().findOne({ _id: runId, userId });
      if (!found) return "not-found";
      const run = await repaired(found, log);
      // A retry (a double press, a lost answer): the send it started, as it stands.
      if (run.sendRequestId === request.requestId && SENT_STATUSES.includes(run.status)) {
        return { run: await present(run, log) };
      }
      const refusal = sendStateRefusal(run);
      if (refusal) return refusal;
      const first = run.status === "needsApproval";
      // A first send sends every line Send would send, so no line is left by a choice the run doesn't record: an item
      // is left out by skipping it in review. `lineIds` is a follow-up's.
      if (first && request.lineIds) return { status: 400, message: FIRST_SEND_NAMES_LINES_MESSAGE };
      const again = request.again ?? false;

      const settings = await listItemSettings(userId, skippedTo(log));
      const source = await readGroceries(userId, settings, run.includeOtherStores);
      // A line whose task a newer week's list has reused is done here: sending it would add the old week's purchase,
      // and completing the task would then record the new week's.
      const standing = standingTodoIds(run.lines, source);
      const selection = selectSendLines(run.lines, standing, { lineIds: request.lineIds, again });
      if ("status" in selection) return selection;
      const sendIds = new Set(selection.lineIds);
      const toSend = run.lines.filter((line) => sendIds.has(line.id));

      const at = now();
      // Another run's lines that are, or may soon be, in the Kroger cart: queued, pending, added or unknown.
      const elsewhere = await sentBefore(
        userId,
        run._id,
        toSend.map((line) => line.occurrenceKey),
        at,
      );
      const sentCount = toSend.filter((line) => elsewhere.has(line.occurrenceKey)).length;
      // Its own confirmation: `again` confirms only the `unknown` lines it was asked about.
      if (sentCount > 0 && !request.sentBefore) {
        return { status: 409, code: "sentBefore", count: sentCount, message: sentBeforeMessage(sentCount) };
      }

      const lines = linesAtSendStart(run.lines, sendIds, at, first);
      const isActive = (line: CartRunLineDocument) => standing.has(line.todoId.toHexString());
      // Lines an earlier send stopped before and this follow-up doesn't send: the run isn't sent while any is left.
      // A first send sends them all, so it leaves none.
      const leftBefore = lines.filter(
        (line) => !sendIds.has(line.id) && line.sendResult === null && canSend(line, isActive(line)),
      ).length;
      const inheritedEffects = run.effectsPendingSince instanceof Date;
      // Not once the server is closing: the send would stop before its first call, its run already out of review.
      if (closed) return { status: 503, message: CLOSING_MESSAGE };
      const started = await cartRunsCollection().findOneAndUpdate(
        // The version read: a review action or another send landing meanwhile is read again.
        { _id: run._id, userId, status: run.status, buildId: run.buildId, updatedAt: run.updatedAt },
        {
          $set: {
            status: "sending",
            sendRequestId: request.requestId,
            sendStartedAt: at,
            heartbeatAt: at,
            updatedAt: nextVersion(run, at),
            failure: null,
            lines,
            estimatedTotal: totalOf(lines, (line) => line.sendResult === "added" || sendIds.has(line.id)),
            effectsPendingSince: inheritedEffects ? run.effectsPendingSince : at,
          },
          $inc: { sendCount: 1 },
          // The next build starts a new run.
          ...(first ? { $unset: { open: "", linesBuiltWith: "" } } : {}),
        },
        { returnDocument: "after" },
      );
      if (!started) continue;
      launchSend(
        sendDeps,
        started,
        {
          sendIds: selection.lineIds,
          standingTodoIds: standing,
          leftBefore,
          previousFailure: run.failure,
          inheritedEffects,
        },
        log,
      );
      return { run: await present(started, log, { source }) };
    }
    return { status: 409, message: CHANGED_MESSAGE };
  }

  async function markDone(userId: ObjectId, runId: ObjectId, today: Day, log: FastifyBaseLogger) {
    const found = await cartRunsCollection().findOne({ _id: runId, userId });
    if (!found) return "not-found" as const;
    const run = await repaired(found, log);
    const refusal = markDoneRefusal(run);
    if (refusal) return refusal;
    const added = run.lines.filter((line) => line.sendResult === "added");
    // Each task's key first, if the send's effects are still owed, so its completion lands on the send's event.
    if (run.effectsPendingSince instanceof Date) {
      await writeSendEffects(userId, added, run.sentAt ?? run.sendStartedAt ?? now());
    }
    // Only a task still standing for its line's purchase: one a newer week's list has reused is that week's to
    // complete, so it's left out here, and again in the write that completes it.
    const lineOf = new Map(added.map((line) => [line.todoId.toHexString(), line]));
    const active =
      added.length === 0
        ? []
        : await todosCollection()
            .find(
              { userId, status: "active", $or: added.map((line) => ({ _id: line.todoId, ...standsForFilter(line) })) },
              { projection: { _id: 1 } },
            )
            .toArray();
    let completed = 0;
    for (const { _id } of active) {
      const line = lineOf.get(_id.toHexString())!;
      const done = await completeActiveTodo(
        userId,
        _id,
        today,
        (error) => log.error({ errName: errorName(error) }, "Todo effects failed; left for the sweep"),
        standsForFilter(line),
      );
      if (done) completed++;
    }
    log.info({ added: added.length, completed }, "Cart run marked done");
    return { completed };
  }

  async function refusalBeforeBody(
    userId: ObjectId,
    runId: ObjectId,
    request: "send" | "markDone",
    log: FastifyBaseLogger,
  ): Promise<"not-found" | SendRefusal | null> {
    if (request === "send") {
      if (!sendDeps) return "not-found";
      if (closed) return { status: 503, message: CLOSING_MESSAGE };
    }
    const found = await cartRunsCollection().findOne({ _id: runId, userId });
    if (!found) return "not-found";
    const run = await repaired(found, log);
    if (request === "markDone") return markDoneRefusal(run);
    // Neither was ever sent, so no retry answers it.
    return run.status === "building" || run.status === "failed" ? sendStateRefusal(run) : null;
  }

  async function sweepEffects(signal?: AbortSignal): Promise<EffectsSweepSummary> {
    const cutoff = new Date(now().getTime() - effectsGraceMs);
    const overdue = { effectsPendingSince: { $type: "date" as const, $lt: cutoff } };
    const due = await cartRunsCollection()
      .find(overdue, { projection: { _id: 1 } })
      .limit(CART_EFFECTS_SWEEP_BATCH)
      .toArray();
    const summary = { ran: 0, failed: 0 };
    for (const { _id } of due) {
      if (signal?.aborted) break;
      try {
        // Read again: the batch is read ahead, and a sender may have finished them since.
        const found = await cartRunsCollection().findOne({ _id, ...overdue });
        if (!found) continue;
        // A stuck send is repaired first. One still sending writes its own effects: clearing the mark now would
        // lose its later chunks' if its process then died.
        const run = await repaired(found, options.log);
        const pendingSince = run.effectsPendingSince;
        if (run.status === "sending" || !(pendingSince instanceof Date)) continue;
        await writeSendEffects(run.userId, run.lines, run.sentAt ?? run.sendStartedAt ?? now());
        // Cleared only while the run is as read: a follow-up that started since keeps the mark it inherited, and one
        // that has settled since may have added lines whose effects these didn't write. The next sweep writes them.
        await cartRunsCollection().updateOne(
          { _id, effectsPendingSince: pendingSince, updatedAt: run.updatedAt, status: { $ne: "sending" } },
          { $set: { effectsPendingSince: null } },
        );
        summary.ran++;
      } catch (error) {
        summary.failed++;
        options.log.error({ errName: errorName(error) }, "Cart send effects failed");
      }
    }
    return summary;
  }

  return {
    start,
    get,
    current,
    updateLine,
    searchLine,
    remove,
    send,
    markDone,
    refusalBeforeBody,
    sweepEffects,
    isWorking,
    close() {
      closed = true;
      for (const stop of stops.values()) stop.abort();
      for (const stop of sendStops) stop.abort();
    },
    async idle() {
      while (jobs.size > 0) await Promise.allSettled([...jobs]);
    },
  };
}

/** Writes pending send effects at startup and then every minute (see startSweep). */
export function startCartEffectsSweep(
  cartRuns: Pick<CartRuns, "sweepEffects">,
  log: SweepLogger,
  intervalMs = CART_EFFECTS_SWEEP_INTERVAL_MS,
): () => Promise<void> {
  return startSweep(log, {
    name: "Cart effects sweep",
    intervalMs,
    run: async (signal) => {
      const summary = await cartRuns.sweepEffects(signal);
      if (summary.ran + summary.failed > 0) log.info({ summary }, "Ran pending cart send effects");
    },
  });
}
