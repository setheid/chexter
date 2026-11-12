import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyError, type FastifyServerOptions } from "fastify";

import { env } from "./config/env";
import { decorateSessionRequest } from "./modules/auth/require-session";
import { registerAuthRoutes } from "./modules/auth/routes";
import type { SignupHooks } from "./modules/auth/service";
import { registerBucketRoutes } from "./modules/buckets/routes";
import { registerInviteRoutes } from "./modules/invites/routes";
import { registerMealPlanRoutes } from "./modules/meal-plans/routes";
import { registerRecipeRoutes } from "./modules/recipes/routes";
import { registerTodoRoutes } from "./modules/todos/routes";

export type BuildAppOptions = {
  /** Defaults to SIGNUP_ENABLED. */
  signupEnabled?: boolean;
  /** Defaults to on outside tests. */
  logger?: FastifyServerOptions["logger"];
  /** Test seams for crash and race interleavings in signup. */
  signupHooks?: SignupHooks;
};

// Methods that never change state; everything else must come from the frontend.
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function buildApp(options: BuildAppOptions = {}) {
  // FRONTEND_ORIGIN is validated as a URL; reduce it to the exact form browsers
  // send in the Origin header (scheme://host[:port], no trailing slash).
  const frontendOrigin = new URL(env.FRONTEND_ORIGIN).origin;
  const signupEnabled = options.signupEnabled ?? env.SIGNUP_ENABLED;

  const app = Fastify({
    logger: options.logger ?? env.NODE_ENV !== "test",
    // Behind Railway's proxy every request arrives from the proxy; trust only
    // the configured hops so request.ip is the real client and per-IP rate
    // limits don't lump every user together (or trust client-forged entries).
    trustProxy: env.TRUST_PROXY_HOPS,
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    request.log.error(error);
    const statusCode = error.statusCode && error.statusCode >= 400 ? error.statusCode : 500;
    reply.code(statusCode).send({ message: statusCode >= 500 ? "Internal server error" : error.message });
  });

  decorateSessionRequest(app);

  // CSRF defense. The app and API are sibling subdomains in production, which
  // are the same *site*, so SameSite=Lax alone would let another app on a
  // sibling subdomain send credentialed writes. Every state-changing request
  // must carry an Origin header naming the frontend exactly; a missing Origin
  // is refused too. Runs before body parsing and before any route.
  app.addHook("onRequest", async (request, reply) => {
    if (SAFE_METHODS.has(request.method)) return;
    if (request.headers.origin !== frontendOrigin) {
      return reply.code(403).send({ message: "Forbidden" });
    }
  });

  app.register(cookie, { secret: env.COOKIE_SECRET });
  app.register(cors, {
    origin: frontendOrigin,
    credentials: true,
    methods: ["GET", "HEAD", "POST", "PATCH", "PUT", "DELETE"],
  });
  // Opt-in per route via `config.rateLimit` (login, signup, invite-status, invite creation).
  app.register(rateLimit, { global: false });

  app.get("/health", async () => ({ ok: true }));
  app.register(registerAuthRoutes, {
    prefix: "/auth",
    signupEnabled,
    signupHooks: options.signupHooks,
  });
  // Same kill switch as signup: off means /invites does not exist (404).
  if (signupEnabled) {
    app.register(registerInviteRoutes, { prefix: "/invites", frontendOrigin });
  }
  app.register(registerBucketRoutes, { prefix: "/buckets" });
  app.register(registerRecipeRoutes, { prefix: "/recipes" });
  app.register(registerMealPlanRoutes, { prefix: "/meal-plans" });
  app.register(registerTodoRoutes, { prefix: "/todos" });

  return app;
}
