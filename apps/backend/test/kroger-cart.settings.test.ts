import { randomBytes } from "node:crypto";
import { Writable } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  KROGER_CALLBACK_PATH,
  krogerCartSettings,
  redirectUriProblem,
  type KrogerCartEnv,
} from "../src/config/kroger-cart";

const ORIGIN = "http://localhost:5173";
/** The probe's callback, which every local .env made before T2 holds. */
const OLD_PROBE_CALLBACK = "http://localhost:3001/kroger/callback";
const LOCAL_CALLBACK = `http://localhost:3001${KROGER_CALLBACK_PATH}`;
const DEPLOYED_CALLBACK = `https://app.example.com${KROGER_CALLBACK_PATH}`;

function recorder() {
  const warnings: { fields: Record<string, unknown>; message: string }[] = [];
  return {
    warnings,
    log: { warn: (fields: Record<string, unknown>, message: string) => warnings.push({ fields, message }) },
  };
}

const input = (overrides: Partial<KrogerCartEnv>): KrogerCartEnv => ({
  mode: "real",
  tokenEncKey: undefined,
  redirectUri: undefined,
  frontendOrigin: ORIGIN,
  ...overrides,
});

describe("the callback's rule", () => {
  it("takes an absolute URL on /api/kroger/callback, on https, or http on localhost", () => {
    for (const uri of [
      DEPLOYED_CALLBACK,
      LOCAL_CALLBACK,
      `http://127.0.0.1:3101${KROGER_CALLBACK_PATH}`,
      `https://localhost${KROGER_CALLBACK_PATH}`,
    ]) {
      expect(redirectUriProblem(uri), uri).toBeNull();
    }
  });

  it("refuses anything else, the probe's old path included", () => {
    const refused: [string, RegExp][] = [
      [OLD_PROBE_CALLBACK, /path/],
      ["/api/kroger/callback", /absolute/],
      ["not a url", /absolute/],
      [`http://app.example.com${KROGER_CALLBACK_PATH}`, /https/],
      [`http://localhost.example.com${KROGER_CALLBACK_PATH}`, /https/],
      [`ftp://localhost${KROGER_CALLBACK_PATH}`, /https/],
      [`${DEPLOYED_CALLBACK}/`, /path/],
      [`${DEPLOYED_CALLBACK}?from=kroger`, /query/],
      [`${DEPLOYED_CALLBACK}#done`, /fragment/],
      [`https://user:pass@app.example.com${KROGER_CALLBACK_PATH}`, /credentials/],
    ];
    for (const [uri, reason] of refused) expect(redirectUriProblem(uri), uri).toMatch(reason);
  });
});

describe("krogerCartSettings", () => {
  const key = randomBytes(32);
  const keyText = key.toString("base64");

  it("is off with Kroger off, and warns of nothing", () => {
    const { warnings, log } = recorder();
    expect(
      krogerCartSettings(input({ mode: "off", tokenEncKey: keyText, redirectUri: LOCAL_CALLBACK }), log),
    ).toBeNull();
    expect(warnings).toEqual([]);
  });

  it("real: is on with the key and a good callback", () => {
    const { warnings, log } = recorder();
    const settings = krogerCartSettings(input({ tokenEncKey: keyText, redirectUri: DEPLOYED_CALLBACK }), log);
    expect(settings?.key.equals(key)).toBe(true);
    expect(settings?.redirectUri).toBe(DEPLOYED_CALLBACK);
    expect(warnings).toEqual([]);
  });

  it("real: is off, with a warning naming why, without the key, the callback, or with the old callback", () => {
    const cases: [Partial<KrogerCartEnv>, string[]][] = [
      [{ redirectUri: LOCAL_CALLBACK }, ["TOKEN_ENC_KEY isn't set"]],
      [{ tokenEncKey: keyText }, ["KROGER_REDIRECT_URI isn't set"]],
      [{}, ["TOKEN_ENC_KEY isn't set", "KROGER_REDIRECT_URI isn't set"]],
      [
        { tokenEncKey: keyText, redirectUri: OLD_PROBE_CALLBACK },
        [`KROGER_REDIRECT_URI: path isn't ${KROGER_CALLBACK_PATH}`],
      ],
      [{ tokenEncKey: "not-a-key", redirectUri: LOCAL_CALLBACK }, ["TOKEN_ENC_KEY isn't set"]],
    ];
    for (const [overrides, reasons] of cases) {
      const { warnings, log } = recorder();
      expect(krogerCartSettings(input(overrides), log)).toBeNull();
      expect(warnings).toEqual([
        { fields: { reasons }, message: "Kroger cart sign-in is off; carts can be built but not sent" },
      ]);
      // The value is never logged: only the setting's name and the rule it breaks.
      expect(JSON.stringify(warnings)).not.toContain(OLD_PROBE_CALLBACK);
      expect(JSON.stringify(warnings)).not.toContain(keyText);
    }
  });

  it("fake: defaults the callback to FRONTEND_ORIGIN's, and makes a random key with a warning", () => {
    const { warnings, log } = recorder();
    const made = randomBytes(32);
    const settings = krogerCartSettings(input({ mode: "fake", frontendOrigin: `${ORIGIN}/` }), log, () => made);
    expect(settings).toEqual({ key: made, redirectUri: `${ORIGIN}${KROGER_CALLBACK_PATH}` });
    expect(warnings.map((warning) => warning.message)).toEqual([
      "TOKEN_ENC_KEY isn't set; fake Kroger links last until the server restarts",
    ]);
    // Each process makes its own.
    expect(krogerCartSettings(input({ mode: "fake" }), log)!.key.equals(made)).toBe(false);
  });

  it("fake: uses a good callback and key as given, with no warning", () => {
    const { warnings, log } = recorder();
    const settings = krogerCartSettings(
      input({ mode: "fake", tokenEncKey: keyText, redirectUri: LOCAL_CALLBACK }),
      log,
    );
    expect(settings?.key.equals(key)).toBe(true);
    expect(settings?.redirectUri).toBe(LOCAL_CALLBACK);
    expect(warnings).toEqual([]);
  });

  it("fake: ignores the old callback with a warning, and uses the default", () => {
    const { warnings, log } = recorder();
    const settings = krogerCartSettings(
      input({ mode: "fake", tokenEncKey: keyText, redirectUri: OLD_PROBE_CALLBACK }),
      log,
    );
    expect(settings?.redirectUri).toBe(`${ORIGIN}${KROGER_CALLBACK_PATH}`);
    expect(warnings).toEqual([
      {
        fields: { reason: `KROGER_REDIRECT_URI: path isn't ${KROGER_CALLBACK_PATH}` },
        message: "Kroger redirect ignored in fake mode; using FRONTEND_ORIGIN's",
      },
    ]);
  });
});

