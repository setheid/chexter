import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { constants as zlib } from "node:zlib";

import compress, { type FastifyCompressOptions } from "@fastify/compress";
import cookie from "@fastify/cookie";
import rateLimit, { normalizeIP } from "@fastify/rate-limit";
import helmet from "@fastify/helmet";
import fastifyStatic from "@fastify/static";
import { isAppShellPath } from "@todo-app/shared/app-paths";
import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
} from "fastify";

import { env, isProduction } from "./config/env";
import { KROGER_CALLBACK_PATH, krogerCartSettings, type KrogerCartSettings } from "./config/kroger-cart";
import {
  createKrogerClient,
  createKrogerUserClient,
  FakeKrogerUserClient,
  type KrogerClient,
  type KrogerSettings,
  type KrogerUserClient,
} from "./lib/adapters/kroger";
import { createLlmClient, type LlmClient } from "./lib/adapters/llm";
import { registerApiCacheHeaders } from "./lib/cache-headers";
import { sendError } from "./lib/http";
import { isQuietRequest, loggerOptions } from "./lib/request-log";
import { createTokenCipher, TOKEN_ENC_KEY_BYTES } from "./lib/token-cipher";
import { decorateSessionRequest } from "./modules/auth/require-session";
import { registerAuthRoutes } from "./modules/auth/routes";
import type { SignupHooks } from "./modules/auth/service";
import { getSessionIdentity } from "./modules/auth/session";
import { registerBucketRoutes } from "./modules/buckets/routes";
import { registerCartRunRoutes } from "./modules/cart-runs/routes";
import { createCartRuns, type CartRuns, type CartRunsOptions } from "./modules/cart-runs/service";
import { registerInviteRoutes } from "./modules/invites/routes";
import { registerItemRoutes } from "./modules/items/routes";
import { createKrogerConnections, type KrogerConnections } from "./modules/kroger/connection";
import { registerKrogerCallbackRoutes, registerKrogerConnectionRoutes } from "./modules/kroger/connection-routes";
import { registerRecipeDealsRoutes, type RecipeDealsOptions } from "./modules/kroger/recipe-deals";
import { registerKrogerRoutes } from "./modules/kroger/routes";
import { createProductChecks, type ProductChecks } from "./modules/kroger/product-checks";
import { createSaleChecks, type SaleChecks } from "./modules/kroger/sale-checks";
import { registerMealIdeasRoutes } from "./modules/meal-ideas/routes";
import { createMealIdeas, type MealIdeas } from "./modules/meal-ideas/service";
import { registerMealPlanRoutes } from "./modules/meal-plans/routes";
import { registerProfileRoutes } from "./modules/profile/routes";
import { registerPurchaseRoutes } from "./modules/purchases/routes";
import { createCuisineTagger, type CuisineTagger } from "./modules/recipes/cuisine";
import { registerRecipeRoutes } from "./modules/recipes/routes";
import { registerTastesRoutes } from "./modules/tastes/routes";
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
  /**
   * The Kroger user client (Phase 7 T2), as a test seam: a
   * FakeKrogerUserClient, or null for off. Unset, KROGER_MODE picks one, and
   * the cart sign-in also needs its settings (config/kroger-cart.ts). Either
   * way, nothing while the Kroger client is off.
   */
  krogerUser?: KrogerUserClient | null;
  /**
   * Test seam for the cart sign-in's key and callback. Unset, they come from
   * the environment; with a `krogerUser` given, a random key and
   * FRONTEND_ORIGIN's callback, as fake mode makes.
   */
  krogerCart?: KrogerCartSettings;
  /**
   * Test seam: how long a refresh Kroger refused with `invalid_grant` waits
   * for another process's save. REFRESH_RACE_GRACE_MS by default.
   */
  krogerRefreshGraceMs?: number;
  /**
   * The model client, as a test seam: a FakeLlmClient, or null for off.
   * Unset, LLM_MODE picks one (lib/adapters/llm).
   */
  llm?: LlmClient | null;
  /** Reading receipt photos, while the model is on. Defaults to LLM_RECEIPT_PHOTOS. */
  receiptPhotos?: boolean;
  /** Settling ambiguous product matches with the model (T10), while it's on. Defaults to LLM_PRODUCT_CHECK. */
  productCheck?: boolean;
  /** Test seam: the product check's time limit; AMBIGUOUS_CHECK_TIME_LIMIT_MS by default. */
  productCheckTimeLimitMs?: number;
  /** Test seams for meal ideas: whether the prompt names sales (IDEAS_SALE_CONTEXT), and the clock. */
  mealIdeas?: { saleContext?: boolean; now?: () => Date };
  /**
   * Test seams for `GET /api/recipe-deals` (its time limit, clock and savings
   * flag) and the sale checks behind it (`app.saleChecks`: the same time limit and clock).
   */
  recipeDeals?: RecipeDealsOptions;
  /** Test seam for the API-wide rate limit. Defaults to API_RATE_LIMITS. */
  apiRateLimits?: ApiRateLimits;
  /**
   * Test seams for cart runs (Phase 7 T4 and T5): the clock, the build's search time limit, the heartbeat and stuck
   * times, the send's chunk size, whether a refused cart call adds nothing, and the effects sweep's grace.
   */
  cartRuns?: Pick<
    CartRunsOptions,
    "now" | "searchTimeLimitMs" | "heartbeatMs" | "stuckMs" | "chunkSize" | "rejectAddsNothing" | "effectsGraceMs"
  >;
};

