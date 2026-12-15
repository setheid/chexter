/**
 * Suggested combines (Phase 6 T7): `POST /api/items/combine-suggestions`
 * sends one user's purchase items (each one's name, item key and product
 * type; at most COMBINE_ITEMS_MAX, the most bought first) to the extraction
 * model, which answers pairs it takes to be the same item. Each pair is
 * checked against the user's records as they are once the model has
 * answered, and at most COMBINE_SUGGESTIONS_MAX are answered, named from
 * those records. The user combines a pair through `PATCH /api/items`
 * (`mergeInto`), exactly as a combine by hand, or marks it Not the same
 * (`distinctFrom`).
 *
 * It takes no body, so what it can refuse it refuses in `onRequest`, before
 * anything is read (CLAUDE.md, "Limiting requests"): no session (the
 * plugin's requireSession), an ask of the user's already running, and the
 * route's own rate limit, which counts only the asks that get past the
 * first two. The budget is the call's own check, on the real
 * request, before it reaches the model. While the model is off the route
 * isn't registered (a 404).
 *
 * Nothing is stored. The route logs counts and the cost; the adapter logs
 * the call. Never an item's name or key.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ObjectId } from "mongodb";
import { z } from "zod";

import { mergeTargetOf } from "@todo-app/shared";
import {
  COMBINE_ITEMS_MAX,
  COMBINE_SUGGESTIONS_MAX,
  combineSuggestionsResponseSchema,
  type CombineSuggestion,
} from "@todo-app/shared/combine-suggestions";

import { itemSettingsCollection, purchaseItemsCollection, type ItemSettingDocument } from "../../db/collections";
import { isLlmError, type LlmClient, type LlmErrorKind, type LlmRequest } from "../../lib/adapters/llm";
import { NO_STORE_CACHE_CONTROL } from "../../lib/cache-headers";
import { sendError } from "../../lib/http";
import { sessionUserId } from "../auth/require-session";
import { getSessionIdentity } from "../auth/session";
import {
  COMBINES_PROMPT_VERSION,
  COMBINES_SYSTEM_PROMPT,
  combinesPromptText,
  type CombinePromptItem,
} from "./combine-prompt";
import { storedDistinctFrom } from "./mapper";

/** Asks a user may make in an hour. */
export const COMBINE_SUGGESTIONS_HOURLY_LIMIT = 5;

/**
 * The most Not-the-same pairs sent with one ask: each item sent can carry
 * ITEM_DISTINCT_FROM_MAX marks, and every pair left out is one the model may
 * suggest again, only for the server to drop. A pair of keys is a few dozen
 * tokens, so this many fit beside the items.
 */
export const COMBINE_NOT_SAME_MAX = 1_000;

/** Twenty pairs of keys are a few hundred tokens; the rest is room for the model's thinking. */
const COMBINES_MAX_TOKENS = 8_000;
const COMBINES_TIMEOUT_MS = 60_000;

/** The model's answer: pairs of item keys, read loosely and checked by `checkCombinePairs`. */
export const combinesAnswerSchema = z.object({
  pairs: z.array(z.object({ from: z.string(), into: z.string() })),
});
export type CombinesAnswer = z.infer<typeof combinesAnswerSchema>;

/** The `combines` call for the items, most bought first, and the pairs of keys marked Not the same. */
export function combinesRequest(
  items: readonly CombinePromptItem[],
  notSame: readonly [string, string][],
): LlmRequest<CombinesAnswer> {
  return {
    kind: "combines",
    tier: "extraction",
    system: COMBINES_SYSTEM_PROMPT,
    content: [{ type: "text", text: combinesPromptText(items, notSame) }],
    schema: combinesAnswerSchema,
    maxTokens: COMBINES_MAX_TOKENS,
    effort: "low",
    timeoutMs: COMBINES_TIMEOUT_MS,
  };
}

