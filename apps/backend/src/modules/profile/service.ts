import type { ObjectId } from "mongodb";

import type { Profile, ProfileUpdate } from "@todo-app/shared/profile";

import { profilesCollection } from "../../db/collections";
import { isDuplicateKeyError } from "../../lib/mongo-errors";
import type { OnSkipped } from "../../lib/stored-documents";
import { mapProfile } from "./mapper";

/**
 * The user's profile, with defaults for whatever they haven't saved. Writes
 * nothing: GET is exempt from the Origin check, so it must have no side
 * effects, and a user with no profile simply gets the defaults.
 */
export async function getProfile(userId: ObjectId, onSkipped: OnSkipped): Promise<Profile> {
  return mapProfile(await profilesCollection().findOne({ userId }), onSkipped);
}

/**
 * Saves the fields `changes` has (rules as a whole list) and keeps the rest,
 * creating the profile on the first save. Returns the profile as this write
 * left it. A save with no fields writes nothing (no profile is created and
 * `updatedAt` stays) and returns the profile as it is.
 */
export async function updateProfile(userId: ObjectId, changes: ProfileUpdate, onSkipped: OnSkipped): Promise<Profile> {
  if (Object.keys(changes).length === 0) {
    return getProfile(userId, onSkipped);
  }
  const now = new Date();
  const write = () =>
    profilesCollection().findOneAndUpdate(
      { userId },
      { $set: { ...changes, updatedAt: now }, $setOnInsert: { createdAt: now } },
      { upsert: true, returnDocument: "after" },
    );
  try {
    return mapProfile(await write(), onSkipped);
  } catch (error) {
    // Two first saves at once: one inserted, the other hit the unique index.
    // The profile exists now, so the retry updates it.
    if (!isDuplicateKeyError(error)) throw error;
    return mapProfile(await write(), onSkipped);
  }
}
