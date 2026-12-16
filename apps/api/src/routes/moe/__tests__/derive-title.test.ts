import { describe, expect, it } from "vitest";
import { deriveTitle } from "../derive-title.js";

describe("deriveTitle", () => {
  it("returns the prompt verbatim when it's under 60 chars", () => {
    expect(deriveTitle("Find EV market share 2024")).toBe("Find EV market share 2024");
  });

  it("returns 'New conversation' for an empty string", () => {
    expect(deriveTitle("")).toBe("New conversation");
  });

  it("returns 'New conversation' for whitespace-only input", () => {
    expect(deriveTitle("   \n\n\t  ")).toBe("New conversation");
  });

  it("collapses internal newlines + whitespace runs to single spaces", () => {
    expect(deriveTitle("find\n\nEV market\tshare\n  2024")).toBe("find EV market share 2024");
  });

  it("truncates at the last space before 60 chars and appends …", () => {
    const long = "Find comprehensive electric vehicle market share data for 2024 global sales";
    const out = deriveTitle(long);
    // Must be shorter than the original and end with the ellipsis.
    expect(out.length).toBeLessThan(long.length);
    expect(out.endsWith("…")).toBe(true);
    // Must NOT end mid-word: the char before … must either BE a
    // space-boundary break or be a hard-cut at a non-space. The
    // rule says "last space before 60" → so the last non-ellipsis
    // char should not be a space (we trimmed), and the word
    // preceding it should be fully preserved.
    const withoutEllipsis = out.slice(0, -1);
    expect(long.startsWith(withoutEllipsis)).toBe(true);
  });

  it("hard-cuts a 60-char-no-space string at exactly 60 + ellipsis", () => {
    const longNoSpace = "a".repeat(80);
    const out = deriveTitle(longNoSpace);
    expect(out).toBe("a".repeat(60) + "…");
  });

  it("keeps a prompt exactly 60 chars long unchanged", () => {
    const exact = "x".repeat(60);
    expect(deriveTitle(exact)).toBe(exact);
  });

  it("trims leading/trailing whitespace even when the trimmed content is short", () => {
    expect(deriveTitle("   hello world   ")).toBe("hello world");
  });
});
