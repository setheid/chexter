/**
 * The Kroger cart sign-in's routes (Phase 7 T2), at `/api/kroger`, registered
 * only while the cart sign-in is on (`features.krogerCart`), so each is a 404
 * while it's off. Two plugins:
 *
 * - `registerKrogerConnectionRoutes`, behind requireSession:
 *   `POST /connect` `{ returnTo }` → `{ authorizeUrl }`, refused in
 *   `onRequest`, before the body is read, past its rate limit (10 an hour per
 *   user) or while the user has turned Kroger off (409);
 *   `GET /connection` → `{ status, linkedAt }`; `POST /disconnect` → 204.
 * - `registerKrogerCallbackRoutes`, without requireSession: the callback is a
 *   top-level navigation from Kroger, which should land in the app, never on
 *   a JSON 401. `GET /callback` finishes the sign-in for the session's user,
 *   if any, and redirects to the app with the outcome. The outcome and where
 *   to return come from the server, never from the query. It has no HEAD
 *   route, since running it uses the sign-in up. In `fake` mode it
 *   also serves the fake's sign-in page, `GET /fake-sign-in`.
 *
 * Every reply is no-store. `/api/kroger/*` is logged by route pattern
 * (lib/request-log.ts), so the callback's code and state never reach a log.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import {
  connectKrogerRequestSchema,
  connectKrogerResponseSchema,
  KROGER_OUTCOME_PARAM,
  KROGER_RETURN_PARAM,
  krogerConnectionResponseSchema,
  type KrogerReturnTo,
} from "@todo-app/shared/kroger-connection";
import { KROGER_TURNED_OFF_MESSAGE } from "@todo-app/shared/recipe-deals";

import type { FakeKrogerUserClient } from "../../lib/adapters/kroger";
import { registerNoStore } from "../../lib/cache-headers";
import { parseInput, sendError } from "../../lib/http";
import { logSkipped } from "../../lib/stored-documents";
import { requireSession, sessionUserId } from "../auth/require-session";
import { getSessionIdentity } from "../auth/session";
import { getProfile } from "../profile/service";
import type { KrogerConnections, SignInCallback, SignInResult } from "./connection";

/** Sign-ins a user may start in an hour, refused or not. Each one sent to Kroger costs a token call on its return. */
export const KROGER_CONNECT_HOURLY_LIMIT = 10;

/** Where a sign-in that found no pending one of its own returns: Preferences, where Connect lives. */
const DEFAULT_RETURN_TO: KrogerReturnTo = "preferences";

/** The longest callback parameter read. Kroger's codes and our states are far shorter; longer is no sign-in of ours. */
const CALLBACK_PARAM_MAX_LENGTH = 2048;

export type KrogerConnectionRoutesOptions = { connections: KrogerConnections };

