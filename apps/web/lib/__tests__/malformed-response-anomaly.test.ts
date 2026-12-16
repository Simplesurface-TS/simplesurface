// @vitest-environment jsdom

/**
 * `reportMalformedResponse` — shared malformed-response anomaly beacon
 * (CPO ruling on #725, 2026-07-18). Pins: sendBeacon-ONLY (no
 * keepalive-fetch fallback — see the file's doc comment for why), never
 * throws, POSTs the labelled endpoint/field/rawKeys payload.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { reportMalformedResponse } from "../malformed-response-anomaly";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("reportMalformedResponse beacon", () => {
  it("POSTs the labelled payload to /api/moe-malformed-response via sendBeacon", () => {
    const sendBeacon = vi.fn().mockReturnValue(true);
    Object.defineProperty(navigator, "sendBeacon", { value: sendBeacon, configurable: true });

    reportMalformedResponse({ endpoint: "/api/models", field: "models", rawKeys: ["status"] });

    expect(sendBeacon).toHaveBeenCalledTimes(1);
    const [url, body] = sendBeacon.mock.calls[0];
    expect(url).toBe("/api/moe-malformed-response");
    expect(JSON.parse(body as string)).toEqual({
      endpoint: "/api/models",
      field: "models",
      rawKeys: ["status"],
    });
  });

  it("does NOT fall back to fetch when sendBeacon is unavailable (no jsdom-flake fallback)", () => {
    // jsdom has no navigator.sendBeacon by default — this simulates that.
    Object.defineProperty(navigator, "sendBeacon", { value: undefined, configurable: true });
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    reportMalformedResponse({ endpoint: "/api/agents", field: "agents", rawKeys: [] });

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("never throws even if the beacon transport blows up", () => {
    Object.defineProperty(navigator, "sendBeacon", {
      value: () => {
        throw new Error("beacon down");
      },
      configurable: true,
    });
    expect(() =>
      reportMalformedResponse({ endpoint: "/api/models", field: "models", rawKeys: [] })
    ).not.toThrow();
  });
});
