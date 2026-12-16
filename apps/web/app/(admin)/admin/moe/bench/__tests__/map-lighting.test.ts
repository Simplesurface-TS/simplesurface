/**
 * The lighting state machine: frames light a node active, rows finish it; a row never downgrades; correction rows go
 * to the correction node; a doubt under a filing parent goes to the figure check; unknown labels count as unmapped;
 * nodes that write no rows never light; the replay prefix lights only what had started.
 */

import { describe, expect, it } from "vitest";
import { MOE_NODES, nodeOfFrame, type TraceStep, type TraceStepKind } from "@simplesurface/shared";

import {
  NO_MARKS,
  addMark,
  frameShapeOf,
  lightNodes,
  markFrame,
  replayDelayMs,
  replayOrder,
  resolveRows,
  rowsOfNode,
  unmappedRows,
} from "../map-lighting";

function step(
  seq: number,
  kind: TraceStepKind,
  label: string,
  extra: Partial<TraceStep> & { node?: string | null } = {}
): TraceStep {
  return {
    seq,
    parentSeq: null,
    kind,
    label,
    startedAt: `2026-10-19T10:00:${String(seq).padStart(2, "0")}.000Z`,
    endedAt: null,
    ms: 0,
    model: null,
    host: null,
    tokens: null,
    usd: 0,
    input: null,
    output: null,
    ...extra,
  } as TraceStep;
}

const light = (marks = NO_MARKS, steps: TraceStep[] = []) =>
  lightNodes(MOE_NODES, { marks, rows: resolveRows(steps) });

describe("frameShapeOf (the event name comes off the frame)", () => {
  it("reads the SSE event name and the fields nodeOfFrame needs", () => {
    expect(
      frameShapeOf({ type: "activity", kind: "check", stepId: "a5", label: "Checking 6 claims" })
    ).toEqual({
      event: "activity",
      kind: "check",
      stepId: "a5",
      label: "Checking 6 claims",
      name: null,
      line: null,
    });
    // content/quickwins: an edited line still lights its node, by its stable id.
    expect(
      frameShapeOf({
        type: "activity",
        kind: "file",
        stepId: "a2",
        label: "Edited",
        line: "file.offered",
      })
    ).toMatchObject({ line: "file.offered" });
    expect(frameShapeOf({ type: "tool_call:completed", name: "put_in_report" })).toMatchObject({
      event: "tool_call:completed",
      name: "put_in_report",
    });
  });

  it("names every event the map listens to and lights the node the contract says", () => {
    const cases: [Record<string, unknown>, string, string][] = [
      [{ type: "run:started", runId: "r" }, "turn.gate", "active"],
      [{ type: "run:ack", text: "On it." }, "turn.ack", "done"],
      [{ type: "activity", kind: "round", stepId: "r1" }, "turn.research", "active"],
      [{ type: "activity", kind: "search", stepId: "a1" }, "tool.search", "done"],
      [{ type: "activity", kind: "note", stepId: "so1" }, "turn.voice.sofar", "done"],
      [{ type: "activity:phrased", stepId: "r1", text: "x" }, "turn.voice.round", "done"],
      [{ type: "tool_call:completed", name: "make_file" }, "tool.make_file", "done"],
      [{ type: "text", content: "Hello" }, "turn.answer", "done"],
      [{ type: "citations:labeled", labels: [] }, "turn.check.claims", "done"],
      [{ type: "run:summary", elapsedMs: 1 }, "turn.meter", "done"],
      [{ type: "run:completed", runId: "r" }, "turn.done", "done"],
      [{ type: "run:errored", error: "boom" }, "turn.error", "done"],
    ];
    for (const [raw, node, state] of cases) {
      const shape = frameShapeOf(raw);
      expect(shape?.event).toBe(raw.type);
      expect(nodeOfFrame(shape!)).toEqual({ node, state });
    }
  });

  it("is null for a frame that names no event, and lights nothing", () => {
    expect(frameShapeOf({ roundId: "round-1" })).toBeNull();
    expect(frameShapeOf({ type: 5 })).toBeNull();
    expect(markFrame(NO_MARKS, { roundId: "round-1" })).toBe(NO_MARKS);
    expect(markFrame(NO_MARKS, { type: "credit:warning" })).toBe(NO_MARKS);
  });
});

