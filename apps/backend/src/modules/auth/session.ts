import { randomUUID } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { ObjectId, WithId } from "mongodb";

import { env, isProduction } from "../../config/env";
import {
  sessionsCollection,
  usersCollection,
  type ActiveUserDocument,
  type SessionDocument,
  type UserDocument,
} from "../../db/collections";

const sessionCookieName = "todo_app_session";

/**
 * Host-only (no Domain attribute): in production the app and API are sibling
 * subdomains, and a Domain cookie would be sent to every other host under the
 * parent domain. Exported as a function so tests can check the production
 * flags without booting in production.
 */
export function sessionCookieOptions(production: boolean) {
  return {
    path: "/",
    httpOnly: true,
    signed: true,
    sameSite: "lax",
    secure: production,
  } as const;
}

const cookieOptions = sessionCookieOptions(isProduction);

/**
 * Start a new session and set its cookie. Always a fresh random id, never a
 * reuse of whatever cookie the request carried (session fixation), and any
 * session that cookie named is deleted.
 *
 * Takes the already-loaded active user, so the type rules out pending signups
 * (which can never hold a session) without another lookup. If the user is
 * deactivated after this, getSessionIdentity rejects the session on its next
 * use. `null` is the legacy passcode session, which T9 removes.
 */
export async function createSession(
  request: FastifyRequest,
  reply: FastifyReply,
  user: WithId<ActiveUserDocument> | null,
): Promise<Date> {
  const previous = readSessionToken(request);
  if (previous) await sessionsCollection().deleteOne({ token: previous });

  const token = randomUUID();
  const createdAt = new Date();
  const expiresAt = new Date(createdAt);
  expiresAt.setDate(expiresAt.getDate() + env.SESSION_TTL_DAYS);

  await sessionsCollection().insertOne({
    token,
    ...(user ? { userId: user._id } : {}),
    createdAt,
    expiresAt,
  });

  reply.setCookie(sessionCookieName, token, { ...cookieOptions, expires: expiresAt });

  return expiresAt;
}

/** The session token from the signed cookie, or null if missing or tampered with. */
function readSessionToken(request: FastifyRequest): string | null {
  const rawCookie = request.cookies[sessionCookieName];
  if (!rawCookie) return null;
  const unsigned = request.unsignCookie(rawCookie);
  return unsigned.valid ? unsigned.value : null;
}

export type SessionIdentity = {
  session: WithId<SessionDocument>;
  /** null only for a legacy passcode session (no userId); T8 stops accepting those. */
  user: WithId<ActiveUserDocument> | null;
};

type SessionWithUser = WithId<SessionDocument> & { users: WithId<UserDocument>[] };

/**
 * The request's live session and the user it belongs to, in one query. An
 * expired session is deleted. So is a session whose user was deleted or is no
 * longer active, so removing a user (or resetting their password, which also
 * drops sessions) locks them out on their next request.
 */
export async function getSessionIdentity(request: FastifyRequest): Promise<SessionIdentity | null> {
  const token = readSessionToken(request);
  if (!token) return null;

  // Plain localField/foreignField so the join uses the users _id index on any
  // server version. A legacy session has no userId and joins nothing.
  const [found] = await sessionsCollection()
    .aggregate<SessionWithUser>([
      { $match: { token } },
      { $limit: 1 },
      { $lookup: { from: usersCollection().collectionName, localField: "userId", foreignField: "_id", as: "users" } },
    ])
    .toArray();
  if (!found) return null;

  const { users, ...session } = found;
  if (session.expiresAt <= new Date()) {
    await sessionsCollection().deleteOne({ _id: session._id });
    return null;
  }
  if (!session.userId) return { session, user: null };

  const user = users[0];
  if (user?.status !== "active") {
    await sessionsCollection().deleteOne({ _id: session._id });
    return null;
  }
  return { session, user: user as WithId<ActiveUserDocument> };
}

export async function clearSession(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const token = readSessionToken(request);
  if (token) {
    await sessionsCollection().deleteOne({ token });
  }

  reply.clearCookie(sessionCookieName, cookieOptions);
}

/**
 * Sign a user out everywhere (password reset, user removal).
 *
 * Until T5/T9 removes /auth/claim, legacy passcode sessions carry no userId but
 * act for the household, so they are revoked too rather than left valid.
 * Drop the $exists branch when userId becomes required.
 */
export async function revokeUserSessions(userId: ObjectId): Promise<number> {
  const result = await sessionsCollection().deleteMany({
    $or: [{ userId }, { userId: { $exists: false } }],
  });
  return result.deletedCount;
}
