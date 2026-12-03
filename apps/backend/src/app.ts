import { existsSync } from "node:fs";
import path from "node:path";
import { constants as zlib } from "node:zlib";

import compress, { type FastifyCompressOptions } from "@fastify/compress";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import helmet from "@fastify/helmet";
import fastifyStatic from "@fastify/static";
import { isAppShellPath } from "@todo-app/shared/app-paths";
import Fastify, { type FastifyError, type FastifyReply, type FastifyRequest, type FastifyServerOptions } from "fastify";

import { env, isProduction } from "./config/env";
import { createKrogerClient, type KrogerClient } from "./lib/adapters/kroger";
import { registerApiCacheHeaders } from "./lib/cache-headers";
import { isQuietRequest, loggerOptions } from "./lib/request-log";
import { decorateSessionRequest } from "./modules/auth/require-session";
import { registerAuthRoutes } from "./modules/auth/routes";
import type { SignupHooks } from "./modules/auth/service";
import { registerBucketRoutes } from "./modules/buckets/routes";
import { registerInviteRoutes } from "./modules/invites/routes";
import { registerItemRoutes } from "./modules/items/routes";
import { registerRecipeDealsRoutes, type RecipeDealsOptions } from "./modules/kroger/recipe-deals";
import { registerKrogerRoutes } from "./modules/kroger/routes";
import { registerMealPlanRoutes } from "./modules/meal-plans/routes";
import { registerProfileRoutes } from "./modules/profile/routes";
import { registerPurchaseRoutes } from "./modules/purchases/routes";
import { registerRecipeRoutes } from "./modules/recipes/routes";
import { registerTodoRoutes } from "./modules/todos/routes";

export type BuildAppOptions = {
  /** Defaults to SIGNUP_ENABLED. */
  signupEnabled?: boolean;
  /** Defaults to on outside tests. */
  logger?: FastifyServerOptions["logger"];
  /** Test seams for crash and race interleavings in signup. */
  signupHooks?: SignupHooks;
  /**
   * Directory holding the built frontend (index.html plus assets/). When set,
   * the app serves it alongside the API, so one origin hosts both. Unset in
   * development, where Vite serves the frontend and proxies /api here.
   */
  frontendDist?: string;
  /**
   * Test seam for @fastify/compress's size cutoffs. Compress streams any body
   * larger than `syncThreshold` and compresses smaller ones in one go. The
   * default cutoff depends on CPU count (64 KB on 1 core, 8 KB on 2, 4 KB on
   * 3 or more). `{ threshold: 0, syncThreshold: 0 }` streams every body, so a
   * test sees the same path on any machine.
   */
  compression?: Pick<FastifyCompressOptions, "threshold" | "syncThreshold">;
  /**
   * The Kroger client, as a test seam: a FakeKrogerClient, or null for off.
   * Unset, KROGER_MODE picks one (lib/adapters/kroger).
   */
  kroger?: KrogerClient | null;
  /** Test seams for `GET /api/recipe-deals`: its time limit, clock and savings flag. */
  recipeDeals?: RecipeDealsOptions;
  /** Test seam for the API-wide rate limit. Defaults to API_RATE_LIMITS. */
  apiRateLimits?: ApiRateLimits;
};

/** Requests a minute, per signed-in user (or per address before sign-in), on every /api route. */
export type ApiRateLimits = { reads: number; writes: number };

/**
 * The API-wide rate limit, against a session (or a script holding one)
 * hammering the API. Well above what the app sends: a page load is a handful
 * of reads, and a burst of edits a few writes a second. Routes with a limit
 * of their own (sign-in, invites, Kroger) use theirs instead.
 */
export const API_RATE_LIMITS: ApiRateLimits = { reads: 600, writes: 120 };

/**
 * The most JSON any request may send. The largest real body is a recipe
 * (100 steps of up to 2,000 characters, 100 ingredients): about 230 KB in
 * ASCII, up to about 700 KB in other scripts. This is Fastify's default,
 * stated so it isn't lowered below that by accident. Routes anyone can reach
 * without signing in take far less (SIGNED_OUT_BODY_LIMIT).
 */
export const BODY_LIMIT = 1024 * 1024;

declare module "fastify" {
  interface FastifyInstance {
    /** The one way to reach Kroger; null when KROGER_MODE is off, and every Kroger route 404s. */
    kroger: KrogerClient | null;
  }
}

/** Every API route lives under this prefix; all other paths belong to the frontend. */
const API_PREFIX = "/api";

/**
 * Fastify's trustProxy for `hops` proxies in front of the server: trust the
 * nearest `hops` addresses (the socket peer first, then X-Forwarded-For from
 * the right), so request.ip is the address the outermost proxy saw. 0 trusts
 * no header.
 *
 * Fastify 5.12 stopped accepting a bare hop count (it now trusts nothing),
 * because a client that can reach the server directly, past the proxy, could
 * then forge its address. That can't happen on Railway: the service has no
 * public address of its own, only the edge proxy in front of it. Spelled out
 * as a function so the hop count keeps working, and so this assumption is
 * written down where it is relied on. Behind a host whose origin is reachable
 * directly, trust the proxy's IP/CIDR instead.
 */
