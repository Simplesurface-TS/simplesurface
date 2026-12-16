/** The record keeps where each citation points, with the page of the passage (read by the bench's citation_pages). */
import { describe, expect, it } from "vitest";
import { addPassage, fileSource, newEvidence } from "../evidence.js";
import { extractClaims } from "../cite.js";
import { citedPlaces } from "../cited-places.js";

describe("citedPlaces", () => {
  it("lists each claim with the passages it cites and their pages", () => {
    const ev = newEvidence();
    const src = fileSource(ev, "doc-1", "annual-report.pdf");
    const p124 = addPassage(ev, src, "Page 124: Segment note. Segment revenue was 4,210 million.");
    const p160 = addPassage(ev, src, "Page 160: Auditor fees were 1.8 million.");
    const claims = extractClaims(
      `Segment revenue was 4,210 million [${p124.id}]. Auditor fees were 1.8 million [${p160.id}]. No cite here.`,
      ev
    );
    const placed = citedPlaces(claims, ev);
    expect(placed.map((c) => c.cites.map((x) => [x.id, x.page]))).toEqual([
      [[p124.id, 124]],
      [[p160.id, 160]],
    ]);
    expect(placed[0]!.claim).toBe("Segment revenue was 4,210 million.");
    expect(placed[0]!.cites[0]!.text).toContain("4,210 million");
  });

  it("a passage with no page label has a null page; a whole-source cite is left out", () => {
    const ev = newEvidence();
    const src = fileSource(ev, "doc-2", "notes.pdf");
    const p = addPassage(ev, src, "Revenue was 9 million.");
    const claims = extractClaims(`Revenue was 9 million [${p.id}]. And more [${src.id}].`, ev);
    const placed = citedPlaces(claims, ev);
    expect(placed).toHaveLength(1);
    expect(placed[0]!.cites[0]).toMatchObject({ id: p.id, page: null });
  });

  it("keeps at most 40 claims, and cuts a passage at 1,200 characters", () => {
    const ev = newEvidence();
    const src = fileSource(ev, "doc-3", "long.pdf");
    const passages = Array.from({ length: 45 }, (_, i) =>
      addPassage(ev, src, `Page ${i + 1}: ${"x".repeat(1500)} unique${i}`)
    );
    const claims = passages.flatMap((p, i) =>
      extractClaims(`Claim number ${i} states a thing [${p.id}].`, ev)
    );
    const placed = citedPlaces(claims, ev);
    expect(placed).toHaveLength(40);
    expect(placed[0]!.cites[0]!.text.length).toBe(1200);
  });
});
