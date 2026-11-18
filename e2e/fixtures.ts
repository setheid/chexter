import { createHash } from "node:crypto";

import {
  test as base,
  expect,
  type APIRequestContext,
  type BrowserContext,
  type BrowserContextOptions,
  type Page,
} from "@playwright/test";

import { ADMIN_STORAGE_STATE, ORIGIN } from "./env";

export { expect };

/** The password every e2e-made member signs up with. */
export const MEMBER_PASSWORD = "correct horse battery staple";

/** The fields of the API's responses the specs use. */
export type Bucket = { id: string; name: string; color: string };
export type Todo = {
  id: string;
  title: string;
  notes: string | null;
  bucketId: string | null;
  isFlagged: boolean;
  status: string;
};
export type CreatedInvite = { id: string; url: string; expiresAt: string };

/**
 * Arrange data through the real API instead of the UI. Wraps a request
 * context that carries a session (a browser context's `request`, or the admin
 * one from the `api` fixture) and adds the Origin header the backend's CSRF
 * check requires on every non-GET request.
 */
export class Api {
  constructor(readonly request: APIRequestContext) {}

  private async send<T>(method: string, url: string, data?: unknown): Promise<T> {
    const response = await this.request.fetch(url, { method, data, headers: { Origin: ORIGIN } });
    if (!response.ok()) {
      throw new Error(`${method} ${url} failed: ${response.status()} ${await response.text()}`);
    }
    return (response.status() === 204 ? undefined : await response.json()) as T;
  }

  createBucket(name: string, color = "#06B6D4"): Promise<Bucket> {
    return this.send("POST", "/api/buckets", { name, color });
  }

  async listBuckets(): Promise<Bucket[]> {
    return (await this.send<{ buckets: Bucket[] }>("GET", "/api/buckets")).buckets;
  }

  createTodo(input: {
    title: string;
    notes?: string | null;
    bucketId?: string | null;
    /** ISO datetime. */
    dueDate?: string | null;
    isFlagged?: boolean;
  }): Promise<Todo> {
    return this.send("POST", "/api/todos", { bucketId: null, dueDate: null, ...input });
  }

  flagTodo(id: string, isFlagged = true): Promise<Todo> {
    return this.send("PATCH", `/api/todos/${id}`, { isFlagged });
  }

  completeTodo(id: string): Promise<Todo> {
    return this.send("PATCH", `/api/todos/${id}`, { status: "completed" });
  }

  async listTodos(): Promise<Todo[]> {
    return (await this.send<{ todos: Todo[] }>("GET", "/api/todos")).todos;
  }

  reorderTodos(orderedIds: string[]): Promise<void> {
    return this.send("POST", "/api/todos/reorder", { orderedIds });
  }

  createInvite(): Promise<CreatedInvite> {
    return this.send("POST", "/api/invites");
  }
}

/**
 * The key that moves focus to the next control, every control included.
 * WebKit's Tab, like Safari's by default, skips buttons and links and stops
 * only on text fields; Option+Tab stops on everything. Pass `shift` for the
 * previous control.
 */
export function tabKey(page: Page, { shift = false } = {}): string {
  const tab = shift ? "Shift+Tab" : "Tab";
  return page.context().browser()?.browserType().name() === "webkit" ? `Alt+${tab}` : tab;
}

/** The token from an invite URL's `#invite=` fragment. */
export function inviteTokenFrom(url: string): string {
  const token = new URLSearchParams(new URL(url).hash.slice(1)).get("invite");
  if (!token) {
    throw new Error(`No invite token in ${url}`);
  }
  return token;
}

export type Member = { page: Page; api: Api; email: string; displayName: string };

type Fixtures = {
  /** Opens a browser context with the project's device settings; closed after the test. */
  newContext: (options?: BrowserContextOptions) => Promise<BrowserContext>;
  /** A page signed in as the seeded admin. */
  adminPage: Page;
  /** The API as the seeded admin. */
  api: Api;
  /**
   * A new member: the admin creates an invite through the API and the member
   * signs up through the API, in a fresh context. Each one costs an invite and
   * a signup against the 10-per-minute limits, so use it only where a spec
   * needs a second account.
   */
  freshMember: Member;
  /** A name unique to this test and project, e.g. `unique("Bucket")` → "Bucket 3f9a1c2e-1". */
  unique: (label: string) => string;
};

export const test = base.extend<Fixtures>({
  newContext: async (
    { browser, viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, baseURL, locale, timezoneId },
    use,
  ) => {
    const contexts: BrowserContext[] = [];
    await use(async (options = {}) => {
      const context = await browser.newContext({
        viewport,
        userAgent,
        deviceScaleFactor,
        isMobile,
        hasTouch,
        baseURL,
        locale,
        timezoneId,
        ...options,
      });
      contexts.push(context);
      return context;
    });
    await Promise.all(contexts.map((context) => context.close()));
  },

  adminPage: async ({ newContext }, use) => {
    const context = await newContext({ storageState: ADMIN_STORAGE_STATE });
    await use(await context.newPage());
  },

  api: async ({ playwright, baseURL }, use) => {
    const request = await playwright.request.newContext({ baseURL, storageState: ADMIN_STORAGE_STATE });
    await use(new Api(request));
    await request.dispose();
  },

  freshMember: async ({ api, newContext, unique }, use) => {
    const invite = await api.createInvite();
    const context = await newContext();
    const email = `${unique("member").replace(/\W+/g, "-")}@example.com`;
    const displayName = unique("Member");
    const response = await context.request.post("/api/auth/signup", {
      headers: { Origin: ORIGIN },
      data: { inviteToken: inviteTokenFrom(invite.url), email, displayName, password: MEMBER_PASSWORD },
    });
    if (!response.ok()) {
      throw new Error(`Signup failed: ${response.status()} ${await response.text()}`);
    }
    await use({ page: await context.newPage(), api: new Api(context.request), email, displayName });
  },

  // Playwright requires the first argument to be a destructuring pattern, even an empty one.
  unique: async ({}, use, testInfo) => {
    // testId is unique per test and project; hash it to keep names short.
    const id = createHash("sha1").update(`${testInfo.testId}:${testInfo.retry}`).digest("hex").slice(0, 8);
    let count = 0;
    await use((label) => `${label} ${id}-${++count}`);
  },
});
