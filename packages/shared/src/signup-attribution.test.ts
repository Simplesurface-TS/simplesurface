import { describe, expect, it } from "vitest";
import {
  SIGNUP_ATTRIBUTION_MAX,
  cleanSignupAttribution,
  signupAttributionLabel,
} from "./signup-attribution.js";

const EMPTY = {
  utmSource: null,
  utmMedium: null,
  utmCampaign: null,
  utmContent: null,
  referrerHost: null,
  landingPath: null,
};

describe("cleaning a sign-up's attribution record", () => {
  it("keeps the six known fields as short plain strings and drops everything else", () => {
    expect(
      cleanSignupAttribution({
        utmSource: "  google ",
        utmMedium: "cpc",
        utmCampaign: "launch\n2026",
        utmContent: "x".repeat(900),
        referrerHost: "WWW.Google.com",
        landingPath: "/pricing?utm_source=google#top",
        email: "someone@example.com",
        isAdmin: true,
      })
    ).toEqual({
      utmSource: "google",
      utmMedium: "cpc",
      utmCampaign: "launch 2026",
      utmContent: "x".repeat(SIGNUP_ATTRIBUTION_MAX),
      referrerHost: "www.google.com",
      landingPath: "/pricing",
    });
  });

  it("refuses a referrer that is not a bare host and a path that is not a path", () => {
    expect(
      cleanSignupAttribution({
        utmSource: "x",
        referrerHost: "https://evil.example/a?b",
        landingPath: "//evil.example",
      })
    ).toEqual({ ...EMPTY, utmSource: "x" });
    expect(cleanSignupAttribution({ utmSource: 5, landingPath: "pricing" })).toBeNull();
  });

  it("keeps the landing page's section, never a share token, invite token or id", () => {
    const landing = (landingPath: string) => cleanSignupAttribution({ landingPath })?.landingPath;
    expect(landing("/r/AbC123_shareTokenXyz")).toBe("/r");
    expect(landing("/r/AbC123_shareTokenXyz/preview-image")).toBe("/r");
    expect(landing("/join/inviteTokenAbcdefghijklmnopqrstuvwxyz0123456")).toBe("/join");
    expect(landing("/workspace/7f1c2d3e-0000-4000-8000-000000000000/doc")).toBe("/workspace");
    expect(landing("/preview/7f1c2d3e-0000-4000-8000-000000000000")).toBe("/preview");
    expect(landing("/sign-up/verify-email-address")).toBe("/sign-up");
    // Public pages keep their name.
    expect(landing("/")).toBe("/");
    expect(landing("/pricing")).toBe("/pricing");
    expect(landing("/pricing/")).toBe("/pricing");
    expect(landing("/docs")).toBe("/docs");
    expect(landing("/docs/asking-moe")).toBe("/docs/asking-moe");
    expect(landing("/docs/asking-moe/extra")).toBe("/docs/asking-moe");
    expect(landing("/legal/privacy")).toBe("/legal/privacy");
  });

  it("is null when nothing usable is given", () => {
    for (const input of [null, undefined, "x", 3, [], {}, { utmSource: "  " }, { other: "x" }])
      expect(cleanSignupAttribution(input)).toBeNull();
  });

  it("labels a record for a list", () => {
    expect(
      signupAttributionLabel({
        ...EMPTY,
        utmSource: "google",
        utmCampaign: "launch",
        landingPath: "/",
      })
    ).toBe("google / launch");
    expect(signupAttributionLabel({ ...EMPTY, referrerHost: "news.ycombinator.com" })).toBe(
      "news.ycombinator.com"
    );
    expect(signupAttributionLabel({ ...EMPTY, landingPath: "/pricing" })).toBe("/pricing");
    expect(signupAttributionLabel(null)).toBe("");
  });
});
