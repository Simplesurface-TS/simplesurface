// F3 (2026-09-25): a replay replays the saved run's own lap-1 queries and reads (replay/decisions.ts).
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadSavedLap1Decisions } from "../replay/decisions.js";

const dir = mkdtempSync(join(tmpdir(), "probe0-decisions-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("replay/decisions.ts: loadSavedLap1Decisions", () => {
  it("collects each target's lap-1 queries in order and its lap-1 read URLs -- nothing from later stages", () => {
    const lines = [
      { callId: "T1:search:1", stage: "lap1", kind: "exa_search", query: "q one" },
      { callId: "T1:read", stage: "lap1", kind: "exa_read", urls: ["https://a/1", "https://a/2"] },
      { callId: "T1:lap1", stage: "lap1", kind: "model" },
      { callId: "T10:search:1", stage: "lap1", kind: "exa_search", query: "q ten A" },
      { callId: "T10:search:2", stage: "lap1", kind: "exa_search", query: "q ten B" },
      { callId: "T10:read", stage: "lap1", kind: "exa_read", urls: ["https://b/1"] },
      { callId: "T1:lap2a-read", stage: "lap2a", kind: "exa_read", urls: ["https://a/9"] },
    ];
    writeFileSync(join(dir, "calls.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    const d = loadSavedLap1Decisions(dir);
    expect(d.get("T1")).toEqual({ queries: ["q one"], reads: ["https://a/1", "https://a/2"] });
    expect(d.get("T10")).toEqual({ queries: ["q ten A", "q ten B"], reads: ["https://b/1"] });
    expect([...d.keys()]).toEqual(["T1", "T10"]);
  });
  it("refuses a saved run folder with no calls.jsonl", () => {
    expect(() => loadSavedLap1Decisions(join(dir, "missing"))).toThrow(/no calls\.jsonl/);
  });
});
