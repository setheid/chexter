import type { FastifyInstance } from "fastify";

import {
  itemSettingSchema,
  listItemSettingsResponseSchema,
  updateItemSettingRequestSchema,
} from "@todo-app/shared/item-settings";

import { parseInput, type InputIssue } from "../../lib/http";
import { logSkipped } from "../../lib/stored-documents";
import { sendLimitReached } from "../../lib/user-limits";
import { requireSession, sessionUserId } from "../auth/require-session";
import { listItemSettings, updateItemSetting } from "./service";

export async function registerItemRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("onRequest", requireSession);

  app.get("/", async (request, reply) => {
    const settings = await listItemSettings(sessionUserId(request), logSkipped(request));
    return reply.send(listItemSettingsResponseSchema.parse({ settings }));
  });

  app.patch("/", async (request, reply) => {
    const body = parseInput(reply, updateItemSettingRequestSchema, request.body);
    if (!body) {
      return reply;
    }

    const result = await updateItemSetting(sessionUserId(request), body);
    if (result === "limit-reached") {
      return sendLimitReached(reply, "itemSettings");
    }
    if ("error" in result) {
      // The same shape parseInput gives, so a form shows either on its field.
      const issues: InputIssue[] = [{ path: result.path, message: result.message }];
      return reply.code(400).send({ message: "Invalid request", issues });
    }
    return reply.send(itemSettingSchema.parse(result));
  });
}
