import { describe, expect, it } from "vitest";
import { parseActivityFrame, parseRunSummary, siteOf, summaryFromMessage } from "../chat-shapes";

describe("parseRunSummary", () => {
  it("reads a summary and keeps at most 40 well-formed steps", () => {
    const steps = Array.from({ length: 45 }, (_, i) => ({ kind: "read", text: `Read ${i}` }));
    const s = parseRunSummary({
      elapsedMs: 1000,
      searches: 2.7,
      reads: 1,
      sources: 3,
      claims: 4,
      priceUsd: 0.05,
      charged: true,
      steps: [{ kind: "nope", text: "x" }, { kind: "read", text: "  " }, ...steps],
    });
    expect(s?.searches).toBe(2);
    expect(s?.steps).toHaveLength(40);
    expect(s?.steps[0]).toEqual({ kind: "read", text: "Read 0" });
  });

  it("is null without an elapsed time, and counts a missing `charged` as charged", () => {
    expect(parseRunSummary({ searches: 1 })).toBeNull();
    expect(parseRunSummary(null)).toBeNull();
    expect(parseRunSummary({ elapsedMs: 5 })?.charged).toBe(true);
  });

  it("reads the summary a history message carries", () => {
    expect(summaryFromMessage({ id: "m1", summary: { elapsedMs: 9000 } })?.elapsedMs).toBe(9000);
    expect(summaryFromMessage({ id: "m1", summary: null })).toBeNull();
    expect(summaryFromMessage({ id: "m1" })).toBeNull();
  });
});

describe("the fact mark on steps", () => {
  it("keeps a step's fact flag from the frame and the summary; absent stays absent", () => {
    expect(parseActivityFrame({ label: "Working on it", kind: "note", fact: false }).fact).toBe(
      false
    );
    expect(parseActivityFrame({ label: "Searched the web", kind: "search" }).fact).toBeUndefined();
    expect(parseActivityFrame({ label: "x", kind: "note", fact: "no" }).fact).toBeUndefined();
    const s = parseRunSummary({
      elapsedMs: 1,
      steps: [
        { kind: "note", text: "Found 3 pages so far.", fact: false },
        { kind: "search", text: "Searched the web · 3 results" },
      ],
    });
    expect(s?.steps).toEqual([
      { kind: "note", text: "Found 3 pages so far.", fact: false },
      { kind: "search", text: "Searched the web · 3 results" },
    ]);
  });
});

describe("siteOf", () => {
  it("reads the source's site, else derives it from a web address (older rows); null without a publisher", () => {
    expect(
      siteOf({ url: "https://x.example.org/a", site: "statista.com" } as { url: string })
    ).toBe("statista.com");
    expect(siteOf({ url: "https://www.statista.com/statistics/1" })).toBe("statista.com");
    expect(siteOf({ url: "document://0b6f5f3e-1111-4222-8333-444455556666" })).toBeNull();
    expect(siteOf({ url: "attachment://run/msg/1" })).toBeNull();
  });
});
