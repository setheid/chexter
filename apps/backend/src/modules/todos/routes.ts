import type { FastifyInstance } from "fastify";

import {
  createTodoRequestSchema,
  listTodosResponseSchema,
  reorderTodosRequestSchema,
  updateTodoRequestSchema,
} from "@todo-app/shared";

import { parseInput, parseObjectId, sendNotFound } from "../../lib/http";
import { requireSession } from "../auth/require-session";
import { createTodo, deleteTodo, listTodos, reorderTodos, updateTodo } from "./service";

export async function registerTodoRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireSession);

  app.get("/", async (_request, reply) => {
    reply.send(listTodosResponseSchema.parse({ todos: await listTodos() }));
  });

  app.post("/", async (request, reply) => {
    const body = parseInput(reply, createTodoRequestSchema, request.body);
    if (!body) {
      return;
    }

    reply.code(201).send(await createTodo(body));
  });

  app.patch("/:id", async (request, reply) => {
    const id = parseObjectId(reply, (request.params as { id: string }).id);
    const body = id && parseInput(reply, updateTodoRequestSchema, request.body);
    if (!id || !body) {
      return;
    }

    const updated = await updateTodo(id, body);
    if (!updated) {
      sendNotFound(reply, "Todo not found");
      return;
    }

    reply.send(updated);
  });

  app.post("/reorder", async (request, reply) => {
    const body = parseInput(reply, reorderTodosRequestSchema, request.body);
    if (!body) {
      return;
    }

    reply.send(listTodosResponseSchema.parse({ todos: await reorderTodos(body.orderedIds) }));
  });

  app.delete("/:id", async (request, reply) => {
    const id = parseObjectId(reply, (request.params as { id: string }).id);
    if (!id) {
      return;
    }

    if (!(await deleteTodo(id))) {
      sendNotFound(reply, "Todo not found");
      return;
    }

    reply.code(204).send();
  });
}
