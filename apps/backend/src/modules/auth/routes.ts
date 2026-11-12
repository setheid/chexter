import type { FastifyInstance } from "fastify";

import {
  authClaimRequestSchema,
  authSessionResponseSchema,
  inviteStatusRequestSchema,
  inviteStatusResponseSchema,
  loginRequestSchema,
  meResponseSchema,
  signupRequestSchema,
  type MeResponse,
} from "@todo-app/shared";

import { env } from "../../config/env";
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

// Per client IP, on login, signup and invite-status. Keyed on request.ip, which honors
// TRUST_PROXY_HOPS. Each route counts separately.
const AUTH_RATE_LIMIT = { max: 10, timeWindow: "1 minute" } as const;

const INVALID_LOGIN_MESSAGE = "Invalid email or password";

const signupFailures: Record<SignupFailure, { status: number; message: string }> = {
  "invite-invalid": { status: 410, message: "This invite is no longer valid" },
  "email-taken": { status: 409, message: "That email is already in use" },
  "email-in-flight": { status: 409, message: "A signup for that email is in progress. Try again in a moment." },
};

/** `user` is null only for a legacy passcode session. */
function signedIn(user: Parameters<typeof mapUser>[0] | null, expiresAt: Date): MeResponse {
  return meResponseSchema.parse({
    authenticated: true,
    user: user ? mapUser(user) : null,
    expiresAt: expiresAt.toISOString(),
  });
}

// Request bodies here carry passwords and invite tokens. Never log them: the
// Fastify logger records only method and URL, which is why every secret
// travels in a POST body.
export async function registerAuthRoutes(app: FastifyInstance, options: AuthRoutesOptions): Promise<void> {
  const failedLogins = new FailedLoginThrottle();

  app.get("/session", async (request, reply) => {
    const identity = await getSessionIdentity(request);
    reply.send(
      identity
        ? signedIn(identity.user, identity.session.expiresAt)
        : meResponseSchema.parse({ authenticated: false, user: null, expiresAt: null }),
    );
  });

  app.post("/login", { config: { rateLimit: AUTH_RATE_LIMIT } }, async (request, reply) => {
    const body = parseInput(reply, loginRequestSchema, request.body);
    if (!body) {
      return;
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
      sendError(reply, 429, "Too many failed sign-in attempts. Try again later.");
      return;
    }

    const user = await verifyLogin(candidate, body.password);
    if (!user) {
      sendError(reply, 401, INVALID_LOGIN_MESSAGE);
      return;
    }

    failedLogins.clear(throttleKey);
    const expiresAt = await createSession(request, reply, user);
    if (!expiresAt) {
      // Password reset or account removed while the password was being
      // checked: the password just verified is no longer the account's.
      sendError(reply, 401, INVALID_LOGIN_MESSAGE);
      return;
    }
    reply.send(signedIn(user, expiresAt));
  });

  if (options.signupEnabled) {
    app.post("/signup", { config: { rateLimit: AUTH_RATE_LIMIT } }, async (request, reply) => {
      const body = parseInput(reply, signupRequestSchema, request.body);
      if (!body) {
        return;
      }

      const result = await signup(body, options.signupHooks);
      if (!result.ok) {
        const failure = signupFailures[result.reason];
        sendError(reply, failure.status, failure.message);
        return;
      }

      const expiresAt = await createSession(request, reply, result.user);
      if (!expiresAt) {
        // An admin reset or removed the account in the instant after it was
        // created. The account exists; the user just has to sign in.
        sendError(reply, 401, "Your account was changed while signing up. Sign in to continue.");
        return;
      }
      reply.send(signedIn(result.user, expiresAt));
    });

    // Public: the signup page asks this before showing the form, so it can
    // show the right screen for a used, expired or revoked link. The token is
    // in the body, never the URL. Any string token, even one that is empty,
    // huge or not well-formed, gets the same 200 "unknown" as one that never
    // existed, after the same DB lookup, so neither the answer nor its timing
    // can be used to probe the token format or the invite table.
    app.post("/invite-status", { config: { rateLimit: AUTH_RATE_LIMIT } }, async (request, reply) => {
      const body = parseInput(reply, inviteStatusRequestSchema, request.body);
      if (!body) {
        return;
      }

      reply.send(inviteStatusResponseSchema.parse(await getInviteStatus(body.token)));
    });
  }

  // Legacy passcode flow; removed in T9.
  app.post("/claim", async (request, reply) => {
    const body = parseInput(reply, authClaimRequestSchema, request.body);
    if (!body) {
      return;
    }

    if (body.pass !== env.AUTH_PASSCODE) {
      sendError(reply, 401, "Invalid passcode");
      return;
    }

    const expiresAt = await createSession(request, reply, null);
    reply.send(authSessionResponseSchema.parse({ authenticated: true, expiresAt: expiresAt.toISOString() }));
  });

  app.post("/logout", async (request, reply) => {
    await clearSession(request, reply);
    reply.send(authSessionResponseSchema.parse({ authenticated: false, expiresAt: null }));
  });
}
