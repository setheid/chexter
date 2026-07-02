import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import Fastify, { type FastifyError } from "fastify";

import { env } from "./config/env";
import { registerAuthRoutes } from "./modules/auth/routes";
import { registerBucketRoutes } from "./modules/buckets/routes";
import { registerMealPlanRoutes } from "./modules/meal-plans/routes";
import { registerRecipeRoutes } from "./modules/recipes/routes";
import { registerTodoRoutes } from "./modules/todos/routes";

export function buildApp() {
  const app = Fastify({ logger: env.NODE_ENV !== "test" });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    request.log.error(error);
    const statusCode = error.statusCode && error.statusCode >= 400 ? error.statusCode : 500;
    reply.code(statusCode).send({ message: statusCode >= 500 ? "Internal server error" : error.message });
  });

  app.register(cookie, { secret: env.COOKIE_SECRET });
  app.register(cors, {
    origin: env.FRONTEND_ORIGIN,
    credentials: true,
    methods: ["GET", "HEAD", "POST", "PATCH", "PUT", "DELETE"],
  });

  app.get("/health", async () => ({ ok: true }));
  app.register(registerAuthRoutes, { prefix: "/auth" });
  app.register(registerBucketRoutes, { prefix: "/buckets" });
  app.register(registerRecipeRoutes, { prefix: "/recipes" });
  app.register(registerMealPlanRoutes, { prefix: "/meal-plans" });
  app.register(registerTodoRoutes, { prefix: "/todos" });

  return app;
}