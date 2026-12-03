import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ObjectId } from "mongodb";

import {
  completeTodoRequestSchema,
  createTodoRequestSchema,
  listTodosResponseSchema,
  reorderTodosRequestSchema,
  updateTodoRequestSchema,
} from "@todo-app/shared";

import { type IdParams, parseInput, parseObjectId, sendError, sendNotFound } from "../../lib/http";
import { logSkipped } from "../../lib/stored-documents";
import { sendLimitReached, wouldExceedLimit } from "../../lib/user-limits";
import { requireSession, sessionUserId } from "../auth/require-session";
import { completeTodo, reopenTodo } from "./effects";
import { createTodo, deleteTodo, listTodos, reorderTodos, updateTodo } from "./service";

/** Logs a transition whose effects failed: the transition stands, and a retry or the sweep finishes them. */
function effectsFailed(request: FastifyRequest, todoId: ObjectId) {
  return (error: unknown) => request.log.error({ err: error, todoId }, "Todo effects failed; left for the sweep");
}

export async function registerTodoRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("onRequest", requireSession);

  app.get("/", async (request, reply) => {
    return reply.send(
      listTodosResponseSchema.parse({ todos: await listTodos(sessionUserId(request), logSkipped(request)) }),
    );
  });

  app.post("/", async (request, reply) => {
    const body = parseInput(reply, createTodoRequestSchema, request.body);
    if (!body) {
      return reply;
    }

    const userId = sessionUserId(request);
    if (await wouldExceedLimit(userId, "todos")) {
      return sendLimitReached(reply, "todos");
    }

    const created = await createTodo(userId, body);
    if (created === "bucket-not-found") {
      return sendNotFound(reply, "Bucket not found");
    }
    if ("error" in created) {
      return sendError(reply, 400, created.message);
    }

    return reply.code(201).send(created);
  });

  app.patch<{ Params: IdParams }>("/:id", async (request, reply) => {
    const id = parseObjectId(reply, request.params.id);
    const body = id && parseInput(reply, updateTodoRequestSchema, request.body);
    if (!id || !body) {
      return reply;
    }

    const updated = await updateTodo(sessionUserId(request), id, body);
    if (!updated) {
      return sendNotFound(reply, "Todo not found");
    }
    if (updated === "bucket-not-found") {
      return sendNotFound(reply, "Bucket not found");
    }
    if ("error" in updated) {
      return sendError(reply, 400, updated.message);
    }

    return reply.send(updated);
  });

  // Completing and reopening have side effects (a repeating task's next
  // occurrence), so they are their own endpoints, not a field in PATCH.
  app.post<{ Params: IdParams }>("/:id/complete", async (request, reply) => {
    const id = parseObjectId(reply, request.params.id);
    const body = id && parseInput(reply, completeTodoRequestSchema, request.body);
    if (!id || !body) {
      return reply;
    }

    const result = await completeTodo(sessionUserId(request), id, body.today, effectsFailed(request, id), (error) =>
      request.log.error({ err: error, todoId: id }, "Repeat suggestion failed; the completion stands"),
    );
    if (!result) {
      return sendNotFound(reply, "Todo not found");
    }
    return reply.send(result);
  });

  app.post<{ Params: IdParams }>("/:id/reopen", async (request, reply) => {
    const id = parseObjectId(reply, request.params.id);
    if (!id) {
      return reply;
    }

    const result = await reopenTodo(sessionUserId(request), id, effectsFailed(request, id));
    if (!result) {
      return sendNotFound(reply, "Todo not found");
    }
    return reply.send(result);
  });

  app.post("/reorder", async (request, reply) => {
    const body = parseInput(reply, reorderTodosRequestSchema, request.body);
    if (!body) {
      return reply;
    }

    await reorderTodos(sessionUserId(request), body.orderedIds);
    return reply.code(204).send();
  });

  app.delete<{ Params: IdParams }>("/:id", async (request, reply) => {
    const id = parseObjectId(reply, request.params.id);
    if (!id) {
      return reply;
    }

    if (!(await deleteTodo(sessionUserId(request), id))) {
      return sendNotFound(reply, "Todo not found");
    }

    return reply.code(204).send();
  });
}
