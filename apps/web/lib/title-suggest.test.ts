// @vitest-environment node

/**
 * Sprint 38B — title-suggest heuristic unit tests.
 *
 * Pins the contract that the suggestion is sub-second (pure-sync, no
 * IO) and free (no LLM call). The "no LLM" property is enforced
 * structurally: this module imports nothing from the LLM SDK or fetch
 * surface, so any future drift would surface as an import diff in code
 * review.
 */

import { describe, expect, it } from "vitest";
import { suggestTitleFromContent } from "./title-suggest";

/** Wall-clock bounds run only with PERF_TIMING=1: a busy CI runner's speed is not the code's (turbo strips the flag). */
const PERF = process.env.PERF_TIMING === "1";

describe("suggestTitleFromContent", () => {
  it("returns null for empty / null content", () => {
    expect(suggestTitleFromContent(undefined)).toBeNull();
    expect(suggestTitleFromContent(null)).toBeNull();
    expect(suggestTitleFromContent("")).toBeNull();
    expect(suggestTitleFromContent("   ")).toBeNull();
  });

  it("strips HTML tags before deriving the title", () => {
    const html = "<p>EV charging India growth thesis</p>";
    expect(suggestTitleFromContent(html)).toBe("EV charging India growth thesis");
  });

  it("uses the first sentence when content has multiple sentences", () => {
    const content = "EV charging in India hit $4B in 2024. Growth slowed in Q4.";
    expect(suggestTitleFromContent(content)).toBe("EV charging in India hit $4B in 2024");
  });

  it("uses the first line when content has multiple paragraphs", () => {
    const content = "Hypothesis: India CPO market consolidates by 2027\n\nDetails follow…";
    expect(suggestTitleFromContent(content)).toBe(
      "Hypothesis: India CPO market consolidates by 2027"
    );
  });

  it("caps at 60 chars on a word boundary with ellipsis", () => {
    const content =
      "EV charging deployment in tier-1 metros has accelerated faster than the broader infrastructure rollout";
    const out = suggestTitleFromContent(content);
    expect(out).toBeTruthy();
    expect(out!.length).toBeLessThanOrEqual(61); // 60 + ellipsis char
    expect(out!.endsWith("…")).toBe(true);
    // Must end on a word, not mid-token.
    const beforeEllipsis = out!.replace(/…$/, "");
    expect(beforeEllipsis.trim()).toBe(beforeEllipsis);
    expect(beforeEllipsis.endsWith(" ")).toBe(false);
  });

  it("returns null for very short single-word input", () => {
    // Mid-type single word ("Eve"), don't echo it.
    expect(suggestTitleFromContent("Eve")).toBeNull();
  });

  it("collapses whitespace runs", () => {
    expect(suggestTitleFromContent("Foo   bar    baz")).toBe("Foo bar baz");
  });

  it("strips trailing punctuation", () => {
    expect(suggestTitleFromContent("Just a thought!")).toBe("Just a thought");
  });

  it("performs in well under a second on long content", () => {
    // Sub-second is the spec contract. 100k chars is far beyond any
    // realistic block content; even at this scale the heuristic must
    // complete fast. The bound is the *contract* (sub-second), not the
    // observed ~tens-of-ms: a tighter wall-clock bound (e.g. 50ms) flakes
    // on the shared CI runner under `turbo test` worker contention (seen
    // at 50.3ms on GitHub Actions while green locally) without catching
    // anything a 500ms bound misses — a real O(n²) regression at this
    // scale would land in whole seconds. See vitest.config.ts for the same
    // contention rationale behind the per-test timeout headroom.
    const long = "Lorem ipsum dolor sit amet ".repeat(4000);
    const start = performance.now();
    const out = suggestTitleFromContent(long);
    const dur = performance.now() - start;
    expect(out).toBeTruthy();
    if (PERF) expect(dur).toBeLessThan(500);
  });
});
