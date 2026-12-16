/**
 * Tests for the analytics layer's no-op behavior when no key is
 * configured (the default for local dev and PR previews).
 *
 * The actual SDK integration is hard to test without spinning up
 * jsdom + mocking posthog-js's network layer; we'll add an
 * integration test for that in a follow-up. The most important
 * invariant — "no key = zero side effects" — is straightforward
 * to lock in here.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initAnalytics, isAnalyticsActive, track, trackPageview } from "./analytics";

describe("analytics (no key configured)", () => {
  beforeEach(() => {
    delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
  });

  afterEach(() => {
    delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
  });

  it("init is a no-op with no key set", async () => {
    await expect(initAnalytics()).resolves.toBeUndefined();
    expect(isAnalyticsActive()).toBe(false);
  });

  it("track() does not throw when uninitialized", () => {
    expect(() => track("workspace_opened", { workspaceId: "w1" })).not.toThrow();
  });

  it("trackPageview() does not throw when uninitialized", () => {
    expect(() => trackPageview("/dashboard")).not.toThrow();
  });
});
