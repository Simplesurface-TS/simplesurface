import { describe, expect, it } from "vitest";
import {
  BenchExpectationSchema,
  BenchRunsQuerySchema,
  BenchRunsResponseSchema,
  benchRunVerdict,
  type BenchRunResult,
  BenchSetSchema,
  BenchStepsResponseSchema,
  traceIdForRecord,
  traceStepSchema,
} from "./bench.js";

const validSet = () => ({
  schema: 1,
  id: "core-asks",
  version: 1,
  title: "Core asks",
  cases: [
    {
      id: "market-size",
      title: "Market size",
      turns: [
        { ask: "What is the size of the UK pet food market?", expect: [] },
        {
          ask: "Put that in a deck",
          expect: [
            { type: "answered", minWords: 20 },
            { type: "citations_min", n: 2 },
            { type: "steps_include", kind: "search" },
          ],
        },
      ],
    },
    {
      id: "no-file",
      title: "No file",
      turns: [{ ask: "Hello", expect: [{ type: "not_file_made" }] }],
    },
  ],
});

describe("BenchSetSchema", () => {
  it("parses a valid set", () => {
    expect(BenchSetSchema.safeParse(validSet()).success).toBe(true);
  });

  it("rejects duplicate case ids", () => {
    const set = validSet();
    set.cases[1]!.id = "market-size";
    expect(BenchSetSchema.safeParse(set).success).toBe(false);
  });

  it("rejects an empty expect on the last turn", () => {
    const set = validSet();
    set.cases[0]!.turns[1]!.expect = [];
    expect(BenchSetSchema.safeParse(set).success).toBe(false);
  });

  it("rejects an unknown expectation type", () => {
    const set = validSet();
    set.cases[1]!.turns[0]!.expect = [{ type: "vibes_good" } as never];
    expect(BenchSetSchema.safeParse(set).success).toBe(false);
    expect(BenchExpectationSchema.safeParse({ type: "vibes_good" }).success).toBe(false);
  });
});

describe("BenchTurnSchema file fields", () => {
  const withTurn = (turn: Record<string, unknown>) => ({
    schema: 1,
    id: "files",
    version: 1,
    title: "Files",
    cases: [{ id: "c", title: "C", turns: [turn] }],
  });

  it("parses a turn with startFile and fileAnswers", () => {
    const r = BenchSetSchema.safeParse(
      withTurn({
        ask: "Make 8 slides",
        startFile: true,
        fileAnswers: { count: "8" },
        expect: [{ type: "file_done", format: "pptx" }],
      })
    );
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.cases[0]!.turns[0]!.startFile).toBe(true);
      expect(r.data.cases[0]!.turns[0]!.fileAnswers).toEqual({ count: "8" });
    }
  });

  it("rejects non-string fileAnswers values", () => {
    const r = BenchSetSchema.safeParse(
      withTurn({
        ask: "x",
        fileAnswers: { count: 8 },
        expect: [{ type: "no_offer" }],
      })
    );
    expect(r.success).toBe(false);
  });

  it("still requires an expectation on the last turn", () => {
    const r = BenchSetSchema.safeParse(withTurn({ ask: "x", startFile: true, expect: [] }));
    expect(r.success).toBe(false);
  });
});

describe("new file and report expectations", () => {
  const ok = [
    { type: "file_done", format: "xlsx" },
    { type: "file_done", format: "pptx" },
    { type: "file_done", format: "docx" },
    { type: "file_usd_max", usd: 0.6 },
    { type: "xlsx_clean" },
    { type: "xlsx_ties_hold" },
    { type: "slides_count_within" },
    { type: "slides_count_within", n: 0 },
    { type: "slides_no_dropped" },
    { type: "slides_facts_verify" },
    { type: "docx_no_placeholders" },
    { type: "docx_parts_in_order" },
    { type: "parts_count", n: 6 },
    { type: "parts_count", n: 0 },
    { type: "parts_order" },
    { type: "parts_filled" },
    { type: "no_duplicate_text" },
    { type: "no_duplicate_text", minWords: 12 },
    { type: "claims_match_facts" },
    { type: "one_card_per_job" },
    { type: "no_offer" },
  ];
  const bad = [
    { type: "file_done", format: "pdf" },
    { type: "file_done" },
    { type: "file_usd_max", usd: 0 },
    { type: "file_usd_max" },
    { type: "slides_count_within", n: -1 },
    { type: "slides_count_within", n: 1.5 },
    { type: "parts_count" },
    { type: "parts_count", n: -1 },
    { type: "parts_count", n: 2.5 },
    { type: "no_duplicate_text", minWords: 0 },
  ];

  it.each(ok)("parses %j", (e) => {
    expect(BenchExpectationSchema.safeParse(e).success).toBe(true);
  });

  it.each(bad)("rejects %j", (e) => {
    expect(BenchExpectationSchema.safeParse(e).success).toBe(false);
  });
});

