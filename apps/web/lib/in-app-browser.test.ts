import { describe, expect, it } from "vitest";
import { detectInAppBrowser } from "./in-app-browser";

describe("detectInAppBrowser", () => {
  it.each([
    [
      "YouTube",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5) com.google.ios.youtube/20.28.4",
      "youtube",
    ],
    ["Instagram", "Mozilla/5.0 Instagram 388.0.0.0", "instagram"],
    ["Facebook", "Mozilla/5.0 [FBAN/FBIOS;FBAV/517.0.0.0]", "facebook"],
    ["LinkedIn", "Mozilla/5.0 LinkedInApp/9.1.123", "linkedin"],
    ["TikTok", "Mozilla/5.0 TikTok 40.2.1", "tiktok"],
    ["X", "Mozilla/5.0 Twitter for iPhone", "x"],
  ] as const)("detects %s", (_name, userAgent, expected) => {
    expect(detectInAppBrowser(userAgent)).toBe(expected);
  });

  it.each([
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) Version/18.5 Mobile/15E148 Safari/604.1",
    "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/138.0 Mobile Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/138.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 15.5) Gecko/20100101 Firefox/140.0",
  ])("does not block a supported browser", (userAgent) => {
    expect(detectInAppBrowser(userAgent)).toBeNull();
  });
});