/** Why a pair the model answered isn't shown: a code each, counted in the log line. */
export type CombineDropCode =
  /** An item isn't in the user's history (never was, or was removed meanwhile). */
  | "unknown"
  /** Both sides are one item. */
  | "sameItem"
  /** An item is already combined into another, so `into` could also merge back. */
  | "merged"
  /**
   * Other items are combined into `from`: a combine would move them to
   * `into`, and its Undo, which takes back only `from`'s merge, would leave
   * them there.
   */
  | "mergeTarget"
  /** The user marked the pair Not the same, on either item. */
  | "notSame"
  /** An item is already in a pair shown, in a way that would make a chain. */
  | "taken";

export type CombineCheckRecords = {
  /** The user's items with purchases, by key: the name Purchase history shows. */
  items: ReadonlyMap<string, { displayName: string }>;
  /** The user's settings for the items asked about, by key. */
  settings: ReadonlyMap<string, Pick<ItemSettingDocument, "mergeInto" | "distinctFrom">>;
  /** The items asked about that another item is combined into. */
  mergeTargets: ReadonlySet<string>;
};

/**
 * The pairs to show, in the model's order, at most COMBINE_SUGGESTIONS_MAX,
 * and how many were dropped by each check. Both items exist; neither is
 * combined into another (so `into` can't merge back to `from`, by
 * item-merges.ts's walk); nothing is combined into `from` (so Undo puts back
 * all the combine moved); the pair isn't marked Not the same on either item;
 * and each item is in one pair shown, but for several folded into the same
 * item, so no combine shown is undone or chained by another.
 */
export function checkCombinePairs(
  answered: readonly { from: string; into: string }[],
  { items, settings, mergeTargets }: CombineCheckRecords,
): { pairs: CombineSuggestion[]; dropped: Partial<Record<CombineDropCode, number>> } {
  const pairs: CombineSuggestion[] = [];
  const dropped: Partial<Record<CombineDropCode, number>> = {};
  const drop = (code: CombineDropCode) => {
    dropped[code] = (dropped[code] ?? 0) + 1;
  };
  // The items folded into another by a pair shown, and the items kept.
  const folding = new Set<string>();
  const keeping = new Set<string>();
  const marks = (key: string) => storedDistinctFrom(settings.get(key) ?? {});

  for (const { from, into } of answered) {
    if (pairs.length >= COMBINE_SUGGESTIONS_MAX) break;
    const fromItem = items.get(from);
    const intoItem = items.get(into);
    if (!fromItem || !intoItem) {
      drop("unknown");
    } else if (from === into) {
      drop("sameItem");
    } else if (mergeTargetOf(settings.get(from)) !== null || mergeTargetOf(settings.get(into)) !== null) {
      drop("merged");
    } else if (mergeTargets.has(from)) {
      drop("mergeTarget");
    } else if (marks(from).includes(into) || marks(into).includes(from)) {
      drop("notSame");
    } else if (folding.has(from) || keeping.has(from) || folding.has(into)) {
      drop("taken");
    } else {
      folding.add(from);
      keeping.add(into);
      pairs.push({ from, into, fromName: fromItem.displayName, intoName: intoItem.displayName });
    }
  }
  return { pairs, dropped };
}

/** The user's items with purchases, most bought first, then the most recent: what the model is sent. */
async function itemsToSend(userId: ObjectId): Promise<CombinePromptItem[]> {
  const items = await purchaseItemsCollection()
    .find({ userId, totalPurchases: { $gt: 0 } }, { projection: { itemKey: 1, displayName: 1, productTypeKey: 1 } })
    .sort({ totalPurchases: -1, lastPurchasedAt: -1, itemKey: 1 })
    .limit(COMBINE_ITEMS_MAX)
    .toArray();
  return items.flatMap((item) =>
    typeof item.displayName === "string" && item.displayName !== ""
      ? [{ name: item.displayName, key: item.itemKey, type: item.productTypeKey ?? null }]
      : [],
  );
}

