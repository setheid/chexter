/**
 * Cart runs (Phase 7 T4), decorated as `app.cartRuns`: building the user's
 * Groceries list into a run of products at their Kroger store, reading it,
 * and every review action. The dry run: app credentials only, no sign-in.
 *
 * - **One open run per user, rebuilt in place** (a partial unique index on
 *   `open: true`). A build runs in the background of the request that asked
 *   for it (202, then the screen polls `get`), under a `buildId`: a newer
 *   build takes a new one, so an older build's save matches nothing.
 * - **Stuck work is told apart from slow work by a heartbeat**: while a
 *   build runs, it bumps `heartbeatAt` every CART_HEARTBEAT_MS, and this
 *   process keeps the ids of the runs it's building. A `building` run neither
 *   here nor beating for CART_STUCK_MS is repaired on read.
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
 *
 * Only counts and codes are logged: never a term, item, product, UPC or price.
 */
import type { FastifyBaseLogger } from "fastify";
import { ObjectId } from "mongodb";

import { ITEM_KEY_MAX_LENGTH } from "@todo-app/shared/item-settings";
import { mondayOf, type Day } from "@todo-app/shared";
import {
  estimatedTotal,
  findCandidate,
  isChoosable,
  repickLine,
  type PickContext,
} from "@todo-app/shared/cart-picking";
import {
  cartLabel,
  CART_UNAVAILABLE_REASONS,
  type CartCandidate,
  type CartFailure,
  type CartLine,
  type CartLineAction,
  type CartLineResponse,
  type CartRun,
} from "@todo-app/shared/cart-runs";
import { searchTermFor } from "@todo-app/shared/deals";
import type { ItemSetting } from "@todo-app/shared/item-settings";
import type { KrogerStore } from "@todo-app/shared/kroger";
import type { Profile } from "@todo-app/shared/profile";
import { sameUpc } from "@todo-app/shared/purchases";

import {
  cartRunsCollection,
  type CartRunBuiltWith,
  type CartRunDocument,
  type CartRunLineDocument,
} from "../../db/collections";
import { isKrogerError, KrogerError, type KrogerClient } from "../../lib/adapters/kroger";
import { untilAborted } from "../../lib/adapters/kroger/util";
import type { FieldRefusal } from "../../lib/http";
import { isDuplicateKeyError } from "../../lib/mongo-errors";
import type { OnSkipped } from "../../lib/stored-documents";
import { listItemSettings, updateItemSetting } from "../items/service";
import { rateProduct } from "../items/ratings";
import type { ProductChecks } from "../kroger/product-checks";
import type { SaleChecks } from "../kroger/sale-checks";
import { getProfile } from "../profile/service";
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
  CART_STUCK_MS,
  isStuck,
  readGroceries,
  sentBefore,
  sentBeforeSummary,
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

/** A refusal of a line action, as the route answers it. */
export type LineRefusal = { status: 400 | 404 | 409; message: string };

export type LineResult =
  CartLineResponse | "not-found" | "line-not-found" | "limit-reached" | LineRefusal | FieldRefusal;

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
   * The run the cart view opens on: the open one; else the newest, when it's
   * `failed` or a send started it in the last RECENT_SEND_DAYS; else null.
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
  /** Whether this process is building (or, from T5, sending) the run. */
  isWorking(runId: string): boolean;
  /** Stops the builds running here, which save as `interrupted`, and any started after. */
  close(): void;
  /** Settles once every build running here has saved. */
  idle(): Promise<void>;
};

export type CartRunsOptions = {
  kroger: KrogerClient;
  saleChecks: SaleChecks;
  productChecks: ProductChecks | null;
  log: FastifyBaseLogger;
  /** Test seams. */
  now?: () => Date;
  searchTimeLimitMs?: number;
  heartbeatMs?: number;
  stuckMs?: number;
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

/** Why the user can't choose a candidate, in the screen's words. */
function cannotChoose(candidate: Pick<CartCandidate, "unavailableReason" | "approval" | "avoided">): string {
  const reason = candidate.unavailableReason;
  if (reason !== null && (CART_UNAVAILABLE_REASONS as readonly string[]).includes(reason) && reason !== "ruleUnmet") {
    return `That product can't be added: ${cartLabel("unavailable", reason).toLowerCase()}.`;
  }
  if (candidate.approval === "rejected") return "You turned that product down. Rate it up to choose it.";
  return "Your preferences avoid that product.";
}

/** A line action worked out on the line, or why it's refused. Buy elsewhere and a rating have written their setting. */
function applyAction(line: CartLine, action: CartLineAction, context: PickContext): CartLine | LineRefusal {
  if ("choose" in action) {
    const candidate = findCandidate(line, action.choose.upc);
    if (!candidate) return { status: 400, message: NOT_A_CANDIDATE_MESSAGE };
    if (!isChoosable(candidate)) return { status: 400, message: cannotChoose(candidate) };
    const next = repickLine(line, { kind: "choose", upc: candidate.upc }, context);
    // A rating or rule newer than the stored candidate refuses it.
    if (next === line) return { status: 400, message: "Your ratings or preferences rule that product out now." };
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
  return repickLine(line, { kind: "refresh" }, context);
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

  // Runs this process is building, by id, with how many builds of each (a superseded one may still be stopping).
  const working = new Map<string, number>();
  // Each running build's stop, by build id.
  const stops = new Map<string, AbortController>();
  const jobs = new Set<Promise<void>>();
  let closed = false;

  const isWorking = (runId: string) => (working.get(runId) ?? 0) > 0;

  function stopBuild(buildId: ObjectId) {
    stops.get(buildId.toHexString())?.abort();
  }

  /**
   * A `building` run that's stuck, repaired: to `failed: "interrupted"`, or,
   * with lines from an earlier build, back to `needsApproval` with them, what
   * they were built with, and that failure, so its review works again.
   * Written only while the run is still under the same build.
   */
  async function repaired(run: CartRunDocument, log: FastifyBaseLogger): Promise<CartRunDocument> {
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
      activeTodoIds: source.activeTodoIds,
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
    const runKey = run._id.toHexString();
    const buildKey = run.buildId.toHexString();
    const stop = new AbortController();
    if (closed) stop.abort();
    stops.set(buildKey, stop);
    working.set(runKey, (working.get(runKey) ?? 0) + 1);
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
        const left = (working.get(runKey) ?? 1) - 1;
        if (left > 0) working.set(runKey, left);
        else working.delete(runKey);
      }
    })();
    jobs.add(job);
    void job.finally(() => jobs.delete(job));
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
    const open = await cartRunsCollection().findOne({ userId, open: true });
    if (open) return present(await repaired(open, log), log);
    const newest = await cartRunsCollection().find({ userId }).sort({ createdAt: -1 }).limit(1).next();
    if (!newest) return null;
    const recentSend =
      newest.sendStartedAt instanceof Date &&
      now().getTime() - newest.sendStartedAt.getTime() <= RECENT_SEND_DAYS * DAY_MS;
    return newest.status === "failed" || recentSend ? present(newest, log) : null;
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
      const lines = written.lines.map((each) => toCartLine(each, source.activeTodoIds.has(each.todoId.toHexString())));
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

  return {
    start,
    get,
    current,
    updateLine,
    searchLine,
    remove,
    isWorking,
    close() {
      closed = true;
      for (const stop of stops.values()) stop.abort();
    },
    async idle() {
      while (jobs.size > 0) await Promise.allSettled([...jobs]);
    },
  };
}
