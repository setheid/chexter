import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as ServiceWorkerModule from "../src/lib/serviceWorker";

/** A stand-in for a ServiceWorker: something with states and a postMessage. */
function fakeWorker() {
  const worker = Object.assign(new EventTarget(), { postMessage: vi.fn() });
  return worker;
}
type FakeWorker = ReturnType<typeof fakeWorker>;

/** A stand-in for a ServiceWorkerRegistration whose workers a test moves by hand, as the browser would. */
function fakeRegistration({ active = null as FakeWorker | null } = {}) {
  const events = new EventTarget();
  return {
    active,
    waiting: null as FakeWorker | null,
    installing: null as FakeWorker | null,
    update: vi.fn(() => Promise.resolve()),
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    /** The browser found a new sw.js and started installing it. */
    startInstall(worker: FakeWorker) {
      this.installing = worker;
      events.dispatchEvent(new Event("updatefound"));
    },
    /** The installing worker finished installing; with an active worker, it now waits. */
    finishInstall(worker: FakeWorker) {
      this.installing = null;
      this.waiting = worker;
      worker.dispatchEvent(new Event("statechange"));
    },
    /** The waiting worker took over (a Reload, or it skipped waiting by itself). */
    activate(worker: FakeWorker) {
      this.waiting = null;
      this.active = worker;
      worker.dispatchEvent(new Event("statechange"));
    },
    /** The installing worker failed (or was replaced). */
    failInstall(worker: FakeWorker) {
      this.installing = null;
      worker.dispatchEvent(new Event("statechange"));
    },
  };
}
type FakeRegistration = ReturnType<typeof fakeRegistration>;

/** A stand-in for navigator.serviceWorker. `controlled`: whether a worker controls the page at start. */
function fakeContainer({ controlled = true } = {}) {
  const events = new EventTarget();
  return {
    controller: controlled ? fakeWorker() : null,
    getRegistration: vi.fn((): Promise<unknown> => Promise.resolve({})),
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    /** A worker took control of the page. */
    takeControl(worker: FakeWorker = fakeWorker()) {
      this.controller = worker;
      events.dispatchEvent(new Event("controllerchange"));
    },
  };
}
type FakeContainer = ReturnType<typeof fakeContainer>;

// The update flag lives in module state, so each test gets a fresh module.
let sw: typeof ServiceWorkerModule;
let stops: Array<() => void>;

beforeEach(async () => {
  vi.resetModules();
  sw = await import("../src/lib/serviceWorker");
  stops = [];
  localStorage.clear();
});

afterEach(() => {
  for (const stop of stops) stop();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  Reflect.deleteProperty(document, "readyState");
  Reflect.deleteProperty(document, "visibilityState");
  Reflect.deleteProperty(navigator, "serviceWorker");
});

/** Starts watching `registration`, and stops when the test ends, so no listener or timer outlives it. */
function watch(registration: FakeRegistration, container: FakeContainer = fakeContainer()) {
  stops.push(
    sw.watchForUpdates(
      registration as unknown as ServiceWorkerModule.RegistrationLike,
      container as unknown as ServiceWorkerModule.ContainerLike,
    ),
  );
}

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
}

