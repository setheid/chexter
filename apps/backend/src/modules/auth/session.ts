import { randomUUID } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { WithId } from "mongodb";

import { env, isProduction } from "../../config/env";
import {
  sessionsCollection,
  usersCollection,
  type ActiveUserDocument,
  type SessionDocument,
  type UserDocument,
} from "../../db/collections";
import { hashToken } from "../../lib/tokens";

/**
 * The __Host- prefix in production makes the browser refuse the cookie unless
 * it is Secure, host-only and Path=/, so no sibling subdomain can plant or
 * overwrite it. Browsers only accept that prefix on HTTPS, so local
 * development (plain http://localhost) uses the bare name.
 */
export function sessionCookieName(production: boolean): string {
  return production ? "__Host-todo_app_session" : "todo_app_session";
}

const cookieName = sessionCookieName(isProduction);

/**
 * Host-only (no Domain attribute): a Domain cookie would be sent to every
 * other host under the parent domain. Exported as a function so tests can check the production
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
 * (which can never hold a session).
 *
 * Returns null, and sets no cookie, if the user changed after it was loaded:
 * deactivated, deleted, or given a new password (T7 reset-password). Login
 * reads the user, then spends hundreds of ms verifying the password, and a
 * reset can land in that window. The check runs after the insert, so with
 * resetUserPassword (new hash, then delete sessions) every interleaving is
 * covered: a session inserted before the delete is deleted by it, and one
 * inserted after sees the new hash here and is dropped.
 */
export async function createSession(
  request: FastifyRequest,
  reply: FastifyReply,
  user: WithId<ActiveUserDocument>,
): Promise<Date | null> {
  const previous = readSessionToken(request);
  if (previous) await sessionsCollection().deleteOne({ token: hashToken(previous) });

  const token = randomUUID();
  const createdAt = new Date();
  const expiresAt = new Date(createdAt);
  expiresAt.setDate(expiresAt.getDate() + env.SESSION_TTL_DAYS);

  await sessionsCollection().insertOne({ token: hashToken(token), userId: user._id, createdAt, expiresAt });

  const unchanged = await usersCollection().findOne(
    { _id: user._id, status: "active", passwordHash: user.passwordHash },
    { projection: { _id: 1 } },
  );
  if (!unchanged) {
    await sessionsCollection().deleteOne({ token: hashToken(token) });
    return null;
  }

  reply.setCookie(cookieName, token, { ...cookieOptions, expires: expiresAt });

  return expiresAt;
}

/** The session token from the signed cookie, or null if missing or tampered with. */
function readSessionToken(request: FastifyRequest): string | null {
  const rawCookie = request.cookies[cookieName];
  if (!rawCookie) return null;
  const unsigned = request.unsignCookie(rawCookie);
  return unsigned.valid ? unsigned.value : null;
}

export type SessionIdentity = {
  session: WithId<SessionDocument>;
  user: WithId<ActiveUserDocument>;
};

type SessionWithUser = WithId<SessionDocument> & { users: WithId<UserDocument>[] };

const identities = new WeakMap<FastifyRequest, Promise<SessionIdentity | null>>();

/**
 * The request's live session and the user it belongs to, in one query. An
 * expired session is deleted. So is a session whose user was deleted or is no
 * longer active, so removing a user (or resetting their password, which also
 * drops sessions) locks them out on their next request.
 *
 * Looked up once per request: the API-wide rate limit (app.ts) asks first, to
 * count the request against its user, and requireSession and the session
 * check get the same answer without a second query. It is the session the
 * request arrived with, so a login or logout later in the same request
 * doesn't change it.
 */
export function getSessionIdentity(request: FastifyRequest): Promise<SessionIdentity | null> {
  let identity = identities.get(request);
  if (!identity) {
    identity = lookUpSessionIdentity(request);
    identities.set(request, identity);
  }
  return identity;
}

async function lookUpSessionIdentity(request: FastifyRequest): Promise<SessionIdentity | null> {
  const token = readSessionToken(request);
  if (!token) return null;

  // Plain localField/foreignField so the join uses the users _id index on any
  // server version.
  const [found] = await sessionsCollection()
    .aggregate<SessionWithUser>([
      { $match: { token: hashToken(token) } },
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
  const user = users[0];
  if (user?.status !== "active") {
    await sessionsCollection().deleteOne({ _id: session._id });
    return null;
  }
  return { session, user };
}

export async function clearSession(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const token = readSessionToken(request);
  if (token) {
    await sessionsCollection().deleteOne({ token: hashToken(token) });
  }

  reply.clearCookie(cookieName, cookieOptions);
}
