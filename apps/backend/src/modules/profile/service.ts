import type { ObjectId } from "mongodb";

import { RECURRENCE_DISMISSALS_MAX, type Profile, type ProfileUpdate } from "@todo-app/shared/profile";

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

/**
 * Adds `titleKey` to the titles never to suggest repeating (T10), creating
 * the profile if there is none. A key already there moves to the newest end,
 * and past the cap the oldest go. A stored list that isn't a list is
 * replaced. Leaves `updatedAt` alone (missing on a profile this creates):
 * that is when the user last saved their preferences, which this isn't.
 */
export async function dismissRecurrence(userId: ObjectId, titleKey: string): Promise<void> {
  const now = new Date();
  // In a pipeline a string starting with "$" is a field path or variable, so
  // the key (a user's title: "$50 to landlord") goes in as a literal.
  const key = { $literal: titleKey };
  const stored = { $cond: [{ $isArray: "$recurrenceDismissals" }, "$recurrenceDismissals", []] };
  const write = () =>
    profilesCollection().updateOne(
      { userId },
      [
        {
          $set: {
            recurrenceDismissals: {
              $slice: [
                { $concatArrays: [{ $filter: { input: stored, cond: { $ne: ["$$this", key] } } }, [key]] },
                -RECURRENCE_DISMISSALS_MAX,
              ],
            },
            createdAt: { $ifNull: ["$createdAt", now] },
          },
        },
      ],
      { upsert: true },
    );
  try {
    await write();
  } catch (error) {
    // Two first saves at once: the profile exists now, so the retry updates it.
    if (!isDuplicateKeyError(error)) throw error;
    await write();
  }
}

/**
 * Saves the chosen Kroger store's id on the profile, or clears it with null
 * (Phase 5 T3), creating the profile if there is none. The caller has checked
 * the id with Kroger; nothing else about the store is kept. Leaves
 * `updatedAt` alone, as `dismissRecurrence` does: that is when the user last
 * saved their preferences.
 */
export async function setKrogerLocationId(userId: ObjectId, locationId: string | null): Promise<void> {
  const write = () =>
    profilesCollection().updateOne(
      { userId },
      { $set: { krogerLocationId: locationId }, $setOnInsert: { createdAt: new Date() } },
      // Clearing a store on a profile that doesn't exist has nothing to clear.
      { upsert: locationId !== null },
    );
  try {
    await write();
  } catch (error) {
    // Two first saves at once: the profile exists now, so the retry updates it.
    if (!isDuplicateKeyError(error)) throw error;
    await write();
  }
}