export function trustProxyHops(hops: number): false | ((address: string, hop: number) => boolean) {
  return hops === 0 ? false : (_address, hop) => hop < hops;
}

/**
 * The page loads only its own origin: the bundle, its stylesheet, and the
 * self-hosted font files. React sets `style` props through the DOM, which
 * style-src does not govern, so no 'unsafe-inline' is needed. worker-src and
 * manifest-src would fall back to default-src; they are spelled out so a later
 * change there can't silently break the service worker or the manifest.
 */
export function contentSecurityPolicy(production: boolean) {
  return {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      fontSrc: ["'self'"],
      imgSrc: ["'self'", "data:"],
      connectSrc: ["'self'"],
      workerSrc: ["'self'"],
      manifestSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      // Only deployed, behind HTTPS; locally it would send the page's own
      // http://localhost requests to https.
      ...(production ? { upgradeInsecureRequests: [] } : {}),
    },
  };
}

// Methods that never change state; everything else must come from the frontend.
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Whether the router matched an API route (by its pattern, never the URL text). */
function isApiRoute(request: FastifyRequest): boolean {
  const pattern = request.routeOptions.url;
  return pattern !== undefined && (pattern === API_PREFIX || pattern.startsWith(`${API_PREFIX}/`));
}

/**
 * Who a request counts against: the signed-in user, and reads and writes
 * separately, so a burst of edits can't lock the user out of loading the app.
 * The limiter runs after requireSession has named the user (route hooks run
 * after the plugin's); a route without a session counts by address.
 */
function apiRateLimitKey(request: FastifyRequest): string {
  const kind = SAFE_METHODS.has(request.method) ? "read" : "write";
  return request.userId ? `${kind}:user:${request.userId.toHexString()}` : `${kind}:ip:${request.ip}`;
}

function sendNotFound(_request: FastifyRequest, reply: FastifyReply) {
  return reply.code(404).send({ message: "Not found" });
}

