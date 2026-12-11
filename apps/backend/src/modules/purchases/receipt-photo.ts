/**
 * Receipt photos (Phase 6 T5): `POST /api/purchases/receipt-photo` reads the
 * items off photos of a paper receipt, or screenshots of an online order's
 * receipt page, with the receipts model, and answers them as a pasted
 * receipt's rows, for the user to check before they're added through the
 * bulk add.
 *
 * The body is up to four JPEGs, so the route takes up to 8 MB, and refuses
 * what it can before reading any of it (CLAUDE.md, "Limiting requests"): no
 * session (the plugin's requireSession), the route's own rate limit and a
 * spent budget and a reading already in flight, each in `onRequest`. While the
 * model or LLM_RECEIPT_PHOTOS is off the route isn't registered, so it's a 404
 * before its body is read.
 *
 * Nothing is kept: the images go to the model and nowhere else, never to
 * disk, Mongo or a log. The route logs the number of images and rows and the
 * cost; the adapter logs the call.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

import {
  RECEIPT_PHOTO_MAX_BYTES,
  RECEIPT_PHOTOS_MAX,
  receiptPhotoRequestSchema,
  receiptPhotoResponseSchema,
  receiptPhotoRows,
  type ReceiptPhotoItem,
} from "@todo-app/shared/receipts";

import { isLlmError, type LlmClient, type LlmErrorKind, type LlmRequest } from "../../lib/adapters/llm";
import { NO_STORE_CACHE_CONTROL } from "../../lib/cache-headers";
import { type InputIssue, parseInput, sendError } from "../../lib/http";
import { sessionUserId } from "../auth/require-session";
import { getSessionIdentity } from "../auth/session";
import { RECEIPT_SYSTEM_PROMPT, receiptPromptText } from "./receipt-prompt";

/**
 * The most a reading's body may be: four photos at the most each may be, in
 * base64, with room for the JSON around them. The app-wide 1 MB doesn't fit
 * four photos.
 */
export const RECEIPT_PHOTO_BODY_LIMIT = 8 * 1024 * 1024;

/** Readings a user may ask for in an hour. */
export const RECEIPT_PHOTO_HOURLY_LIMIT = 10;

/** A long receipt is a few thousand tokens of items; the rest is room for the model's thinking. */
const RECEIPT_MAX_TOKENS = 12_000;
const RECEIPT_TIMEOUT_MS = 90_000;

/** The model's answer: each item as printed (ReceiptPhotoItem), checked loosely and named by `receiptPhotoRows`. */
export const receiptAnswerSchema = z.object({
  items: z.array(
    z.object({
      text: z.string(),
      brand: z.string().nullable(),
      quantity: z.number().nullable(),
      unit: z.string().nullable(),
      code: z.string().nullable(),
    }),
  ),
}) satisfies z.ZodType<{ items: ReceiptPhotoItem[] }>;
export type ReceiptAnswer = z.infer<typeof receiptAnswerSchema>;

/** The `receipt` call for base64 JPEGs, read as one receipt, in order. */
export function receiptRequest(images: readonly string[]): LlmRequest<ReceiptAnswer> {
  return {
    kind: "receipt",
    tier: "receipts",
    system: RECEIPT_SYSTEM_PROMPT,
    content: [
      ...images.map((data) => ({ type: "image" as const, mediaType: "image/jpeg" as const, data })),
      { type: "text", text: receiptPromptText(images.length) },
    ],
    schema: receiptAnswerSchema,
    maxTokens: RECEIPT_MAX_TOKENS,
    effort: "low",
    timeoutMs: RECEIPT_TIMEOUT_MS,
  };
}

/** The worst case of the largest reading: what `onRequest` checks the budget against, before the body is read. */
export function receiptWorstCaseMicros(llm: LlmClient): number {
  return llm.worstCaseMicros(receiptRequest(Array.from({ length: RECEIPT_PHOTOS_MAX }, () => "")));
}

/** Every JPEG starts with a start-of-image marker and another marker. */
function isJpeg(image: Buffer): boolean {
  return image.length > 3 && image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff;
}

