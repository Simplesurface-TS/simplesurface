/**
 * Sprint M2 / PR M2-A leg 2 — unit tests for bare-prose-citation resolution.
 * Pins: an explicit `[sN]` that resolves is turned into a real cite marker;
 * an explicit `[sN]` that doesn't resolve is stripped (with clean spacing);
 * a bare `[N]` is LEFT as written even when sN exists (wave 1.2 C: it is a
 * chat display number, never a session id); cite segments + tokenless text
 * pass through untouched.
 */

import { describe, expect, it } from "vitest";
import { resolveProseCitationTokens } from "../resolve-prose-citations.js";
import type { MessageSegment } from "../persistence.js";

const has = (ids: string[]) => (id: string) => ids.includes(id);

describe("resolveProseCitationTokens", () => {
  it("synthesizes a cite marker for an explicit [sN] that resolves", () => {
    const segs: MessageSegment[] = [{ type: "text", text: "Organic [s3] certified." }];
    const { segments, synthesized, stripped } = resolveProseCitationTokens(segs, has(["s3"]));
    expect(synthesized).toBe(1);
    expect(stripped).toBe(0);
    expect(segments).toEqual([
      { type: "text", text: "Organic " },
      { type: "cite", toolUseId: "prose-cite:0:1:s3", sourceIds: ["s3"] },
      { type: "text", text: " certified." },
    ]);
  });

  it("leaves a bare [N] as written even when sN exists: it is a display number, not a session id", () => {
    const segs: MessageSegment[] = [
      {
        type: "text",
        text: "| Market size | USD 23.28 billion | [1] |\n| Rate | 95.15 INR/USD | [2] |",
      },
    ];
    const { segments, synthesized, stripped } = resolveProseCitationTokens(segs, has(["s1", "s2"]));
    expect(synthesized).toBe(0);
    expect(stripped).toBe(0);
    expect(segments).toEqual(segs);
  });

  it("strips an explicit [sN] that does not resolve, keeping clean spacing", () => {
    const segs: MessageSegment[] = [{ type: "text", text: "foo [s9] bar" }];
    const { segments, stripped, synthesized } = resolveProseCitationTokens(segs, has([]));
    expect(synthesized).toBe(0);
    expect(stripped).toBe(1);
    expect(segments).toEqual([{ type: "text", text: "foo bar" }]);
  });

  it("LEAVES an unresolved bare [N] so years / enumerations are not corrupted", () => {
    const segs: MessageSegment[] = [{ type: "text", text: "In [2024] the top [5] players grew." }];
    const { segments, synthesized, stripped } = resolveProseCitationTokens(segs, has([]));
    expect(synthesized).toBe(0);
    expect(stripped).toBe(0);
    expect(segments).toEqual([{ type: "text", text: "In [2024] the top [5] players grew." }]);
  });

  it("handles multiple tokens in one segment", () => {
    const segs: MessageSegment[] = [{ type: "text", text: "A [s1] and B [s2] and C [s9]." }];
    const { segments, synthesized, stripped } = resolveProseCitationTokens(segs, has(["s1", "s2"]));
    expect(synthesized).toBe(2);
    expect(stripped).toBe(1);
    const cites = segments.filter((s) => s.type === "cite");
    expect(cites.map((c) => (c.type === "cite" ? c.sourceIds[0] : ""))).toEqual(["s1", "s2"]);
    // the unresolved [s9] is gone, text still reads cleanly
    const text = segments
      .filter((s): s is Extract<MessageSegment, { type: "text" }> => s.type === "text")
      .map((s) => s.text)
      .join("|");
    expect(text).not.toContain("[s9]");
    // stripped token before "." heals the spacing -> "C." not "C ."
    expect(text).toContain("C.");
    expect(text).not.toContain("C .");
  });

  it("passes tokenless text and existing cite segments through untouched (object identity)", () => {
    const cite: MessageSegment = { type: "cite", toolUseId: "tu1", sourceIds: ["s1"] };
    const text: MessageSegment = { type: "text", text: "No tokens here." };
    const { segments, synthesized, stripped } = resolveProseCitationTokens(
      [text, cite],
      has(["s1"])
    );
    expect(synthesized).toBe(0);
    expect(stripped).toBe(0);
    expect(segments[0]).toBe(text); // same object, no reallocation
    expect(segments[1]).toBe(cite);
  });
});
