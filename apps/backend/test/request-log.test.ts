import { describe, expect, it } from "vitest";

import { loggedUrl, loggerOptions, QUIET_UNMATCHED_URL } from "../src/lib/request-log";

function request(url: string, pattern?: string) {
  return { url, routeOptions: { url: pattern } } as Parameters<typeof loggedUrl>[0];
}

describe("loggedUrl", () => {
  it("logs the Kroger and recipe-deals routes by pattern, with no query string", () => {
    expect(loggedUrl(request("/api/kroger/stores?zip=00001", "/api/kroger/stores"))).toBe("/api/kroger/stores");
    expect(loggedUrl(request("/api/kroger/products/00000001", "/api/kroger/products/:id"))).toBe(
      "/api/kroger/products/:id",
    );
    expect(loggedUrl(request("/api/recipe-deals", "/api/recipe-deals"))).toBe("/api/recipe-deals");
  });

  it("hides the URL of one that matched no route, however it's spelled", () => {
    for (const url of [
      "/api/kroger/stores?zip=00001",
      "/api/kroger",
      "/API/Kroger/stores/00000001",
      "//api//kroger/stores/00000001",
      "/api/%6Broger/stores/00000001",
      "/api/recipe-deals?x=1",
      "/api/kroger/%E0%A4%A",
      "/api/%6Broger/%E0%A4%A?zip=00001",
      "/api/%6b%72oger/stores%ZZ?zip=00001",
    ]) {
      expect(loggedUrl(request(url)), url).toBe(QUIET_UNMATCHED_URL);
    }
  });

  it("logs every other route by its URL, as Fastify does", () => {
    expect(loggedUrl(request("/api/todos?bucketId=1", "/api/todos"))).toBe("/api/todos?bucketId=1");
    expect(loggedUrl(request("/api/krogers", undefined))).toBe("/api/krogers");
    expect(loggedUrl(request("/assets/kroger.js", undefined))).toBe("/assets/kroger.js");
  });
});

describe("loggerOptions", () => {
  it("leaves logging off, and adds the request serializer to true or to given options", () => {
    type Options = { level?: string; serializers?: { req?: unknown } };
    expect(loggerOptions(false)).toBe(false);
    expect(typeof (loggerOptions(true) as Options).serializers?.req).toBe("function");
    const given = loggerOptions({ level: "trace" }) as Options;
    expect(given.level).toBe("trace");
    expect(typeof given.serializers?.req).toBe("function");
  });
});
