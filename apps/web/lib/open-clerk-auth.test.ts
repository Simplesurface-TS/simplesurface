// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { openClerkAuth } from "./open-clerk-auth";

const originalUserAgent = navigator.userAgent;

function setUserAgent(value: string) {
  Object.defineProperty(navigator, "userAgent", { configurable: true, value });
}

afterEach(() => {
  delete document.documentElement.dataset.inAppBrowserAuthGuardEnabled;
  setUserAgent(originalUserAgent);
});

describe("openClerkAuth", () => {
  it("keeps the existing Clerk modal flow in a supported browser", () => {
    document.documentElement.dataset.inAppBrowserAuthGuardEnabled = "true";
    setUserAgent(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) Version/18.5 Mobile Safari/604.1"
    );
    const openSignIn = vi.fn();
    const navigate = vi.fn();

    openClerkAuth({ openSignIn }, "signIn", { navigate });

    expect(openSignIn).toHaveBeenCalledOnce();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("routes a known embedded browser to the guarded sign-in page", () => {
    document.documentElement.dataset.inAppBrowserAuthGuardEnabled = "true";
    setUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 18_5) com.google.ios.youtube/20.28.4");
    const openSignIn = vi.fn();
    const navigate = vi.fn();

    openClerkAuth({ openSignIn }, "signIn", {
      authBaseUrl: "https://app.simplesurface.ai",
      navigate,
    });

    expect(openSignIn).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(
      "https://app.simplesurface.ai/sign-in?redirect_url=%2Fdashboard"
    );
  });

  it("honors the server-rendered kill switch", () => {
    document.documentElement.dataset.inAppBrowserAuthGuardEnabled = "false";
    setUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 18_5) com.google.ios.youtube/20.28.4");
    const openSignIn = vi.fn();
    const navigate = vi.fn();

    openClerkAuth({ openSignIn }, "signIn", { navigate });

    expect(openSignIn).toHaveBeenCalledOnce();
    expect(navigate).not.toHaveBeenCalled();
  });
});
