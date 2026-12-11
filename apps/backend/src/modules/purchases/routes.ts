import type { FastifyInstance } from "fastify";

import { normalizeItem } from "@todo-app/shared";
import {
  addPurchaseRequestSchema,
  bulkPurchaseRequestSchema,
  bulkPurchaseResponseSchema,
  listPurchaseEventsResponseSchema,
  listPurchaseItemsResponseSchema,
  PURCHASE_NO_ITEM_MESSAGE,
  purchaseEventSchema,
  purchaseItemQuerySchema,
} from "@todo-app/shared/purchases";

import type { LlmClient } from "../../lib/adapters/llm";
import { type IdParams, type InputIssue, parseInput, parseObjectId, sendError, sendNotFound } from "../../lib/http";
import { logSkipped } from "../../lib/stored-documents";
import { sendLimitReached } from "../../lib/user-limits";
import { requireSession, sessionUserId } from "../auth/require-session";
import {
  addManualPurchase,
  addManualPurchases,
  deletePurchaseEvent,
  deletePurchaseItem,
  listPurchaseEvents,
  listPurchaseItems,
} from "./service";
import { registerReceiptPhotoRoute } from "./receipt-photo";

export type PurchaseRoutesOptions = {
  /**
   * The model client, to read receipt photos (`app.receiptReader`). Null
   * while the model or LLM_RECEIPT_PHOTOS is off, and the photo route doesn't
   * exist (404).
   */
  receiptReader: LlmClient | null;
};

export async function registerPurchaseRoutes(app: FastifyInstance, options: PurchaseRoutesOptions): Promise<void> {
  app.addHook("onRequest", requireSession);

  if (options.receiptReader) {
    registerReceiptPhotoRoute(app, options.receiptReader);
  }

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
      return sendError(reply, 400, PURCHASE_NO_ITEM_MESSAGE);
    }
    if (event === "limit-reached") {
      return sendLimitReached(reply, "purchaseEvents");
    }
    return reply.code(201).send(purchaseEventSchema.parse(event));
  });

  app.post("/bulk", async (request, reply) => {
    const body = parseInput(reply, bulkPurchaseRequestSchema, request.body);
    if (!body) {
      return reply;
    }

    // A name that names no item ("2 lbs") is refused at its row, as a single add's is, and nothing is written.
    const issues: InputIssue[] = body.entries.flatMap((entry, index) =>
      normalizeItem(entry.name) ? [] : [{ path: `entries.${index}.name`, message: PURCHASE_NO_ITEM_MESSAGE }],
    );
    if (issues.length > 0) {
      return reply.code(400).send({ message: "Invalid request", issues });
    }

    const events = await addManualPurchases(sessionUserId(request), body, (itemKey, error) =>
      request.log.error({ err: error, itemKey }, "Purchase item rebuild failed; left for the sweep"),
    );
    if (events === "limit-reached") {
      return sendLimitReached(reply, "purchaseEvents");
    }
    return reply.code(201).send(bulkPurchaseResponseSchema.parse({ events }));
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
