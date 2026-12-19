/**
 * The product check (Phase 6 T10): the model settles the product matches
 * code can't decide (`matchProductToItem`'s `ambiguous`), so a real deal on a
 * product with no type, or for an item with none, isn't missed.
 *
 * The sale checks (sale-checks.ts) ask it, after the searches, for Meal
 * planning's marks and the idea writer's sale list alike: one `productCheck`
 * call with the pairs that would be deals if the product is the item (the
 * item key, and the product's description and categories), at most
 * AMBIGUOUS_CHECK_MAX sent, in the order given (items in the most recipes
 * first). A load waits for verdicts at most AMBIGUOUS_CHECK_TIME_LIMIT_MS;
 * a call still running then carries on (up to PRODUCT_CHECK_CALL_TIMEOUT_MS),
 * as the searches do past their answer, so its verdicts serve the next load
 * rather than every load's call being cut off and billed at its worst case.
 * A pair counts only when the model says `sameItem: true`.
 *
 * Each user's calls run one at a time, as the metered client allows one call
 * per user and kind. A load that finds the user's call still running doesn't
 * fail as `busy`: its new pairs join one waiting batch (at most
 * AMBIGUOUS_CHECK_MAX pairs), sent when the running call settles.
 *
 * Verdicts are kept in memory by (user, product, item) for the search
 * cache's life (PRODUCT_CACHE_TTL_MS), never stored: the Acceptable Use
 * Policy prohibits storing data derived from customer searches. They're kept
 * per user because a call carries item keys the user wrote, which could sway
 * the verdicts on the call's other pairs; so one user's words can only
 * change their own marks. A pair the user's earlier load is already asking
 * about is waited for, not sent again.
 *
 * A call not settled by the time limit leaves the pairs it was settling
 * uncounted that load, and the marks load as in Phase 5. A failure (a spent
 * budget, the model refusing or answering unusably or not in time) and a
 * pair the model left unanswered keep no verdict, but the pair is held off
 * for PRODUCT_CHECK_RETRY_MS, so a call that fails the same way every time
 * isn't sent and billed on every load. So the pairs past AMBIGUOUS_CHECK_MAX
 * go first next load: the ones sent before are kept, held off, or waited for.
 *
 * Built only while the model is on and LLM_PRODUCT_CHECK is on (app.ts),
 * which stays off in production until Kroger answers C1's second question.
 * Logs counts and the outcome only: never an item, a description or an
 * answer.
 */
import type { FastifyBaseLogger } from "fastify";
import type { ObjectId } from "mongodb";
import { z } from "zod";

import { PRODUCT_CACHE_TTL_MS } from "../../lib/adapters/kroger/cache";
import { untilAborted } from "../../lib/adapters/kroger/util";
import { isLlmError, type LlmClient, type LlmRequest } from "../../lib/adapters/llm";
import {
  PRODUCT_CHECK_PROMPT_VERSION,
  PRODUCT_CHECK_SYSTEM_PROMPT,
  productCheckPromptText,
  type ProductCheckPromptPair,
} from "./product-check-prompt";

/** The most pairs one call sends: the rest stay uncounted this load, and go first next time. */
export const AMBIGUOUS_CHECK_MAX = 60;

/** How long a load waits for verdicts, on top of the searches' own time limit. */
export const AMBIGUOUS_CHECK_TIME_LIMIT_MS = 3000;

/** How long a call may run, past the load that started it, to fill the cache for the next. */
export const PRODUCT_CHECK_CALL_TIMEOUT_MS = 30_000;

/** How long a verdict is kept: as long as the search result it's about. */
export const VERDICT_TTL_MS = PRODUCT_CACHE_TTL_MS;

/** How long a pair a call failed to settle is held off before it's sent again. */
export const PRODUCT_CHECK_RETRY_MS = 10 * 60_000;

/** The most verdicts and held-off pairs kept; the least recently used go first. Each is a few dozen bytes. */
export const VERDICT_CACHE_MAX_ENTRIES = 10_000;

/** Room for the answer's wrapper. */
const ANSWER_BASE_TOKENS = 200;

/** Room for one verdict's id, field names and value, besides the ingredient it copies. */
const VERDICT_TOKENS = 20;

/** A pair to settle: the item, and the product's own words. */
export type ProductCheckPair = {
  itemKey: string;
  productId: string;
  description: string;
  categories: readonly string[];
};

/** Whether the model said the product is the item: false for a pair it didn't settle. */
export type SameItem = (itemKey: string, productId: string) => boolean;

/** The model's answer: one verdict per pair, by its number, read loosely and checked by `readVerdicts`. */
export const productCheckAnswerSchema = z.object({
  verdicts: z.array(z.object({ id: z.number(), ingredient: z.string(), sameItem: z.boolean() })),
});
export type ProductCheckAnswer = z.infer<typeof productCheckAnswerSchema>;

