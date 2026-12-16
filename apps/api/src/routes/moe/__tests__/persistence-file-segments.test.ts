/** The Document Engine's chat segments (LEAD-CONTRACT.md §3) ride the stored segments unchanged. */
import { describe, expect, it } from "vitest";
import { dedupeAdjacentTextSegments, type StoredMessageSegment } from "../persistence.js";

describe("file segments", () => {
  it("are stored as they are, next to the answer's text", () => {
    const segments: StoredMessageSegment[] = [
      { type: "text", text: "Five of six parts have material." },
      { type: "file_offer", offerId: "00000000-0000-4000-8000-0000000000f1" },
      { type: "file_job", jobId: "00000000-0000-4000-8000-0000000000f2" },
      { type: "file_job", jobId: "00000000-0000-4000-8000-0000000000f2" },
    ];
    expect(dedupeAdjacentTextSegments(segments)).toEqual(segments);
  });
});
