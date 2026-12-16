// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  consumePublicDemoPromptIntent,
  writePublicDemoPromptIntent,
} from "./public-demo-prompt-intent";

describe("public demo prompt intent", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-02T10:00:00.000Z"));
  });

  afterEach(() => {
    window.sessionStorage.clear();
    vi.useRealTimers();
  });

  it("stores trimmed prompt text and consumes it once", () => {
    writePublicDemoPromptIntent("  Run a SWOT of Nike in India  ");

    expect(consumePublicDemoPromptIntent()).toEqual({
      prompt: "Run a SWOT of Nike in India",
      createdAt: Date.now(),
    });
    expect(consumePublicDemoPromptIntent()).toBeNull();
  });

  it("caps length at 2000 and can mark autoSend for the landing path", () => {
    writePublicDemoPromptIntent(`${"x".repeat(2500)}`, { autoSend: true });
    const got = consumePublicDemoPromptIntent();
    expect(got?.prompt).toHaveLength(2000);
    expect(got?.autoSend).toBe(true);
    expect(consumePublicDemoPromptIntent()).toBeNull();
  });

  it("ignores empty, malformed, and expired prompt intents", () => {
    writePublicDemoPromptIntent("   ");
    expect(consumePublicDemoPromptIntent()).toBeNull();

    window.sessionStorage.setItem("simplesurface:public-demo-prompt-intent", "{nope");
    expect(consumePublicDemoPromptIntent()).toBeNull();

    writePublicDemoPromptIntent("Old prompt");
    vi.setSystemTime(new Date("2026-07-03T10:00:01.000Z"));
    expect(consumePublicDemoPromptIntent()).toBeNull();
  });
});
