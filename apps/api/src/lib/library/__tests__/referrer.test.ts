import { describe, expect, it } from "vitest";
import { classifyReferrer } from "../referrer.js";

describe("classifyReferrer — where a Library reader came from", () => {
  it.each([
    ["https://www.google.com/", "search"],
    ["https://www.google.co.in/search?q=uk+housing", "search"],
    ["https://www.bing.com/search?q=x", "search"],
    ["https://duckduckgo.com/", "search"],
    ["https://search.brave.com/search?q=x", "search"],
    ["https://chatgpt.com/", "ai"],
    ["https://www.perplexity.ai/search/abc", "ai"],
    ["https://claude.ai/chat/1", "ai"],
    ["https://gemini.google.com/app", "ai"],
    ["https://copilot.microsoft.com/", "ai"],
    ["https://news.ycombinator.com/item?id=1", "other"],
    ["https://www.linkedin.com/feed/", "other"],
  ] as const)("%s → %s", (referrer, expected) => {
    expect(classifyReferrer({ referrer })).toBe(expected);
  });

  it("no referrer is direct", () => {
    expect(classifyReferrer({})).toBe("direct");
    expect(classifyReferrer({ referrer: "" })).toBe("direct");
    expect(classifyReferrer({ referrer: "not a url" })).toBe("direct");
  });

  it("ChatGPT's utm_source marks an AI visit even with no referrer", () => {
    expect(classifyReferrer({ utmSource: "chatgpt.com" })).toBe("ai");
    expect(
      classifyReferrer({ referrer: "https://www.google.com/", utmSource: "chatgpt.com" })
    ).toBe("ai");
  });

  it("a referrer from the site's own pages is direct", () => {
    expect(
      classifyReferrer({
        referrer: "https://simplesurface.ai/library",
        ownHost: "simplesurface.ai",
      })
    ).toBe("direct");
  });
});
