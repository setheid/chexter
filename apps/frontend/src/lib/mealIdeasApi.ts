/**
 * The meal ideas routes (Phase 6 T6's, shown by T8). Only the Meal planning
 * chunk imports this module, so the ideas' contract loads with that screen.
 *
 * `GET` is cached by the service worker as other GETs are, so offline it
 * answers the last batch seen.
 */
import { z } from "zod";

import {
  ideaFeedbackRequestSchema,
  mealIdeaBatchSchema,
  mealIdeaSchema,
  mealIdeasResponseSchema,
  type IdeaFeedbackRequest,
  type MealIdea,
  type MealIdeaBatch,
  type MealIdeasResponse,
} from "@todo-app/shared/meal-ideas";

import { request } from "./api";

const writingResponseSchema = z.object({ batch: mealIdeaBatchSchema });
const feedbackResponseSchema = z.object({ idea: mealIdeaSchema });

/** The newest batch that hasn't expired (or the earlier ready one, with `lastFailure`), and the budget. */
export async function getMealIdeas(signal?: AbortSignal): Promise<MealIdeasResponse> {
  return request("/meal-ideas", { method: "GET", signal }, mealIdeasResponseSchema);
}

/**
 * Starts writing a batch: answers 202 with it `writing`. A 409 means one is
 * already being written; a 429, the week's allowance or the month's budget is
 * spent (the message says which).
 */
export async function requestMealIdeas(): Promise<MealIdeaBatch> {
  return (await request("/meal-ideas", { method: "POST" }, writingResponseSchema)).batch;
}

/** Feedback on one idea, or `{ kind: null }` to undo it. Answers the idea as it now is. */
export async function sendIdeaFeedback(batchId: string, ideaId: string, input: IdeaFeedbackRequest): Promise<MealIdea> {
  const body = ideaFeedbackRequestSchema.parse(input);
  const path = `/meal-ideas/${encodeURIComponent(batchId)}/ideas/${encodeURIComponent(ideaId)}/feedback`;
  return (await request(path, { method: "POST", body: JSON.stringify(body) }, feedbackResponseSchema)).idea;
}