export function buildApp(options: BuildAppOptions = {}) {
  // FRONTEND_ORIGIN is validated as a URL; reduce it to the exact form browsers
  // send in the Origin header (scheme://host[:port], no trailing slash).
  const frontendOrigin = new URL(env.FRONTEND_ORIGIN).origin;
  const signupEnabled = options.signupEnabled ?? env.SIGNUP_ENABLED;

  const app = Fastify({
    // Logs /api/kroger and /api/recipe-deals requests by route pattern, never
    // by URL, so no ZIP code or store id reaches the logs (lib/request-log.ts).
    logger: loggerOptions(options.logger ?? env.NODE_ENV !== "test"),
    // Behind Railway's proxy every request arrives from the proxy; trust only
    // the configured hops so request.ip is the real client and per-IP rate
    // limits don't lump every user together (or trust client-forged entries).
    trustProxy: trustProxyHops(env.TRUST_PROXY_HOPS),
    bodyLimit: BODY_LIMIT,
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    const statusCode = error.statusCode && error.statusCode >= 400 ? error.statusCode : 500;
    // A client error (bad JSON, a body over the limit) is the client's
    // problem, not the server's: logged, but not as an error. On the quiet
    // routes only its code and name are, since a message may quote the
    // request (Node's JSON.parse quotes the text around a bad token; Fastify 5
    // replaces that message today, but a parser change shouldn't leak an id).
    if (statusCode >= 500) {
      request.log.error(error);
    } else if (isQuietRequest(request)) {
      request.log.info({ errCode: error.code, errName: error.name }, "Client error");
    } else {
      request.log.info({ err: error }, "Client error");
    }
    reply.code(statusCode).send({ message: statusCode >= 500 ? "Internal server error" : error.message });
  });

  decorateSessionRequest(app);
  app.decorate(
    "kroger",
    options.kroger !== undefined
      ? options.kroger
      : createKrogerClient(
          {
            mode: env.KROGER_MODE,
            clientId: env.KROGER_CLIENT_ID,
            clientSecret: env.KROGER_CLIENT_SECRET,
            productsDailyBudget: env.KROGER_PRODUCTS_DAILY_BUDGET,
            locationsDailyBudget: env.KROGER_LOCATIONS_DAILY_BUDGET,
          },
          app.log,
        ),
  );

  // Security headers on every response: the CSP above, no framing, nosniff,
  // HSTS. The referrer policy matches index.html's: "no-referrer" (helmet's
  // default) makes browsers send "Origin: null" on some same-origin writes,
  // which the CSRF check refuses.
  app.register(helmet, {
    contentSecurityPolicy: contentSecurityPolicy(isProduction),
    referrerPolicy: { policy: "same-origin" },
  });
  // CSRF defense. Other apps on sibling subdomains are the same *site* as this
  // one, so SameSite=Lax alone would let them send credentialed writes. Every
  // state-changing request must carry an Origin header naming this app
  // exactly; a missing Origin is refused too. Runs before body parsing and
  // before any route. Added once helmet has loaded, so helmet's own onRequest
  // hook runs first and a 403 sent here still carries the security headers.
  app.after(() => {
    app.addHook("onRequest", async (request, reply) => {
      if (SAFE_METHODS.has(request.method)) return;
      if (request.headers.origin !== frontendOrigin) {
        return reply.code(403).send({ message: "Forbidden" });
      }
    });
  });

  // No CDN sits in front of this process, so it compresses its own responses
  // (the JS and CSS bundles most of all). Brotli's default quality (11) is
  // meant for compressing once at build time; 4 is cheap enough per request.
  // Handlers must return the reply they send; see lib/http.ts.
  app.register(compress, {
    brotliOptions: { params: { [zlib.BROTLI_PARAM_QUALITY]: 4 } },
    ...options.compression,
  });
  app.register(cookie, { secret: env.COOKIE_SECRET });
  // Every API route counts against API_RATE_LIMITS, except one with a
  // `config.rateLimit` of its own (login, signup, invite-status, invite
  // creation, Kroger), which counts against that instead. Routes outside /api
  // (/health, the frontend's files) aren't limited. A route's own limit keeps
  // this key unless it sets one, so it counts per user once signed in.
  const apiRateLimits = options.apiRateLimits ?? API_RATE_LIMITS;
  app.register(rateLimit, {
    global: true,
    timeWindow: "1 minute",
    max: (_request, key) => (key.startsWith("write:") ? apiRateLimits.writes : apiRateLimits.reads),
    keyGenerator: apiRateLimitKey,
    allowList: (request) => !isApiRoute(request),
  });

  app.get("/health", () => ({ ok: true }));
  app.register(
    async (api) => {
      // The router decides what is an API path: anything under the prefix
      // that matches no route is a JSON 404, never the app shell.
      api.setNotFoundHandler(sendNotFound);
      registerApiCacheHeaders(api);
      api.register(registerAuthRoutes, {
        prefix: "/auth",
        signupEnabled,
        signupHooks: options.signupHooks,
      });
      // Same kill switch as signup: off means /api/invites does not exist (404).
      if (signupEnabled) {
        api.register(registerInviteRoutes, { prefix: "/invites", frontendOrigin });
      }
      api.register(registerBucketRoutes, { prefix: "/buckets" });
      api.register(registerRecipeRoutes, { prefix: "/recipes" });
      api.register(registerMealPlanRoutes, { prefix: "/meal-plans" });
      api.register(registerTodoRoutes, { prefix: "/todos" });
      api.register(registerProfileRoutes, { prefix: "/profile" });
      api.register(registerPurchaseRoutes, { prefix: "/purchases" });
      api.register(registerItemRoutes, { prefix: "/items" });
      // Off means no Kroger route exists (404), as for invites above.
      if (app.kroger) {
        // Stops the cache's shared requests, so none retries or counts against the budget after Mongo closes.
        const { kroger } = app;
        api.addHook("onClose", () => {
          kroger.close?.();
        });
        api.register(registerKrogerRoutes, { prefix: "/kroger", kroger: app.kroger });
        api.register(registerRecipeDealsRoutes, {
          prefix: "/recipe-deals",
          kroger: app.kroger,
          ...options.recipeDeals,
        });
      }
    },
    { prefix: API_PREFIX },
  );

  const { frontendDist } = options;
  if (frontendDist !== undefined) {
    // Fail at startup, not on the first page load, if the build is missing.
    if (!existsSync(path.join(frontendDist, "index.html"))) {
      throw new Error(`No frontend build at ${frontendDist}. Run 'pnpm build' first.`);
    }
    const assetsDir = path.join(frontendDist, "assets") + path.sep;
    app.register(fastifyStatic, {
      root: frontendDist,
      // One route per built file instead of a catch-all GET /*, which would
      // swallow unknown /api paths before the API's own not-found handler.
      wildcard: false,
      cacheControl: false,
      setHeaders: (reply, filePath) => {
        // Vite names everything in assets/ by content hash, so those never
        // change. index.html must be revalidated, or a deploy would leave
        // browsers on the old bundle.
        reply.header(
          "Cache-Control",
          filePath.startsWith(assetsDir) ? "public, max-age=31536000, immutable" : "no-cache",
        );
      },
    });
  }

  app.setNotFoundHandler((request, reply) => {
    // Client-side routes such as /signup have no file behind them: answer with
    // the app shell and let it route. A path that names a file (anything with
    // an extension: a replaced bundle, /robots.txt) stays a 404, so the
    // browser never gets HTML back as a script, icon or manifest. The service
    // worker answers offline navigations by the same rule.
    const pathname = request.url.split("?", 1)[0] ?? "";
    const isPage =
      frontendDist !== undefined && (request.method === "GET" || request.method === "HEAD") && isAppShellPath(pathname);
    if (isPage) {
      return reply.code(200).sendFile("index.html");
    }
    return sendNotFound(request, reply);
  });

  return app;
}
