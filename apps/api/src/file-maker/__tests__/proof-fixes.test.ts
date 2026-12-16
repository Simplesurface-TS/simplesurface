/**
 * The loop and outcome fixes from the paid proof (13 Oct), each with a fake model and a fake box: no paid call.
 */
import { describe, expect, it } from "vitest";
import type { CallOpts, CallResult } from "../../moe-next/llm.js";
import {
  CUT_OFF,
  makeFile,
  reviewPrompt,
  safeFileTitle,
  userPrompt,
  prepareInputs,
} from "../loop.js";
import { withRejected } from "../box.js";
import { resultLine, type FileOutcome } from "../outcome.js";
import type { BoxChecks, BoxDriver, BoxRound, BoxRun, BoxSession } from "../types.js";

const SCRIPT = "```python\nprint('built')\n```";

type Turn = { text: string; finish?: string; usd?: number };

function scripted(turns: Turn[]) {
  const calls: CallOpts[] = [];
  const chat = async (o: CallOpts): Promise<CallResult> => {
    calls.push({ ...o, messages: [...o.messages] });
    const t = turns[Math.min(calls.length - 1, turns.length - 1)]!;
    return {
      message: { role: "assistant", content: t.text },
      finish: t.finish ?? "stop",
      host: "together",
      model: o.model,
      ms: 2,
      inTok: 100,
      cachedTok: 0,
      outTok: 100,
      thinkTok: 0,
      usd: t.usd ?? 0.01,
    };
  };
  return { chat, calls };
}

const MAP = [
  { sheet: "Forecast", cell: "C5", label: "Revenue", formula: "=B5*(1+Inputs!$B$2)" },
  { sheet: "Forecast", cell: "D5", label: "Revenue", formula: "=B5*(1+Inputs!$B$2)^2" },
];

function run(
  problems: { check: string; message: string }[] = [],
  over: Partial<BoxRun> = {}
): BoxRun {
  return {
    exit: 0,
    timedOut: false,
    seconds: 1,
    stdout: "built",
    stderr: "",
    files: [{ name: "model.xlsx", bytes: Buffer.from("PK") }],
    checks: {
      type: "xlsx",
      file: "model.xlsx",
      problems,
      details: { formula_map: MAP, data: { figures: 9, unreadable: [] }, ties: { rows: 0 } },
    },
    ...over,
  };
}

function box(runs: BoxRun[]) {
  const rounds: BoxRound[] = [];
  const driver: BoxDriver = {
    kind: "fake",
    async open() {
      const s: BoxSession = {
        describeInputs: async () => ({}),
        async run(r) {
          rounds.push(r);
          return runs[Math.min(rounds.length - 1, runs.length - 1)]!;
        },
        close: async () => {},
      };
      return s;
    },
  };
  return { driver, rounds };
}

const INPUT = { format: "xlsx" as const, request: "A 3-year forecast growing 10% a year" };

describe("8. a reply cut off before any code", () => {
  it("is asked again once inside the round, with more output room and the same thinking; its cost is counted", async () => {
    const m = scripted([
      { text: "", finish: "length", usd: 0.1 },
      { text: SCRIPT, usd: 0.02 },
      { text: "CONFIRMED", usd: 0.005 },
    ]);
    const b = box([run()]);
    const out = await makeFile(INPUT, { chat: m.chat, box: b.driver });
    expect(out.outcome).toBe("clean");
    expect(out.rounds).toHaveLength(1);
    expect(out.rounds[0]).toMatchObject({ retried: true });
    expect(out.rounds[0]!.usd).toBeCloseTo(0.12);
    expect(m.calls[1]!.effort).toBeUndefined();
    expect(m.calls[0]!.effort).toBeUndefined();
    expect(m.calls[1]!.maxTokens).toBe(m.calls[0]!.maxTokens! * 2);
    expect(m.calls[1]!.messages.at(-1)!.content).toBe(CUT_OFF);
    expect(out.trace.map((t) => t.step)).toContain(
      "Round 1: reply ran out of room before any code; asked again with more room"
    );
  });
});

