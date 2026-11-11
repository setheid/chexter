import { randomUUID } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { ObjectId } from "mongodb";

import { env, isProduction } from "../../config/env";
import { sessionsCollection } from "../../db/collections";

const sessionCookieName = "todo_app_session";

const cookieOptions = {
  path: "/",
  httpOnly: true,
  signed: true,
  sameSite: "lax",
  secure: isProduction,
} as const;

export async function createSession(reply: FastifyReply): Promise<string> {
  const token = randomUUID();
  const createdAt = new Date();
  const expiresAt = new Date(createdAt);
  expiresAt.setDate(expiresAt.getDate() + env.SESSION_TTL_DAYS);

  await sessionsCollection().insertOne({
    token,
    createdAt,
    expiresAt,
  });

  reply.setCookie(sessionCookieName, token, { ...cookieOptions, expires: expiresAt });

  return expiresAt.toISOString();
}

export async function getSession(request: FastifyRequest) {
  const rawCookie = request.cookies[sessionCookieName];

  if (!rawCookie) {
    return null;
  }

  const unsigned = request.unsignCookie(rawCookie);
  if (!unsigned.valid) {
    return null;
  }

  const session = await sessionsCollection().findOne({ token: unsigned.value });
  if (!session) {
    return null;
  }

  if (session.expiresAt <= new Date()) {
    await sessionsCollection().deleteOne({ _id: session._id });
    return null;
  }

  return session;
}

export async function clearSession(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const session = await getSession(request);
  if (session) {
    await sessionsCollection().deleteOne({ _id: session._id });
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
