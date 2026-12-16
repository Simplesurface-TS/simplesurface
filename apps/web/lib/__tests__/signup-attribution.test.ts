/**
 * Where a sign-up came from: what is kept on first arrival, that it is kept once, how it crosses from the public
 * site to the app host (in the link's fragment, never a query string), and which accounts count as new.
 */
import { describe, expect, it } from "vitest";
import {
  ATTRIBUTION_DONE,
  ATTRIBUTION_KEY,
  arrivalRecord,
  captureArrival,
  carryToAppHost,
  isNewAccount,
  markDone,
  pendingRecord,
  withoutCarriedRecord,
} from "../signup-attribution";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    data,
  };
}

const AD =
  "https://simplesurface.ai/pricing?utm_source=google&utm_medium=cpc&utm_campaign=launch&utm_content=ad-1&gclid=XYZ";

describe("arrival record", () => {
  it("keeps the four campaign tags, the referrer's host and the landing path, and nothing else", () => {
    expect(arrivalRecord(AD, "https://www.google.com/search?q=private+words")).toEqual({
      utmSource: "google",
      utmMedium: "cpc",
      utmCampaign: "launch",
      utmContent: "ad-1",
      referrerHost: "www.google.com",
      landingPath: "/pricing",
    });
  });

  it("a direct visit keeps only the landing path; our own hosts are never a referrer", () => {
    expect(arrivalRecord("https://simplesurface.ai/", "")).toEqual({
      utmSource: null,
      utmMedium: null,
      utmCampaign: null,
      utmContent: null,
      referrerHost: null,
      landingPath: "/",
    });
    for (const own of [
      "https://simplesurface.ai/",
      "https://www.simplesurface.ai/",
      "https://app.simplesurface.ai/sign-up",
      "https://clerk.simplesurface.ai/",
    ])
      expect(arrivalRecord("https://app.simplesurface.ai/sign-up", own)?.referrerHost).toBeNull();
    expect(
      arrivalRecord("http://localhost:3000/", "http://localhost:3000/pricing")?.referrerHost
    ).toBeNull();
  });

  it("never keeps a share or invite token from the page a visitor landed on", () => {
    expect(arrivalRecord("https://simplesurface.ai/r/AbC123_shareToken", "")?.landingPath).toBe(
      "/r"
    );
    expect(
      arrivalRecord(
        "https://app.simplesurface.ai/join/inviteToken123?x=1",
        "https://mail.google.com/"
      )
    ).toMatchObject({ landingPath: "/join", referrerHost: "mail.google.com" });
  });

  it("cuts over-long values and passes a bad address over", () => {
    const long = "x".repeat(500);
    expect(
      arrivalRecord(`https://simplesurface.ai/?utm_source=${long}`, "")?.utmSource
    ).toHaveLength(200);
    expect(arrivalRecord("not a url", "")).toBeNull();
  });
});

describe("kept once, in this tab only", () => {
  it("stores the first arrival and ignores every later page", () => {
    const storage = memoryStorage();
    captureArrival(storage, AD, "https://www.google.com/");
    const first = storage.data.get(ATTRIBUTION_KEY);
    captureArrival(storage, "https://simplesurface.ai/docs?utm_source=other", "https://bing.com/");
    expect(storage.data.get(ATTRIBUTION_KEY)).toBe(first);
    expect(pendingRecord(storage)).toMatchObject({ utmSource: "google", landingPath: "/pricing" });
    expect([...storage.data.keys()]).toEqual([ATTRIBUTION_KEY]);
  });

  it("once sent, nothing is pending and a new arrival does not start again", () => {
    const storage = memoryStorage();
    captureArrival(storage, AD, "");
    markDone(storage);
    expect(storage.data.get(ATTRIBUTION_KEY)).toBe(ATTRIBUTION_DONE);
    captureArrival(storage, AD, "");
    expect(pendingRecord(storage)).toBeNull();
  });

  it("blocked or damaged storage is passed over without an error", () => {
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(() => captureArrival(blocked, AD, "")).not.toThrow();
    expect(pendingRecord(blocked)).toBeNull();
    expect(() => markDone(blocked)).not.toThrow();
    expect(pendingRecord(memoryStorage({ [ATTRIBUTION_KEY]: "{not json" }))).toBeNull();
  });
});

describe("from the public site to the app host", () => {
  const record = arrivalRecord(AD, "https://www.google.com/")!;
  const apex = "https://simplesurface.ai";
  const app = "https://app.simplesurface.ai";

  it("carries the record in the link's fragment, never in the query string", () => {
    const href = carryToAppHost(`${app}/sign-up`, record, apex, app);
    const url = new URL(href);
    expect(url.origin + url.pathname).toBe(`${app}/sign-up`);
    expect(url.search).toBe("");
    expect(url.hash.startsWith("#ssa=")).toBe(true);
    // The app host reads it back as its own first arrival, whatever that page's own referrer says.
    expect(arrivalRecord(href, "https://simplesurface.ai/pricing")).toEqual(record);
    const storage = memoryStorage();
    captureArrival(storage, href, "https://simplesurface.ai/pricing");
    expect(pendingRecord(storage)).toEqual(record);
    expect(withoutCarriedRecord(href)).toBe(`${app}/sign-up`);
  });

  it("leaves every other link alone", () => {
    expect(carryToAppHost("/pricing", record, apex, app)).toBe("/pricing");
    expect(carryToAppHost("https://example.com/", record, apex, app)).toBe("https://example.com/");
    expect(carryToAppHost(`${app}/sign-up#x`, record, apex, app)).toBe(`${app}/sign-up#x`);
    expect(carryToAppHost(`${app}/sign-up`, null, apex, app)).toBe(`${app}/sign-up`);
    // Already on the app host, or no separate app host (local, staging): same storage, nothing to carry.
    expect(carryToAppHost(`${app}/sign-up`, record, app, app)).toBe(`${app}/sign-up`);
    expect(carryToAppHost("/sign-up", record, "http://localhost:3000", "")).toBe("/sign-up");
  });

  it("a forged fragment is cleaned like any other input", () => {
    const forged = `${app}/sign-up#ssa=${encodeURIComponent(
      JSON.stringify({ utmSource: "x", referrerHost: "https://evil.example/path", admin: true })
    )}`;
    expect(arrivalRecord(forged, "")).toEqual({
      utmSource: "x",
      utmMedium: null,
      utmCampaign: null,
      utmContent: null,
      referrerHost: null,
      landingPath: null,
    });
    expect(arrivalRecord(`${app}/sign-up#ssa=%7Bbroken`, "")?.landingPath).toBe("/sign-up");
  });
});

describe("which accounts are new sign-ups", () => {
  it("an account made within the last day, and no other", () => {
    const now = Date.parse("2026-11-23T12:00:00Z");
    expect(isNewAccount(new Date("2026-11-23T11:59:00Z"), now)).toBe(true);
    expect(isNewAccount(new Date("2026-11-22T12:30:00Z"), now)).toBe(true);
    expect(isNewAccount(new Date("2026-11-22T11:00:00Z"), now)).toBe(false);
    expect(isNewAccount(new Date("2026-06-01T00:00:00Z"), now)).toBe(false);
    expect(isNewAccount(null, now)).toBe(false);
  });
});
