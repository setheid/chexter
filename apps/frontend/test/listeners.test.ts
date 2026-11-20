import { describe, expect, it, vi } from "vitest";

import { createListeners } from "../src/lib/listeners";

describe("createListeners", () => {
  it("notifies each subscriber until it unsubscribes", () => {
    const { subscribe, notify } = createListeners();
    const listener = vi.fn();
    const unsubscribe = subscribe(listener);

    notify();
    unsubscribe();
    notify();

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("notifies everyone subscribed when it starts, even if one unsubscribes another meanwhile", () => {
    const { subscribe, notify } = createListeners();
    const second = vi.fn();
    let unsubscribeSecond = () => {};
    subscribe(() => unsubscribeSecond());
    unsubscribeSecond = subscribe(second);
    const added = vi.fn();
    subscribe(() => {
      subscribe(added);
    });

    notify();

    expect(second).toHaveBeenCalledTimes(1);
    expect(added).not.toHaveBeenCalled();
  });
});