describe("TraceStep.node (the node that wrote a served row)", () => {
  const step = {
    seq: 1,
    parentSeq: null,
    kind: "gate",
    label: "gate",
    startedAt: "2026-10-19T10:00:00.000Z",
    endedAt: "2026-10-19T10:00:00.000Z",
    ms: 0,
    model: null,
    host: null,
    tokens: null,
    usd: 0,
    input: null,
    output: null,
  };

  it("is optional: a row served without it (an old fixture) still parses", () => {
    expect(traceStepSchema.safeParse(step).success).toBe(true);
    expect(
      BenchStepsResponseSchema.safeParse({ steps: [step], rounds: ["r"], done: true }).success
    ).toBe(true);
  });

  it("is a node id or null when present", () => {
    expect(traceStepSchema.safeParse({ ...step, node: "turn.gate" }).success).toBe(true);
    expect(traceStepSchema.safeParse({ ...step, node: null }).success).toBe(true);
    expect(traceStepSchema.safeParse({ ...step, node: 3 }).success).toBe(false);
  });
});

describe("TraceStep's full record (Move 2a): prompt, reply, tool args and result, decision, lineage", () => {
  const step = {
    seq: 2,
    parentSeq: null,
    kind: "model",
    label: "research",
    startedAt: "2026-10-20T10:00:00.000Z",
    endedAt: "2026-10-20T10:00:01.000Z",
    ms: 1000,
    model: "Kimi K3",
    host: "fireworks",
    tokens: { input: 10, output: 5 },
    usd: 0.001,
    input: { summary: true },
    output: { finish: "stop" },
  };

  it("parses a model row with its prompt and reply, and a tool row with its args, result and decision", () => {
    expect(
      traceStepSchema.safeParse({
        ...step,
        prompt: {
          messages: [
            { role: "system", content: "You are Moe." },
            { role: "user", content: "Q", images: 1 },
            {
              role: "assistant",
              content: "",
              toolCalls: [{ id: "c1", name: "search", arguments: '{"q":"x"}' }],
            },
            { role: "tool", content: "results", toolCallId: "c1" },
          ],
          tools: ["search"],
          cutChars: 12,
        },
        reply: { text: "A", finish: "stop", reasoningChars: 40 },
        scope: "turn",
        jobId: null,
        parentJobId: null,
      }).success
    ).toBe(true);
    expect(
      traceStepSchema.safeParse({
        ...step,
        kind: "file",
        label: "make_file",
        toolArgs: { format: "pptx", slides: 4 },
        toolResult: "No offer: …",
        decision: { guard: "asksForFile", verdict: "refused", matched: null },
        scope: "job",
        jobId: "j1",
        parentJobId: "o1",
      }).success
    ).toBe(true);
  });

  it("refuses a scope it does not know and a reply without a finish", () => {
    expect(traceStepSchema.safeParse({ ...step, scope: "elsewhere" }).success).toBe(false);
    expect(traceStepSchema.safeParse({ ...step, reply: { text: "A" } }).success).toBe(false);
  });

  it("serves linked records beside a turn's steps", () => {
    expect(
      BenchStepsResponseSchema.safeParse({
        steps: [step],
        rounds: ["r"],
        done: true,
        scope: "turn",
        linked: [
          {
            recordId: "x",
            scope: "post",
            jobId: null,
            parentJobId: null,
            forRoundId: "r",
            messageId: "m",
            startedAt: step.startedAt,
            steps: 3,
            usd: 0,
          },
        ],
      }).success
    ).toBe(true);
  });
});

describe("trace viewer link", () => {
  it("a record's trace id is its UUID roundId as 32 lowercase hex; anything else has none", () => {
    expect(traceIdForRecord("4F1C2A3B-5D6E-4F70-8192-A3B4C5D6E7F8")).toBe(
      "4f1c2a3b5d6e4f708192a3b4c5d6e7f8"
    );
    expect(traceIdForRecord("r2")).toBeNull();
    expect(traceIdForRecord("4f1c2a3b5d6e4f708192a3b4c5d6e7f8")).toBeNull();
    expect(traceIdForRecord("00000000-0000-0000-0000-000000000000")).toBeNull();
  });

  it("the runs list reads with or without the viewer (an older server sends none)", () => {
    expect(BenchRunsResponseSchema.safeParse({ traceOn: true, runs: [] }).success).toBe(true);
    expect(
      BenchRunsResponseSchema.safeParse({ traceOn: true, runs: [], traceViewer: null }).success
    ).toBe(true);
    expect(
      BenchRunsResponseSchema.safeParse({
        traceOn: true,
        runs: [],
        traceViewer: { urlBase: "https://cloud.langfuse.com/project/p/traces/" },
      }).success
    ).toBe(true);
  });
});

