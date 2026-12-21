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
import type { KrogerUserClient, KrogerUserLog } from "./user-client";
import { FakeKrogerUserClient } from "./user-fake";
import { createRealKrogerUserClient } from "./user-real";

export type KrogerMode = "real" | "fake" | "off";

export type KrogerSettings = {
  mode: KrogerMode;
  clientId?: string;
  clientSecret?: string;
  productsDailyBudget: number;
  locationsDailyBudget: number;
  /** For the user client's cart calls (Phase 7 T2); the app's client makes none. */
  cartDailyBudget: number;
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
        cart: settings.cartDailyBudget,
      });
      return withKrogerCache(
        createRealKrogerClient({ clientId: settings.clientId, clientSecret: settings.clientSecret, usage, log }),
      );
    }
  }
}

/**
 * KROGER_MODE → a user client (Phase 7 T2), as for the app's client above:
 * `real` calls Kroger, counted against the same daily budgets; `fake` signs
 * in on its own page and keeps carts in memory; `off` is none. Whether the
 * cart sign-in is on at all also needs its settings (config/kroger-cart.ts).
 */
export function createKrogerUserClient(settings: KrogerSettings, log: KrogerUserLog): KrogerUserClient | null {
  switch (settings.mode) {
    case "off":
      return null;
    case "fake":
      // No history: nothing in the app reads it, and a long-running dev or e2e server would keep every call.
      return new FakeKrogerUserClient({ keepHistory: false });
    case "real": {
      if (!settings.clientId || !settings.clientSecret) {
        throw new Error("KROGER_MODE=real needs KROGER_CLIENT_ID and KROGER_CLIENT_SECRET");
      }
      const usage = createMongoKrogerUsage({
        products: settings.productsDailyBudget,
        locations: settings.locationsDailyBudget,
        cart: settings.cartDailyBudget,
      });
      return createRealKrogerUserClient({
        clientId: settings.clientId,
        clientSecret: settings.clientSecret,
        usage,
        log,
      });
    }
  }
}

export { KrogerError, isKrogerError, type KrogerClient, type KrogerErrorKind } from "./client";
export {
  cartItemProblem,
  isKrogerAuthError,
  KrogerAuthError,
  type CartAddOutcome,
  type CartItem,
  type KrogerAuthErrorKind,
  type KrogerUserClient,
  type KrogerUserLog,
  type KrogerUserTokens,
} from "./user-client";
export { FakeKrogerUserClient } from "./user-fake";