/**
 * The pairs among `items` marked Not the same, on either item, each once, at
 * most COMBINE_NOT_SAME_MAX: those of the most bought items first, which the
 * model is likeliest to pair.
 */
async function notSamePairs(userId: ObjectId, items: readonly CombinePromptItem[]): Promise<[string, string][]> {
  const sent = new Set(items.map((item) => item.key));
  const settings = await settingsOf(userId, [...sent]);
  const seen = new Set<string>();
  const pairs: [string, string][] = [];
  for (const { key } of items) {
    for (const other of storedDistinctFrom(settings.get(key) ?? {})) {
      if (pairs.length >= COMBINE_NOT_SAME_MAX) return pairs;
      const id = JSON.stringify([key, other].sort());
      if (!sent.has(other) || seen.has(id)) continue;
      seen.add(id);
      pairs.push([key, other]);
    }
  }
  return pairs;
}

async function settingsOf(userId: ObjectId, keys: readonly string[]) {
  const settings = await itemSettingsCollection()
    .find(
      { userId, itemKey: { $in: [...new Set(keys)] } },
      { projection: { itemKey: 1, mergeInto: 1, distinctFrom: 1 } },
    )
    .toArray();
  return new Map(settings.map((setting) => [setting.itemKey, setting]));
}

/** The records the pairs are checked against, read once the model has answered. */
async function recordsFor(userId: ObjectId, answered: CombinesAnswer["pairs"]): Promise<CombineCheckRecords> {
  const keys = [...new Set(answered.flatMap(({ from, into }) => [from, into]))];
  const [items, settings, mergeTargets] = await Promise.all([
    purchaseItemsCollection()
      .find(
        { userId, itemKey: { $in: keys }, totalPurchases: { $gt: 0 } },
        { projection: { itemKey: 1, displayName: 1 } },
      )
      .toArray(),
    settingsOf(userId, keys),
    itemSettingsCollection().distinct("mergeInto", { userId, mergeInto: { $in: keys } }),
  ]);
  return {
    items: new Map(
      items.flatMap((item) =>
        typeof item.displayName === "string" && item.displayName !== ""
          ? [[item.itemKey, { displayName: item.displayName }] as const]
          : [],
      ),
    ),
    settings,
    mergeTargets: new Set(mergeTargets.filter((key): key is string => typeof key === "string")),
  };
}

