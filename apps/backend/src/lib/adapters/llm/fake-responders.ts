/**
 * How the fake model answers each kind of call (fake.ts). Each answer is
 * worked out from the request alone, so a test or an e2e run gets the same
 * answer every time. The task that adds a kind adds its responder here (T3
 * cuisine, T5 receipt, T6 ideas and revisions, T7 combines, T10 product
 * checks); a kind with none fails loudly in the fake.
 */
import type { LlmKind, LlmRequest } from "./client";

/** An answer in the shape of the request's schema; the metered client checks it. */
export type FakeResponder = (request: LlmRequest<unknown>) => unknown;

export const FAKE_RESPONDERS: Partial<Record<LlmKind, FakeResponder>> = {};
