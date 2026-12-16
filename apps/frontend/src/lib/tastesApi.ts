/**
 * What Chexter has learned (Phase 6 T9's routes), shown as Preferences'
 * "Meal ideas". Only the lazy Preferences screen imports this module, so the
 * contract loads with that screen.
 *
 * `GET` is cached by the service worker as other GETs are, so offline it
 * answers what was last seen. Each change answers with the whole section.
 */
import {
  learnedTastesResponseSchema,
  type LearnedTastesResponse,
  type NeverSuggestRequest,
  type TasteRequest,
} from "@todo-app/shared/learned-tastes";

import { request } from "./api";

export function getTastes(): Promise<LearnedTastesResponse> {
  return request("/tastes", { method: "GET" }, learnedTastesResponseSchema);
}

/** Forgets a taste (and the proteins an ingredient stands for); its signals until now stop counting. */
export function forgetTaste(taste: TasteRequest): Promise<LearnedTastesResponse> {
  return request("/tastes/forget", { method: "POST", body: JSON.stringify(taste) }, learnedTastesResponseSchema);
}

/** Undoes a forget: the taste, and what was forgotten with it, count again. */
export function unforgetTaste(taste: TasteRequest): Promise<LearnedTastesResponse> {
  return request("/tastes/unforget", { method: "POST", body: JSON.stringify(taste) }, learnedTastesResponseSchema);
}

/** Takes one entry off the never-suggest list. */
export function removeNeverSuggest(entry: NeverSuggestRequest): Promise<LearnedTastesResponse> {
  return request(
    "/tastes/never-suggest",
    { method: "DELETE", body: JSON.stringify(entry) },
    learnedTastesResponseSchema,
  );
}

/** Puts an entry back on the never-suggest list (Undo). A 409 when the list is full. */
export function addNeverSuggest(entry: NeverSuggestRequest): Promise<LearnedTastesResponse> {
  return request("/tastes/never-suggest", { method: "POST", body: JSON.stringify(entry) }, learnedTastesResponseSchema);
}