/** "January 1", for a budget that resets on "2027-01-01" (UTC). */
function resetDay(resetsOn: string): string {
  return new Date(`${resetsOn}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function combinesBudgetMessage(resetsOn: string): string {
  return `This month's budget for finding items to combine is used up. It comes back on ${resetDay(resetsOn)}.`;
}

export const COMBINES_BUSY_MESSAGE = "Already looking for items to combine. Wait for it to finish, then try again.";

const FAILURES: Record<Exclude<LlmErrorKind, "budget">, [number, string]> = {
  busy: [503, "Finding items to combine is busy right now. Try again in a minute."],
  unavailable: [503, "Finding items to combine isn't available right now. Try again later."],
  refused: [502, "Items to combine couldn't be found this time. Try again later."],
  invalid: [502, "Items to combine couldn't be found this time. Try again later."],
  timeout: [504, "Looking for items to combine took too long. Try again later."],
};

function sendLlmFailure(reply: FastifyReply, kind: LlmErrorKind, resetsOn: string | undefined): FastifyReply {
  if (kind === "budget") return sendError(reply, 429, combinesBudgetMessage(resetsOn ?? ""));
  const [status, message] = FAILURES[kind];
  return sendError(reply, status, message);
}

export function registerCombineSuggestionsRoute(app: FastifyInstance, llm: LlmClient): void {
  /**
   * Per user, keyed through getSessionIdentity (the session requireSession
   * already looked up), and run in `onRequest`. createRateLimit, so the
   * API-wide limiter's count doesn't switch it off.
   */
  const rateLimit = app.createRateLimit({
    timeWindow: "1 hour",
    max: COMBINE_SUGGESTIONS_HOURLY_LIMIT,
    keyGenerator: async (request) => {
      const identity = await getSessionIdentity(request);
      return `combine-suggestions:user:${identity?.user._id.toHexString() ?? "none"}`;
    },
  });
  /**
   * Each user's ask in flight, by the request asking: a second is refused
   * rather than paying for the same answer twice, before the rate limit
   * counts it, so a reopened dialog (or StrictMode's second run) that finds
   * the first still waiting on the model doesn't spend the user's asks. Let go only by the request
   * that holds it: when its response is sent, when its handler finishes (the
   * model has answered, even if the client has gone), or when it's aborted
   * before its handler starts.
   */
  const asking = new Map<string, FastifyRequest>();
  const holding = new WeakMap<FastifyRequest, string>();
  const handled = new WeakSet<FastifyRequest>();

  function letGo(request: FastifyRequest) {
    const key = holding.get(request);
    if (key !== undefined && asking.get(key) === request) asking.delete(key);
  }

  async function refuseEarly(request: FastifyRequest, reply: FastifyReply) {
    reply.header("cache-control", NO_STORE_CACHE_CONTROL);
    const key = sessionUserId(request).toHexString();
    if (asking.has(key)) return sendError(reply, 409, COMBINES_BUSY_MESSAGE);
    // Held before the limiter's await, so a second ask meanwhile is refused as busy;
    // let go by onResponse if the limit refuses this one.
    asking.set(key, request);
    holding.set(request, key);
    const limit = await rateLimit(request);
    if (!limit.isAllowed && limit.isExceeded) {
      const minutes = Math.max(1, Math.ceil(limit.ttlInSeconds / 60));
      reply.header("retry-after", limit.ttlInSeconds);
      return sendError(
        reply,
        429,
        `You can look for items to combine ${COMBINE_SUGGESTIONS_HOURLY_LIMIT} times an hour. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
      );
    }
  }

  app.post(
    "/combine-suggestions",
    {
      onRequest: refuseEarly,
      onResponse: (request, _reply, done) => {
        letGo(request);
        done();
      },
      onRequestAbort: (request, done) => {
        if (!handled.has(request)) letGo(request);
        done();
      },
    },
    async (request, reply) => {
      handled.add(request);
      try {
        return await suggest(request, reply);
      } finally {
        letGo(request);
      }
    },
  );

  async function suggest(request: FastifyRequest, reply: FastifyReply) {
    // Aborted after the checks but before this ran: no one is waiting for an answer.
    if (asking.get(holding.get(request) ?? "") !== request) return sendError(reply, 409, COMBINES_BUSY_MESSAGE);
    const userId = sessionUserId(request);
    const items = await itemsToSend(userId);
    // Fewer than two items can't make a pair: no call.
    if (items.length < 2) {
      request.log.info({ items: items.length, pairs: 0 }, "Combine suggestions skipped");
      return reply.send(combineSuggestionsResponseSchema.parse({ pairs: [] }));
    }

    const notSame = await notSamePairs(userId, items);

    let answered: CombinesAnswer["pairs"];
    let costMicros: number;
    try {
      const result = await llm.call(combinesRequest(items, notSame), { userId });
      answered = result.value.pairs;
      costMicros = result.costMicros;
    } catch (error) {
      if (!isLlmError(error)) throw error;
      request.log.warn({ items: items.length, llmError: error.kind }, "Combine suggestions not found");
      return sendLlmFailure(reply, error.kind, error.resetsOn);
    }

    const { pairs, dropped } = checkCombinePairs(answered, await recordsFor(userId, answered));
    request.log.info(
      {
        promptVersion: COMBINES_PROMPT_VERSION,
        items: items.length,
        notSame: notSame.length,
        answered: answered.length,
        pairs: pairs.length,
        dropped,
        costMicros,
      },
      "Combine suggestions found",
    );
    return reply.send(combineSuggestionsResponseSchema.parse({ pairs }));
  }
}
