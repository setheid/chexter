import { ObjectId } from "mongodb";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import {
  createTodoRequestSchema,
  listTodosResponseSchema,
  reorderTodosRequestSchema,
  todoSchema,
  updateTodoRequestSchema,
} from "@todo-app/shared";

import { todosCollection } from "../../db/collections";
import { parseInput } from "../../lib/http";
import { getSession } from "../auth/session";

async function requireSession(request: FastifyRequest, reply: FastifyReply) {
  const session = await getSession(request);
  if (!session) {
    reply.code(401).send({ message: "Unauthorized" });
    return null;
  }

  return session;
}

export async function registerTodoRoutes(app: FastifyInstance): Promise<void> {
  app.get("/", async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) {
      return;
    }

    const todos = await todosCollection().find().sort({ priorityOrder: 1, createdAt: 1 }).toArray();
    reply.send(
      listTodosResponseSchema.parse({
        todos: todos.map((todo) =>
          todoSchema.parse({
            id: todo._id.toHexString(),
            title: todo.title,
            notes: todo.notes ?? null,
            bucketId: todo.bucketId ? todo.bucketId.toHexString() : null,
            status: todo.status,
            isFlagged: todo.isFlagged ?? false,
            source: todo.source ?? "manual",
            dueDate: todo.dueDate ? todo.dueDate.toISOString() : null,
            priorityOrder: todo.priorityOrder,
            completedAt: todo.completedAt ? todo.completedAt.toISOString() : null,
            createdAt: todo.createdAt.toISOString(),
            updatedAt: todo.updatedAt.toISOString(),
          }),
        ),
      }),
    );
  });

  app.post("/", async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) {
      return;
    }

    const body = parseInput(reply, createTodoRequestSchema, request.body);
    if (!body) {
      return;
    }

    const existingCount = await todosCollection().countDocuments();
    const now = new Date();
    const bucketId = body.bucketId ? new ObjectId(body.bucketId) : null;
    const dueDate = body.dueDate ? new Date(body.dueDate) : null;
    const isFlagged = body.isFlagged ?? false;
    const notes = body.notes ?? null;
    const source = body.source ?? "manual";
    const result = await todosCollection().insertOne({
      title: body.title,
      notes,
      bucketId,
      status: "active",
      isFlagged,
      source,
      dueDate,
      priorityOrder: existingCount,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    });

    reply.code(201).send(
      todoSchema.parse({
        id: result.insertedId.toHexString(),
        title: body.title,
        notes,
        bucketId: body.bucketId,
        status: "active",
        isFlagged,
        source,
        dueDate: body.dueDate,
        priorityOrder: existingCount,
        completedAt: null,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      }),
    );
  });

  app.patch("/:id", async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) {
      return;
    }

    const params = request.params as { id: string };
    const body = parseInput(reply, updateTodoRequestSchema, request.body);
    if (!body) {
      return;
    }

    const existing = await todosCollection().findOne({ _id: new ObjectId(params.id) });
    if (!existing) {
      reply.code(404).send({ message: "Todo not found" });
      return;
    }

    const status = body.status ?? existing.status;
    const completedAt = status === "completed" ? existing.completedAt ?? new Date() : null;
    const existingIsFlagged = existing.isFlagged ?? false;
    const isFlagged = body.isFlagged ?? existingIsFlagged;
    const source = body.source ?? existing.source ?? "manual";
    const priorityOrder =
      isFlagged && !existingIsFlagged ? await todosCollection().countDocuments({ isFlagged: true }) : existing.priorityOrder;
    const next = {
      title: body.title ?? existing.title,
      notes: body.notes === undefined ? existing.notes ?? null : body.notes,
      bucketId:
        body.bucketId === undefined ? existing.bucketId : body.bucketId ? new ObjectId(body.bucketId) : null,
      dueDate: body.dueDate === undefined ? existing.dueDate : body.dueDate ? new Date(body.dueDate) : null,
      status,
      isFlagged,
      source,
      priorityOrder,
      completedAt,
      updatedAt: new Date(),
    };

    await todosCollection().updateOne({ _id: existing._id }, { $set: next });
    reply.send(
      todoSchema.parse({
        id: existing._id.toHexString(),
        title: next.title,
        notes: next.notes,
        bucketId: next.bucketId ? next.bucketId.toHexString() : null,
        status: next.status,
        isFlagged: next.isFlagged,
        source: next.source,
        dueDate: next.dueDate ? next.dueDate.toISOString() : null,
        priorityOrder: next.priorityOrder,
        completedAt: next.completedAt ? next.completedAt.toISOString() : null,
        createdAt: existing.createdAt.toISOString(),
        updatedAt: next.updatedAt.toISOString(),
      }),
    );
  });

  app.post("/reorder", async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) {
      return;
    }

    const body = parseInput(reply, reorderTodosRequestSchema, request.body);
    if (!body) {
      return;
    }

    await Promise.all(
      body.orderedIds.map((id, index) =>
        todosCollection().updateOne({ _id: new ObjectId(id) }, { $set: { priorityOrder: index, updatedAt: new Date() } }),
      ),
    );

    const todos = await todosCollection().find().sort({ priorityOrder: 1, createdAt: 1 }).toArray();
    reply.send(
      listTodosResponseSchema.parse({
        todos: todos.map((todo) => ({
          id: todo._id.toHexString(),
          title: todo.title,
          notes: todo.notes ?? null,
          bucketId: todo.bucketId ? todo.bucketId.toHexString() : null,
          status: todo.status,
          isFlagged: todo.isFlagged ?? false,
          source: todo.source ?? "manual",
          dueDate: todo.dueDate ? todo.dueDate.toISOString() : null,
          priorityOrder: todo.priorityOrder,
          completedAt: todo.completedAt ? todo.completedAt.toISOString() : null,
          createdAt: todo.createdAt.toISOString(),
          updatedAt: todo.updatedAt.toISOString(),
        })),
      }),
    );
  });

  app.delete("/:id", async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) {
      return;
    }

    const params = request.params as { id: string };
    const result = await todosCollection().deleteOne({ _id: new ObjectId(params.id) });
    if (!result.deletedCount) {
      reply.code(404).send({ message: "Todo not found" });
      return;
    }

    reply.code(204).send();
  });
}