describe("benchRunVerdict: a bench run's outcome words and the Failed rule (B4)", () => {
  const res = (over: Partial<BenchRunResult> = {}): BenchRunResult => ({
    asked: false,
    doubts: 0,
    checkMisses: 0,
    filed: 0,
    offers: [],
    error: null,
    file: null,
    ...over,
  });
  const job = (over: Partial<NonNullable<BenchRunResult["file"]>> = {}) => ({
    kind: "job" as const,
    id: "j",
    format: "pptx",
    status: "done",
    made: 6,
    note: null,
    ...over,
  });
  const v = (outcome: "ok" | "error" | "running", result?: BenchRunResult) =>
    benchRunVerdict({ outcome, result });

  it("a stopped turn reads Stopped and is no failure (H7); a crash still fails", () => {
    const stopped = { words: "Stopped", tone: "ok", failed: false };
    expect(v("error", res({ error: "cancelled" }))).toEqual(stopped);
    expect(v("error", res({ error: "aborted" }))).toEqual(stopped);
    expect(v("error", res({ error: "turn_deadline" }))).toEqual({
      words: "Failed: ran out of time",
      tone: "bad",
      failed: true,
    });
    expect(v("error", res({ error: "boom" })).words).toBe("Failed: an error");
    expect(v("error").words).toBe("Failed: no end recorded");
  });

  it("names what the run made, filed or asked, in the analyst's words", () => {
    expect(v("ok", res({ file: job() }))).toEqual({
      words: "Made 6 slides",
      tone: "ok",
      failed: false,
    });
    expect(v("ok", res({ file: job({ format: "docx", made: null }) })).words).toBe(
      "Made a Word file"
    );
    expect(v("ok", res({ file: job({ status: "running" }) })).words).toBe("Making a deck");
    expect(
      v("ok", res({ file: { ...job(), kind: "offer", status: "open", made: null } })).words
    ).toBe("Offered a deck");
    expect(v("ok", res({ filed: 3 })).words).toBe("Filed 3 parts");
    expect(v("ok", res({ filed: 1, file: job({ made: 1 }) })).words).toBe(
      "Filed 1 part, made 1 slide"
    );
    expect(v("ok", res({ asked: true }))).toEqual({
      words: "Asked first",
      tone: "ask",
      failed: false,
    });
    expect(v("ok", res()).words).toBe("Answered");
    expect(v("ok").words).toBe("Answered");
    expect(v("running", res())).toMatchObject({ tone: "ask", failed: false });
  });

  it("fails a crash, a kept doubt, a missed ask and a failed file, never 'asked first'", () => {
    expect(v("error", res({ error: "model_unavailable" }))).toEqual({
      words: "Failed: the model was unavailable",
      tone: "bad",
      failed: true,
    });
    expect(v("error", res()).words).toBe("Failed: no end recorded");
    expect(v("ok", res({ doubts: 2, file: job() }))).toEqual({
      words: "Failed: the check doubts 2 figures",
      tone: "bad",
      failed: true,
    });
    expect(v("ok", res({ checkMisses: 1 })).words).toBe("Failed: missed 1 thing asked for");
    expect(v("ok", res({ file: job({ status: "failed" }) })).words).toBe(
      "Failed: the deck did not finish"
    );
    expect(v("ok", res({ file: job({ status: "stopped", format: "xlsx" }) })).words).toBe(
      "Failed: the Excel file was stopped"
    );
    expect(v("ok", res({ asked: true })).failed).toBe(false);
  });

  it("reads the list's query: bench, a window, a key, one round", () => {
    expect(
      BenchRunsQuerySchema.parse({
        bench: "1",
        since: "2026-10-21T00:00:00.000Z",
        key: "prompt:slides.SECTION_ROLE",
        round: "4f1c2a3b-5d6e-4f70-8192-a3b4c5d6e7f8",
      })
    ).toMatchObject({ limit: 50, bench: "1", key: "prompt:slides.SECTION_ROLE" });
    expect(BenchRunsQuerySchema.safeParse({ since: "last week" }).success).toBe(false);
    expect(BenchRunsQuerySchema.safeParse({ round: "r1" }).success).toBe(false);
  });
});
