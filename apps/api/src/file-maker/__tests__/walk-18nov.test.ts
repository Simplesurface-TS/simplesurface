/**
 * The 18 Nov staging walk's API defects on the maker's path (simplesheets phase 1), with a fake model and a fake box:
 *
 *   1. a Make whose replies held no code fails as that, with its own line (not "what the checks still found is left"),
 *      and goes to the next model for the role when the Bench lists one;
 *   2. Try again under a failed spreadsheet carries its offer's title and assumptions;
 *   5. a simplesheet's made line says whose its inputs are, by count, never "every figure is from your material";
 *   6. what each round's checks found is kept on the job's record.
 */
import { describe, expect, it } from "vitest";
import type { CallOpts, CallResult } from "../../moe-next/llm.js";
import { makeFile, NO_CODE } from "../loop.js";
import { makerFallbackFor } from "../job.js";
import { briefingLine, outcomeFacts, outcomeOf, resultLine } from "../outcome.js";
import { againOfNewest, type FileServices } from "../../lib/file-jobs.js";
import type { BoxDriver, BoxRun, MakeFileResult } from "../types.js";

const SCRIPT = "```python\nprint('built')\n```";
type Reply = Partial<CallResult> & { text?: string };

function fakeModel(replies: Reply[]) {
  const calls: CallOpts[] = [];
  const chat = async (o: CallOpts): Promise<CallResult> => {
    calls.push({ ...o, messages: [...o.messages] });
    const { text, ...r } = replies[Math.min(calls.length - 1, replies.length - 1)]!;
    return {
      message: { role: "assistant", content: text ?? SCRIPT },
      finish: "stop",
      host: "together",
      model: o.model,
      ms: 5,
      inTok: 30_000,
      cachedTok: 0,
      outTok: 500,
      thinkTok: 0,
      usd: 0.02,
      ...r,
    };
  };
  return { chat, calls };
}

const run = (problems: BoxRun["checks"]["problems"]): BoxRun => ({
  exit: 0,
  timedOut: false,
  seconds: 1,
  stdout: "Built.",
  stderr: "",
  files: [{ name: "model.xlsx", bytes: Buffer.from("PK fake") }],
  checks: { type: "xlsx", file: "model.xlsx", problems, details: {} },
});

/** A box whose rounds answer `runs` in order (the last repeats). */
function fakeBox(runs: BoxRun[] = [run([])]): BoxDriver {
  let i = 0;
  return {
    kind: "fake",
    async open() {
      return {
        describeInputs: async () => ({}),
        run: async () => runs[Math.min(i++, runs.length - 1)]!,
        close: async () => {},
      };
    },
  };
}

const INPUT = {
  format: "xlsx" as const,
  request: "Build a 5-year revenue model for a European heat pump maker.",
  answer: "Sales grow 13% a year [1].",
};

/** The walk: DeepSeek V4 Pro thought through its whole allowance, twice, and wrote no code. */
const CUT_OFF: Reply = {
  text: "Let me work out the scenarios first…",
  finish: "length",
  outTok: 24_000,
  thinkTok: 23_950,
  usd: 0.1,
};

describe("1. no code produced", () => {
  it("fails as no code, with its own line, and leaves nothing 'worth a look'", async () => {
    const m = fakeModel([CUT_OFF]);
    const out = await makeFile(
      INPUT,
      { chat: m.chat, box: fakeBox() },
      { model: "deepseek-v4-pro", capUsd: 1.5, maxRounds: 2 }
    );
    expect(out.outcome).toBe("failed");
    expect(out.file).toBeNull();
    expect(out.noCode).toBe(true);
    expect(out.stopNote).toBe(NO_CODE.cut_off);
    expect(out.problemsLeft).toEqual([]);
    const o = outcomeOf(out, { answers: [1], notes: [] });
    expect(resultLine(o)).toBe(`Not made. ${NO_CODE.cut_off}`);
    expect(resultLine(o)).not.toContain("what the checks still found");
    expect(outcomeFacts(o).unresolved).toEqual([]);
  });

  it("goes to the next model for the role when the Bench lists one, with its own room, and carries on with it", async () => {
    const m = fakeModel([CUT_OFF, {}]);
    const out = await makeFile(
      INPUT,
      { chat: m.chat, box: fakeBox() },
      { model: "deepseek-v4-pro", fallbackModel: "gpt-6.1-sol", capUsd: 1.5, maxTokens: 24_000 }
    );
    expect(m.calls.map((c) => c.model)).toEqual(["deepseek-v4-pro", "gpt-6.1-sol"]);
    // Its own allowance, not twice the first model's: the doubled retry is what failed on the walk.
    expect(m.calls[1]!.maxTokens).toBe(24_000);
    expect(out.outcome).toBe("clean");
    expect(out.trace.some((t) => /wrote no code; asked gpt-6\.1-sol/.test(t.step))).toBe(true);
    expect(out.trace.find((t) => /asked gpt-6\.1-sol/.test(t.step))?.model).toBe("gpt-6.1-sol");
  });

  it("lists no next model by default: the Bench must name one", () => {
    expect(makerFallbackFor("casual")).toBeNull();
    expect(makerFallbackFor("serious")).toBeNull();
  });
});