/** Requests a minute, per signed-in user (or per address before sign-in), on every /api route. */
export type ApiRateLimits = { reads: number; writes: number };

/**
 * The API-wide rate limit, against a session (or a script holding one)
 * hammering the API. Well above what the app sends: a page load is a handful
 * of reads, and a burst of edits a few writes a second. Routes with a stricter
 * limit of their own (sign-in, invites, Kroger) count against both.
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
    /** Acts for a signed-in Kroger user (Phase 7 T2): sign-in and cart adds. Null while the cart sign-in is off. */
    krogerUser: KrogerUserClient | null;
    /**
     * Each user's Kroger sign-in, and their access token for a cart send (Phase 7 T2). Null while the cart sign-in
     * is off, and the session's `krogerCart` says so.
     */
    krogerConnections: KrogerConnections | null;
    /** The one way to reach a model; null when LLM_MODE is off, and every model feature is hidden. */
    llm: LlmClient | null;
    /** Kroger searches shared by Meal planning's marks and the idea writer; answers `off` while Kroger is off. */
    saleChecks: SaleChecks;
    /**
     * Settles product matches code can't decide (Phase 6 T10), for the sale checks and cart builds: the model,
     * while both it and LLM_PRODUCT_CHECK are on; else null.
     */
    productChecks: ProductChecks | null;
    /** Builds, reviews and sends Kroger cart runs (Phase 7 T4 and T5); null while Kroger is off. Sends need the cart sign-in. */
    cartRuns: CartRuns | null;
    /** Tags saved recipes' cuisines (Phase 6 T3); null while the model is off. */
    cuisineTagger: CuisineTagger | null;
    /** Reads receipt photos (Phase 6 T5): the model, while both it and LLM_RECEIPT_PHOTOS are on; else null. */
    receiptReader: LlmClient | null;
    /** Writes and reads meal ideas (Phase 6 T6); null while the model is off. */
    mealIdeas: MealIdeas | null;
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
 * self-hosted font files, plus images the page makes itself (`data:`, and
 * `blob:` for receipt photos' thumbnails). React sets `style` props through
 * the DOM, which style-src does not govern, so no 'unsafe-inline' is needed.
 * worker-src and manifest-src would fall back to default-src; they are
 * spelled out so a later change there can't silently break the service worker
 * or the manifest.
 */
export function contentSecurityPolicy(production: boolean) {
  return {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      fontSrc: ["'self'"],
      imgSrc: ["'self'", "data:", "blob:"],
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

/**
 * Who a request counts against, reads and writes separately, so a burst of
 * edits can't lock the user out of loading the app. A request with a live
 * session counts against its user on every route, the session check and
 * logout included, so people sharing an address (one household, a carrier's
 * NAT) never share a budget. Any other request counts against its address,
 * through normalizeIP, as @fastify/rate-limit's own key does: an IPv6 address
 * by its /64, which one client holds whole, and an IPv4-mapped address as the
 * IPv4 one. The raw address would give each of a /64's addresses a budget.
 */
async function apiRateLimitKey(request: FastifyRequest): Promise<string> {
  const kind = SAFE_METHODS.has(request.method) ? "read" : "write";
  const identity = await getSessionIdentity(request);
  return identity ? `${kind}:user:${identity.user._id.toHexString()}` : `${kind}:ip:${normalizeIP(request.ip)}`;
}

/**
 * Counts every request in `api`'s scope against API_RATE_LIMITS: each route,
 * signed in or not, and each path that matches no route. A hook on the scope,
 * not the plugin's `global` option: that adds the limiter to each route after
 * the route plugin's own hooks, so requireSession's 401 would end a signed-out
 * request uncounted, and a path matching no route has no route to add it to.
 * It runs before the scope's other hooks and before any body is read.
 *
 * createRateLimit leaves a route's own `config.rateLimit` to run after it.
 * The plugin's `rateLimit` hook would not: every limiter it makes skips a
 * request another has already counted, so the stricter sign-in limit would
 * never run.
 */
function registerApiRateLimit(api: FastifyInstance, limits: ApiRateLimits): void {
  const check = api.createRateLimit({
    timeWindow: "1 minute",
    max: (_request, key) => (key.startsWith("write:") ? limits.writes : limits.reads),
    keyGenerator: apiRateLimitKey,
  });
  api.addHook("onRequest", async (request, reply) => {
    const limit = await check(request);
    if (limit.isAllowed || !limit.isExceeded) return;
    const seconds = limit.ttlInSeconds;
    reply.header("retry-after", seconds);
    // The wording of the plugin's own 429s (the sign-in routes'), so the app reads one kind.
    return sendError(reply, 429, `Rate limit exceeded, retry in ${seconds} ${seconds === 1 ? "second" : "seconds"}`);
  });
}

function sendNotFound(_request: FastifyRequest, reply: FastifyReply) {
  return reply.code(404).send({ message: "Not found" });
}

type KrogerCart = { user: KrogerUserClient; settings: KrogerCartSettings };

/**
 * The cart sign-in's client and settings, or null while it's off: with the
 * Kroger client off, with a `krogerUser` of null, or in real mode without
 * TOKEN_ENC_KEY and a good KROGER_REDIRECT_URI (krogerCartSettings warns why).
 */
function resolveKrogerCart(
  options: BuildAppOptions,
  kroger: KrogerClient | null,
  krogerSettings: KrogerSettings,
  log: FastifyInstance["log"],
): KrogerCart | null {
  if (!kroger || options.krogerUser === null) return null;
  if (options.krogerUser !== undefined) {
    const settings = options.krogerCart ?? {
      key: randomBytes(TOKEN_ENC_KEY_BYTES),
      redirectUri: `${new URL(env.FRONTEND_ORIGIN).origin}${KROGER_CALLBACK_PATH}`,
    };
    return { user: options.krogerUser, settings };
  }
  const settings =
    options.krogerCart ??
    krogerCartSettings(
      {
        mode: env.KROGER_MODE,
        tokenEncKey: env.TOKEN_ENC_KEY,
        redirectUri: env.KROGER_REDIRECT_URI,
        frontendOrigin: env.FRONTEND_ORIGIN,
      },
      log,
    );
  const user = settings ? createKrogerUserClient(krogerSettings, log) : null;
  return settings && user ? { user, settings } : null;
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
  const krogerSettings: KrogerSettings = {
    mode: env.KROGER_MODE,
    clientId: env.KROGER_CLIENT_ID,
    clientSecret: env.KROGER_CLIENT_SECRET,
    productsDailyBudget: env.KROGER_PRODUCTS_DAILY_BUDGET,
    locationsDailyBudget: env.KROGER_LOCATIONS_DAILY_BUDGET,
    cartDailyBudget: env.KROGER_CART_DAILY_BUDGET,
  };
  app.decorate("kroger", options.kroger !== undefined ? options.kroger : createKrogerClient(krogerSettings, app.log));
  const krogerCart = resolveKrogerCart(options, app.kroger, krogerSettings, app.log);
  app.decorate("krogerUser", krogerCart?.user ?? null);
  app.decorate(
    "krogerConnections",
    krogerCart
      ? createKrogerConnections({
          user: krogerCart.user,
          cipher: createTokenCipher(krogerCart.settings.key),
          redirectUri: krogerCart.settings.redirectUri,
          log: app.log,
          refreshGraceMs: options.krogerRefreshGraceMs,
        })
      : null,
  );
  app.decorate(
    "llm",
    options.llm !== undefined
      ? options.llm
      : createLlmClient(
          {
            mode: env.LLM_MODE,
            apiKey: env.ANTHROPIC_API_KEY,
            models: {
              generation: env.LLM_MODEL_GENERATION,
              extraction: env.LLM_MODEL_EXTRACTION,
              receipts: env.LLM_MODEL_RECEIPTS ?? env.LLM_MODEL_EXTRACTION,
            },
            userMonthlyBudgetUsd: env.LLM_USER_MONTHLY_BUDGET_USD,
            totalMonthlyBudgetUsd: env.LLM_TOTAL_MONTHLY_BUDGET_USD,
          },
          app.log,
        ),
  );
  app.decorate(
    "productChecks",
    app.llm && (options.productCheck ?? env.LLM_PRODUCT_CHECK === "on")
      ? createProductChecks({ llm: app.llm, timeLimitMs: options.productCheckTimeLimitMs })
      : null,
  );
  app.decorate(
    "saleChecks",
    createSaleChecks({
      kroger: app.kroger,
      log: app.log,
      productChecks: app.productChecks,
      timeLimitMs: options.recipeDeals?.timeLimitMs,
      now: options.recipeDeals?.now,
    }),
  );
  app.decorate(
    "cartRuns",
    app.kroger
      ? createCartRuns({
          kroger: app.kroger,
          saleChecks: app.saleChecks,
          productChecks: app.productChecks,
          connections: app.krogerConnections,
          krogerUser: app.krogerUser,
          log: app.log,
          ...options.cartRuns,
        })
      : null,
  );
  app.decorate("cuisineTagger", app.llm ? createCuisineTagger({ llm: app.llm, log: app.log }) : null);
  app.decorate("receiptReader", (options.receiptPhotos ?? env.LLM_RECEIPT_PHOTOS === "on") ? app.llm : null);
  app.decorate(
    "mealIdeas",
    app.llm
      ? createMealIdeas({
          llm: app.llm,
          saleChecks: app.saleChecks,
          log: app.log,
          saleContext: options.mealIdeas?.saleContext ?? env.IDEAS_SALE_CONTEXT === "on",
          now: options.mealIdeas?.now,
        })
      : null,
  );
  // Aborts the calls in flight as soon as the server starts closing. onClose would be too late: Fastify
  // runs it only once every in-flight request has finished, so shutdown would wait out each call's
  // time limit. Aborted calls are metered while their requests still run, before Mongo closes.
  app.addHook("preClose", (done) => {
    app.cuisineTagger?.close();
    app.mealIdeas?.close();
    // Cart builds stop here, before the searches and the cache close, and save as interrupted. Sends stop before
    // their next cart call; a call already out runs to its answer, so its result is known.
    app.cartRuns?.close();
    app.llm?.close();
    done();
  });
  // A cuisine tag runs after its save has answered, outside any request, so closing doesn't wait for
  // it: this does, so its aborted call is metered before Mongo closes. Tags still queued see the
  // tagger closed and start nothing, so this settles soon.
  app.addHook("onClose", async () => {
    await app.cuisineTagger?.idle();
    // Batches of ideas are written after their request answered, so closing doesn't wait for them either.
    await app.mealIdeas?.idle();
    // Nor cart builds and sends (Phase 7 T4 and T5).
    await app.cartRuns?.idle();
  });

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
  // A route opts in to a limit of its own with `config.rateLimit` (login,
  // signup, invite-status, invite creation, Kroger). Keyed by the plugin's
  // default, normalizeIP(request.ip), unless the route sets a key (Kroger's is
  // per user). The API-wide limit is registered on the API's scope below.
  app.register(rateLimit, { global: false });

  app.get("/health", () => ({ ok: true }));
  app.register(
    async (api) => {
      // First, so every request in the scope is counted before anything else
      // is done for it. /health and the frontend's files aren't counted.
      registerApiRateLimit(api, options.apiRateLimits ?? API_RATE_LIMITS);
      // The router decides what is an API path: anything under the prefix
      // that matches no route is a JSON 404, never the app shell. Refused
      // here, before its body is read: the not-found handler alone runs
      // after Fastify has read up to BODY_LIMIT of it.
      api.addHook("onRequest", async (request, reply) => {
        if (request.is404) return sendNotFound(request, reply);
      });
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
      api.register(registerRecipeRoutes, { prefix: "/recipes", cuisineTagger: app.cuisineTagger });
      api.register(registerMealPlanRoutes, { prefix: "/meal-plans" });
      api.register(registerTodoRoutes, { prefix: "/todos" });
      api.register(registerProfileRoutes, { prefix: "/profile" });
      api.register(registerPurchaseRoutes, { prefix: "/purchases", receiptReader: app.receiptReader });
      api.register(registerItemRoutes, { prefix: "/items", combines: app.llm });
      // Off means no meal ideas route exists (404), as for Kroger below.
      if (app.mealIdeas) {
        api.register(registerMealIdeasRoutes, { prefix: "/meal-ideas", mealIdeas: app.mealIdeas });
      }
      // What Chexter has learned (Phase 6 T9): with the model, as the session's `features.llm` says.
      if (app.llm) {
        api.register(registerTastesRoutes, { prefix: "/tastes" });
      }
      // Off means no Kroger route exists (404), as for invites above.
      if (app.kroger) {
        // Stops the sale checks' runs, so none starts a search once the server closes, then the cache's shared
        // requests, so none retries or counts against the budget after Mongo closes. In that order, in one hook:
        // a run that met the cache's refusal before its own stop would count the term as failed and start the next.
        const { kroger, saleChecks } = app;
        api.addHook("onClose", () => {
          saleChecks.close();
          kroger.close?.();
        });
        api.register(registerKrogerRoutes, { prefix: "/kroger", kroger: app.kroger });
        // Cart runs (Phase 7 T4): the dry run, with app credentials only; sending (T5) with the cart sign-in.
        if (app.cartRuns) {
          api.register(registerCartRunRoutes, {
            prefix: "/cart-runs",
            cartRuns: app.cartRuns,
            kroger: app.kroger,
            connections: app.krogerConnections,
          });
        }
        // The cart sign-in (Phase 7 T2): off, its routes don't exist (404), as for Kroger itself.
        if (app.krogerConnections) {
          api.register(registerKrogerConnectionRoutes, { prefix: "/kroger", connections: app.krogerConnections });
          api.register(registerKrogerCallbackRoutes, {
            prefix: "/kroger",
            connections: app.krogerConnections,
            frontendOrigin,
            fakeSignIn: app.krogerUser instanceof FakeKrogerUserClient ? app.krogerUser : null,
          });
        }
        api.register(registerRecipeDealsRoutes, {
          prefix: "/recipe-deals",
          kroger: app.kroger,
          saleChecks: app.saleChecks,
          ideas: app.mealIdeas !== null,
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