describe("watchForUpdates", () => {
  it("reports no update while only the active worker is there", () => {
    watch(fakeRegistration({ active: fakeWorker() }));
    expect(sw.isUpdateWaiting()).toBe(false);
  });

  it("reports a worker already waiting from an earlier visit", () => {
    const registration = fakeRegistration({ active: fakeWorker() });
    registration.waiting = fakeWorker();
    watch(registration);
    expect(sw.isUpdateWaiting()).toBe(true);
  });

  it("doesn't count the first install, which has no active worker to wait behind", () => {
    const registration = fakeRegistration();
    watch(registration);
    const worker = fakeWorker();
    registration.startInstall(worker);
    registration.finishInstall(worker);
    expect(sw.isUpdateWaiting()).toBe(false);
  });

  it("marks an update when a new worker finishes installing, and tells each subscriber once", () => {
    const registration = fakeRegistration({ active: fakeWorker() });
    const listener = vi.fn();
    sw.subscribeToUpdate(listener);
    watch(registration);

    const worker = fakeWorker();
    registration.startInstall(worker);
    expect(sw.isUpdateWaiting()).toBe(false);
    registration.finishInstall(worker);
    worker.dispatchEvent(new Event("statechange"));
    expect(sw.isUpdateWaiting()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("follows a worker that was already installing when the page loaded (another tab's update)", () => {
    const registration = fakeRegistration({ active: fakeWorker() });
    const worker = fakeWorker();
    registration.installing = worker;
    watch(registration);
    registration.finishInstall(worker);
    expect(sw.isUpdateWaiting()).toBe(true);
  });

  it("still sees a later update after an install fails", () => {
    const registration = fakeRegistration({ active: fakeWorker() });
    watch(registration);

    const failed = fakeWorker();
    registration.startInstall(failed);
    registration.failInstall(failed);
    expect(sw.isUpdateWaiting()).toBe(false);

    const next = fakeWorker();
    registration.startInstall(next);
    registration.finishInstall(next);
    expect(sw.isUpdateWaiting()).toBe(true);
  });

  it("looks again after each check, without needing an event", async () => {
    vi.useFakeTimers();
    const registration = fakeRegistration({ active: fakeWorker() });
    watch(registration);

    registration.update.mockImplementation(() => {
      registration.waiting = fakeWorker();
      return Promise.resolve();
    });
    await vi.advanceTimersByTimeAsync(sw.UPDATE_CHECK_INTERVAL_MS);
    expect(sw.isUpdateWaiting()).toBe(true);
  });

  it("looks at the registration when the page becomes visible, even within the check gap", () => {
    const registration = fakeRegistration({ active: fakeWorker() });
    watch(registration);
    registration.waiting = fakeWorker();
    setVisibility("visible");
    expect(sw.isUpdateWaiting()).toBe(true);
    expect(registration.update).not.toHaveBeenCalled();
  });

  it("stops telling a subscriber that unsubscribed", () => {
    const registration = fakeRegistration({ active: fakeWorker() });
    const listener = vi.fn();
    const unsubscribe = sw.subscribeToUpdate(listener);
    watch(registration);
    unsubscribe();
    registration.waiting = fakeWorker();
    setVisibility("visible");
    expect(listener).not.toHaveBeenCalled();
  });

  it("checks for a new worker every hour", () => {
    vi.useFakeTimers();
    const registration = fakeRegistration({ active: fakeWorker() });
    watch(registration);
    expect(registration.update).not.toHaveBeenCalled();

    vi.advanceTimersByTime(sw.UPDATE_CHECK_INTERVAL_MS - 1);
    expect(registration.update).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(registration.update).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(sw.UPDATE_CHECK_INTERVAL_MS);
    expect(registration.update).toHaveBeenCalledTimes(2);
  });

  it("checks when the page becomes visible, but not within the gap of the last check, nor when hidden", () => {
    vi.useFakeTimers();
    const registration = fakeRegistration({ active: fakeWorker() });
    watch(registration);

    // Registering was the last check.
    setVisibility("visible");
    expect(registration.update).not.toHaveBeenCalled();

    vi.advanceTimersByTime(sw.VISIBLE_CHECK_MIN_GAP_MS);
    setVisibility("hidden");
    expect(registration.update).not.toHaveBeenCalled();
    setVisibility("visible");
    expect(registration.update).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(sw.VISIBLE_CHECK_MIN_GAP_MS - 1);
    setVisibility("visible");
    expect(registration.update).toHaveBeenCalledTimes(1);
  });

  it("ignores a failed check (offline)", async () => {
    vi.useFakeTimers();
    const registration = fakeRegistration({ active: fakeWorker() });
    registration.update.mockRejectedValue(new TypeError("Failed to fetch"));
    watch(registration);
    // An unhandled rejection would fail the run.
    await vi.advanceTimersByTimeAsync(sw.UPDATE_CHECK_INTERVAL_MS);
    expect(registration.update).toHaveBeenCalledTimes(1);
    expect(sw.isUpdateWaiting()).toBe(false);
  });

  it("stops checking and listening once stopped", () => {
    vi.useFakeTimers();
    const registration = fakeRegistration({ active: fakeWorker() });
    sw.watchForUpdates(
      registration as unknown as ServiceWorkerModule.RegistrationLike,
      fakeContainer() as unknown as ServiceWorkerModule.ContainerLike,
    )();

    vi.advanceTimersByTime(sw.UPDATE_CHECK_INTERVAL_MS);
    setVisibility("visible");
    expect(registration.update).not.toHaveBeenCalled();
    const worker = fakeWorker();
    registration.startInstall(worker);
    registration.finishInstall(worker);
    expect(sw.isUpdateWaiting()).toBe(false);
  });
});

describe("watchForUpdates: workers that come and go", () => {
  it("drops the bar when a waiting worker activates by itself (the kill switch skips waiting)", () => {
    const registration = fakeRegistration({ active: fakeWorker() });
    const listener = vi.fn();
    sw.subscribeToUpdate(listener);
    // Uncontrolled (a Shift+Reload), so no controllerchange reaches this page.
    watch(registration, fakeContainer({ controlled: false }));

    const killSwitch = fakeWorker();
    registration.startInstall(killSwitch);
    registration.finishInstall(killSwitch);
    expect(sw.isUpdateWaiting()).toBe(true);
    registration.activate(killSwitch);
    expect(sw.isUpdateWaiting()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("follows a worker already waiting at load until it activates", () => {
    const registration = fakeRegistration({ active: fakeWorker() });
    const waiting = fakeWorker();
    registration.waiting = waiting;
    watch(registration, fakeContainer({ controlled: false }));
    expect(sw.isUpdateWaiting()).toBe(true);
    registration.activate(waiting);
    expect(sw.isUpdateWaiting()).toBe(false);
  });

  it("keeps the bar on a page whose worker another tab's Reload replaced", () => {
    const registration = fakeRegistration({ active: fakeWorker() });
    const container = fakeContainer();
    watch(registration, container);

    const next = fakeWorker();
    registration.startInstall(next);
    registration.finishInstall(next);
    registration.activate(next);
    container.takeControl(next);
    expect(sw.isUpdateWaiting()).toBe(true);
  });

  it("shows the bar when a new worker takes over the page without this page seeing it wait", () => {
    const container = fakeContainer();
    watch(fakeRegistration({ active: fakeWorker() }), container);
    container.takeControl();
    expect(sw.isUpdateWaiting()).toBe(true);
  });

  it("doesn't count the first install taking control of an uncontrolled page", () => {
    const container = fakeContainer({ controlled: false });
    watch(fakeRegistration(), container);
    container.takeControl();
    expect(sw.isUpdateWaiting()).toBe(false);
  });

  it("stops listening to the workers it watched once stopped", () => {
    const registration = fakeRegistration({ active: fakeWorker() });
    const worker = fakeWorker();
    registration.installing = worker;
    sw.watchForUpdates(
      registration as unknown as ServiceWorkerModule.RegistrationLike,
      fakeContainer() as unknown as ServiceWorkerModule.ContainerLike,
    )();
    registration.finishInstall(worker);
    expect(sw.isUpdateWaiting()).toBe(false);
  });
});

describe("watchForUpdates: one set of checks across tabs", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it("records each check where other tabs can read it", () => {
    watch(fakeRegistration({ active: fakeWorker() }));
    expect(localStorage.getItem(sw.LAST_CHECK_KEY)).toBe(String(Date.now()));
    vi.advanceTimersByTime(sw.UPDATE_CHECK_INTERVAL_MS);
    expect(localStorage.getItem(sw.LAST_CHECK_KEY)).toBe(String(Date.now()));
  });

  it("skips the hourly check when another tab checked in the last half hour", () => {
    const registration = fakeRegistration({ active: fakeWorker() });
    watch(registration);
    vi.advanceTimersByTime(sw.UPDATE_CHECK_INTERVAL_MS - 1);
    localStorage.setItem(sw.LAST_CHECK_KEY, String(Date.now()));
    vi.advanceTimersByTime(1);
    expect(registration.update).not.toHaveBeenCalled();
    vi.advanceTimersByTime(sw.UPDATE_CHECK_INTERVAL_MS);
    expect(registration.update).toHaveBeenCalledTimes(1);
  });

  it("skips the visible check when another tab checked within the gap", () => {
    const registration = fakeRegistration({ active: fakeWorker() });
    watch(registration);
    vi.advanceTimersByTime(sw.VISIBLE_CHECK_MIN_GAP_MS);
    localStorage.setItem(sw.LAST_CHECK_KEY, String(Date.now() - 1));
    setVisibility("visible");
    expect(registration.update).not.toHaveBeenCalled();
  });

  it("two tabs make one hourly check between them", () => {
    const first = fakeRegistration({ active: fakeWorker() });
    const second = fakeRegistration({ active: fakeWorker() });
    watch(first);
    vi.advanceTimersByTime(sw.UPDATE_CHECK_INTERVAL_MS / 4);
    watch(second);
    vi.advanceTimersByTime(4 * sw.UPDATE_CHECK_INTERVAL_MS);
    expect(first.update.mock.calls.length + second.update.mock.calls.length).toBe(4);
  });

  it("spaces its own checks when localStorage can't be used", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("Blocked", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Blocked", "SecurityError");
    });
    const registration = fakeRegistration({ active: fakeWorker() });
    watch(registration);
    setVisibility("visible");
    expect(registration.update).not.toHaveBeenCalled();
    vi.advanceTimersByTime(sw.UPDATE_CHECK_INTERVAL_MS);
    expect(registration.update).toHaveBeenCalledTimes(1);
  });

  it("stops checking once the registration is gone (the kill switch unregistered it)", async () => {
    const registration = fakeRegistration({ active: fakeWorker() });
    registration.update.mockRejectedValue(new TypeError("No registration"));
    const container = fakeContainer();
    container.getRegistration.mockResolvedValue(undefined);
    watch(registration, container);

    await vi.advanceTimersByTimeAsync(sw.UPDATE_CHECK_INTERVAL_MS);
    expect(registration.update).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(sw.UPDATE_CHECK_INTERVAL_MS);
    setVisibility("visible");
    expect(registration.update).toHaveBeenCalledTimes(1);
  });

  it("keeps checking after a failed check while the registration is still there", async () => {
    const registration = fakeRegistration({ active: fakeWorker() });
    registration.update.mockRejectedValue(new TypeError("Failed to fetch"));
    watch(registration);
    await vi.advanceTimersByTimeAsync(2 * sw.UPDATE_CHECK_INTERVAL_MS);
    expect(registration.update).toHaveBeenCalledTimes(2);
  });
});

describe("registerServiceWorker", () => {
  function stubServiceWorker(register: () => Promise<unknown>) {
    const fake = { register: vi.fn(register) };
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: fake });
    return fake;
  }

  function setReadyState(state: DocumentReadyState) {
    Object.defineProperty(document, "readyState", { configurable: true, get: () => state });
  }

  // Never settles, so no watcher starts and outlives the test.
  const pending = () => new Promise<never>(() => undefined);

  it("does nothing outside a production build", () => {
    const fake = stubServiceWorker(pending);
    sw.registerServiceWorker();
    window.dispatchEvent(new Event("load"));
    expect(fake.register).not.toHaveBeenCalled();
  });

  it("waits for the page's load event, then registers /sw.js past the HTTP cache", () => {
    vi.stubEnv("PROD", true);
    const fake = stubServiceWorker(pending);
    setReadyState("interactive");

    sw.registerServiceWorker();
    expect(fake.register).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("load"));
    window.dispatchEvent(new Event("load"));
    expect(fake.register).toHaveBeenCalledTimes(1);
    expect(fake.register).toHaveBeenCalledWith("/sw.js", { scope: "/", updateViaCache: "none" });
  });

  it("registers straight away when the page has already loaded", () => {
    vi.stubEnv("PROD", true);
    const fake = stubServiceWorker(pending);
    setReadyState("complete");
    sw.registerServiceWorker();
    expect(fake.register).toHaveBeenCalledTimes(1);
  });

  it("logs a failed registration; the app carries on without a worker", async () => {
    vi.stubEnv("PROD", true);
    const error = new Error("blocked");
    stubServiceWorker(() => Promise.reject(error));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    setReadyState("complete");
    sw.registerServiceWorker();
    await vi.waitFor(() => expect(consoleError).toHaveBeenCalledWith("Service worker registration failed", error));
  });
});

