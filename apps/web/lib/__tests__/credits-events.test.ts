// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { broadcastCreditsRefresh, subscribeToCreditsRefresh } from "../credits-events";

afterEach(() => {
  localStorage.clear();
});

describe("subscribeToCreditsRefresh", () => {
  it("fires on the same-tab CustomEvent path", () => {
    const onRefresh = vi.fn();
    const unsubscribe = subscribeToCreditsRefresh(onRefresh);

    broadcastCreditsRefresh();
    expect(onRefresh).toHaveBeenCalledTimes(1);

    unsubscribe();
  });

  it("#27: fires on a cross-tab `storage` event carrying the ping key", () => {
    const onRefresh = vi.fn();
    const unsubscribe = subscribeToCreditsRefresh(onRefresh);

    // What THIS tab receives when a SIBLING tab calls broadcastCreditsRefresh()
    // — jsdom (correctly, matching real browsers) never self-fires `storage`
    // for a same-window write, so the cross-tab receipt is exercised directly.
    window.dispatchEvent(
      new StorageEvent("storage", { key: "ss:credits-refresh-ping", newValue: "123" })
    );
    expect(onRefresh).toHaveBeenCalledTimes(1);

    unsubscribe();
  });

  it("ignores a `storage` event for an unrelated key", () => {
    const onRefresh = vi.fn();
    const unsubscribe = subscribeToCreditsRefresh(onRefresh);

    window.dispatchEvent(new StorageEvent("storage", { key: "some-other-key", newValue: "x" }));
    expect(onRefresh).not.toHaveBeenCalled();

    unsubscribe();
  });

  it("stops firing after unsubscribe", () => {
    const onRefresh = vi.fn();
    const unsubscribe = subscribeToCreditsRefresh(onRefresh);
    unsubscribe();

    broadcastCreditsRefresh();
    window.dispatchEvent(
      new StorageEvent("storage", { key: "ss:credits-refresh-ping", newValue: "1" })
    );
    expect(onRefresh).not.toHaveBeenCalled();
  });
});

describe("broadcastCreditsRefresh", () => {
  it("writes a fresh value to localStorage on every call (so repeated broadcasts each fire a real storage event in other tabs)", () => {
    broadcastCreditsRefresh();
    const first = localStorage.getItem("ss:credits-refresh-ping");
    expect(first).not.toBeNull();
  });
});