/** "January 1", for a budget that resets on "2027-01-01" (UTC). */
function resetDay(resetsOn: string): string {
  return new Date(`${resetsOn}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function budgetSpentMessage(resetsOn: string): string {
  return `This month's budget for reading receipts is used up. It comes back on ${resetDay(resetsOn)}.`;
}

export const RECEIPT_BUSY_MESSAGE = "A receipt is already being read. Wait for it to finish, then try again.";
export const RECEIPT_UNREADABLE_MESSAGE =
  "Those photos couldn't be read. Try clearer photos of the receipt's items, or paste its text instead.";

const FAILURES: Record<Exclude<LlmErrorKind, "budget">, [number, string]> = {
  busy: [503, "The receipt reader is busy. Try again in a minute."],
  unavailable: [503, "The receipt reader isn't available right now. Try again later."],
  refused: [422, RECEIPT_UNREADABLE_MESSAGE],
  invalid: [422, RECEIPT_UNREADABLE_MESSAGE],
  timeout: [504, "Reading those photos took too long. Try fewer photos at a time."],
};

function sendLlmFailure(reply: FastifyReply, kind: LlmErrorKind, resetsOn: string | undefined): FastifyReply {
  if (kind === "budget") return sendError(reply, 429, budgetSpentMessage(resetsOn ?? ""));
  const [status, message] = FAILURES[kind];
  return sendError(reply, status, message);
}

export function registerReceiptPhotoRoute(app: FastifyInstance, llm: LlmClient): void {
  const worstCase = receiptWorstCaseMicros(llm);
  /**
   * Per user, keyed through getSessionIdentity (the session requireSession
   * already looked up), and a check of its own: the route's limit runs in
   * `onRequest`, before the body is read, which PER_USER's preHandler
   * wouldn't. createRateLimit, so the API-wide limiter's count doesn't switch
   * it off.
   */
  const rateLimit = app.createRateLimit({
    timeWindow: "1 hour",
    max: RECEIPT_PHOTO_HOURLY_LIMIT,
    keyGenerator: async (request) => {
      const identity = await getSessionIdentity(request);
      return `receipt-photo:user:${identity?.user._id.toHexString() ?? "none"}`;
    },
  });
  /**
   * Each user's reading in flight, by the request reading: a second waits for
   * the first rather than paying for it twice. Taken in `onRequest`, so a
   * second is refused before its body is read, and let go only by the request
   * that holds it: when its response is sent (a 400 or 413 included), when its
   * handler finishes, or when it's aborted before its handler starts.
   */
  const reading = new Map<string, FastifyRequest>();
  const holding = new WeakMap<FastifyRequest, string>();
  const handled = new WeakSet<FastifyRequest>();

  function letGo(request: FastifyRequest) {
    const key = holding.get(request);
    if (key !== undefined && reading.get(key) === request) reading.delete(key);
  }

  /** Refuses, before the body is read, what the route can refuse without it. */
  async function refuseEarly(request: FastifyRequest, reply: FastifyReply) {
    reply.header("cache-control", NO_STORE_CACHE_CONTROL);
    const limit = await rateLimit(request);
    if (!limit.isAllowed && limit.isExceeded) {
      const minutes = Math.max(1, Math.ceil(limit.ttlInSeconds / 60));
      reply.header("retry-after", limit.ttlInSeconds);
      return sendError(
        reply,
        429,
        `Receipts can be read ${RECEIPT_PHOTO_HOURLY_LIMIT} times an hour. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
      );
    }
    try {
      const budget = await llm.budgetLeft(sessionUserId(request), worstCase);
      if (!budget.ok) return sendError(reply, 429, budgetSpentMessage(budget.resetsOn));
    } catch (error) {
      if (!isLlmError(error)) throw error;
      return sendLlmFailure(reply, error.kind, error.resetsOn);
    }
    const key = sessionUserId(request).toHexString();
    if (reading.has(key)) return sendError(reply, 409, RECEIPT_BUSY_MESSAGE);
    reading.set(key, request);
    holding.set(request, key);
  }

  app.post(
    "/receipt-photo",
    {
      bodyLimit: RECEIPT_PHOTO_BODY_LIMIT,
      onRequest: refuseEarly,
      onResponse: (request, _reply, done) => {
        letGo(request);
        done();
      },
      // Once the handler has started, its `finally` lets go, after the model has answered.
      onRequestAbort: (request, done) => {
        if (!handled.has(request)) letGo(request);
        done();
      },
    },
    async (request, reply) => {
      handled.add(request);
      try {
        return await readPhotos(request, reply);
      } finally {
        letGo(request);
      }
    },
  );

  async function readPhotos(request: FastifyRequest, reply: FastifyReply) {
    // Aborted after its body was read but before this ran: no one is waiting for an answer.
    if (reading.get(holding.get(request) ?? "") !== request) return sendError(reply, 409, RECEIPT_BUSY_MESSAGE);
    const body = parseInput(reply, receiptPhotoRequestSchema, request.body);
    if (!body) return reply;

    const issues: InputIssue[] = [];
    body.images.forEach((data, index) => {
      const image = Buffer.from(data, "base64");
      if (!isJpeg(image)) {
        issues.push({ path: `images.${index}`, message: "Send each photo as a JPEG" });
      } else if (image.length > RECEIPT_PHOTO_MAX_BYTES) {
        issues.push({ path: `images.${index}`, message: "Each photo can be at most 1.5 MB" });
      }
    });
    if (issues.length > 0) return reply.code(400).send({ message: "Invalid request", issues });

    const userId = sessionUserId(request);
    try {
      const result = await llm.call(receiptRequest(body.images), { userId });
      const rows = receiptPhotoRows(result.value.items);
      request.log.info(
        { images: body.images.length, rows: rows.length, costMicros: result.costMicros },
        "Receipt photos read",
      );
      return reply.send(receiptPhotoResponseSchema.parse({ rows }));
    } catch (error) {
      if (!isLlmError(error)) throw error;
      request.log.warn({ images: body.images.length, llmError: error.kind }, "Receipt photos not read");
      return sendLlmFailure(reply, error.kind, error.resetsOn);
    }
  }
}
