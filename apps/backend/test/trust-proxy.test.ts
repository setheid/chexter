import Fastify from "fastify";
import { describe, expect, it } from "vitest";

import { trustProxyHops } from "../src/app";

/** The client address Fastify resolves for a request, under `hops` trusted proxies. */
async function resolvedIp(hops: number, forwardedFor: string): Promise<string> {
  const app = Fastify({ trustProxy: trustProxyHops(hops) });
  app.get("/", (request) => ({ ip: request.ip }));
  const response = await app.inject({
    method: "GET",
    url: "/",
    remoteAddress: "10.0.0.1", // the proxy's own connection
    headers: { "x-forwarded-for": forwardedFor },
  });
  await app.close();
  return response.json<{ ip: string }>().ip;
}

describe("trusted proxy hops", () => {
  it("ignores X-Forwarded-For with no trusted hops", async () => {
    await expect(resolvedIp(0, "203.0.113.7")).resolves.toBe("10.0.0.1");
  });

  it("takes the address the one trusted proxy saw, not a client-forged entry before it", async () => {
    // The client sent "198.51.100.9" itself; the proxy appended the real peer.
    await expect(resolvedIp(1, "198.51.100.9, 203.0.113.7")).resolves.toBe("203.0.113.7");
  });
});
