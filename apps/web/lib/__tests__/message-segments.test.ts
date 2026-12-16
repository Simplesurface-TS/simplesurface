/**
 * Sprint 1B (F-3) — unit tests for the message-segment runtime validation +
 * salvage boundary. Pins: valid segments pass through untouched; structurally-
 * corrupt segments (bare string, wrong shape, non-array) are salvaged to
 * tag-stripped plain text (never a broken cite / raw markup); telemetry fires
 * exactly when something was salvaged or a leaked-chip-HTML breadcrumb was seen;
 * and the guards accept/reject the right shapes.
 */

import { describe, expect, it, vi } from "vitest";
import {
  coerceMessageSegments,
  isValidMessageSegment,
  splitDocumentSegments,
  stripToPlainText,
} from "../message-segments";

describe("isValidMessageSegment", () => {
  it("accepts well-formed text and cite segments", () => {
    expect(isValidMessageSegment({ type: "text", text: "hi" })).toBe(true);
    expect(isValidMessageSegment({ type: "cite", toolUseId: "tu1", sourceIds: ["s1"] })).toBe(true);
    expect(
      isValidMessageSegment({ type: "cite", toolUseId: "tu1", sourceIds: [], claim: "x" })
    ).toBe(true);
  });

  it("rejects malformed shapes", () => {
    expect(isValidMessageSegment("just a string")).toBe(false);
    expect(isValidMessageSegment(null)).toBe(false);
    expect(isValidMessageSegment({ type: "text" })).toBe(false); // no text
    expect(isValidMessageSegment({ type: "text", text: 5 })).toBe(false); // text not string
    expect(isValidMessageSegment({ type: "cite", toolUseId: "t" })).toBe(false); // no sourceIds
    expect(isValidMessageSegment({ type: "cite", toolUseId: "t", sourceIds: [1] })).toBe(false);
    expect(
      isValidMessageSegment({ type: "cite", toolUseId: "t", sourceIds: ["s"], claim: 5 })
    ).toBe(false);
    expect(isValidMessageSegment({ type: "bogus" })).toBe(false);
  });
});

describe("stripToPlainText", () => {
  it("strips chip/markup so nothing renders as raw HTML", () => {
    expect(stripToPlainText('<button class="cite">[1]</button>')).toBe("[1]");
    expect(stripToPlainText("<sup><a href='x'>[2]</a></sup>")).toBe("[2]");
    expect(stripToPlainText("plain prose")).toBe("plain prose");
  });
});

describe("coerceMessageSegments", () => {
  it("passes valid segments through unchanged and reports nothing", () => {
    const report = vi.fn();
    const input = [
      { type: "text", text: "The market grew." },
      { type: "cite", toolUseId: "tu1", sourceIds: ["s1"], claim: "grew" },
    ];
    const out = coerceMessageSegments(input, "test", report);
    expect(out.segments).toEqual(input);
    expect(out.salvaged).toBe(0);
    expect(out.suspiciousChipHtml).toBe(0);
    expect(report).not.toHaveBeenCalled();
  });

  it("salvages a structurally-corrupt segment to tag-stripped plain text + reports", () => {
    const report = vi.fn();
    const out = coerceMessageSegments(
      [{ type: "text", text: "Good." }, "<button>[1]</button>", { type: "cite" }],
      "hydrate:assistant",
      report
    );
    expect(out.salvaged).toBe(2);
    expect(out.segments[0]).toEqual({ type: "text", text: "Good." });
    // The bare-string HTML is salvaged to plain text, tags stripped.
    expect(out.segments[1]).toEqual({ type: "text", text: "[1]" });
    // The shapeless cite ({type:'cite'} with no ids) stringifies + strips.
    expect(out.segments[2].type).toBe("text");
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith("hydrate:assistant", {
      salvaged: 2,
      suspiciousChipHtml: 0,
    });
  });

  it("flags (but does not mutate) a valid text segment carrying leaked chip HTML", () => {
    const report = vi.fn();
    const leaked = { type: "text", text: 'See <button class="citation">[1]</button> for detail.' };
    const out = coerceMessageSegments([leaked], "hydrate:assistant", report);
    // Structurally valid → passes through UNCHANGED (never corrupt real prose).
    expect(out.segments[0]).toEqual(leaked);
    expect(out.salvaged).toBe(0);
    expect(out.suspiciousChipHtml).toBe(1);
    expect(report).toHaveBeenCalledWith("hydrate:assistant", {
      salvaged: 0,
      suspiciousChipHtml: 1,
    });
  });

  it("returns [] for a non-array segments value and reports a truthy anomaly", () => {
    const report = vi.fn();
    expect(coerceMessageSegments({ not: "an array" }, "hydrate:user", report).segments).toEqual([]);
    expect(report).toHaveBeenCalledWith("hydrate:user", { salvaged: 1, suspiciousChipHtml: 0 });
  });

  it("treats null/undefined segments as a benign empty message (no report)", () => {
    const report = vi.fn();
    expect(coerceMessageSegments(null, "hydrate:user", report).segments).toEqual([]);
    expect(coerceMessageSegments(undefined, "hydrate:user", report).segments).toEqual([]);
    expect(report).not.toHaveBeenCalled();
  });

  it("11 Nov: a note code wrote under an answer (the check's 'Not done') is ours: dropped, never salvaged or reported", () => {
    const report = vi.fn();
    const out = coerceMessageSegments(
      [
        { type: "text", text: "The market grew.\n\n" },
        { type: "text", text: "*Not done: Make the .docx file.*", note: "check" },
      ],
      "hydrate:assistant",
      report
    );
    expect(out.segments).toEqual([{ type: "text", text: "The market grew.\n\n" }]);
    expect(out.salvaged).toBe(0);
    expect(report).not.toHaveBeenCalled();
  });

  it("drops a salvaged segment that strips to empty (no stray empty bubble)", () => {
    const report = vi.fn();
    const out = coerceMessageSegments(["<br/>"], "test", report);
    expect(out.segments).toEqual([]);
    expect(out.salvaged).toBe(1);
  });
});

