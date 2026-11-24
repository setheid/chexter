import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { lazyScreen, ScreenLoader } from "../src/components/LazyScreen";
import { LiveAnnouncer } from "../src/components/LiveAnnouncer";

function Greeting({ name }: { name: string }) {
  return <p>Hello, {name}</p>;
}

describe("ScreenLoader", () => {
  it("reports a load that failed, and fetches the code again on Try again", async () => {
    const load = vi
      .fn<() => Promise<{ default: typeof Greeting }>>()
      .mockRejectedValueOnce(new Error("Failed to fetch dynamically imported module"))
      .mockResolvedValue({ default: Greeting });
    const screenCode = lazyScreen(load);
    const onFailed = vi.fn();
    // React logs the error a boundary catches; that's expected here.
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const user = userEvent.setup();

    render(
      <LiveAnnouncer>
        <ScreenLoader screen={screenCode} loadingText="Loading greeting…" onFailed={onFailed}>
          {(Loaded) => <Loaded name="Sam" />}
        </ScreenLoader>
      </LiveAnnouncer>,
    );

    expect(await screen.findByText("This screen couldn't load.")).toBeInTheDocument();
    expect(onFailed).toHaveBeenCalledTimes(1);
    expect(onFailed.mock.calls[0][0]).toBeInstanceOf(Error);

    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Hello, Sam")).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(2);
    logged.mockRestore();
  });
});
