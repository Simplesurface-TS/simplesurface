/**
 * The Excel file as the analyst receives it (walk 11 Nov, Atlas Copco 5-year model from the annual report PDF):
 *   - the workbook is read by code each round, and an empty input, a sum over nothing, our file names or a Notes sheet
 *     go back to the model like the box's problems;
 *   - what the script could not find is left out and told in Moe's line, not the file;
 *   - the analyst's own file reaches the script whole, by its name, never its internal address;
 *   - fix rounds stop at the fix budget (about a typical file's cost), not at the hard cap.
 */
import { describe, expect, it } from "vitest";
import type { CallOpts, CallResult } from "../../moe-next/llm.js";
import type { ThreadMessage } from "../../moe-next/update/material.js";
import { makeFile, prepareInputs, userPrompt } from "../loop.js";
import { gatherMaterial, SOURCE_CAP_CHARS } from "../material.js";
import { briefingLine, outcomeOf, type FileOutcome } from "../outcome.js";
import { requestText } from "../job.js";
import { XLSX_SKILL } from "../skills/xlsx.js";
import type { BoxDriver, BoxRun, BoxSession, MakeFileResult } from "../types.js";
import { xlsx } from "./xlsx-fixture.js";

const SCRIPT = "```python\nprint('x')\n```";

function model(usd = 0.05, replies: string[] = [SCRIPT]) {
  const calls: CallOpts[] = [];
  const chat = async (o: CallOpts): Promise<CallResult> => {
    calls.push({ ...o, messages: [...o.messages] });
    const text = replies[Math.min(calls.length - 1, replies.length - 1)]!;
    return {
      message: { role: "assistant", content: text },
      finish: "stop",
      host: "together",
      model: o.model,
      ms: 5,
      inTok: 1000,
      cachedTok: 0,
      outTok: 500,
      thinkTok: 0,
      usd,
    };
  };
  return { chat, calls };
}

const run = (
  bytes: Uint8Array,
  problems: { check: string; message: string; level?: "warning" }[] = [],
  extra: { name: string; bytes: Buffer }[] = []
): BoxRun => ({
  exit: 0,
  timedOut: false,
  seconds: 1,
  stdout: "Built Inputs, Model.",
  stderr: "",
  files: [{ name: "model.xlsx", bytes: Buffer.from(bytes) }, ...extra],
  checks: {
    type: "xlsx",
    file: "model.xlsx",
    problems,
    details: {
      formula_map: [{ sheet: "Model", cell: "B2", label: "Revenue", formula: "=B1*1.05" }],
    },
  },
});

function box(runs: BoxRun[]) {
  let n = 0;
  const driver: BoxDriver = {
    kind: "fake",
    open: async () =>
      ({
        describeInputs: async () => ({}),
        run: async () => runs[Math.min(n++, runs.length - 1)]!,
        close: async () => undefined,
      }) as BoxSession,
  };
  return driver;
}

const INPUT = {
  format: "xlsx" as const,
  request: "A 5-year revenue model from the annual report.",
  answer: "Revenue was 176,771 MSEK [1].",
  sources: [
    {
      n: 1,
      title: "Atlas_Copco_Annual_Report_2024.pdf",
      url: "document://bf4d48a9-0000-4000-8000-000000000000",
      text: "Page 20: Compressor Technique Revenues: MSEK 78 259",
    },
  ],
};

/** The walk's faults in one workbook: an empty segment input summed into a total. */
const EMPTY_SUM = xlsx([
  {
    name: "Inputs",
    rows: [
      ["Item", "Value", "Source"],
      ["Compressor Technique revenue 2024", null, "Annual report, page 20"],
      ["Total", { f: "=SUM(B2:B2)" }, null],
    ],
  },
]);
const GOOD = xlsx([
  {
    name: "Inputs",
    rows: [
      ["Item", "Value", "Source"],
      ["Compressor Technique revenue 2024", 78259, "Atlas_Copco_Annual_Report_2024.pdf, page 20"],
      ["Total", { f: "=SUM(B2:B2)" }, null],
    ],
  },
]);

