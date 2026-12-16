// toServedSteps (evals/bench/load.ts): the rows the steps route serves, each with the registry node that wrote it.
// No database: the rows are plain objects of the stored shape.
import { describe, expect, it } from "vitest";
import { traceStepSchema } from "@simplesurface/shared";
import type { MoeRunStepRow } from "../../../db/schema.js";
import { toServedSteps, toTraceStep } from "../load.js";

const T0 = new Date("2026-10-19T10:00:00.000Z");

let seq = 0;
/** One stored row; `seq` runs on from the last unless given. */
function row(
  kind: string,
  label: string,
  o: { seq?: number; parentSeq?: number | null } = {}
): MoeRunStepRow {
  seq = o.seq ?? seq + 1;
  return {
    id: `row-${seq}`,
    runId: "run",
    roundId: "round",
    workspaceId: "ws",
    seq,
    parentSeq: o.parentSeq ?? null,
    kind,
    label,
    startedAt: T0,
    endedAt: T0,
    ms: 0,
    model: null,
    host: null,
    tokens: null,
    usd: "0.000000",
    input: null,
    output: null,
    createdAt: T0,
  } as unknown as MoeRunStepRow;
}

const nodes = (rows: MoeRunStepRow[]) => toServedSteps(rows).map((s) => [s.seq, s.node]);

describe("toServedSteps", () => {
  it("gives each row the node its kind and label name, and null to a label nobody claims", () => {
    seq = 0;
    const rows = [
      row("gate", "gate"),
      row("brief", "briefing"),
      row("plan", "plan"),
      row("model", "voice.start"),
      row("note", "round 1"),
      row("note", "Working on it"),
      row("note", "something no node claims"),
      row("done", "Done"),
    ];
    expect(nodes(rows)).toEqual([
      [1, "turn.gate"],
      [2, "turn.brief"],
      [3, "turn.plan"],
      [4, "turn.ack"],
      [5, "turn.research"],
      [6, "turn.ack"],
      [7, null],
      [8, "turn.done"],
    ]);
  });

  it("tells a doubt under put_in_report (the filing's) from one under a round (the turn's)", () => {
    seq = 0;
    const rows = [
      row("note", "round 1"), // 1
      row("report", "put_in_report"), // 2
      row("check", "doubt", { parentSeq: 2 }), // 3
      row("check", "figure check", { parentSeq: 2 }), // 4
      row("check", "doubt", { parentSeq: 1 }), // 5
      row("check", "doubt"), // 6: no parent
    ];
    expect(nodes(rows)).toEqual([
      [1, "turn.research"],
      [2, "tool.put_in_report"],
      [3, "filing.figure_check"],
      [4, "filing.figure_check"],
      [5, "turn.check.doubts"],
      [6, "turn.check.doubts"],
    ]);
  });

  it("keeps a turn with no correction in its own nodes, whatever the seq order", () => {
    seq = 0;
    // A step that ends late carries a lower seq than rows already written: the parent is found by seq, not position.
    const rows = [
      row("report", "put_in_report", { seq: 2 }),
      row("check", "doubt", { seq: 5, parentSeq: 2 }),
    ];
    expect(nodes(rows)).toEqual([
      [2, "tool.put_in_report"],
      [5, "filing.figure_check"],
    ]);
  });

  it("serves the same rows as toTraceStep plus the node, and they still parse as a TraceStep", () => {
    seq = 0;
    const rows = [row("gate", "gate"), row("note", "nobody's")];
    const served = toServedSteps(rows);
    served.forEach((s, i) => {
      const { node, scope, jobId, parentJobId, ...rest } = s;
      expect(rest).toEqual(toTraceStep(rows[i]!));
      expect([scope, jobId, parentJobId]).toEqual(["turn", null, null]);
      expect(node === null || typeof node === "string").toBe(true);
      expect(traceStepSchema.safeParse(s).success).toBe(true);
    });
    // The old shape (no node) still parses: the field is optional.
    expect(traceStepSchema.safeParse(toTraceStep(rows[0]!)).success).toBe(true);
  });

  it("lifts the full record out of the stored input and output (Move 2a)", () => {
    seq = 0;
    const model = row("model", "research");
    model.input = { prompt: { messages: [{ role: "user", content: "q" }] } };
    model.output = { finish: "stop", reply: { text: "a", finish: "stop" } };
    const file = row("file", "make_file");
    file.input = { format: "pptx", toolArgs: { format: "pptx", slides: 4 } };
    // C4b: make_file no longer refuses by word pattern; the record keeps what the ask matched.
    file.output = {
      offered: false,
      toolResult: "No offer: …",
      decision: { guard: "pendingFileAsk", verdict: "pass", matched: "go" },
    };
    const [m, f] = toServedSteps([model, file]);
    expect(m!.prompt).toEqual({ messages: [{ role: "user", content: "q" }] });
    expect(m!.reply).toEqual({ text: "a", finish: "stop" });
    expect(m!.input).toBeNull();
    expect(m!.output).toEqual({ finish: "stop" });
    expect(f!.toolArgs).toEqual({ format: "pptx", slides: 4 });
    expect(f!.toolResult).toBe("No offer: …");
    expect(f!.decision).toEqual({ guard: "pendingFileAsk", verdict: "pass", matched: "go" });
    expect(f!.input).toEqual({ format: "pptx" });
    expect(f!.output).toEqual({ offered: false });
    for (const s of [m, f]) expect(traceStepSchema.safeParse(s).success).toBe(true);
  });

  it("serves a record outside the turn with its scope, lineage and its node on the header and done rows", () => {
    seq = 0;
    const header = row("note", "record");
    header.input = {
      record: {
        scope: "job",
        jobId: "job-1",
        parentJobId: "offer-1",
        forRoundId: null,
        messageId: null,
        instance: "rev-1",
      },
    };
    const served = toServedSteps([
      header,
      row("file", "job.start"),
      row("model", "slides plan"),
      row("done", "Done"),
    ]);
    expect(served.map((s) => s.node)).toEqual([
      "job.runner",
      "job.runner",
      "job.pptx",
      "job.runner",
    ]);
    for (const s of served) {
      expect(s.scope).toBe("job");
      expect(s.jobId).toBe("job-1");
      expect(s.parentJobId).toBe("offer-1");
    }
    // A post-turn request's header is its work's node.
    seq = 0;
    const post = row("note", "record");
    post.input = {
      record: { scope: "post", jobId: null, parentJobId: null, forRoundId: "r", messageId: "m" },
    };
    expect(
      toServedSteps([post, row("model", "voice.replies"), row("note", "replies")]).map(
        (s) => s.node
      )
    ).toEqual(["chat.replies", "chat.replies", "chat.replies"]);
  });
});
