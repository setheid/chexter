/**
 * The preference profile's API calls (Phase 4 T5's routes). Only the lazy
 * Preferences screen imports this module, so the profile's schemas load with
 * that screen, not with the app.
 */
import { profileSchema, type Profile, type UpdateProfileRequest } from "@todo-app/shared/profile";

import { request } from "./api";

export function getProfile(): Promise<Profile> {
  return request("/profile", { method: "GET" }, profileSchema);
}

/** Saves the fields `changes` has; rules replace the whole list. The form checks them first. */
export function updateProfile(changes: UpdateProfileRequest): Promise<Profile> {
  return request("/profile", { method: "PATCH", body: JSON.stringify(changes) }, profileSchema);
}
