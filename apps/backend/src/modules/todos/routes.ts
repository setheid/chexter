import type { FastifyInstance } from "fastify";

import {
  createTodoRequestSchema,
  listTodosResponseSchema,
  reorderTodosRequestSchema,
  updateTodoRequestSchema,
} from "@todo-app/shared";

import { type IdParams, parseInput, parseObjectId, sendNotFound } from "../../lib/http";
import { logSkipped } from "../../lib/stored-documents";
import { requireSession, sessionUserId } from "../auth/require-session";
import { createTodo, deleteTodo, listTodos, reorderTodos, updateTodo } from "./service";

export async function registerTodoRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireSession);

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

    const created = await createTodo(sessionUserId(request), body);
    if (created === "bucket-not-found") {
      return sendNotFound(reply, "Bucket not found");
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

    return reply.send(updated);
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
