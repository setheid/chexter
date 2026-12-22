import { describe, expect, it } from "vitest";
import { z } from "zod";

import { toErrorMessage } from "../src/lib/errors";

function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("Nothing was thrown");
}

describe("toErrorMessage", () => {
  it("is the error's own message, or the fallback for anything else thrown", () => {
    expect(toErrorMessage(new Error("Server is down"), "It couldn't be saved")).toBe("Server is down");
    expect(toErrorMessage("oops", "It couldn't be saved")).toBe("It couldn't be saved");
  });

  it("is the fallback for a request its schema refuses, whose message is JSON", () => {
    const error = thrownBy(() => z.object({ weekOf: z.string().min(1) }).parse({ weekOf: "" }));
    expect((error as Error).message).toContain("weekOf");
    expect(toErrorMessage(error, "Your Kroger cart couldn't be built")).toBe("Your Kroger cart couldn't be built");
  });
});
