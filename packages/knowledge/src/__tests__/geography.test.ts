/**
 * Geography schema + global-sentinel helpers.
 *
 * The `GLOBAL` sentinel exists so a skill call can express a worldwide /
 * not-country-specific scope instead of the model silently narrowing an open
 * request to a guessed country (the Moe UX audit defect). These pin the
 * contract three call sites depend on: the schema ACCEPTS both a real ISO
 * code and the sentinel, `isGlobalGeography` discriminates, and
 * `formatGeographyScope` renders the sentinel as plain words (never the bare
 * token a model might misread as a country).
 */

import { describe, expect, it } from "vitest";

import {
  formatGeographyScope,
  GeographySchema,
  GLOBAL_GEOGRAPHY,
  isGlobalGeography,
} from "../types.js";

describe("GeographySchema", () => {
  it("accepts a real ISO-3166 country", () => {
    expect(GeographySchema.safeParse({ country: "IN" }).success).toBe(true);
    expect(GeographySchema.safeParse({ country: "USA" }).success).toBe(true);
  });

  it("accepts the GLOBAL sentinel", () => {
    expect(GeographySchema.safeParse({ country: GLOBAL_GEOGRAPHY }).success).toBe(true);
    expect(GeographySchema.safeParse({ country: "GLOBAL" }).success).toBe(true);
  });

  it("rejects a non-ISO, non-sentinel value (no silent free-text country)", () => {
    expect(GeographySchema.safeParse({ country: "India" }).success).toBe(false);
    expect(GeographySchema.safeParse({ country: "global" }).success).toBe(false); // normalizer upcases it first
    expect(GeographySchema.safeParse({ country: "WORLDWIDE" }).success).toBe(false);
  });
});

describe("isGlobalGeography", () => {
  it("is true only for the sentinel", () => {
    expect(isGlobalGeography({ country: "GLOBAL" })).toBe(true);
    expect(isGlobalGeography({ country: "IN" })).toBe(false);
    expect(isGlobalGeography(null)).toBe(false);
    expect(isGlobalGeography(undefined)).toBe(false);
    expect(isGlobalGeography({})).toBe(false);
  });
});

describe("formatGeographyScope", () => {
  it("renders the sentinel as plain words, not the bare token", () => {
    const label = formatGeographyScope({ country: "GLOBAL" });
    expect(label).toContain("Global");
    expect(label).not.toBe("GLOBAL");
  });

  it("renders a real geography as country[/region][ (cities: …)]", () => {
    expect(formatGeographyScope({ country: "IN" })).toBe("IN");
    expect(formatGeographyScope({ country: "IN", region: "Maharashtra" })).toBe("IN / Maharashtra");
    expect(formatGeographyScope({ country: "IN", cities: ["Mumbai", "Pune"] })).toBe(
      "IN (cities: Mumbai, Pune)"
    );
  });

  it("treats a missing geography as worldwide", () => {
    expect(formatGeographyScope(null)).toContain("Global");
    expect(formatGeographyScope(undefined)).toContain("Global");
  });
});
