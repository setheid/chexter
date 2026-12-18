import type { FastifyInstance } from "fastify";

import {
  itemSettingSchema,
  listItemSettingsResponseSchema,
  updateItemSettingRequestSchema,
} from "@todo-app/shared/item-settings";

import type { LlmClient } from "../../lib/adapters/llm";
import { parseInput, sendFieldRefusal } from "../../lib/http";
import { logSkipped } from "../../lib/stored-documents";
import { sendLimitReached } from "../../lib/user-limits";
import { requireSession, sessionUserId } from "../auth/require-session";
import { registerCombineSuggestionsRoute } from "./combine-suggestions";
import { listItemSettings, updateItemSetting } from "./service";

export type ItemRoutesOptions = {
  /**
   * The model client, to suggest items to combine (Phase 6 T7). Null while
   * the model is off, and the suggestions route doesn't exist (404).
   */
  combines: LlmClient | null;
};

export async function registerItemRoutes(app: FastifyInstance, options: ItemRoutesOptions): Promise<void> {
  app.addHook("onRequest", requireSession);

  if (options.combines) {
    registerCombineSuggestionsRoute(app, options.combines);
  }

  app.get("/", async (request, reply) => {
    const settings = await listItemSettings(sessionUserId(request), logSkipped(request));
    return reply.send(listItemSettingsResponseSchema.parse({ settings }));
  });

  app.patch("/", async (request, reply) => {
    const body = parseInput(reply, updateItemSettingRequestSchema, request.body);
    if (!body) {
      return reply;
    }

    const result = await updateItemSetting(sessionUserId(request), body, request.log);
    if (result === "limit-reached") {
      return sendLimitReached(reply, "itemSettings");
    }
    if ("error" in result) {
      return sendFieldRefusal(reply, result);
    }
    return reply.send(itemSettingSchema.parse(result));
  });
}