/** The pairs as the model sees them, numbered from 1: no product id, brand field, size, price or store. */
export function productCheckPromptPairs(pairs: readonly ProductCheckPair[]): ProductCheckPromptPair[] {
  return pairs.map((pair, index) => ({
    id: index + 1,
    ingredient: pair.itemKey,
    product: pair.description,
    categories: [...pair.categories],
  }));
}

/**
 * Room for a verdict on every pair, each copying its ingredient, counted at
 * a token a character so an unusual one still fits: 60 pairs of ordinary
 * item keys come to about 2,000 tokens, where the answer is about 1,500.
 */
export function productCheckMaxTokens(pairs: readonly Pick<ProductCheckPair, "itemKey">[]): number {
  return pairs.reduce((tokens, pair) => tokens + VERDICT_TOKENS + pair.itemKey.length, ANSWER_BASE_TOKENS);
}

/** The `productCheck` call for the pairs. */
export function productCheckRequest(
  pairs: readonly ProductCheckPair[],
  timeoutMs = PRODUCT_CHECK_CALL_TIMEOUT_MS,
): LlmRequest<ProductCheckAnswer> {
  return {
    kind: "productCheck",
    tier: "extraction",
    system: PRODUCT_CHECK_SYSTEM_PROMPT,
    content: [{ type: "text", text: productCheckPromptText(productCheckPromptPairs(pairs)) }],
    schema: productCheckAnswerSchema,
    maxTokens: productCheckMaxTokens(pairs),
    effort: "low",
    timeoutMs,
  };
}

