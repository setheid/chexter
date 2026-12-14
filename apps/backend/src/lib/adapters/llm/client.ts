/**
 * The one way the server reaches a language model (Phase 6 T1). Every
 * feature builds an `LlmRequest` next to its own module (its prompt, its
 * output schema, its limits) and calls `LlmClient.call`. The client meters
 * each call in estimated dollars, refuses calls past the monthly budgets, and
 * lets one call per user and kind run at a time (metered.ts). Behind it sits
 * a transport: the Anthropic API (real.ts) or the fake (fake.ts), which
 * `fake` mode serves and every test uses. `createLlmClient` (index.ts) picks
 * by LLM_MODE.
 *
 * Nothing here logs or stores a prompt, an answer or an image: per call, the
 * kind, model, token counts, cost, duration and stop reason only.
 */
import type { ObjectId } from "mongodb";
import type { z } from "zod";

/** Every kind of call the app makes. A new kind gets a fake responder, metering and a budget test. */
export const LLM_KINDS = ["ideas", "ideasRevision", "cuisine", "receipt", "combines", "productCheck"] as const;
export type LlmKind = (typeof LLM_KINDS)[number];

/**
 * Which configured model a call uses: `generation` writes and revises ideas;
 * `extraction` makes the small calls; `receipts` reads receipt images (the
 * extraction model unless LLM_MODEL_RECEIPTS says otherwise).
 */
export type LlmTier = "generation" | "extraction" | "receipts";

export type LlmContent = { type: "text"; text: string } | { type: "image"; mediaType: "image/jpeg"; data: string };

export type LlmEffort = "low" | "medium" | "high";

export type LlmRequest<T> = {
  kind: LlmKind;
  tier: LlmTier;
  system: string;
  /** The one user turn: text, and for receipts, base64 JPEG images. */
  content: LlmContent[];
  /** The answer's shape: sent as the output format, and checked again on the answer. */
  schema: z.ZodType<T>;
  maxTokens: number;
  effort: LlmEffort;
  /** The whole call, retries included; past it the call fails as `timeout`. */
  timeoutMs: number;
};

/** What a request's worst case is worked out from. */
export type WorstCaseRequest = Pick<LlmRequest<unknown>, "tier" | "system" | "content" | "schema" | "maxTokens">;

export type LlmCallContext = {
  userId: ObjectId;
  /** The caller's own cancel (a request that closed). Aborting fails the call as `timeout`. */
  signal?: AbortSignal;
};

export type LlmResult<T> = {
  value: T;
  /** The model that wrote the answer: a fallback's, when one stepped in. */
  model: string;
  inputTokens: number;
  outputTokens: number;
  costMicros: number;
};

/**
 * Whether a call fits both monthly caps. One that doesn't names the cap it
 * would pass: the user's, or the app's (every user's calls together, so it
 * refuses everyone), which is named when both would be passed.
 */
export type BudgetCheck = { ok: true; resetsOn: string } | { ok: false; cap: "user" | "app"; resetsOn: string };

export interface LlmClient {
  call<T>(request: LlmRequest<T>, context: LlmCallContext): Promise<LlmResult<T>>;
  /**
   * Whether `userId` could make a call whose worst case costs
   * `worstCaseMicros`, under both monthly caps: for routes that refuse in
   * `onRequest`, before any body is read (T5, T6).
   */
  budgetLeft(userId: ObjectId, worstCaseMicros: number): Promise<BudgetCheck>;
  /**
   * The worst case of a request, in micro-dollars: what `call` checks against
   * the budgets, and what it meters for a call whose usage is unknown.
   */
  worstCaseMicros(request: WorstCaseRequest): number;
  /**
   * Aborts every call in flight, which then fail as `timeout`, and refuses
   * any later call the same way. Runs when the server starts closing.
   */
  close(): void;
}

export type LlmErrorKind =
  /** A monthly budget would be passed; `resetsOn` is the first day of next month (UTC). */
  | "budget"
  /** This user already has a call of this kind running, or the API is rate limited or overloaded. */
  | "busy"
  /** No connection, or a 5xx after the SDK's retries, or another error from the API. */
  | "unavailable"
  /** The model declined (`stop_reason: "refusal"`), its fallback included. */
  | "refused"
  /** The answer was cut off at `max_tokens`, or didn't fit the schema. */
  | "invalid"
  /** The request's time limit passed, the caller's signal aborted, or the server closed. */
  | "timeout";

const MESSAGES: Record<LlmErrorKind, string> = {
  budget: "The monthly model budget is spent",
  busy: "The model is busy",
  unavailable: "The model is unavailable",
  refused: "The model declined the request",
  invalid: "The model's answer couldn't be used",
  timeout: "The model took too long",
};

export class LlmError extends Error {
  readonly kind: LlmErrorKind;
  /** For `budget`: the day the month turns (UTC), "2027-01-01". */
  readonly resetsOn: string | undefined;
  /**
   * What the failed call was metered at, in micro-dollars: set by the metered
   * client once it has recorded the call's usage, so a caller can add up what
   * a failure cost. 0 for a call refused before it reached the model.
   */
  costMicros = 0;

  constructor(kind: LlmErrorKind, options: { resetsOn?: string; cause?: unknown } = {}) {
    // The message names the kind only: never a prompt or an answer.
    super(MESSAGES[kind], { cause: options.cause });
    this.name = "LlmError";
    this.kind = kind;
    this.resetsOn = options.resetsOn;
  }
}

export function isLlmError(error: unknown, kind?: LlmErrorKind): error is LlmError {
  return error instanceof LlmError && (kind === undefined || error.kind === kind);
}

/** What the adapter logs through: Fastify's logger fits, and tests pass a recorder. */
export type LlmLog = {
  info: (fields: Record<string, unknown>, message: string) => void;
  warn: (fields: Record<string, unknown>, message: string) => void;
};

/** Tokens one model used in a call; a call with a fallback has one per model that ran. */
export type ModelUsage = {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
};

/**
 * One attempt at a call, as a transport reports it: the answer or why there
 * is none, and the tokens used either way, so a failed call is metered too.
 * `usageUnknown` marks a call that may have reached the API but has no usage
 * to show for it (it timed out or was aborted, or the transport threw): it
 * is metered at the request's worst case.
 */
export type TransportResult =
  | { ok: true; answer: unknown; model: string; usage: ModelUsage[]; stopReason: string }
  | { ok: false; error: LlmError; usage: ModelUsage[]; stopReason: string | null; usageUnknown?: boolean };

/** What sends a request to a model: the Anthropic API (real.ts) or the fake (fake.ts). */
export interface LlmTransport {
  send(request: LlmRequest<unknown>, model: string, signal: AbortSignal): Promise<TransportResult>;
}
