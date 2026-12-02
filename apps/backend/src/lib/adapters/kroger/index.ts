/**
 * KROGER_MODE → a client: `real` calls Kroger through the in-memory cache,
 * counted against the daily budgets; `fake` serves the invented catalog;
 * `off` is no client at all, and every Kroger route 404s (T3).
 */
import { withKrogerCache } from "./cache";
import type { KrogerClient, KrogerLog } from "./client";
import { FakeKrogerClient } from "./fake";
import { createRealKrogerClient } from "./real";
import { createMongoKrogerUsage } from "./usage";

export type KrogerMode = "real" | "fake" | "off";

export type KrogerSettings = {
  mode: KrogerMode;
  clientId?: string;
  clientSecret?: string;
  productsDailyBudget: number;
  locationsDailyBudget: number;
};

export function createKrogerClient(settings: KrogerSettings, log: KrogerLog): KrogerClient | null {
  switch (settings.mode) {
    case "off":
      return null;
    case "fake":
      return new FakeKrogerClient();
    case "real": {
      // The env schema refuses `real` without both; checked again so a caller that skips it fails loudly.
      if (!settings.clientId || !settings.clientSecret) {
        throw new Error("KROGER_MODE=real needs KROGER_CLIENT_ID and KROGER_CLIENT_SECRET");
      }
      const usage = createMongoKrogerUsage({
        products: settings.productsDailyBudget,
        locations: settings.locationsDailyBudget,
      });
      return withKrogerCache(
        createRealKrogerClient({ clientId: settings.clientId, clientSecret: settings.clientSecret, usage, log }),
      );
    }
  }
}

export { KrogerError, isKrogerError, type KrogerClient, type KrogerErrorKind } from "./client";
