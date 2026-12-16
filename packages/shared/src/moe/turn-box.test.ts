import { describe, expect, it } from "vitest";
import type { TraceStep } from "./bench.js";
import { segmentsOf, stepsTimeline, type TurnBoxFill } from "./turn-box.js";

const T0 = Date.parse("2026-10-29T10:00:00.000Z");
const step = (seq: number, at: number, ms: number, o: Partial<TraceStep> = {}): TraceStep => ({
  seq,
  parentSeq: null,
  kind: "model",
  label: "research",
  startedAt: new Date(T0 + at).toISOString(),
  endedAt: new Date(T0 + at + ms).toISOString(),
  ms,
  model: null,
  host: null,
  tokens: null,
  usd: 0,
  input: null,
  output: null,
  ...o,
});

describe("stepsTimeline", () => {
  it("orders the steps by start, marks a host the call gave up on, shows a pause over 10 s as a gap, done last", () => {
    const rows = stepsTimeline([
      step(9, 0, 171_000, { kind: "done", label: "Done" }),
      step(1, 0, 200, { kind: "gate", label: "gate" }),
      step(2, 300, 90_000, {
        model: "deepseek",
        host: "fireworks",
        output: { finish: "error", hostFailed: { why: "first_byte_timeout", waitedMs: 90_000 } },
      }),
      step(3, 90_400, 20_000, { model: "deepseek", host: "together", usd: 0.01 }),
      step(4, 125_000, 1_000, { kind: "check", label: "answer check" }),
    ]);
    expect(rows.map((r) => (r.type === "gap" ? "gap" : r.step.seq))).toEqual([
      1,
      2,
      3,
      "gap",
      4,
      9,
    ]);
    const failed = rows.find((r) => r.type === "step" && r.step.seq === 2);
    expect(failed).toMatchObject({ hostFailed: { why: "first_byte_timeout" }, offsetMs: 300 });
    expect(rows.find((r) => r.type === "step" && r.step.seq === 3)).toMatchObject({
      hostFailed: null,
    });
    expect(rows[3]).toEqual({ type: "gap", offsetMs: 110_400, ms: 14_600 });
    expect(rows.at(-1)).toMatchObject({ type: "step", offsetMs: 0, ms: 171_000 });
  });

  it("shows no gap while an earlier, longer step is still running", () => {
    const rows = stepsTimeline([
      step(1, 0, 60_000),
      step(2, 30_000, 1_000),
      step(3, 55_000, 1_000),
    ]);
    expect(rows.every((r) => r.type === "step")).toBe(true);
  });
});

describe("segmentsOf", () => {
  const fill = (start: number, end: number): TurnBoxFill => ({
    start,
    end,
    name: "tools",
    key: "prompt:reach.TOOL.search",
    source: "reach.offered: search",
    exact: true,
  });

  it("cuts a text at its fills and reads back whole", () => {
    const text = "WHAT YOU CAN DO\n- search: the web";
    const segs = segmentsOf(text, [fill(16, 33)]);
    expect(segs.map((s) => [s.text, !!s.fill])).toEqual([
      ["WHAT YOU CAN DO\n", false],
      ["- search: the web", true],
    ]);
  });

  it("drops a fill that overlaps an earlier one or runs past the text", () => {
    const segs = segmentsOf("abcdef", [fill(0, 3), fill(2, 4), fill(5, 99)]);
    expect(segs.map((s) => s.text).join("")).toBe("abcdef");
    expect(segs.filter((s) => s.fill)).toHaveLength(1);
  });
});
