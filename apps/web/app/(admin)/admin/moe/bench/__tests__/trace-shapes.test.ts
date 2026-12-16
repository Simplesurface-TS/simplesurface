/**
 * The readers over the full record: a model row's prompt and reply, a tool row's args, result and deciding check
 * (each tolerating an older server's row); the dashed nodes a run reached; a job's lineage, material, count, plan per
 * slide and model calls; and a chat's turns with its offers and jobs grouped.
 */

import { describe, expect, it } from "vitest";
import {
  JOB_RECORD_LABELS,
  type BenchChatResponse,
  type BenchFileJobRow,
  type BenchJobResponse,
  type BenchRecordRef,
  type TraceStep,
} from "@simplesurface/shared";

import { mergeJob } from "../use-bench-records";
import {
  chatView,
  decisionOf,
  jobView,
  promptOf,
  reachedNodes,
  replyOf,
  slideLines,
  stepDetail,
  threadFileRows,
} from "../trace-shapes";

function step(seq: number, extra: Partial<TraceStep> = {}): TraceStep {
  return {
    seq,
    parentSeq: null,
    kind: "note",
    label: "x",
    startedAt: `2026-10-20T10:00:${String(seq).padStart(2, "0")}.000Z`,
    endedAt: null,
    ms: 0,
    model: null,
    host: null,
    tokens: null,
    usd: 0,
    input: null,
    output: null,
    ...extra,
  };
}

function jobRow(extra: Partial<BenchFileJobRow>): BenchFileJobRow {
  return {
    id: "x",
    kind: "job",
    offerId: null,
    threadId: "chat-1",
    workspaceId: "ws-1",
    format: "pptx",
    status: "running",
    tier: "casual",
    createdAt: "2026-10-20T10:00:00.000Z",
    updatedAt: "2026-10-20T10:00:00.000Z",
    heartbeatAt: null,
    finishedAt: null,
    spentUsd: 0,
    chargedUsd: 0,
    detail: {},
    ...extra,
  };
}

function ref(extra: Partial<BenchRecordRef>): BenchRecordRef {
  return {
    recordId: "r",
    scope: "job",
    jobId: null,
    parentJobId: null,
    forRoundId: null,
    messageId: null,
    startedAt: "2026-10-20T10:00:00.000Z",
    steps: 1,
    usd: 0,
    ...extra,
  };
}

describe("a row's full record", () => {
  it("reads the prompt and the reply, leaving out a malformed message", () => {
    const s = step(1, {
      kind: "model",
      prompt: {
        messages: [
          { role: "system", content: "You are Moe." },
          { role: "user", content: "Ask", images: 2 },
          { role: "nobody", content: "?" } as never,
        ],
        tools: ["search"],
        cutChars: 120,
      },
      reply: {
        text: "Answer",
        finish: "tool_calls",
        toolCalls: [{ id: "c1", name: "search", arguments: '{"q":"x"}' }],
      },
    });
    expect(promptOf(s)).toEqual({
      messages: [
        { role: "system", content: "You are Moe." },
        { role: "user", content: "Ask", images: 2 },
      ],
      tools: ["search"],
      cutChars: 120,
    });
    expect(replyOf(s)).toMatchObject({ text: "Answer", finish: "tool_calls" });
    expect(replyOf(s)!.toolCalls).toEqual([{ id: "c1", name: "search", arguments: '{"q":"x"}' }]);
  });

  it("reads toolOffers and capabilities when the record has them", () => {
    const s = step(1, {
      kind: "model",
      prompt: {
        messages: [{ role: "user", content: "excel" }],
        tools: ["make_file"],
        toolOffers: [
          {
            name: "make_file",
            description: "Offer a file. XLSX files can't be made here yet.",
            enums: { format: ["pptx", "docx"] },
          },
        ],
        capabilities: {
          xlsx: false,
          box: {
            kind: "cloud-run",
            available: false,
            checkedAt: "2026-10-26T10:00:00.000Z",
            ok: false,
          },
        },
      },
    });
    expect(promptOf(s)?.toolOffers).toEqual([
      {
        name: "make_file",
        description: "Offer a file. XLSX files can't be made here yet.",
        enums: { format: ["pptx", "docx"] },
      },
    ]);
    expect(promptOf(s)?.capabilities).toEqual({
      xlsx: false,
      box: {
        kind: "cloud-run",
        available: false,
        checkedAt: "2026-10-26T10:00:00.000Z",
        ok: false,
      },
    });
  });

  it("reads a tool's args, result and the check that decided it", () => {
    const d = stepDetail(
      step(2, {
        kind: "file",
        toolArgs: { format: "pptx", slides: 4 },
        toolResult: "No second offer: …",
        decision: { guard: "isGoAhead", verdict: "early_return", matched: "go" },
      })
    );
    expect(d.any).toBe(true);
    expect(d.toolArgs).toEqual({ format: "pptx", slides: 4 });
    expect(d.toolResult).toBe("No second offer: …");
    expect(d.decision).toEqual({ guard: "isGoAhead", verdict: "early_return", matched: "go" });
  });

  it("says nothing more for a row from an older server", () => {
    const d = stepDetail(step(3));
    expect(d).toEqual({
      prompt: null,
      reply: null,
      toolArgs: null,
      toolResult: null,
      decision: null,
      any: false,
    });
    expect(decisionOf({ decision: { guard: "x" } as never })).toBeNull();
  });
});