describe("marks", () => {
  it("done is final: an active mark after a done one changes nothing, and the same object comes back", () => {
    const done = addMark(NO_MARKS, { node: "tool.search", state: "done" });
    expect(addMark(done, { node: "tool.search", state: "active" })).toBe(done);
    expect(addMark(done, { node: "tool.search", state: "done" })).toBe(done);
    const active = addMark(NO_MARKS, { node: "turn.research", state: "active" });
    expect(addMark(active, { node: "turn.research", state: "done" })).toEqual({
      "turn.research": "done",
    });
  });
});

describe("lightNodes", () => {
  it("starts every node dark", () => {
    const l = light();
    expect(Object.keys(l)).toHaveLength(MOE_NODES.length);
    expect(Object.values(l).every((n) => n.state === "dark" && n.rows === 0)).toBe(true);
  });

  it("a frame lights the running step active, and its row finishes it with figures", () => {
    const marks = markFrame(NO_MARKS, { type: "activity", kind: "round", stepId: "r1" });
    expect(light(marks)["turn.research"]).toMatchObject({ state: "active", rows: 0 });

    const rows = [
      step(3, "model", "research", {
        usd: 0.012,
        ms: 28_000,
        model: "kimi-k2",
        host: "fireworks",
        tokens: { input: 9_000, cachedInput: 4_000, output: 700 },
      }),
    ];
    expect(light(marks, rows)["turn.research"]).toEqual({
      state: "done",
      rows: 1,
      usd: 0.012,
      ms: 28_000,
      model: "kimi-k2",
      host: "fireworks",
      tokensIn: 9_000,
      tokensOut: 700,
    });
  });

  it("draws a node the run reached through its jobs or filings like one that records: its rows light it", () => {
    const rows = resolveRows([
      step(1, "model", "research"),
      step(2, "note", "x", { node: "filing.guards" }),
    ]);
    // Not reached: a row never lights a node that writes no rows.
    expect(lightNodes(MOE_NODES, { rows })["filing.guards"]!.state).toBe("dark");
    const lit = lightNodes(MOE_NODES, { rows, reached: new Set(["filing.guards"]) });
    expect(lit["filing.guards"]).toMatchObject({ state: "done", rows: 1 });
  });

  it("a frame's done mark lights the node done with no figures until its row lands", () => {
    const marks = markFrame(NO_MARKS, { type: "activity", kind: "search", stepId: "a1" });
    expect(light(marks)["tool.search"]).toMatchObject({ state: "done", rows: 0, usd: 0 });
    const withRow = light(marks, [step(4, "search", "exa", { usd: 0.007, ms: 900 })]);
    expect(withRow["tool.search"]).toMatchObject({ state: "done", rows: 1, usd: 0.007, ms: 900 });
  });

  it("a row never downgrades a node, and a later active mark does not either", () => {
    const rows = [step(3, "model", "research", { model: "m" })];
    const marks = addMark(NO_MARKS, { node: "turn.research", state: "active" });
    expect(light(marks, rows)["turn.research"]!.state).toBe("done");
  });

  it("sums the rows per node and keeps the model and host of the last model row", () => {
    const rows = [
      step(2, "model", "research", { usd: 0.01, ms: 1000, model: "a", host: "h1" }),
      step(5, "model", "research", { usd: 0.02, ms: 2000, model: "b", host: "h2" }),
      step(3, "note", "round 1", { ms: 500 }),
    ];
    // Rows arrive out of seq order: the last by seq wins, whatever the arrival order.
    const l = lightNodes(MOE_NODES, { rows: resolveRows([rows[1]!, rows[0]!, rows[2]!]) });
    expect(l["turn.research"]).toMatchObject({ rows: 3, ms: 3500, model: "b", host: "h2" });
    expect(l["turn.research"]!.usd).toBeCloseTo(0.03, 10);
  });

  it("nodes that write no rows never light, from a frame or a row", () => {
    const marks = markFrame(NO_MARKS, { type: "run:summary", elapsedMs: 1 });
    expect(marks["turn.meter"]).toBe("done");
    expect(light(marks)["turn.meter"]!.state).toBe("dark");
    const rows = lightNodes([{ id: "x", records: false }], {
      marks: { x: "done" },
      rows: [{ row: step(1, "gate", "gate"), node: "x" }],
    });
    expect(rows.x!.state).toBe("dark");
    expect(rows.x!.rows).toBe(0);
  });

  it("nodes with no frame of their own go from dark straight to done on their row", () => {
    const l = light(NO_MARKS, [step(1, "brief", "workspace"), step(2, "plan", "plan")]);
    expect(l["turn.brief"]!.state).toBe("done");
    expect(l["turn.plan"]!.state).toBe("done");
    expect(l["turn.gate"]!.state).toBe("dark");
  });

  it("ignores a mark for a node the registry does not have", () => {
    const l = lightNodes(MOE_NODES, { marks: { "turn.nope": "done" } });
    expect(l["turn.nope"]).toBeUndefined();
  });
});

