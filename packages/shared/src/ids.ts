import { z } from "zod";

/**
 * A record id sent in a request body (`bucketId`, `recipeId`): a MongoDB
 * ObjectId's 24 hex characters. Checked here so a malformed id is a 400 on
 * its field before any route code sees it, instead of each service having to
 * remember to check it before building an ObjectId. Route params have their
 * own check (the backend's parseObjectId).
 */
export const objectIdSchema = z.string().regex(/^[0-9a-f]{24}$/i, "Invalid id");