describe("reachedNodes", () => {
  it("reaches the offer, the runner and the format's maker from a job's records and rows", () => {
    expect([...reachedNodes([ref({ scope: "offer", jobId: "o1" })])]).toEqual(["job.offer"]);
    expect(
      [
        ...reachedNodes(
          [ref({ scope: "job", jobId: "j1" })],
          [jobRow({ id: "j1", kind: "job", format: "xlsx" })]
        ),
      ].sort()
    ).toEqual(["job.offer", "job.runner", "job.xlsx"]);
    expect([...reachedNodes([ref({ scope: "filing", jobId: "fil-1" })])].sort()).toEqual([
      "filing.guards",
      "filing.planner",
      "filing.writer",
    ]);
    expect(reachedNodes([ref({ scope: "post" })]).size).toBe(0);
  });

  it("reaches the offer and runner from the thread's own file segments", () => {
    const rows = threadFileRows([
      {
        segments: [
          { type: "text", text: "hi" },
          { type: "file_offer", offerId: "o1" },
        ],
      },
      { segments: [{ type: "file_job", jobId: "j1" }] },
    ]);
    expect(rows).toEqual([
      { id: "o1", kind: "offer", format: "" },
      { id: "j1", kind: "job", format: "" },
    ]);
    expect([...reachedNodes([], rows)].sort()).toEqual(["job.offer", "job.runner"]);
  });
});

describe("jobView", () => {
  const offer = jobRow({
    id: "o1",
    kind: "offer",
    status: "started",
    createdAt: "2026-10-20T10:00:00.000Z",
    updatedAt: "2026-10-20T10:00:10.000Z",
    detail: {
      // The analyst asked for 4 (make_file's count, kept as the hint); the offer pre-picked 5 (cover + 4).
      hints: { slides: 4 },
      request: { what: "4 slides for the expectant parent" },
      questions: [
        { id: "slides", label: "How many slides", options: ["5", "2", "10"], picked: "5" },
      ],
    },
  });
  const failed = jobRow({
    id: "j1",
    offerId: "o1",
    status: "failed",
    createdAt: "2026-10-20T10:00:10.000Z",
    heartbeatAt: "2026-10-20T10:01:00.000Z",
    finishedAt: "2026-10-20T10:03:00.000Z",
    detail: {
      endedNote: "interrupted by a restart",
      answers: { slides: "5" },
      outcome: { asked: 5, made: 6, countNote: "two more for the regions" },
    },
  });
  const res: BenchJobResponse = {
    jobId: "j1",
    chatId: "chat-1",
    rows: [failed, offer],
    lineage: { parentJobId: "o1", parentInferred: false, children: ["o2"] },
    records: [
      {
        ...ref({ recordId: "j1", scope: "job", jobId: "j1", instance: "rev-00029", steps: 4 }),
        trace: [
          step(1, { label: "record" }),
          step(2, {
            kind: "file",
            label: JOB_RECORD_LABELS.material,
            output: { answers: ["m3"], why: "the offer's answer" },
          }),
          step(3, {
            kind: "model",
            label: "slides plan",
            prompt: { messages: [{ role: "user", content: "Plan 4 slides" }] },
            reply: { text: "{…}", finish: "stop" },
          }),
          step(4, {
            kind: "file",
            label: JOB_RECORD_LABELS.plan,
            toolResult: {
              slides: [
                { page: 2, headline: "Market" },
                { page: 3, headline: "Share" },
              ],
            },
          }),
          step(5, {
            kind: "file",
            label: JOB_RECORD_LABELS.result,
            toolResult: { slides: [{ page: 2, figures: 3 }] },
          }),
        ],
      },
      {
        ...ref({
          recordId: "ev1",
          scope: "job.event",
          jobId: "j1",
          instance: "rev-00030",
          steps: 2,
        }),
        trace: [
          step(1, { label: "record" }),
          step(5, {
            kind: "check",
            label: "stale check",
            startedAt: "2026-10-20T10:02:30.000Z",
            decision: {
              guard: "staleHeartbeat",
              verdict: "failed_job",
              why: "90 s since a heartbeat",
            },
          }),
        ],
      },
    ],
  };

  it("puts the offer, the start, the status changes, the deciding check and the retry in time order", () => {
    const v = jobView(res);
    expect(v.rows.map((r) => r.id)).toEqual(["o1", "j1"]);
    expect(v.events.map((e) => e.text)).toEqual([
      "Offer made (pptx)",
      "Offer started",
      "Job started (pptx)",
      "Last heartbeat",
      "staleHeartbeat: failed_job (90 s since a heartbeat)",
      "Failed",
      "Followed by a new offer or job",
    ]);
    expect(v.events.find((e) => e.kind === "decision")!.instance).toBe("rev-00030");
    expect(v.endedNote).toBe("interrupted by a restart");
  });

  it("reads the material, the count asked / offered / made, the plan per slide next to the result, and the model calls", () => {
    const v = jobView(res);
    expect(v.material.map((m) => [m.recordId, m.step.label])).toEqual([
      ["j1", JOB_RECORD_LABELS.material],
    ]);
    // "Asked" is the analyst's 4, not the offer's pre-picked 5.
    expect(v.count).toEqual({
      asked: 4,
      askedWords: "4 slides for the expectant parent",
      offered: 5,
      picked: 5,
      made: 6,
      note: "two more for the regions",
    });
    expect(v.slideRows.plan?.step.seq).toBe(4);
    expect(v.slideRows.result?.step.seq).toBe(5);
    expect(v.slides).toEqual([
      { page: 2, planned: { page: 2, headline: "Market" }, made: { page: 2, figures: 3 } },
      { page: 3, planned: { page: 3, headline: "Share" }, made: null },
    ]);
    expect(v.calls.map((c) => c.step.label)).toEqual(["slides plan"]);
  });

  it("matches the labels the API writes, and leaves the slides to the whole-row read when the bodies are left out", () => {
    const polled: BenchJobResponse = {
      ...res,
      records: [
        {
          ...res.records[0]!,
          trace: res.records[0]!.trace.map((s) =>
            s.label === JOB_RECORD_LABELS.plan || s.label === JOB_RECORD_LABELS.result
              ? { ...s, toolResult: undefined, bodies: { toolResult: 120 } }
              : s
          ),
        },
      ],
    };
    const v = jobView(polled);
    expect(v.slides).toEqual([]);
    expect(v.slideRows.plan?.recordId).toBe("j1");
    expect(slideLines(res.records[0]!.trace[3]!, res.records[0]!.trace[4]!)).toHaveLength(2);
  });

  it("an offer with no slide hint says asked ? rather than borrowing the offer's count", () => {
    const v = jobView({
      ...res,
      rows: [
        failed,
        { ...offer, detail: { questions: [{ id: "slides", options: ["5"], picked: "5" }] } },
      ],
    });
    expect(v.count).toMatchObject({ asked: null, offered: 5, made: 6 });
  });
});

