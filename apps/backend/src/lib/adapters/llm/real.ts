/**
 * The Anthropic API as a transport (Phase 6 T1). One request per call, a
 * single user turn, with the answer's shape as a structured output
 * (`output_config.format`, from the request's Zod schema).
 *
 * Sent through `beta.messages.create` with the schema's JSON format, rather
 * than the SDK's `parse` helper, because `parse` throws on a refusal or a
 * cut-off answer before its usage can be read, and a failed call is metered
 * too. The metered client (metered.ts) checks the answer against the schema.
 *
 * - The SDK retries 408, 409, 429 and 5xx, and connection errors, twice.
 *   After that a rate limit or overload is `busy`; a connection error or
 *   another error from the API is `unavailable`.
 * - `stop_reason: "refusal"` is `refused`; a cut-off answer, or one that
 *   isn't JSON, is `invalid`. Neither is retried.
 * - The request's time limit, the caller's signal and the server closing all
 *   abort the call, as `timeout`. The API may already have billed it, but
 *   reports no usage, so it's marked `usageUnknown` and metered at its worst
 *   case.
 * - Generation requests opt into the API's server-side refusal fallback
 *   (`fallbacks: "default"`); the usage of each model that ran is priced as
 *   that model. An attempt by the requested model is priced as the model sent,
 *   whatever id the API echoes; a fallback's as the id it reports.
 * - Thinking is left adaptive, the models' default; `effort` sets its depth.
 */
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type {
  BetaContentBlock,
  BetaMessage,
  MessageCreateParamsNonStreaming,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";

import {
  LlmError,
  type LlmContent,
  type LlmRequest,
  type LlmTransport,
  type ModelUsage,
  type TransportResult,
} from "./client";

/** The beta that lets a request name `fallbacks`. */
export const SERVER_SIDE_FALLBACK_BETA = "server-side-fallback-2026-07-01";

export type AnthropicTransportOptions = {
  apiKey: string;
  /** Test seam: every test answers through it, so none reaches the network. */
  fetch?: typeof globalThis.fetch;
  baseURL?: string;
  maxRetries?: number;
};

function toBlock(part: LlmContent) {
  return part.type === "text"
    ? { type: "text" as const, text: part.text }
    : { type: "image" as const, source: { type: "base64" as const, media_type: part.mediaType, data: part.data } };
}

/**
 * The tokens each model used: per attempt when the API reports them, else the
 * message's own. `requested` is the model sent: the requested model's
 * attempts are priced as it, since the top-level `model` names whichever
 * model answered, a fallback included.
 */
export function usageOf(message: BetaMessage, requested: string): ModelUsage[] {
  const iterations = (message.usage.iterations ?? []).filter(
    (row) => row.type === "message" || row.type === "fallback_message",
  );
  if (iterations.length > 0) {
    return iterations.map((row) => ({
      model: row.type === "fallback_message" ? row.model : (row.model ?? requested),
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
      cacheReadTokens: row.cache_read_input_tokens ?? 0,
      cacheWriteTokens: row.cache_creation_input_tokens ?? 0,
    }));
  }
  return [
    {
      model: requested,
      inputTokens: message.usage.input_tokens,
      outputTokens: message.usage.output_tokens,
      cacheReadTokens: message.usage.cache_read_input_tokens ?? 0,
      cacheWriteTokens: message.usage.cache_creation_input_tokens ?? 0,
    },
  ];
}

/** The answer's text: what follows the last fallback, if a model declined part way. */
function answerText(content: BetaContentBlock[]): string {
  const lastFallback = content.map((block) => block.type).lastIndexOf("fallback");
  return content
    .slice(lastFallback + 1)
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("");
}

function errorKind(error: unknown, signal: AbortSignal): LlmError {
  if (signal.aborted || error instanceof Anthropic.APIUserAbortError) return new LlmError("timeout", { cause: error });
  if (error instanceof Anthropic.APIConnectionTimeoutError) return new LlmError("timeout", { cause: error });
  if (error instanceof Anthropic.RateLimitError || error instanceof Anthropic.OverloadedError) {
    return new LlmError("busy", { cause: error });
  }
  return new LlmError("unavailable", { cause: error });
}

export function createAnthropicTransport(options: AnthropicTransportOptions): LlmTransport {
  const client = new Anthropic({
    apiKey: options.apiKey,
    // Only the configured key: never a token or profile from the machine's environment.
    authToken: null,
    maxRetries: options.maxRetries ?? 2,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.baseURL ? { baseURL: options.baseURL } : {}),
  });

  return {
    async send(request: LlmRequest<unknown>, model: string, signal: AbortSignal): Promise<TransportResult> {
      const format = betaZodOutputFormat(request.schema);
      const params: MessageCreateParamsNonStreaming = {
        model,
        max_tokens: request.maxTokens,
        system: request.system,
        messages: [{ role: "user", content: request.content.map(toBlock) }],
        output_config: { format: { type: "json_schema", schema: format.schema }, effort: request.effort },
        ...(request.tier === "generation" ? { betas: [SERVER_SIDE_FALLBACK_BETA], fallbacks: "default" } : {}),
      };

      let message: BetaMessage;
      try {
        message = await client.beta.messages.create(params, { signal, timeout: request.timeoutMs });
      } catch (error) {
        const failure = errorKind(error, signal);
        // A call cut off part way may already be billed; an error the API answered isn't.
        return { ok: false, error: failure, usage: [], stopReason: null, usageUnknown: failure.kind === "timeout" };
      }

      const usage = usageOf(message, model);
      const stopReason = message.stop_reason ?? null;
      if (stopReason === "refusal") return { ok: false, error: new LlmError("refused"), usage, stopReason };
      if (stopReason !== "end_turn") return { ok: false, error: new LlmError("invalid"), usage, stopReason };

      let answer: unknown;
      try {
        answer = JSON.parse(answerText(message.content));
      } catch (error) {
        return { ok: false, error: new LlmError("invalid", { cause: error }), usage, stopReason };
      }
      return { ok: true, answer, model: message.model, usage, stopReason };
    },
  };
}