export async function registerKrogerConnectionRoutes(
  app: FastifyInstance,
  { connections }: KrogerConnectionRoutesOptions,
): Promise<void> {
  registerNoStore(app);
  app.addHook("onRequest", requireSession);

  /**
   * Per user, keyed through getSessionIdentity (the session requireSession
   * already looked up), and run in `onRequest`, before the body is read.
   * createRateLimit, so the API-wide limiter's count doesn't switch it off.
   */
  const connectLimit = app.createRateLimit({
    timeWindow: "1 hour",
    max: KROGER_CONNECT_HOURLY_LIMIT,
    keyGenerator: async (request) => {
      const identity = await getSessionIdentity(request);
      return `kroger-connect:user:${identity?.user._id.toHexString() ?? "none"}`;
    },
  });

  async function refuseConnect(request: FastifyRequest, reply: FastifyReply) {
    const limit = await connectLimit(request);
    if (!limit.isAllowed && limit.isExceeded) {
      const minutes = Math.max(1, Math.ceil(limit.ttlInSeconds / 60));
      reply.header("retry-after", limit.ttlInSeconds);
      return sendError(
        reply,
        429,
        `Connecting Kroger can be tried ${KROGER_CONNECT_HOURLY_LIMIT} times an hour. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
      );
    }
    const profile = await getProfile(sessionUserId(request), logSkipped(request));
    if (profile.krogerOptOut) return sendError(reply, 409, KROGER_TURNED_OFF_MESSAGE);
  }

  app.post("/connect", { onRequest: refuseConnect }, async (request, reply) => {
    const body = parseInput(reply, connectKrogerRequestSchema, request.body);
    if (!body) return reply;
    const { authorizeUrl } = await connections.startSignIn(sessionUserId(request), body.returnTo, request.log);
    return reply.send(connectKrogerResponseSchema.parse({ authorizeUrl }));
  });

  app.get("/connection", async (request, reply) => {
    const { status, linkedAt } = await connections.getConnection(sessionUserId(request), request.log);
    return reply.send(krogerConnectionResponseSchema.parse({ status, linkedAt: linkedAt?.toISOString() ?? null }));
  });

  app.post("/disconnect", async (request, reply) => {
    await connections.disconnect(sessionUserId(request), request.log);
    return reply.code(204).send();
  });
}

export type KrogerCallbackRoutesOptions = {
  connections: KrogerConnections;
  /** The app's origin, which the callback returns to. */
  frontendOrigin: string;
  /** The fake user client, whose sign-in page is served in `fake` mode; null in `real` mode, where it doesn't exist. */
  fakeSignIn: FakeKrogerUserClient | null;
};

/** A query parameter as a string, or undefined when it's missing, repeated, empty or too long. */
function param(query: unknown, name: string): string | undefined {
  const value = (query as Record<string, unknown> | null)?.[name];
  return typeof value === "string" && value !== "" && value.length <= CALLBACK_PARAM_MAX_LENGTH ? value : undefined;
}

/** The app's address for an outcome: `/?kroger=<outcome>&return=<returnTo>`. */
export function signInReturnUrl(frontendOrigin: string, result: SignInResult): string {
  const url = new URL("/", frontendOrigin);
  url.searchParams.set(KROGER_OUTCOME_PARAM, result.outcome);
  url.searchParams.set(KROGER_RETURN_PARAM, result.returnTo ?? DEFAULT_RETURN_TO);
  return url.toString();
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const FAKE_SIGN_IN_TITLE = "Example Kroger sign-in (fake)";

/** A plain page with no script or style, so it needs nothing the app's content security policy refuses. */
function fakePage(body: string): string {
  return [
    "<!DOCTYPE html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${FAKE_SIGN_IN_TITLE}</title>`,
    "</head>",
    "<body>",
    "<main>",
    `<h1>${FAKE_SIGN_IN_TITLE}</h1>`,
    body,
    "</main>",
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

export async function registerKrogerCallbackRoutes(
  app: FastifyInstance,
  { connections, frontendOrigin, fakeSignIn }: KrogerCallbackRoutesOptions,
): Promise<void> {
  registerNoStore(app);

  // GET only. Fastify would give it a HEAD route running the same handler, and a HEAD with the user's cookie (a link
  // checker, a prefetch, an extension) would then use up the sign-in before the browser's own GET arrived.
  app.get("/callback", { exposeHeadRoute: false }, async (request, reply) => {
    const callback: SignInCallback = {
      code: param(request.query, "code"),
      state: param(request.query, "state"),
      error: param(request.query, "error"),
    };
    const identity = await getSessionIdentity(request);
    let result: SignInResult;
    try {
      result = await connections.finishSignIn(identity?.user._id ?? null, callback, request.log);
    } catch (error) {
      // A navigation should land in the app, not on a JSON 500. The error is ours (a database write); none of
      // the service's errors carries a code, state, verifier or token.
      request.log.error({ err: error }, "Kroger sign-in failed");
      result = { outcome: "failed", returnTo: null };
    }
    return reply.redirect(signInReturnUrl(frontendOrigin, result), 302);
  });

  if (fakeSignIn) {
    app.get("/fake-sign-in", async (request, reply) => {
      reply.type("text/html; charset=utf-8");
      const state = param(request.query, "state");
      const issued = state === undefined ? null : fakeSignIn.issueCode(state);
      if (!state || !issued) {
        return reply
          .code(404)
          .send(fakePage("<p>This sign-in isn't one the fake knows. Go back to Chexter and try again.</p>"));
      }
      const allow = new URL(issued.redirectUri);
      allow.searchParams.set("code", issued.code);
      allow.searchParams.set("state", state);
      const deny = new URL(issued.redirectUri);
      deny.searchParams.set("error", "access_denied");
      deny.searchParams.set("state", state);
      return reply.send(
        fakePage(
          [
            "<p>Nothing here reaches Kroger: this page stands in for Kroger's sign-in while the app runs on its fakes.</p>",
            `<p><a href="${escapeHtml(allow.toString())}">Allow</a></p>`,
            `<p><a href="${escapeHtml(deny.toString())}">Deny</a></p>`,
          ].join("\n"),
        ),
      );
    });
  }
}
