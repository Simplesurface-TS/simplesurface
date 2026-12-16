// @vitest-environment jsdom

/**
 * Sprint 2 / Item J — the segment-validation anomaly beacon.
 *
 * #607's telemetry was a dead pipe (globalThis.Sentry, never set + no DSN).
 * reportSegmentAnomaly now POSTs a COUNTS-ONLY payload to the server beacon so
 * the raw-chip-HTML producer is finally observable in Cloud Logging. These pin:
 * the beacon fires with counts (never segment text), and telemetry is
 * best-effort (a throwing sendBeacon can't break rendering).
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { reportSegmentAnomaly } from "../message-segments";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("reportSegmentAnomaly beacon (Item J)", () => {
  it("POSTs a counts-only payload to /api/moe-segment-anomaly via sendBeacon", () => {
    const sendBeacon = vi.fn().mockReturnValue(true);
    Object.defineProperty(navigator, "sendBeacon", { value: sendBeacon, configurable: true });

    reportSegmentAnomaly("hydrate:assistant", { salvaged: 2, suspiciousChipHtml: 1 });

    expect(sendBeacon).toHaveBeenCalledTimes(1);
    const [url, body] = sendBeacon.mock.calls[0];
    expect(url).toBe("/api/moe-segment-anomaly");
    const parsed = JSON.parse(body as string);
    expect(parsed).toEqual({
      context: "hydrate:assistant",
      salvaged: 2,
      suspiciousChipHtml: 1,
    });
    // No segment text is ever exfiltrated — counts + context tag only.
    expect(Object.keys(parsed).sort()).toEqual(["context", "salvaged", "suspiciousChipHtml"]);
  });

  it("never throws even if the beacon transport blows up", () => {
    Object.defineProperty(navigator, "sendBeacon", {
      value: () => {
        throw new Error("beacon down");
      },
      configurable: true,
    });
    expect(() => reportSegmentAnomaly("x", { salvaged: 1, suspiciousChipHtml: 0 })).not.toThrow();
  });
});