describe("the workbook is read by code every round", () => {
  it("sends an empty input and a sum over nothing back to the model, and hands over the fixed file", async () => {
    const m = model();
    const out = await makeFile(INPUT, { chat: m.chat, box: box([run(EMPTY_SUM), run(GOOD)]) });
    expect(out.outcome).toBe("clean");
    expect(out.rounds[0]!.problems.join("\n")).toMatch(/input row\(s\) have no value/);
    const back = String(m.calls[1]!.messages.at(-1)!.content);
    expect(back).toContain("Inputs!B3 (Total) reads B2:B2, which is empty");
    expect(back).toContain("left_out.json");
  });

  it("names a file of ours in a cell as a problem of the round", async () => {
    const leaky = xlsx([
      {
        name: "Inputs",
        rows: [
          ["Item", "Value", "Source"],
          ["Revenue 2024", 176771, "source-1.txt"],
        ],
      },
    ]);
    const m = model();
    const out = await makeFile(INPUT, { chat: m.chat, box: box([run(leaky), run(GOOD)]) });
    expect(out.rounds[0]!.problems.join("\n")).toContain('"source-1.txt"');
    expect(out.outcome).toBe("clean");
  });

  it("keeps what the script left out, for Moe's line", async () => {
    const leftOut = Buffer.from(
      JSON.stringify([{ what: "Vacuum Technique revenue 2023", why: "not in the annual report" }])
    );
    const out = await makeFile(INPUT, {
      chat: model().chat,
      box: box([run(GOOD, [], [{ name: "left_out.json", bytes: leftOut }])]),
    });
    expect(out.leftOut).toEqual([
      { what: "Vacuum Technique revenue 2023", why: "not in the annual report" },
    ]);
  });
});

describe("the fix budget", () => {
  const broken = (n: number) => run(EMPTY_SUM, [{ check: "ties", message: `Tie broken ${n}` }]);

  it("starts no fix round once the next would pass it: the file is handed over, and the stop is said", async () => {
    const m = model(0.05);
    const out = await makeFile(
      INPUT,
      { chat: m.chat, box: box([broken(1), broken(2), broken(3), broken(4), broken(5)]) },
      { fixBudgetUsd: 0.12, capUsd: 0.5 }
    );
    // Round 1 (0.05) and round 2 (0.10 in all); a third would bring it to 0.15, past 0.12.
    expect(m.calls).toHaveLength(2);
    expect(out.spentUsd).toBeCloseTo(0.1);
    expect(out.outcome).toBe("capped");
    expect(out.stopNote).toMatch(/stopped fixing at about what a file like this usually costs/);
    expect(out.file).not.toBeNull();
  });

  it("without a budget only the cap and the rounds bound it (unchanged)", async () => {
    const m = model(0.05);
    const out = await makeFile(INPUT, {
      chat: m.chat,
      box: box([broken(1), broken(2), broken(3), broken(4), broken(5)]),
    });
    expect(m.calls).toHaveLength(5);
    expect(out.outcome).toBe("problems-left");
  });

  it("skips the logic review past the budget: a clean file is handed over as it is", async () => {
    const m = model(0.1, [SCRIPT, "CONFIRMED"]);
    const out: MakeFileResult = await makeFile(
      INPUT,
      { chat: m.chat, box: box([run(GOOD)]) },
      { fixBudgetUsd: 0.15 }
    );
    expect(out.outcome).toBe("clean");
    expect(m.calls).toHaveLength(1);
  });

  it("a file left with questions only is clean when the budget stops it", async () => {
    const m = model(0.05);
    const out = await makeFile(
      INPUT,
      {
        chat: m.chat,
        box: box([
          run(GOOD, [{ check: "stated_totals", message: "Maybe a total?", level: "warning" }]),
        ]),
      },
      { fixBudgetUsd: 0.06 }
    );
    expect(m.calls).toHaveLength(1);
    expect(out.outcome).toBe("clean");
    expect(out.stopNote).toBeNull();
  });
});

