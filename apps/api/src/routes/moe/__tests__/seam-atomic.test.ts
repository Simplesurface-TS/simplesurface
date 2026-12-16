/**
 * Sprint 1B (B) — pure unit tests for `dedupeAdjacentTextSegments`, the
 * segment-level idempotency guard applied (dark, behind MOE_SEAM_ATOMIC) at
 * the assistant-turn persist boundary. No DB here — the atomic-finalize seam
 * bump + GREATEST monotonicity are covered by the DB-integration suite
 * (persistence.test.ts). This pins the collapse logic: only EXACT adjacent
 * duplicate text segments are dropped; cites, non-identical text, and a
 * legitimately-repeated paragraph separated by other content are preserved.
 */

import { describe, expect, it } from "vitest";
import { dedupeAdjacentTextSegments, type MessageSegment } from "../persistence.js";

describe("dedupeAdjacentTextSegments", () => {
  it("collapses an exact adjacent-duplicate text segment", () => {
    const segments: MessageSegment[] = [
      { type: "text", text: "EV sales grew 23% in Q2." },
      { type: "text", text: "EV sales grew 23% in Q2." },
    ];
    expect(dedupeAdjacentTextSegments(segments)).toEqual([
      { type: "text", text: "EV sales grew 23% in Q2." },
    ]);
  });

  it("preserves distinct adjacent text segments", () => {
    const segments: MessageSegment[] = [
      { type: "text", text: "First paragraph." },
      { type: "text", text: "Second paragraph." },
    ];
    expect(dedupeAdjacentTextSegments(segments)).toEqual(segments);
  });

  it("never drops cite segments and keeps them between text", () => {
    const segments: MessageSegment[] = [
      { type: "text", text: "Claim." },
      { type: "cite", toolUseId: "tu-1", sourceIds: ["s1"], claim: "grew 23%" },
      { type: "text", text: "Claim." },
    ];
    // The two "Claim." text segments are NOT adjacent (a cite sits between),
    // so both survive — only immediate duplicates collapse.
    expect(dedupeAdjacentTextSegments(segments)).toEqual(segments);
  });

  it("does not collapse two adjacent empty text segments (length-0 guard)", () => {
    const segments: MessageSegment[] = [
      { type: "text", text: "" },
      { type: "text", text: "" },
    ];
    expect(dedupeAdjacentTextSegments(segments)).toEqual(segments);
  });

  it("is idempotent and order-preserving on a mixed array", () => {
    const segments: MessageSegment[] = [
      { type: "text", text: "A" },
      { type: "text", text: "A" },
      { type: "cite", toolUseId: "tu-2", sourceIds: ["s2"] },
      { type: "text", text: "B" },
      { type: "text", text: "B" },
      { type: "text", text: "C" },
    ];
    const once = dedupeAdjacentTextSegments(segments);
    expect(once).toEqual([
      { type: "text", text: "A" },
      { type: "cite", toolUseId: "tu-2", sourceIds: ["s2"] },
      { type: "text", text: "B" },
      { type: "text", text: "C" },
    ]);
    // Re-running is a no-op.
    expect(dedupeAdjacentTextSegments(once)).toEqual(once);
  });

  it("returns an empty array unchanged", () => {
    expect(dedupeAdjacentTextSegments([])).toEqual([]);
  });
});