describe("resolveRows", () => {
  it("sends a doubt under a put_in_report parent to the figure check, and any other doubt to code doubts", () => {
    const steps = [
      step(1, "report", "put_in_report"),
      step(2, "check", "doubt", { parentSeq: 1 }),
      step(3, "check", "doubt"),
    ];
    expect(resolveRows(steps).map((r) => r.node)).toEqual([
      "tool.put_in_report",
      "filing.figure_check",
      "turn.check.doubts",
    ]);
    const l = light(NO_MARKS, steps);
    expect(l["filing.figure_check"]!.state).toBe("done");
    expect(l["turn.check.doubts"]!.state).toBe("done");
  });

  it("counts rows no node claims as unmapped, and lists them", () => {
    const steps = [
      step(1, "gate", "gate"),
      step(2, "note", "something new"),
      step(3, "file", "zip"),
    ];
    const resolved = resolveRows(steps);
    expect(unmappedRows(resolved).map((r) => r.label)).toEqual(["something new", "zip"]);
    expect(rowsOfNode(resolved, "turn.gate")).toHaveLength(1);
  });

  it("takes the server's node field when it names a known node, and counts an unknown one as unmapped", () => {
    const steps = [
      step(1, "read", "page", { node: "tool.search" }),
      step(2, "read", "page", { node: "turn.not_a_node" }),
      step(3, "read", "page", { node: null }),
    ];
    expect(resolveRows(steps).map((r) => r.node)).toEqual(["tool.search", null, "tool.read"]);
  });

  it("holds the server's node to the registry the page drew, when one is given", () => {
    const known = new Set(["tool.search", "turn.future"]);
    const steps = [step(1, "read", "page", { node: "turn.future" }), step(2, "gate", "gate")];
    expect(resolveRows(steps, known).map((r) => r.node)).toEqual(["turn.future", null]);
  });
});

describe("replay", () => {
  const steps = [
    step(1, "gate", "gate", { startedAt: "2026-10-19T10:00:00.000Z" }),
    step(3, "search", "exa", { startedAt: "2026-10-19T10:00:05.000Z" }),
    step(2, "brief", "workspace", { startedAt: "2026-10-19T10:00:05.000Z" }),
    step(4, "read", "page", { startedAt: "2026-10-19T10:00:02.000Z" }),
  ];

  it("orders rows by start time, then seq, without touching its input", () => {
    const resolved = resolveRows(steps);
    const ordered = replayOrder(resolved);
    expect(ordered.map((r) => r.row.seq)).toEqual([1, 4, 2, 3]);
    expect(resolved.map((r) => r.row.seq)).toEqual([1, 3, 2, 4]);
  });

  it("lights only the nodes the first k rows reach", () => {
    const ordered = replayOrder(resolveRows(steps));
    const at = (k: number) => lightNodes(MOE_NODES, { rows: ordered.slice(0, k) });
    expect(at(0)["turn.gate"]!.state).toBe("dark");
    expect(at(1)["turn.gate"]!.state).toBe("done");
    expect(at(1)["tool.read"]!.state).toBe("dark");
    expect(at(2)["tool.read"]!.state).toBe("done");
    expect(at(2)["tool.search"]!.state).toBe("dark");
    expect(at(4)["tool.search"]!.state).toBe("done");
  });

  it("waits a tenth of the real gap before a row, between a blink and two seconds", () => {
    const ordered = replayOrder(resolveRows(steps));
    expect(replayDelayMs(ordered, 0)).toBe(40);
    expect(replayDelayMs(ordered, 1)).toBe(200); // 2 s real
    expect(replayDelayMs(ordered, 2)).toBe(300); // 3 s real
    expect(replayDelayMs(ordered, 3)).toBe(40); // same instant: a blink
    const far = replayOrder(
      resolveRows([
        step(1, "gate", "gate", { startedAt: "2026-10-19T10:00:00.000Z" }),
        step(2, "brief", "b", { startedAt: "2026-10-19T11:00:00.000Z" }),
      ])
    );
    expect(replayDelayMs(far, 1)).toBe(2000);
  });
});
