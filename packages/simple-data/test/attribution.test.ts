import { describe, expect, it } from "vitest";
import { buildAttribution, CC_BY_ATTRIBUTION } from "../src/attribution.js";

describe("buildAttribution", () => {
  it("carries the CC-BY text and both timestamps", () => {
    const retrievedAt = new Date("2026-07-30T12:00:00.000Z");
    const attribution = buildAttribution("2026-07-13", retrievedAt);
    expect(attribution.text).toBe(CC_BY_ATTRIBUTION);
    expect(attribution.text).toMatch(/CC BY 4\.0/);
    expect(attribution.wbLastUpdated).toBe("2026-07-13");
    expect(attribution.retrievedAt).toBe("2026-07-30T12:00:00.000Z");
  });

  it("allows a null wbLastUpdated (e.g. when never fetched)", () => {
    const attribution = buildAttribution(null);
    expect(attribution.wbLastUpdated).toBeNull();
    expect(attribution.retrievedAt).toBeTruthy();
  });
});
