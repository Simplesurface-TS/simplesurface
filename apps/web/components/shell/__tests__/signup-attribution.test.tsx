// @vitest-environment jsdom

/**
 * Where a sign-up came from, end to end in the browser: a visitor who never signs up causes no request at all; a new
 * sign-up sends the first arrival's record exactly once; someone signing back in with an old account sends nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";

const clerk: { isLoaded: boolean; isSignedIn: boolean; user: { createdAt: Date } | null } = {
  isLoaded: true,
  isSignedIn: false,
  user: null,
};
vi.mock("@clerk/nextjs", () => ({ useUser: () => clerk }));

const apiFetch = vi.fn(async (..._args: unknown[]) => ({ stored: true }));
vi.mock("@/lib/api", () => ({ apiFetch: (...args: unknown[]) => apiFetch(...args) }));

import { SignupAttribution } from "../signup-attribution";
import { ATTRIBUTION_DONE, ATTRIBUTION_KEY } from "@/lib/signup-attribution";

const fetchSpy = vi.fn();

function arriveAt(url: string, referrer = "") {
  window.history.replaceState(null, "", url);
  Object.defineProperty(document, "referrer", { value: referrer, configurable: true });
}

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
  document.cookie.split(";").forEach((c) => {
    document.cookie = `${c.split("=")[0]}=; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
  });
  apiFetch.mockClear();
  fetchSpy.mockClear();
  vi.stubGlobal("fetch", fetchSpy);
  clerk.isSignedIn = false;
  clerk.user = null;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("<SignupAttribution />", () => {
  it("a visitor who never signs up: the record stays in sessionStorage; no request, no cookie, no localStorage", () => {
    arriveAt(
      "/pricing?utm_source=google&utm_medium=cpc&utm_campaign=launch",
      "https://www.google.com/"
    );
    const { rerender } = render(<SignupAttribution />);
    rerender(<SignupAttribution />);
    expect(JSON.parse(window.sessionStorage.getItem(ATTRIBUTION_KEY)!)).toEqual({
      utmSource: "google",
      utmMedium: "cpc",
      utmCampaign: "launch",
      utmContent: null,
      referrerHost: "www.google.com",
      landingPath: "/pricing",
    });
    expect(apiFetch).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(document.cookie).toBe("");
    expect(window.localStorage.length).toBe(0);
  });

  it("a new sign-up: the first arrival's record is sent once, then the tab is done", async () => {
    arriveAt("/?utm_source=linkedin&utm_content=post-7", "https://www.linkedin.com/feed");
    const first = render(<SignupAttribution />);
    // A later page in the same tab does not replace the first arrival.
    first.unmount();
    arriveAt("/sign-up?utm_source=other");
    clerk.isSignedIn = true;
    clerk.user = { createdAt: new Date(Date.now() - 60_000) };
    const second = render(<SignupAttribution />);
    await waitFor(() =>
      expect(window.sessionStorage.getItem(ATTRIBUTION_KEY)).toBe(ATTRIBUTION_DONE)
    );
    expect(apiFetch).toHaveBeenCalledTimes(1);
    const [path, init] = apiFetch.mock.calls[0] as [string, { method: string; body: string }];
    expect(path).toBe("/user/attribution");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({
      utmSource: "linkedin",
      utmMedium: null,
      utmCampaign: null,
      utmContent: "post-7",
      referrerHost: "www.linkedin.com",
      landingPath: "/",
    });
    // Another page load in the same tab sends nothing more.
    second.unmount();
    render(<SignupAttribution />);
    await new Promise((r) => setTimeout(r, 20));
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it("someone signing back in with an older account: nothing is sent", async () => {
    arriveAt("/?utm_source=google");
    clerk.isSignedIn = true;
    clerk.user = { createdAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000) };
    render(<SignupAttribution />);
    await waitFor(() =>
      expect(window.sessionStorage.getItem(ATTRIBUTION_KEY)).toBe(ATTRIBUTION_DONE)
    );
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it("a failed send keeps the record for the next page load", async () => {
    arriveAt("/?utm_source=google");
    clerk.isSignedIn = true;
    clerk.user = { createdAt: new Date() };
    apiFetch.mockRejectedValueOnce(new Error("offline"));
    const first = render(<SignupAttribution />);
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(window.sessionStorage.getItem(ATTRIBUTION_KEY)).not.toBe(ATTRIBUTION_DONE);
    first.unmount();
    render(<SignupAttribution />);
    await waitFor(() =>
      expect(window.sessionStorage.getItem(ATTRIBUTION_KEY)).toBe(ATTRIBUTION_DONE)
    );
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it("a record carried from the public site is read and taken out of the address bar", () => {
    const record = { utmSource: "google", landingPath: "/pricing", referrerHost: "www.google.com" };
    arriveAt(
      `/sign-up#ssa=${encodeURIComponent(JSON.stringify(record))}`,
      "https://simplesurface.ai/"
    );
    render(<SignupAttribution />);
    expect(JSON.parse(window.sessionStorage.getItem(ATTRIBUTION_KEY)!)).toMatchObject(record);
    expect(window.location.hash).toBe("");
    expect(window.location.pathname).toBe("/sign-up");
  });
});
