/**
 * Phase 1c.2 — pure unit tests for `applyLabelsToSegments`, the segment
 * patcher that `applyCitationLabels` wraps with a DB read-modify-write.
 * No DB here (the round-trip is covered by the DB-integration suite); this
 * pins the patch logic: only matching cites get the label, text segments
 * and unmatched cites pass through, and re-applying is a no-op.
 */

import { describe, expect, it } from "vitest";
import { applyLabelsToSegments, type MessageSegment } from "../persistence.js";
import type { MoeCitationLabel } from "@simplesurface/shared";

const labels = new Map<string, MoeCitationLabel>([
  ["tu-1", "grounded"],
  ["tu-2", "inferred"],
]);

describe("applyLabelsToSegments", () => {
  it("patches the label onto matching cite segments only", () => {
    const segments: MessageSegment[] = [
      { type: "text", text: "EV sales grew." },
      { type: "cite", toolUseId: "tu-1", sourceIds: ["s1"], claim: "grew 23%" },
      { type: "cite", toolUseId: "tu-2", sourceIds: ["s2"], claim: "from memory" },
    ];
    const { segments: next, changed } = applyLabelsToSegments(segments, labels);
    expect(changed).toBe(true);
    expect(next[0]).toEqual({ type: "text", text: "EV sales grew." });
    expect(next[1]).toMatchObject({ type: "cite", toolUseId: "tu-1", label: "grounded" });
    expect(next[2]).toMatchObject({ type: "cite", toolUseId: "tu-2", label: "inferred" });
  });

  it("leaves a cite with no label entry untouched", () => {
    const segments: MessageSegment[] = [
      { type: "cite", toolUseId: "tu-unknown", sourceIds: ["s9"] },
    ];
    const { segments: next, changed } = applyLabelsToSegments(segments, labels);
    expect(changed).toBe(false);
    expect(next[0]).not.toHaveProperty("label");
  });

  it("is idempotent — re-applying the same label reports no change", () => {
    const segments: MessageSegment[] = [
      { type: "cite", toolUseId: "tu-1", sourceIds: ["s1"], label: "grounded" },
    ];
    const { changed } = applyLabelsToSegments(segments, labels);
    expect(changed).toBe(false);
  });

  it("reports a change when an existing label differs", () => {
    const segments: MessageSegment[] = [
      { type: "cite", toolUseId: "tu-2", sourceIds: ["s2"], label: "grounded" },
    ];
    const { segments: next, changed } = applyLabelsToSegments(segments, labels);
    expect(changed).toBe(true);
    expect(next[0]).toMatchObject({ label: "inferred" });
  });

  it("does not mutate the input segment objects", () => {
    const cite: MessageSegment = { type: "cite", toolUseId: "tu-1", sourceIds: ["s1"] };
    const segments: MessageSegment[] = [cite];
    applyLabelsToSegments(segments, labels);
    expect(cite).not.toHaveProperty("label");
  });
});