/**
 * buildApp reads the environment when env.ts loads, so each case loads the
 * app afresh with its own variables. No Mongo: nothing here reads the
 * database, and a route that doesn't exist is refused before any session is.
 */
describe("startup with the environment's settings", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function boot(variables: Record<string, string>) {
    vi.resetModules();
    for (const [name, value] of Object.entries(variables)) vi.stubEnv(name, value);
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        lines.push(chunk.toString());
        callback();
      },
    });
    const { buildApp } = await import("../src/app");
    const app = buildApp({ logger: { level: "warn", stream } });
    await app.ready();
    const messages = lines.map((line) => (JSON.parse(line) as { msg: string }).msg);
    return { app, messages, output: lines.join("\n") };
  }

  const real = { KROGER_MODE: "real", KROGER_CLIENT_ID: "an-id", KROGER_CLIENT_SECRET: "a-secret" };

  it("real without the key and callback: starts, warns, and has no cart sign-in or its routes", async () => {
    const { app, messages } = await boot({ ...real, TOKEN_ENC_KEY: "", KROGER_REDIRECT_URI: "" });
    try {
      expect(app.kroger).not.toBeNull();
      expect(app.krogerUser).toBeNull();
      expect(app.krogerConnections).toBeNull();
      expect(messages).toContain("Kroger cart sign-in is off; carts can be built but not sent");
      for (const url of [
        "/api/kroger/connection",
        "/api/kroger/callback?code=a&state=b",
        "/api/kroger/fake-sign-in?state=b",
      ]) {
        expect((await app.inject({ method: "GET", url })).statusCode, url).toBe(404);
      }
    } finally {
      await app.close();
    }
  });

  it("real with the probe's old callback: starts, warns, and the sign-in is off", async () => {
    const key = randomBytes(32).toString("base64");
    const { app, messages, output } = await boot({
      ...real,
      TOKEN_ENC_KEY: key,
      KROGER_REDIRECT_URI: OLD_PROBE_CALLBACK,
    });
    try {
      expect(app.krogerConnections).toBeNull();
      expect(messages).toContain("Kroger cart sign-in is off; carts can be built but not sent");
      expect(output).not.toContain(key);
    } finally {
      await app.close();
    }
  });

  it("real with both: the sign-in is on, with the real client and no fake page", async () => {
    const key = randomBytes(32).toString("base64");
    const { app, messages } = await boot({ ...real, TOKEN_ENC_KEY: key, KROGER_REDIRECT_URI: LOCAL_CALLBACK });
    try {
      expect(app.krogerConnections).not.toBeNull();
      expect(app.krogerUser).not.toBeNull();
      expect(app.krogerUser!.constructor.name).not.toBe("FakeKrogerUserClient");
      expect(messages).toEqual([]);
      expect((await app.inject({ method: "GET", url: "/api/kroger/fake-sign-in?state=b" })).statusCode).toBe(404);
      // The callback exists, and with no session lands back in the app.
      const callback = await app.inject({ method: "GET", url: "/api/kroger/callback?code=a&state=b" });
      expect(callback.statusCode).toBe(302);
    } finally {
      await app.close();
    }
  });

  it("fake with the probe's old callback: warns that it's ignored, and the sign-in is on", async () => {
    const { app, messages } = await boot({
      KROGER_MODE: "fake",
      TOKEN_ENC_KEY: "",
      KROGER_REDIRECT_URI: OLD_PROBE_CALLBACK,
    });
    try {
      expect(app.krogerConnections).not.toBeNull();
      expect(app.krogerUser!.constructor.name).toBe("FakeKrogerUserClient");
      expect(messages).toEqual([
        "Kroger redirect ignored in fake mode; using FRONTEND_ORIGIN's",
        "TOKEN_ENC_KEY isn't set; fake Kroger links last until the server restarts",
      ]);
      const page = await app.inject({ method: "GET", url: "/api/kroger/fake-sign-in?state=unknown" });
      expect(page.statusCode).toBe(404);
      expect(page.headers["content-type"]).toMatch(/^text\/html/);
    } finally {
      await app.close();
    }
  });
});
