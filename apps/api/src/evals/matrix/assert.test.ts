import { describe, expect, it } from "vitest";
import {
  assertTerminal,
  getActivityTrace,
  assertNoConfidenceScore,
  assertCiteOnlyRetrieved,
  assertSourcesStableAcrossTurns,
  type SseEvent,
} from "./assert.js";

const search = (sources: Array<{ source_id: string; url: string }>): SseEvent => ({
  type: "tool_call:completed",
  name: "web_search",
  output: { sources },
});
const cite = (ids: string[]): SseEvent => ({
  type: "tool_call:started",
  name: "cite",
  input: { source_ids: ids },
});
const completed = (sources: Array<{ source_id: string; url: string }> = []): SseEvent => ({
  type: "run:completed",
  sources,
});

describe("assertTerminal", () => {
  it("returns the terminal event", () => {
    const t = assertTerminal([{ type: "run:started" }, completed()]);
    expect(t.type).toBe("run:completed");
  });
  it("accepts run:errored", () => {
    expect(assertTerminal([{ type: "run:errored" }]).type).toBe("run:errored");
  });
  it("throws when the stream never terminates", () => {
    expect(() => assertTerminal([{ type: "run:started" }])).toThrow(/no terminal/);
  });
});

describe("getActivityTrace", () => {
  it("keeps tool/activity frames in order, drops text/run frames", () => {
    const trace = getActivityTrace([
      { type: "run:started" },
      { type: "tool_call:started", name: "web_search" },
      { type: "text", value: "thinking out loud" },
      { type: "tool_call:completed", name: "web_search" },
      { type: "run:completed" },
    ]);
    expect(trace.map((e) => e.type)).toEqual(["tool_call:started", "tool_call:completed"]);
  });
});

describe("assertNoConfidenceScore", () => {
  it("passes when no numeric confidence is present", () => {
    expect(() => assertNoConfidenceScore([completed(), cite(["s1"])])).not.toThrow();
  });
  it("ignores a non-numeric confidence label (grounded/inferred is fine)", () => {
    expect(() => assertNoConfidenceScore([{ type: "cite", confidence: "inferred" }])).not.toThrow();
  });
  it("throws on a numeric confidence score, even nested", () => {
    expect(() =>
      assertNoConfidenceScore([{ type: "x", output: { claim: { confidence: 0.87 } } }])
    ).toThrow(/confidence/);
  });
});

describe("assertCiteOnlyRetrieved", () => {
  it("passes when every cited id was retrieved", () => {
    const events = [search([{ source_id: "s1", url: "https://a" }]), cite(["s1"]), completed()];
    expect(() => assertCiteOnlyRetrieved(events)).not.toThrow();
  });
  it("throws when a citation points at an un-retrieved source", () => {
    const events = [search([{ source_id: "s1", url: "https://a" }]), cite(["s2"])];
    expect(() => assertCiteOnlyRetrieved(events)).toThrow(/never retrieved/);
  });
});

describe("assertSourcesStableAcrossTurns", () => {
  it("passes when an id keeps the same url across turns", () => {
    const t1 = [completed([{ source_id: "s1", url: "https://a" }])];
    const t2 = [completed([{ source_id: "s2", url: "https://b" }])];
    expect(() => assertSourcesStableAcrossTurns([t1, t2])).not.toThrow();
  });
  it("throws on a cross-turn id collision (debt-a shape)", () => {
    const t1 = [completed([{ source_id: "s1", url: "https://a" }])];
    const t2 = [completed([{ source_id: "s1", url: "https://b" }])];
    expect(() => assertSourcesStableAcrossTurns([t1, t2])).toThrow(/collided across turns/);
  });
});
