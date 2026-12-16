// Reply-room fix, batch 2 test (types.ts's ReplyLogEntry has the full rationale): replies.jsonl
// keeps every raw model reply, mirroring calllog.ts's own CallLog tests.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ReplyLog } from "../replylog.js";
import type { ReplyLogEntry } from "../types.js";

const makeEntry = (over: Partial<ReplyLogEntry> = {}): ReplyLogEntry => ({
  callId: "T1:lap1",
  seq: 1,
  stage: "lap1",
  model: "deepseek-v4-flash",
  host: "fireworks",
  finish: "stop",
  content: '{"results":[]}',
  reasoningChars: 0,
  reasoning: "",
  ...over,
});

describe("probe0 replylog", () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  it("keeps every appended entry in memory", () => {
    const log = new ReplyLog();
    log.append(makeEntry({ seq: 1 }));
    log.append(makeEntry({ seq: 2 }));
    expect(log.entries).toHaveLength(2);
    expect(log.entries.map((e) => e.seq)).toEqual([1, 2]);
  });

  it("appends one JSON line per reply to the given file, creating parent directories", () => {
    dir = mkdtempSync(join(tmpdir(), "probe0-replylog-test-"));
    const filePath = join(dir, "nested", "replies.jsonl");
    const log = new ReplyLog(filePath);
    log.append(makeEntry({ seq: 1, content: "first" }));
    log.append(makeEntry({ seq: 1, content: "second (a JSON repair retry, same seq)" }));
    expect(existsSync(filePath)).toBe(true);
    const lines = readFileSync(filePath, "utf8").trim().split("\n");
    expect(lines).toHaveLength(2);
    const parsed = lines.map((l) => JSON.parse(l) as ReplyLogEntry);
    expect(parsed.map((e) => e.seq)).toEqual([1, 1]); // both share the calls.jsonl entry's seq
    expect(parsed[0]!.content).toBe("first");
    expect(parsed[1]!.content).toBe("second (a JSON repair retry, same seq)");
  });

  it("keeps a full empty content string and reasoning, not a truncated/omitted one", () => {
    dir = mkdtempSync(join(tmpdir(), "probe0-replylog-test-"));
    const filePath = join(dir, "replies.jsonl");
    const log = new ReplyLog(filePath);
    const longReasoning = "x".repeat(5000);
    log.append(
      makeEntry({
        content: "",
        reasoningChars: longReasoning.length,
        reasoning: longReasoning,
        finish: "length",
      })
    );
    const parsed = JSON.parse(readFileSync(filePath, "utf8").trim()) as ReplyLogEntry;
    expect(parsed.content).toBe("");
    expect(parsed.finish).toBe("length");
    expect(parsed.reasoning).toHaveLength(5000);
    expect(parsed.reasoningChars).toBe(5000);
  });

  it("carries toolCalls when present (the chase's own tool-calling replies)", () => {
    const log = new ReplyLog();
    log.append(
      makeEntry({
        model: "deepseek-v4-pro",
        stage: "chase",
        toolCalls: [
          {
            id: "call-1",
            type: "function",
            function: { name: "search", arguments: '{"query":"x"}' },
          },
        ],
      })
    );
    expect(log.entries[0]!.toolCalls).toHaveLength(1);
    expect(log.entries[0]!.toolCalls![0]!.function.name).toBe("search");
  });

  it("starts a fresh file on construction (a re-run does not append to a stale log)", () => {
    dir = mkdtempSync(join(tmpdir(), "probe0-replylog-test-"));
    const filePath = join(dir, "replies.jsonl");
    new ReplyLog(filePath).append(makeEntry({ seq: 1 }));
    const secondLog = new ReplyLog(filePath); // same path, new run
    secondLog.append(makeEntry({ seq: 1 }));
    const lines = readFileSync(filePath, "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
  });
});
