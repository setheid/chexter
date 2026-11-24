import type { FastifyInstance } from "fastify";

import {
  addPurchaseRequestSchema,
  listPurchaseEventsResponseSchema,
  listPurchaseItemsResponseSchema,
  purchaseEventSchema,
  purchaseItemQuerySchema,
} from "@todo-app/shared/purchases";

import { type IdParams, parseInput, parseObjectId, sendError, sendNotFound } from "../../lib/http";
import { logSkipped } from "../../lib/stored-documents";
import { requireSession, sessionUserId } from "../auth/require-session";
import {
  addManualPurchase,
  deletePurchaseEvent,
  deletePurchaseItem,
  listPurchaseEvents,
  listPurchaseItems,
} from "./service";

export async function registerPurchaseRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireSession);

  app.get("/", async (request, reply) => {
    const items = await listPurchaseItems(sessionUserId(request), logSkipped(request));
    return reply.send(listPurchaseItemsResponseSchema.parse({ items }));
  });

  app.get("/events", async (request, reply) => {
    const query = parseInput(reply, purchaseItemQuerySchema, request.query);
    if (!query) {
      return reply;
    }

    const events = await listPurchaseEvents(sessionUserId(request), query.itemKey, logSkipped(request));
    return reply.send(listPurchaseEventsResponseSchema.parse({ events }));
  });

  app.post("/", async (request, reply) => {
    const body = parseInput(reply, addPurchaseRequestSchema, request.body);
    if (!body) {
      return reply;
    }

    const event = await addManualPurchase(sessionUserId(request), body);
    if (!event) {
      return sendError(reply, 400, "Name an item, not only an amount");
    }
    return reply.code(201).send(purchaseEventSchema.parse(event));
  });

  app.delete<{ Params: IdParams }>("/events/:id", async (request, reply) => {
    const id = parseObjectId(reply, request.params.id);
    if (!id) {
      return reply;
    }

    if (!(await deletePurchaseEvent(sessionUserId(request), id))) {
      return sendNotFound(reply, "Purchase not found");
    }
    return reply.code(204).send();
  });

  app.delete("/items", async (request, reply) => {
    const query = parseInput(reply, purchaseItemQuerySchema, request.query);
    if (!query) {
      return reply;
    }

    if (!(await deletePurchaseItem(sessionUserId(request), query.itemKey))) {
      return sendNotFound(reply, "Item not found");
    }
    return reply.code(204).send();
  });
}
