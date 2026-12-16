// Step 3 tests (PROBE-0-BRIEF-2026-09-24.md §12 step 3, §7 "P9. Outputs" calls.jsonl).
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CallLog } from "../calllog.js";
import type { CallLogEntry } from "../types.js";

const makeEntry = (over: Partial<CallLogEntry> = {}): CallLogEntry => ({
  callId: "call-1",
  seq: 1,
  mode: "dry",
  stage: "lap1",
  kind: "exa_search",
  host: "api.exa.ai",
  startedAt: new Date().toISOString(),
  ms: 120,
  usd: 0.007,
  usdSource: "exa_costDollars",
  attempts: 1,
  reservedUsd: 0.007,
  ...over,
});

describe("probe0 calllog", () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  it("keeps every appended entry in memory", () => {
    const log = new CallLog();
    log.append(makeEntry({ seq: 1 }));
    log.append(makeEntry({ seq: 2 }));
    expect(log.entries).toHaveLength(2);
    expect(log.entries.map((e) => e.seq)).toEqual([1, 2]);
  });

  it("appends one JSON line per call to the given file, creating parent directories", () => {
    dir = mkdtempSync(join(tmpdir(), "probe0-calllog-test-"));
    const filePath = join(dir, "nested", "calls.jsonl");
    const log = new CallLog(filePath);
    log.append(makeEntry({ seq: 1 }));
    log.append(makeEntry({ seq: 2, kind: "model", model: "deepseek-v4-flash" }));
    expect(existsSync(filePath)).toBe(true);
    const lines = readFileSync(filePath, "utf8").trim().split("\n");
    expect(lines).toHaveLength(2);
    const parsed = lines.map((l) => JSON.parse(l) as CallLogEntry);
    expect(parsed.map((e) => e.seq)).toEqual([1, 2]);
    expect(parsed[1]!.model).toBe("deepseek-v4-flash");
  });

  it("starts a fresh file on construction (a re-run does not append to a stale log)", () => {
    dir = mkdtempSync(join(tmpdir(), "probe0-calllog-test-"));
    const filePath = join(dir, "calls.jsonl");
    new CallLog(filePath).append(makeEntry({ seq: 1 }));
    const secondLog = new CallLog(filePath); // same path, new run
    secondLog.append(makeEntry({ seq: 1 }));
    const lines = readFileSync(filePath, "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
  });

  it("allEntriesAreMode confirms every line matches the run's mode (done-criterion §13.1)", () => {
    const log = new CallLog();
    log.append(makeEntry({ mode: "dry" }));
    log.append(makeEntry({ mode: "dry" }));
    expect(log.allEntriesAreMode("dry")).toBe(true);
    expect(log.allEntriesAreMode("live")).toBe(false);
  });

  it("allEntriesAreMode is vacuously true for an empty log", () => {
    expect(new CallLog().allEntriesAreMode("dry")).toBe(true);
  });
});
