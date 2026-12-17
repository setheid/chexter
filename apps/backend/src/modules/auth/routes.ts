import type { FastifyInstance } from "fastify";

import {
  inviteStatusRequestSchema,
  inviteStatusResponseSchema,
  loginRequestSchema,
  meResponseSchema,
  signupRequestSchema,
  SESSION_USER_HEADER,
  type MeResponse,
  type SessionFeatures,
} from "@todo-app/shared";

import { PRIVATE_CACHE_CONTROL, registerNoStore } from "../../lib/cache-headers";
import { parseInput, sendError } from "../../lib/http";
import { getInviteStatus } from "../invites/service";
import { mapUser } from "../users/mapper";
import { findUserByEmail } from "../users/service";
import { FailedLoginThrottle, loginThrottleKey } from "./login-throttle";
import { signup, verifyLogin, type SignupFailure, type SignupHooks } from "./service";
import { clearSession, createSession, getSessionIdentity } from "./session";

export type AuthRoutesOptions = {
  /**
   * Registers POST /auth/signup and POST /auth/invite-status. Off means the
   * routes do not exist (404).
   */
  signupEnabled: boolean;
  /** Test seams; see SignupHooks. */
  signupHooks?: SignupHooks;
};

// Per client address, on login, signup and invite-status, signed in or not: the
// plugin's default key, request.ip (which honors TRUST_PROXY_HOPS) through
// normalizeIP, so an IPv6 client's whole /64 shares one count. Each route
// counts separately, on top of the API-wide limit (app.ts).
const AUTH_RATE_LIMIT = { max: 10, timeWindow: "1 minute" } as const;

/**
 * The most JSON a route anyone can reach without signing in reads. A signup,
 * the largest, is under 1 KB; the app-wide limit (BODY_LIMIT) is sized for
 * recipes.
 */
export const SIGNED_OUT_BODY_LIMIT = 16 * 1024;

/** Options for each signed-out POST: login, signup and invite-status. */
const SIGNED_OUT_ROUTE = { bodyLimit: SIGNED_OUT_BODY_LIMIT, config: { rateLimit: AUTH_RATE_LIMIT } } as const;

const INVALID_LOGIN_MESSAGE = "Invalid email or password";

const signupFailures: Record<SignupFailure, { status: number; message: string }> = {
  "invite-invalid": { status: 410, message: "This invite is no longer valid" },
  "email-taken": { status: 409, message: "That email is already in use" },
  "email-in-flight": { status: 409, message: "A signup for that email is in progress. Try again in a moment." },
};

function signedIn(user: Parameters<typeof mapUser>[0], expiresAt: Date, features: SessionFeatures): MeResponse {
  return meResponseSchema.parse({
    authenticated: true,
    user: mapUser(user),
    expiresAt: expiresAt.toISOString(),
    features,
  });
}

const SIGNED_OUT: MeResponse = meResponseSchema.parse({ authenticated: false, user: null, expiresAt: null });

// Request bodies here carry passwords and invite tokens. Never log them: the
// Fastify logger records only method and URL, which is why every secret
// travels in a POST body.
//
// Every response here is no-store: login, signup and logout answer with the
// session. The session check is the exception: an offline start reads it from
// the service worker's cache to know who is signed in (Phase 3 T4).
export async function registerAuthRoutes(app: FastifyInstance, options: AuthRoutesOptions): Promise<void> {
  registerNoStore(app);
  const failedLogins = new FailedLoginThrottle();
  const features: SessionFeatures = {
    kroger: app.kroger !== null,
    llm: app.llm !== null,
    receiptPhotos: app.receiptReader !== null,
    krogerCart: app.krogerConnections !== null,
  };

  app.get("/session", async (request, reply) => {
    reply.header("cache-control", PRIVATE_CACHE_CONTROL);
    const identity = await getSessionIdentity(request);
    if (identity) {
      reply.header(SESSION_USER_HEADER, identity.user._id.toHexString());
    }
    return reply.send(identity ? signedIn(identity.user, identity.session.expiresAt, features) : SIGNED_OUT);
  });

  app.post("/login", SIGNED_OUT_ROUTE, async (request, reply) => {
    const body = parseInput(reply, loginRequestSchema, request.body);
    if (!body) {
      return reply;
    }

    // Key on the matched account's stored email when there is one, so every
    // spelling the email collation accepts for it shares one allowance.
    const candidate = await findUserByEmail(body.email);
    const throttleKey = loginThrottleKey(candidate?.email ?? body.email);

    // Counted as a failure now, before the slow password check, so concurrent
    // attempts can't all get past the limit; cleared below on success.
    const retryAfterMs = failedLogins.begin(throttleKey);
    if (retryAfterMs > 0) {
      reply.header("retry-after", Math.ceil(retryAfterMs / 1000));
      return sendError(reply, 429, "Too many failed sign-in attempts. Try again later.");
    }

    const user = await verifyLogin(candidate, body.password);
    if (!user) {
      return sendError(reply, 401, INVALID_LOGIN_MESSAGE);
    }

    failedLogins.clear(throttleKey);
    const expiresAt = await createSession(request, reply, user);
    if (!expiresAt) {
      // Password reset or account removed while the password was being
      // checked: the password just verified is no longer the account's.
      return sendError(reply, 401, INVALID_LOGIN_MESSAGE);
    }
    return reply.send(signedIn(user, expiresAt, features));
  });

  if (options.signupEnabled) {
    app.post("/signup", SIGNED_OUT_ROUTE, async (request, reply) => {
      const body = parseInput(reply, signupRequestSchema, request.body);
      if (!body) {
        return reply;
      }

      const result = await signup(body, options.signupHooks);
      if (!result.ok) {
        const failure = signupFailures[result.reason];
        return sendError(reply, failure.status, failure.message);
      }

      const expiresAt = await createSession(request, reply, result.user);
      if (!expiresAt) {
        // An admin reset or removed the account in the instant after it was
        // created. The account exists; the user just has to sign in.
        return sendError(reply, 401, "Your account was changed while signing up. Sign in to continue.");
      }
      return reply.send(signedIn(result.user, expiresAt, features));
    });

    // Public: the signup page asks this before showing the form, so it can
    // show the right screen for a used, expired or revoked link. The token is
    // in the body, never the URL. Any string token, even one that is empty,
    // huge or not well-formed, gets the same 200 "unknown" as one that never
    // existed, after the same DB lookup, so neither the answer nor its timing
    // can be used to probe the token format or the invite table.
    app.post("/invite-status", SIGNED_OUT_ROUTE, async (request, reply) => {
      const body = parseInput(reply, inviteStatusRequestSchema, request.body);
      if (!body) {
        return reply;
      }

      return reply.send(inviteStatusResponseSchema.parse(await getInviteStatus(body.token)));
    });
  }

  app.post("/logout", async (request, reply) => {
    await clearSession(request, reply);
    return reply.send(SIGNED_OUT);
  });
}