describe("sources as the analyst knows them", () => {
  it("the analyst's own file reaches the script by its name, never its internal address", () => {
    const prepared = prepareInputs(INPUT);
    const src = prepared.files.find((f) => f.name === "source-1.txt")!;
    const head = src.bytes.toString("utf8").split("\n").slice(0, 2).join("\n");
    expect(head).toBe(
      "Source [1]: Atlas_Copco_Annual_Report_2024.pdf\nThe analyst's own file: cite it by this name and the page."
    );
    const prompt = userPrompt(INPUT, prepared, {});
    expect(prompt).not.toContain("document://");
    expect(prompt).toContain("never by these file names");
  });

  it("a web source keeps its link", () => {
    const prepared = prepareInputs({
      ...INPUT,
      sources: [
        { n: 2, title: "Q3 results", url: "https://example.com/q3", text: "Revenue 3,454" },
      ],
    });
    expect(prepared.files.find((f) => f.name === "source-2.txt")!.bytes.toString("utf8")).toMatch(
      /^Source \[2\]: Q3 results\nURL: https:\/\/example\.com\/q3\n/
    );
  });

  it("the skill says how to cite, where notes go, what to do with a figure not found, and space-grouped digits", () => {
    expect(XLSX_SKILL).not.toMatch(/"source-2\.txt, Balance sheet"|"answer\.md \[3\]"/);
    expect(XLSX_SKILL).toContain("Never a name of ours");
    expect(XLSX_SKILL).toContain("There is no Notes sheet");
    expect(XLSX_SKILL).not.toMatch(/leave the cell empty/);
    expect(XLSX_SKILL).toContain("/work/out/left_out.json");
    expect(XLSX_SKILL).toContain('"78 259" is 78259');
    expect(XLSX_SKILL).toContain("[\\d,]+");
    expect(requestText({ what: "x" }, ["a.xlsx"])).not.toContain("Notes sheet");
  });
});

describe("the analyst's own file is read whole", () => {
  const messages: ThreadMessage[] = [
    { sequenceNum: 1, role: "user", segments: [{ type: "text", text: "Model it" }], toolCalls: [] },
    {
      sequenceNum: 2,
      role: "assistant",
      segments: [
        { type: "text", text: "Revenue was 176,771 MSEK." },
        { type: "cite", sourceIds: ["d1"] },
      ],
      toolCalls: [],
    },
  ];
  it("is not cut at the web page cap, and is listed by its name only", async () => {
    const body = `Page 1: ${"x".repeat(SOURCE_CAP_CHARS)}\n\nPage 120: Compressor Technique Revenues: MSEK 78 259`;
    const got = await gatherMaterial({
      messages,
      sessionSources: [
        {
          sourceId: "d1",
          url: "document://bf4d48a9-0000-4000-8000-000000000000",
          title: "Atlas_Copco_Annual_Report_2024.pdf",
          bodyText: body,
          readStatus: "full",
        },
      ],
      req: { what: "model" },
      offerId: null,
      uploads: [],
      readFull: async () => null,
    });
    expect(got.sources[0]!.text).toContain("MSEK 78 259");
    expect(got.notes.join(" ")).not.toMatch(/was cut at/);
    expect(got.answer).toContain("[1] Atlas_Copco_Annual_Report_2024.pdf (the analyst's file)");
    expect(got.answer).not.toContain("document://");
  });
});

describe("Moe's line says what was left out", () => {
  const base: FileOutcome = {
    outcome: "clean",
    untraced: [],
    problemsLeft: [],
    spentUsd: 0.2,
    rounds: [],
    stopNote: null,
    answers: [1],
    notes: [],
    checked: { figures: 10, tied: 1, cantTie: [] },
  };
  it("names each figure left out, and the files not found", () => {
    const o = outcomeOf(
      {
        outcome: "clean",
        file: null,
        problemsLeft: [],
        untraced: [],
        leftOut: [{ what: "Vacuum Technique revenue 2023", why: "not in the annual report" }],
        details: {},
        summary: "",
        rounds: [],
        spentUsd: 0.2,
        trace: [],
        stopNote: null,
      },
      { answers: [1], notes: [], missingUploads: ["budget.xlsx"] }
    );
    const line = briefingLine(o);
    expect(line).toContain(
      "Left out because the material doesn't give it (tell the analyst): Vacuum Technique revenue 2023 (not in the annual report)."
    );
    expect(line).toContain("Not in the workspace, so not used: budget.xlsx.");
    expect(briefingLine(base)).not.toContain("Left out");
  });
});