describe("splitDocumentSegments (#44)", () => {
  const doc = { type: "document", documentId: "d1", title: "Deck.pptx", format: "pptx" };

  it("takes a saved file segment out, leaving the text and cite segments untouched", () => {
    const text = { type: "text", text: "Slides created: Deck.pptx — 6 slides." };
    const { rest, documents } = splitDocumentSegments([text, doc]);
    expect(rest).toEqual([text]);
    expect(documents).toEqual([{ documentId: "d1", title: "Deck.pptx", format: "pptx" }]);
    // What is left is all valid, so nothing is salvaged into JSON text.
    expect(coerceMessageSegments(rest, "t", null).salvaged).toBe(0);
  });

  it("drops a malformed file segment instead of leaving it to be salvaged as JSON", () => {
    const { rest, documents } = splitDocumentSegments([
      { type: "text", text: "hi" },
      { type: "document", documentId: "d1" },
      { type: "document", documentId: "d1", title: "x", format: "keynote" },
    ]);
    expect(rest).toEqual([{ type: "text", text: "hi" }]);
    expect(documents).toEqual([]);
  });

  it("passes a non-array through unchanged", () => {
    expect(splitDocumentSegments(null)).toEqual({ rest: null, documents: [] });
    expect(splitDocumentSegments("x")).toEqual({ rest: "x", documents: [] });
  });
});

describe("splitFileSegments (release #73)", () => {
  it("takes the file offer and file job segments out, keeping the text", async () => {
    const { splitFileSegments } = await import("../message-segments");
    const { rest, offerIds, jobIds } = splitFileSegments([
      { type: "text", text: "Here is what slides would be." },
      { type: "file_offer", offerId: "of1" },
      { type: "file_job", jobId: "job1" },
      { type: "file_job", jobId: "" },
    ]);
    expect(rest).toEqual([{ type: "text", text: "Here is what slides would be." }]);
    expect(offerIds).toEqual(["of1"]);
    expect(jobIds).toEqual(["job1"]);
  });

  it("passes a non-array through untouched", async () => {
    const { splitFileSegments } = await import("../message-segments");
    expect(splitFileSegments(null)).toEqual({
      rest: null,
      offerIds: [],
      jobIds: [],
      workflowJobIds: [],
      pointerIds: [],
    });
  });

  it("keeps every offer on a message, in order, and takes a pointer to an earlier card out apart from them (edit walk, 4 Nov)", async () => {
    const { splitFileSegments } = await import("../message-segments");
    const { rest, offerIds, pointerIds } = splitFileSegments([
      { type: "text", text: "The change card is up." },
      { type: "file_offer", offerId: "of1" },
      { type: "file_offer", offerId: "of2" },
      { type: "offer_pointer", offerId: "of0" },
    ]);
    // A pointer never reaches the text sanitizer (it would be shown as its JSON) and is no card of this message.
    expect(rest).toEqual([{ type: "text", text: "The change card is up." }]);
    expect(offerIds).toEqual(["of1", "of2"]);
    expect(pointerIds).toEqual(["of0"]);
  });
});
