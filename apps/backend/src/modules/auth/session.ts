import { randomUUID } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";

import { env, isProduction } from "../../config/env";
import { sessionsCollection } from "../../db/collections";

const sessionCookieName = "todo_app_session";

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

  reply.setCookie(sessionCookieName, token, {
    path: "/",
    httpOnly: true,
    signed: true,
    sameSite: isProduction ? "lax" : "lax",
    secure: isProduction,
    expires: expiresAt,
  });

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

  reply.clearCookie(sessionCookieName, {
    path: "/",
    httpOnly: true,
    signed: true,
    sameSite: isProduction ? "lax" : "lax",
    secure: isProduction,
  });
}