describe("16. every model call is in the spend", () => {
  it("rounds, retries and the review add up to spentUsd", async () => {
    const m = scripted([
      { text: SCRIPT, usd: 0.03 },
      { text: "", finish: "length", usd: 0.1 },
      { text: SCRIPT, usd: 0.02 },
      { text: "CONFIRMED", usd: 0.004 },
    ]);
    const b = box([run([{ check: "ties", message: "Tie broken" }]), run()]);
    const out = await makeFile(INPUT, { chat: m.chat, box: b.driver });
    const billed = out.trace.reduce((s, t) => s + t.usd, 0);
    expect(out.spentUsd).toBeCloseTo(0.154);
    expect(billed).toBeCloseTo(out.spentUsd);
  });
});

describe("9. one self-review after the checks pass", () => {
  it("sends the request and the formula map; CONFIRMED keeps the file", async () => {
    const m = scripted([{ text: SCRIPT }, { text: "CONFIRMED" }]);
    const b = box([run()]);
    const out = await makeFile(INPUT, { chat: m.chat, box: b.driver });
    expect(m.calls).toHaveLength(2);
    const asked = String(m.calls[1]!.messages.at(-1)!.content);
    expect(asked).toContain("A 3-year forecast growing 10% a year");
    expect(asked).toContain("Forecast!D5 | Revenue | =B5*(1+Inputs!$B$2)^2");
    expect(asked).toContain("growth compounds from the prior period");
    expect(out.outcome).toBe("clean");
    expect(b.rounds).toHaveLength(1);
    expect(out.trace.map((t) => t.step)).toContain("Round 2: the logic was confirmed");
  });

  it("a fixed script that passes the checks replaces the file", async () => {
    const fixed = run([], { files: [{ name: "model.xlsx", bytes: Buffer.from("PK fixed") }] });
    const m = scripted([{ text: SCRIPT }, { text: "```python\nprint('fixed')\n```" }]);
    const b = box([run(), fixed]);
    const out = await makeFile(INPUT, { chat: m.chat, box: b.driver });
    expect(out.file?.bytes.toString()).toBe("PK fixed");
    expect(out.rounds.at(-1)).toMatchObject({ round: 2, review: true });
  });

  it("a fix that fails the checks is not taken: the checked file stays", async () => {
    const broken = run(
      [{ check: "errors", message: "Forecast!C5 shows #REF! after recalculation" }],
      {
        files: [{ name: "model.xlsx", bytes: Buffer.from("PK broken") }],
      }
    );
    const m = scripted([{ text: SCRIPT }, { text: "```python\nprint('worse')\n```" }]);
    const b = box([run(), broken]);
    const out = await makeFile(INPUT, { chat: m.chat, box: b.driver });
    expect(out.file?.bytes.toString()).toBe("PK");
    expect(out.outcome).toBe("clean");
    expect(out.trace.map((t) => t.step)).toContain(
      "Round 2: the logic fix failed the checks; the checked file was kept"
    );
  });

  it("the review prompt names the checks an analyst makes", () => {
    const p = reviewPrompt("x", MAP);
    expect(p).toContain("reply with the one word CONFIRMED");
  });
});

describe("2. a workbook with no data from the inputs", () => {
  it("fails at once with the plain reason when the inputs can't be read (a scan): no file, so no charge", async () => {
    const why = "The PDF scan.pdf has no readable text; it looks like a scan.";
    const empty = run(
      [{ check: "no_data", message: `${why} The workbook holds no figures from the inputs.` }],
      {
        checks: {
          type: "xlsx",
          file: "model.xlsx",
          problems: [
            { check: "no_data", message: `${why} The workbook holds no figures from the inputs.` },
          ],
          details: { data: { figures: 0, unreadable: [{ name: "scan.pdf", why }] } },
        },
      }
    );
    const m = scripted([{ text: SCRIPT }]);
    const out = await makeFile(INPUT, { chat: m.chat, box: box([empty]).driver });
    expect(out.outcome).toBe("failed");
    expect(out.file).toBeNull();
    expect(out.stopNote).toBe(why);
    expect(m.calls).toHaveLength(1);
  });
});

