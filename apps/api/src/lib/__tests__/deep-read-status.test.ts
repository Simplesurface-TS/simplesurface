import { describe, expect, it } from "vitest";
import { classifyReadStatus, THIN_BODY_CHARS, WALL_MAX_CHARS } from "../deep-read-status.js";

/** Substantive prose with no wall phrases, padded past WALL_MAX_CHARS. */
const LONG_ARTICLE =
  "The electric-vehicle market in India grew sharply through 2025, led by domestic two-wheeler makers. " +
  "Adoption was driven by falling battery costs, expanding charging infrastructure, and state subsidies. ".repeat(
    20
  );

describe("classifyReadStatus", () => {
  it("returns 'failed' for empty or whitespace-only bodies", () => {
    expect(classifyReadStatus("")).toBe("failed");
    expect(classifyReadStatus("   \n\t  ")).toBe("failed");
  });

  it("returns 'degraded' for a body too thin to ground a claim", () => {
    expect(classifyReadStatus("Short snippet.")).toBe("degraded");
    expect(classifyReadStatus("x".repeat(THIN_BODY_CHARS - 1))).toBe("degraded");
  });

  it("returns 'degraded' for a short cookie/consent/paywall stub", () => {
    expect(
      classifyReadStatus(
        "Please accept cookies to continue. Enable JavaScript to read this content."
      )
    ).toBe("degraded");
    expect(classifyReadStatus("Subscribe to continue reading this article.")).toBe("degraded");
    expect(classifyReadStatus("Checking your browser before you access the site.")).toBe(
      "degraded"
    );
  });

  it("returns 'ok' for substantive content", () => {
    expect(LONG_ARTICLE.length).toBeGreaterThan(WALL_MAX_CHARS);
    expect(classifyReadStatus(LONG_ARTICLE)).toBe("ok");
  });

  it("does NOT flag a long article that merely mentions cookies in passing (no over-tagging)", () => {
    // A wall phrase inside a clearly-substantive body must stay 'ok' — the
    // pattern check only fires below WALL_MAX_CHARS.
    const longWithFooter = LONG_ARTICLE + " This site uses cookies for analytics.";
    expect(longWithFooter.length).toBeGreaterThan(WALL_MAX_CHARS);
    expect(classifyReadStatus(longWithFooter)).toBe("ok");
  });

  it("returns 'ok' for a medium body just over the thin threshold with no wall phrase", () => {
    const medium = "a real sentence of content. ".repeat(25); // > THIN_BODY_CHARS, < WALL_MAX
    expect(medium.length).toBeGreaterThanOrEqual(THIN_BODY_CHARS);
    expect(medium.length).toBeLessThan(WALL_MAX_CHARS);
    expect(classifyReadStatus(medium)).toBe("ok");
  });
});