describe("chatView", () => {
  it("groups each offer with its jobs and their records, and the other records under their turn", () => {
    const res: BenchChatResponse = {
      chatId: "chat-1",
      workspaceId: "ws-1",
      title: "Maternity",
      turns: [
        {
          runId: "chat-1",
          roundId: "r2",
          workspaceId: "ws-1",
          ask: "second",
          startedAt: "2026-10-20T10:05:00.000Z",
          ms: 1,
          usd: 0,
          outcome: "ok",
          steps: 3,
          tier: "casual",
        },
        {
          runId: "chat-1",
          roundId: "r1",
          workspaceId: "ws-1",
          ask: "first",
          startedAt: "2026-10-20T10:00:00.000Z",
          ms: 1,
          usd: 0,
          outcome: "ok",
          steps: 3,
          tier: "casual",
        },
      ],
      records: [
        ref({ recordId: "j1", scope: "job", jobId: "j1" }),
        ref({ recordId: "p1", scope: "post", forRoundId: "r1" }),
        ref({ recordId: "f1", scope: "filing", jobId: "fil-1", forRoundId: "r2" }),
      ],
      jobs: [
        jobRow({ id: "j1", kind: "job", offerId: "o1", createdAt: "2026-10-20T10:01:00.000Z" }),
        jobRow({ id: "o1", kind: "offer", status: "started" }),
        jobRow({ id: "j9", kind: "job", offerId: "gone" }),
      ],
    };
    const v = chatView(res);
    expect(v.turns.map((t) => t.roundId)).toEqual(["r1", "r2"]);
    expect(v.lineages).toHaveLength(2);
    expect(v.lineages[0]!.offer!.id).toBe("o1");
    expect(v.lineages[0]!.jobs.map((j) => j.id)).toEqual(["j1"]);
    expect(v.lineages[0]!.records.map((r) => r.recordId)).toEqual(["j1"]);
    expect(v.lineages[1]!.offer).toBeNull();
    expect(v.byTurn.get("r1")!.map((r) => r.recordId)).toEqual(["p1"]);
    expect(v.byTurn.get("r2")!.map((r) => r.recordId)).toEqual(["f1"]);
  });
});

describe("mergeJob", () => {
  it("merges a read of only the new rows into those held, per record", () => {
    const held = new Map<string, Map<number, TraceStep>>();
    const res = (trace: TraceStep[]): BenchJobResponse => ({
      jobId: "j1",
      chatId: "c",
      rows: [],
      records: [
        { ...ref({ recordId: "j1", scope: "job", jobId: "j1", steps: trace.length }), trace },
      ],
      lineage: { parentJobId: null, parentInferred: false, children: [] },
    });
    mergeJob(res([step(1), step(2)]), held);
    const merged = mergeJob(res([step(3)]), held);
    expect(merged.records[0]!.trace.map((s) => s.seq)).toEqual([1, 2, 3]);
  });
});