describe("warnings are questions, asked once, never a target", () => {
  const warn = {
    check: "stated_totals",
    message:
      'The input may state a total that stated_totals.json does not list: "Total income" 393276 (r.pdf).',
    level: "warning" as const,
  };

  it("a run with only a warning is asked about once, then counts as clean", async () => {
    const m = scripted([{ text: SCRIPT }, { text: SCRIPT }, { text: "CONFIRMED" }]);
    const b = box([run([warn]), run([warn])]);
    const out = await makeFile(INPUT, { chat: m.chat, box: b.driver });
    expect(out.outcome).toBe("clean");
    expect(out.problemsLeft).toEqual([]);
    expect(b.rounds).toHaveLength(2);
    const asked = String(m.calls[1]!.messages.at(-1)!.content);
    expect(asked).toContain("Questions, not errors");
    expect(asked).toContain("Total income");
    // The second time the same warning comes back it is not asked again: the review follows.
    expect(String(m.calls[2]!.messages.at(-1)!.content)).toContain("The checks pass");
  });

  it("errors still drive the rounds; a warning rides along once", async () => {
    const err = { check: "ties", message: "Tie broken, Ties row 3" };
    const m = scripted([{ text: SCRIPT }, { text: SCRIPT }, { text: "CONFIRMED" }]);
    const b = box([run([err, warn]), run([warn])]);
    const out = await makeFile(INPUT, { chat: m.chat, box: b.driver });
    const first = String(m.calls[1]!.messages.at(-1)!.content);
    expect(first).toContain("Tie broken");
    expect(first).toContain("Questions, not errors");
    expect(out.outcome).toBe("clean");
  });
});

describe("1. file names", () => {
  it("the title is made safe in code before the model sees it", () => {
    expect(safeFileTitle("GSK India: P&L / FY26?")).toBe("GSK India P&L FY26");
    expect(safeFileTitle("???")).toBe("");
    const p = userPrompt({ ...INPUT, title: "GSK India: P&L / FY26?" }, prepareInputs(INPUT), {});
    expect(p).toContain("Name the file: GSK India P&L FY26.xlsx");
  });

  it("a refused output is told to the model with the reason, never dropped silently", () => {
    const checks: BoxChecks = {
      type: "xlsx",
      file: null,
      problems: [
        { check: "output", message: "The script ran but wrote no .xlsx file to /work/out." },
      ],
      details: {},
    };
    const out = withRejected(checks, [
      { name: "P&L: FY26.xlsx", why: "its name has characters a file name can't carry here (':')" },
    ]);
    expect(out.problems[0]!.message).toBe(
      "P&L: FY26.xlsx was not used: its name has characters a file name can't carry here (':'). Save it under a name of letters, digits, spaces and . _ ( ) & , ' + - only."
    );
  });
});

const outcome = (over: Partial<FileOutcome> = {}): FileOutcome => ({
  outcome: "clean",
  untraced: [],
  problemsLeft: [],
  spentUsd: 0.1,
  rounds: [],
  stopNote: null,
  answers: [],
  notes: [],
  checked: { figures: 10, tied: 3, cantTie: [] },
  ...over,
});

describe("2 + 4. the card claims only what the checks showed", () => {
  it("no 'totals tie' when a total is marked can't tie: it is said as information instead", () => {
    const line = resultLine(
      outcome({
        checked: {
          figures: 10,
          tied: 2,
          cantTie: [{ what: "Total equity", reason: "the filing's columns are shifted" }],
        },
      })
    );
    expect(line).not.toContain("the totals tie");
    // Information about the source: not a defect of the file, and not on the card at all.
    expect(line).not.toContain("stated by the source");
    expect(line).not.toContain("Total equity");
    expect(line).not.toContain("couldn't be tied");
  });

  it("no claim about totals when none were tied, and none about figures when there are none", () => {
    expect(resultLine(outcome({ checked: { figures: 10, tied: 0, cantTie: [] } }))).toBe(
      "Made. Every figure is from your material."
    );
    expect(resultLine(outcome({ checked: { figures: 0, tied: 0, cantTie: [] } }))).toBe("Made.");
    expect(resultLine(outcome())).toBe(
      "Made. Every figure is from your material and the totals tie."
    );
  });
});