/** An ingredient as compared with the one sent: accents, case and spacing aside ("Jalapeno" for "jalapeño"). */
function comparable(ingredient: string): string {
  return ingredient.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * Each pair's verdict, in the order sent: its answer whose ingredient is the
 * pair's own (accents, case and spacing aside), or undefined when it has
 * none, or two that disagree. An answer for a number not sent, or with
 * another ingredient (a miscopy, so it may be about another pair), is
 * dropped and counted; a second answer for a pair is counted as duplicated.
 */
export function readVerdicts(
  pairs: readonly Pick<ProductCheckPair, "itemKey">[],
  answer: ProductCheckAnswer,
): { verdicts: (boolean | undefined)[]; answered: number; dropped: number; duplicated: number } {
  const given: (boolean | null | undefined)[] = pairs.map(() => undefined);
  let dropped = 0;
  let duplicated = 0;
  for (const { id, ingredient, sameItem } of answer.verdicts) {
    const index = id - 1;
    if (
      !Number.isInteger(id) ||
      index < 0 ||
      index >= pairs.length ||
      comparable(pairs[index].itemKey) !== comparable(ingredient)
    ) {
      dropped++;
    } else if (given[index] === undefined) {
      given[index] = sameItem;
    } else {
      duplicated++;
      // Two answers that disagree settle nothing.
      if (given[index] !== sameItem) given[index] = null;
    }
  }
  const verdicts = given.map((verdict) => (verdict === null ? undefined : verdict));
  return { verdicts, answered: verdicts.filter((verdict) => verdict !== undefined).length, dropped, duplicated };
}

export type VerdictsOptions = {
  /**
   * Micro-dollars the user's budget must still cover after this check's
   * worst case, or nothing is sent: the idea writer's own calls, so the
   * check it runs first never spends what those need.
   */
  reserveMicros?: number;
  /**
   * How long this caller waits for verdicts: the service's time limit
   * (AMBIGUOUS_CHECK_TIME_LIMIT_MS) by default. A cart build runs in the
   * background (Phase 7 T4), so it waits the call's whole
   * PRODUCT_CHECK_CALL_TIMEOUT_MS rather than a page load's few seconds.
   */
  timeLimitMs?: number;
};

export type ProductChecks = {
  /**
   * Settles what it can of the pairs (in the order given; duplicates are
   * the caller's to remove) and answers whether each is the item. Kept
   * verdicts answer at once, pairs the user's earlier load is asking about
   * are waited for, held-off pairs stay uncounted, and at most
   * AMBIGUOUS_CHECK_MAX of the rest are sent in one call (behind the user's
   * running call, if there is one), which keeps its verdicts when it
   * settles, after the answer or not. Answers within the time limit. Never
   * throws for the model's failures.
   */
  verdicts(
    userId: ObjectId,
    pairs: readonly ProductCheckPair[],
    log: FastifyBaseLogger,
    options?: VerdictsOptions,
  ): Promise<SameItem>;
};

export type ProductChecksOptions = {
  llm: LlmClient;
  /** How long a load waits: AMBIGUOUS_CHECK_TIME_LIMIT_MS by default. A test seam. */
  timeLimitMs?: number;
  /** The clock verdicts expire by; the system's by default. A test seam. */
  now?: () => number;
};

/** A verdict, or null for a pair held off after a call failed to settle it. */
type Kept = { sameItem: boolean | null; expiresAt: number };

/** What one call settled: each pair's verdict in the order sent (undefined when it settled none), and its counts. */
type Asked = {
  verdicts: (boolean | undefined)[];
  outcome: string;
  answered: number;
  dropped: number;
  duplicated: number;
};

/** One call's pairs: appended to while it waits for the user's running call, fixed once it starts. */
type Batch = { pairs: ProductCheckPair[]; asked: Promise<Asked> };

/** The user's call in flight, and the batch waiting for it to settle. */
type UserCalls = { running: Batch | null; waiting: Batch | null };

const pairKey = (userId: ObjectId, pair: Pick<ProductCheckPair, "productId" | "itemKey">) =>
  JSON.stringify([userId.toHexString(), pair.productId, pair.itemKey]);

export function createProductChecks(options: ProductChecksOptions): ProductChecks {
  const { llm } = options;
  const timeLimitMs = options.timeLimitMs ?? AMBIGUOUS_CHECK_TIME_LIMIT_MS;
  const now = options.now ?? Date.now;
  // A Map iterates in insertion order; re-inserting on each hit keeps the least recently used first.
  const kept = new Map<string, Kept>();
  // Pairs a call is settling, or is waiting to send: undefined when it settled none.
  const pending = new Map<string, Promise<boolean | undefined>>();
  // By user id: absent when the user has no call running or waiting.
  const calls = new Map<string, UserCalls>();

  /** The pair's verdict, null while it's held off, or undefined when there's neither. */
  function read(key: string): boolean | null | undefined {
    const entry = kept.get(key);
    if (!entry) return undefined;
    kept.delete(key);
    if (entry.expiresAt <= now()) return undefined;
    kept.set(key, entry);
    return entry.sameItem;
  }

  function keep(key: string, sameItem: boolean | null) {
    kept.delete(key);
    kept.set(key, { sameItem, expiresAt: now() + (sameItem === null ? PRODUCT_CHECK_RETRY_MS : VERDICT_TTL_MS) });
    while (kept.size > VERDICT_CACHE_MAX_ENTRIES) {
      const oldest = kept.keys().next().value;
      if (oldest === undefined) break;
      kept.delete(oldest);
    }
  }

  /** One call for the pairs; each pair's verdict, or undefined for all when the call fails. */
  async function ask(userId: ObjectId, pairs: readonly ProductCheckPair[]): Promise<Asked> {
    try {
      const { value } = await llm.call(productCheckRequest(pairs), { userId });
      return { ...readVerdicts(pairs, value), outcome: "ok" };
    } catch (error) {
      if (!isLlmError(error)) throw error;
      return { verdicts: pairs.map(() => undefined), outcome: error.kind, answered: 0, dropped: 0, duplicated: 0 };
    }
  }

  /** Whether the user's budget covers a call for the pairs and the reserve on top. */
  async function covers(userId: ObjectId, pairs: readonly ProductCheckPair[], reserveMicros: number) {
    try {
      const check = await llm.budgetLeft(userId, llm.worstCaseMicros(productCheckRequest(pairs)) + reserveMicros);
      return check.ok;
    } catch (error) {
      // The month's spending couldn't be read: send nothing, as the call itself would refuse.
      if (!isLlmError(error)) throw error;
      return false;
    }
  }

  /**
   * Starts a call for the batch's pairs, as the user's running call. When it
   * settles, whether or not anyone still waits, its verdicts are kept, a pair
   * it didn't settle is held off, and the user's waiting batch, if any,
   * starts.
   */
  function start(userId: ObjectId, queue: UserCalls, pairs: readonly ProductCheckPair[]): Promise<Asked> {
    return ask(userId, pairs)
      .then((result) => {
        pairs.forEach((pair, index) => keep(pairKey(userId, pair), result.verdicts[index] ?? null));
        return result;
      })
      .finally(() => {
        for (const pair of pairs) pending.delete(pairKey(userId, pair));
        queue.running = null;
        if (queue.waiting === null) calls.delete(userId.toHexString());
      });
  }

  /** The user's waiting batch: started, with whatever it holds by then, once their running call settles. */
  function waitingBatch(userId: ObjectId, queue: UserCalls, running: Batch): Batch {
    const pairs: ProductCheckPair[] = [];
    const next = () => {
      queue.waiting = null;
      queue.running = batch;
      return start(userId, queue, pairs);
    };
    const batch: Batch = { pairs, asked: running.asked.then(next, next) };
    return batch;
  }

  /**
   * Sends the pairs: now, when the user has no call running, else in the
   * batch waiting for it, as many as it has room for. The pairs are taken as
   * pending before anything is awaited, so another load waits for them
   * rather than sending them again. Answers the pairs taken, each one's
   * verdict, the call that carries them, and whether it waits behind
   * another; undefined when the waiting batch has no room.
   */
  function send(userId: ObjectId, pairs: readonly ProductCheckPair[]) {
    const id = userId.toHexString();
    let queue = calls.get(id);
    if (!queue) {
      queue = { running: null, waiting: null };
      calls.set(id, queue);
    }
    const queued = queue.running !== null;
    let batch: Batch;
    if (queue.running === null) {
      batch = { pairs: [...pairs], asked: start(userId, queue, pairs) };
      queue.running = batch;
    } else {
      queue.waiting ??= waitingBatch(userId, queue, queue.running);
      batch = queue.waiting;
    }
    const offset = queued ? batch.pairs.length : 0;
    const taken = queued ? pairs.slice(0, AMBIGUOUS_CHECK_MAX - offset) : pairs;
    if (taken.length === 0) return undefined;
    if (queued) batch.pairs.push(...taken);
    const promises = taken.map((pair, index) => {
      const promise = batch.asked.then(
        (result) => result.verdicts[offset + index],
        () => undefined,
      );
      pending.set(pairKey(userId, pair), promise);
      return promise;
    });
    return { taken, promises, asked: batch.asked, queued };
  }

  return {
    async verdicts(userId, pairs, log, { reserveMicros = 0, timeLimitMs: callerLimitMs } = {}) {
      const startedAt = performance.now();
      const timeLimit = AbortSignal.timeout(callerLimitMs ?? timeLimitMs);
      const settled = new Map<string, boolean>();
      const waiting: [string, Promise<boolean | undefined>][] = [];
      const toSend: ProductCheckPair[] = [];
      let cached = 0;
      let heldOff = 0;
      for (const pair of pairs) {
        const key = pairKey(userId, pair);
        const known = read(key);
        if (known === null) {
          heldOff++;
        } else if (known !== undefined) {
          settled.set(key, known);
          cached++;
        } else {
          const shared = pending.get(key);
          if (shared) waiting.push([key, shared]);
          else if (toSend.length < AMBIGUOUS_CHECK_MAX) toSend.push(pair);
        }
      }
      const shared = waiting.length;

      // One call for the pairs no load is asking about yet, unless the budget can't spare it.
      let sent: ReturnType<typeof send>;
      let refused: string | undefined;
      if (toSend.length > 0) {
        if (reserveMicros > 0 && !(await covers(userId, toSend, reserveMicros))) refused = "budget";
        else sent = send(userId, toSend);
      }
      if (sent) {
        const { taken, promises } = sent;
        taken.forEach((pair, index) => waiting.push([pairKey(userId, pair), promises[index]]));
      }

      // This load's verdicts, for as long as the time limit allows. Whatever is still running after carries on.
      let call: Asked | undefined;
      const waited = await Promise.all([
        sent
          ? untilAborted(sent.asked, timeLimit).then(
              (result) => (call = result),
              (error: unknown) => {
                // Out of time: the call carries on. Anything else is a bug, not the model.
                if (!timeLimit.aborted) throw error;
              },
            )
          : undefined,
        ...waiting.map(([, promise]) => untilAborted(promise, timeLimit).catch(() => undefined)),
      ]);
      waiting.forEach(([key], index) => {
        const verdict = waited[index + 1];
        if (typeof verdict === "boolean") settled.set(key, verdict);
      });

      // Counts only: never an item, a description or an answer. answered, dropped and duplicated are the call's,
      // which may carry another load's pairs too.
      const taken = sent?.taken.length ?? 0;
      log.info(
        {
          promptVersion: PRODUCT_CHECK_PROMPT_VERSION,
          pairs: pairs.length,
          cached,
          heldOff,
          shared,
          sent: taken,
          notSent: pairs.length - cached - heldOff - shared - taken,
          queued: sent?.queued ?? false,
          answered: call?.answered ?? 0,
          dropped: call?.dropped ?? 0,
          duplicated: call?.duplicated ?? 0,
          confirmed: [...settled.values()].filter(Boolean).length,
          // "late": still running (or waiting) at the time limit, and carrying on to fill the cache.
          outcome: call?.outcome ?? refused ?? (sent ? "late" : "none"),
          durationMs: Math.round(performance.now() - startedAt),
        },
        "Product matches checked",
      );
      return (itemKey, productId) => settled.get(pairKey(userId, { productId, itemKey })) === true;
    },
  };
}
