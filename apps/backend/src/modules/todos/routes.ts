import type { FastifyInstance } from "fastify";

import {
  createTodoRequestSchema,
  listTodosResponseSchema,
  reorderTodosRequestSchema,
  updateTodoRequestSchema,
} from "@todo-app/shared";

import { parseInput, parseObjectId, sendNotFound } from "../../lib/http";
import { requireSession, sessionUserId } from "../auth/require-session";
import { createTodo, deleteTodo, listTodos, reorderTodos, updateTodo } from "./service";

export async function registerTodoRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireSession);

  app.get("/", async (request, reply) => {
    reply.send(listTodosResponseSchema.parse({ todos: await listTodos(sessionUserId(request)) }));
  });

  app.post("/", async (request, reply) => {
    const body = parseInput(reply, createTodoRequestSchema, request.body);
    if (!body) {
      return;
    }

    const created = await createTodo(sessionUserId(request), body);
    if (created === "bucket-not-found") {
      sendNotFound(reply, "Bucket not found");
      return;
    }

    reply.code(201).send(created);
  });

  app.patch("/:id", async (request, reply) => {
    const id = parseObjectId(reply, (request.params as { id: string }).id);
    const body = id && parseInput(reply, updateTodoRequestSchema, request.body);
    if (!id || !body) {
      return;
    }

    const updated = await updateTodo(sessionUserId(request), id, body);
    if (!updated) {
      sendNotFound(reply, "Todo not found");
      return;
    }
    if (updated === "bucket-not-found") {
      sendNotFound(reply, "Bucket not found");
      return;
    }

    reply.send(updated);
  });

  app.post("/reorder", async (request, reply) => {
    const body = parseInput(reply, reorderTodosRequestSchema, request.body);
    if (!body) {
      return;
    }

    reply.send(listTodosResponseSchema.parse({ todos: await reorderTodos(sessionUserId(request), body.orderedIds) }));
  });

  app.delete("/:id", async (request, reply) => {
    const id = parseObjectId(reply, (request.params as { id: string }).id);
    if (!id) {
      return;
    }

    if (!(await deleteTodo(sessionUserId(request), id))) {
      sendNotFound(reply, "Todo not found");
      return;
    }

    reply.code(204).send();
  });
}
