import { describe, expect, it } from "vitest";
import {
  appUrl,
  decideRootOrRetiredPathRoute,
  isAppHost,
  isApexHost,
  isGatedRootOrRetiredPath,
  isRetiredPublicPath,
  marketingUrl,
  normalizeRequestHost,
  signedInRootRedirect,
} from "./public-demo-host";

describe("public demo host routing", () => {
  it("recognizes the production apex hosts", () => {
    expect(isApexHost("simplesurface.ai")).toBe(true);
    expect(isApexHost("www.simplesurface.ai")).toBe(true);
    expect(isApexHost("app.simplesurface.ai")).toBe(false);
  });

  it("recognizes the production app host only", () => {
    expect(isAppHost("app.simplesurface.ai")).toBe(true);
    expect(isAppHost("localhost:3000")).toBe(false);
    expect(isAppHost("127.0.0.1:3000")).toBe(false);
  });

  it("normalizes proxy host headers conservatively", () => {
    expect(normalizeRequestHost("app.simplesurface.ai, proxy.internal")).toBe(
      "app.simplesurface.ai"
    );
    expect(normalizeRequestHost("Simplesurface.ai:443")).toBe("simplesurface.ai");
    expect(isApexHost(null)).toBe(false);
  });

  it("treats the old public marketing routes as retired", () => {
    expect(isRetiredPublicPath("/blog")).toBe(true);
    expect(isRetiredPublicPath("/blog/post")).toBe(true);
    expect(isRetiredPublicPath("/request-access/x")).toBe(true);
    expect(isRetiredPublicPath("/request-access")).toBe(true);
    expect(isRetiredPublicPath("/app-replica")).toBe(true);
    expect(isRetiredPublicPath("/app-replica/opengraph-image")).toBe(false);
    expect(isRetiredPublicPath("/")).toBe(false);
  });

  it("does NOT treat the public docs as retired (23 Nov 2026: /docs renders the help pages)", () => {
    expect(isRetiredPublicPath("/docs")).toBe(false);
    expect(isRetiredPublicPath("/docs/asking-moe")).toBe(false);
    expect(isGatedRootOrRetiredPath("simplesurface.ai", "/docs")).toBe(false);
    expect(isGatedRootOrRetiredPath("app.simplesurface.ai", "/docs/asking-moe")).toBe(false);
  });

  it("does NOT treat the live legal pages as retired (launch blocker 3)", () => {
    expect(isRetiredPublicPath("/legal/terms")).toBe(false);
    expect(isRetiredPublicPath("/legal/privacy")).toBe(false);
    expect(isGatedRootOrRetiredPath("simplesurface.ai", "/legal/privacy")).toBe(false);
    expect(isGatedRootOrRetiredPath("app.simplesurface.ai", "/legal/terms")).toBe(false);
  });

  it("does NOT treat the live canonical pricing page as retired (Sprint M6 / $-9)", () => {
    expect(isRetiredPublicPath("/pricing")).toBe(false);
  });

  it("builds canonical production host urls", () => {
    expect(marketingUrl("/")).toBe("https://simplesurface.ai/");
    expect(appUrl("/dashboard")).toBe("https://app.simplesurface.ai/dashboard");
  });

  describe("root/retired-path host guard (Sprint M6 / $-9)", () => {
    it("does not gate /pricing on the apex or app host — it must reach isPublicRoute unredirected", () => {
      expect(isGatedRootOrRetiredPath("simplesurface.ai", "/pricing")).toBe(false);
      expect(isGatedRootOrRetiredPath("www.simplesurface.ai", "/pricing")).toBe(false);
      expect(isGatedRootOrRetiredPath("app.simplesurface.ai", "/pricing")).toBe(false);
    });

    it("leaves /pricing ungated regardless of auth state (anon: no redirect, signed-in: no /dashboard bounce)", () => {
      // The middleware only calls decideRootOrRetiredPathRoute when
      // isGatedRootOrRetiredPath is true. Since /pricing is never gated,
      // neither anon nor signed-in visitors are redirected — both fall
      // through to the isPublicRoute matcher and get served the page.
      expect(isGatedRootOrRetiredPath("simplesurface.ai", "/pricing")).toBe(false);
    });

    it("still gates a genuinely retired path (regression guard: /blog)", () => {
      expect(isGatedRootOrRetiredPath("simplesurface.ai", "/blog")).toBe(true);
      // Signed out: gone for good, so a permanent redirect (308) to the home page.
      expect(decideRootOrRetiredPathRoute("simplesurface.ai", "/blog", false)).toEqual({
        action: "redirect",
        url: "https://simplesurface.ai/",
        permanent: true,
      });
      expect(decideRootOrRetiredPathRoute("simplesurface.ai", "/blog/a-post", false)).toMatchObject(
        {
          permanent: true,
        }
      );
      // Signed in: depends on who is asking, so it stays temporary.
      expect(decideRootOrRetiredPathRoute("simplesurface.ai", "/blog", true)).toEqual({
        action: "redirect",
        url: "https://app.simplesurface.ai/dashboard",
        permanent: false,
      });
    });

    it("keeps the app host's signed-out `/` redirect temporary (a signed-in visitor gets the dashboard there)", () => {
      expect(decideRootOrRetiredPathRoute("app.simplesurface.ai", "/", false)).toEqual({
        action: "redirect",
        url: "https://simplesurface.ai/",
        permanent: false,
      });
    });

    it("still serves the apex homepage to anon visitors and bounces signed-in ones to the dashboard", () => {
      expect(isGatedRootOrRetiredPath("simplesurface.ai", "/")).toBe(true);
      expect(decideRootOrRetiredPathRoute("simplesurface.ai", "/", false)).toEqual({
        action: "serve",
      });
      expect(decideRootOrRetiredPathRoute("simplesurface.ai", "/", true)).toEqual({
        action: "redirect",
        url: "https://app.simplesurface.ai/dashboard",
        permanent: false,
      });
    });

    it("does not gate unrelated public/app paths", () => {
      expect(isGatedRootOrRetiredPath("simplesurface.ai", "/sign-up")).toBe(false);
      expect(isGatedRootOrRetiredPath("app.simplesurface.ai", "/dashboard")).toBe(false);
      expect(isGatedRootOrRetiredPath("localhost:3000", "/pricing")).toBe(false);
    });
  });
});

describe("signedInRootRedirect (Home v3 walk S6)", () => {
  it("sends a signed-in visitor on / to Home", () => {
    expect(signedInRootRedirect("/", true)).toBe("/dashboard");
  });
  it("leaves an anonymous visitor, and every other path, alone", () => {
    expect(signedInRootRedirect("/", false)).toBeNull();
    expect(signedInRootRedirect("/pricing", true)).toBeNull();
  });
});