describe("5. a simplesheet's made line", () => {
  const made: MakeFileResult = {
    outcome: "clean",
    file: { name: "model.xlsx", bytes: Buffer.from(""), mime: "x" },
    problemsLeft: [],
    untraced: [],
    details: { data: { figures: 10 }, ties: { rows: 0 } },
    summary: "",
    rounds: [],
    spentUsd: 0.2,
    trace: [],
    stopNote: null,
    inputs: { source: 1, analyst: 0, assumption: 9 },
  };

  it("says whose the inputs are, by count, never that every figure is from the material", () => {
    const o = outcomeOf(made, { answers: [1], notes: [] });
    const line = resultLine(o);
    expect(line).toBe(
      "Made. Of its 10 inputs, 1 is from your sources and 9 are Moe's assumptions."
    );
    expect(line).not.toContain("Every figure");
    // The chat voice must keep the same counts, and Moe's briefing knows them.
    expect(outcomeFacts(o).counts).toMatchObject({
      "inputs from the sources": 1,
      "inputs that are Moe's assumptions": 9,
    });
    expect(briefingLine(o)).toContain(
      "Inputs: 1 from the sources, 0 the analyst's, 9 Moe's assumptions."
    );
  });

  it("leaves any other workbook's line as it was", () => {
    const { inputs: _inputs, ...plain } = made;
    void _inputs;
    expect(resultLine(outcomeOf(plain, { answers: [1], notes: [] }))).toBe(
      "Made. Every figure is from your material."
    );
  });
});

describe("6. what the checks found is kept on the job", () => {
  it("each round's findings, with their kind, reach the job's record", async () => {
    const m = fakeModel([{}]);
    const out = await makeFile(
      INPUT,
      {
        chat: m.chat,
        box: fakeBox([
          run([
            {
              check: "sheet.year_operand",
              message: "Model!C4 multiplies by B3, which holds 2025.",
            },
            { check: "sheet.scale_jump", message: "Revenue jumps 40×.", level: "warning" },
          ]),
          run([]),
        ]),
      },
      { model: "deepseek-v4-pro", capUsd: 1.5 }
    );
    expect(out.rounds[0]!.findings).toEqual([
      { check: "sheet.year_operand", message: "Model!C4 multiplies by B3, which holds 2025." },
      { check: "sheet.scale_jump", level: "warning", message: "Revenue jumps 40×." },
    ]);
    const o = outcomeOf(out, { answers: [1], notes: [] });
    expect(o.rounds[0]!.findings?.[0]).toMatchObject({ check: "sheet.year_operand" });
    // Ours only: the card's line never names a finding.
    expect(resultLine(o)).not.toContain("multiplies");
  });
});

describe("2. Try again under a failed spreadsheet", () => {
  const request = {
    what: "Build a 5-year revenue model for a European heat pump maker",
    assumptions: "Moe's assumption: base share 4%",
    answers: null,
    uploads: null,
    extra: { moesAssumptions: ["base share 4%"] },
  };
  const svcOf = (status: string) =>
    ({
      store: {
        latestJob: async (threadId: string, format: string) =>
          threadId === "t1" && format === "xlsx"
            ? {
                id: "job-1",
                threadId: "t1",
                offerId: "offer-1",
                format: "xlsx",
                status,
                detail: { title: "Heat pump 5-year revenue model" },
              }
            : null,
        getOffer: async (id: string) =>
          id === "offer-1"
            ? {
                id,
                documentId: null,
                detail: { documentTitle: "Heat pump 5-year revenue model", request },
              }
            : null,
      },
    }) as unknown as FileServices;

  it("carries the failed job's title and its offer's whole request (the assumptions with it)", async () => {
    const again = await againOfNewest(svcOf("failed"), "t1", "xlsx");
    expect(again).toEqual({
      hints: { title: "Heat pump 5-year revenue model" },
      request,
      documentId: null,
    });
  });

  it("copies nothing when the newest job made its file, or for a deck", async () => {
    expect(await againOfNewest(svcOf("done"), "t1", "xlsx")).toBeNull();
    expect(await againOfNewest(svcOf("failed"), "t1", "pptx")).toBeNull();
  });
});