describe("applyUpdate", () => {
  // So the reload fallback's timer can't fire after a test ends.
  beforeEach(() => {
    vi.useFakeTimers();
  });

  function container(waiting: { postMessage: (message: unknown) => void } | null) {
    const listeners: Array<{ type: string; listener: () => void; options: unknown }> = [];
    return {
      listeners,
      getRegistration: vi.fn(() =>
        Promise.resolve(waiting ? ({ waiting } as unknown as ServiceWorkerRegistration) : undefined),
      ),
      addEventListener: vi.fn((type: string, listener: () => void, options: unknown) => {
        listeners.push({ type, listener, options });
      }),
    };
  }

  it("asks the waiting worker to take over, and reloads once it controls the page", async () => {
    const waiting = { postMessage: vi.fn() };
    const fake = container(waiting);
    const reload = vi.fn();

    await sw.applyUpdate(fake, reload);
    expect(waiting.postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" });
    expect(reload).not.toHaveBeenCalled();

    expect(fake.listeners.map(({ type, options }) => ({ type, options }))).toEqual([
      { type: "controllerchange", options: { once: true } },
    ]);
    fake.listeners[0].listener();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("reloads straight away when no worker is waiting (another tab already took the update)", async () => {
    const fake = container(null);
    const reload = vi.fn();
    await sw.applyUpdate(fake, reload);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(fake.addEventListener).not.toHaveBeenCalled();
  });

  it("reloads anyway if the worker never takes control, and only once", async () => {
    const fake = container({ postMessage: vi.fn() });
    const reload = vi.fn();
    await sw.applyUpdate(fake, reload);

    vi.advanceTimersByTime(sw.APPLY_UPDATE_TIMEOUT_MS - 1);
    expect(reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(reload).toHaveBeenCalledTimes(1);
    // A late controllerchange doesn't reload a second time.
    fake.listeners[0].listener();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("does the work once when pressed twice", async () => {
    const waiting = { postMessage: vi.fn() };
    const fake = container(waiting);
    const reload = vi.fn();
    await Promise.all([sw.applyUpdate(fake, reload), sw.applyUpdate(fake, reload)]);
    expect(fake.getRegistration).toHaveBeenCalledTimes(1);
    expect(waiting.postMessage).toHaveBeenCalledTimes(1);
    expect(fake.listeners).toHaveLength(1);
  });

  it("tries again on a later press if the reload didn't happen (a cancelled beforeunload)", async () => {
    const fake = container(null);
    const reload = vi.fn();
    await sw.applyUpdate(fake, reload);
    await sw.applyUpdate(fake, reload);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("tries again after a reload that followed the worker taking over", async () => {
    const waiting = { postMessage: vi.fn() };
    const fake = container(waiting);
    const reload = vi.fn();
    await sw.applyUpdate(fake, reload);
    fake.listeners[0].listener();
    expect(reload).toHaveBeenCalledTimes(1);
    await sw.applyUpdate(fake, reload);
    expect(fake.getRegistration).toHaveBeenCalledTimes(2);
  });

  it("reloads, and doesn't reject, when the registration can't be read", async () => {
    const fake = container(null);
    fake.getRegistration.mockRejectedValue(new DOMException("Storage unavailable", "SecurityError"));
    const reload = vi.fn();
    await expect(sw.applyUpdate(fake, reload)).resolves.toBeUndefined();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("setServiceWorkerSession", () => {
  const signedIn = {
    authenticated: true as const,
    user: { id: "u1", email: "ada@example.com", displayName: "Ada", role: "member" as const },
    expiresAt: "2026-12-01T00:00:00.000Z",
    features: { kroger: false, llm: false, receiptPhotos: false, krogerCart: false },
  };

  /** A controller that answers a SESSION message on the port it was sent, as src/sw.ts does. */
  function answeringController() {
    return {
      postMessage: vi.fn((_message: unknown, ports: MessagePort[]) => {
        ports[0]?.postMessage({ type: "SESSION_APPLIED" });
      }),
    };
  }

  it("resolves at once when no worker controls the page", async () => {
    await expect(sw.setServiceWorkerSession(signedIn, { controller: null })).resolves.toBeUndefined();
  });

  it("sends the session to the controlling worker and resolves on its reply", async () => {
    const controller = answeringController();
    await sw.setServiceWorkerSession(signedIn, { controller } as unknown as ServiceWorkerContainer);

    expect(controller.postMessage).toHaveBeenCalledWith({ type: "SESSION", session: signedIn }, [
      expect.any(MessagePort),
    ]);
  });

  it("goes on without a reply after a second (a broken worker, or one from an older build)", async () => {
    vi.useFakeTimers();
    const controller = { postMessage: vi.fn() };
    let settled = false;
    void sw
      .setServiceWorkerSession(signedIn, { controller } as unknown as ServiceWorkerContainer)
      .then(() => (settled = true));

    await vi.advanceTimersByTimeAsync(sw.SESSION_REPLY_TIMEOUT_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
  });

  it("resolves when posting throws", async () => {
    const controller = {
      postMessage: vi.fn(() => {
        throw new Error("gone");
      }),
    };
    await expect(
      sw.setServiceWorkerSession(signedIn, { controller } as unknown as ServiceWorkerContainer),
    ).resolves.toBeUndefined();
  });
});
