/**
 * The fix round, Excel side: the maker's prompt never reaches the card, problems are in the analyst's words (never
 * "checks"), stated totals stay off the card, and a time limit that fires during a box call keeps the good file.
 */
import { describe, expect, it } from "vitest";
import type { CallOpts, CallResult } from "../../moe-next/llm.js";
import { makeFile } from "../loop.js";
import {
  briefingLine,
  NO_FIGURES,
  outcomeFacts,
  resultLine,
  type FileOutcome,
} from "../outcome.js";
import type { BoxDriver, BoxRun, BoxSession } from "../types.js";

const SCRIPT = "```python\nprint('x')\n```";

const model = (usd = 0.02) => ({
  chat: async (o: CallOpts): Promise<CallResult> => ({
    message: { role: "assistant", content: SCRIPT },
    finish: "stop",
    host: "together",
    model: o.model,
    ms: 5,
    inTok: 1000,
    cachedTok: 0,
    outTok: 500,
    thinkTok: 0,
    usd,
  }),
});

const run = (problems: { check: string; message: string }[]): BoxRun => ({
  exit: 0,
  timedOut: false,
  seconds: 1,
  stdout: "Built.",
  stderr: "",
  files: [{ name: "orders.xlsx", bytes: Buffer.from("PK fake") }],
  checks: { type: "xlsx", file: "orders.xlsx", problems, details: {} },
});

const INPUT = {
  format: "xlsx" as const,
  request: "Clean this up.",
  answer: "Revenue was 3,454 [1].",
  uploads: [{ name: "orders.xlsx", bytes: Buffer.from("PK") }],
  sources: [{ n: 1, title: "Report", url: "https://example.com/r", text: "Revenue 3,454" }],
};

const outcome = (over: Partial<FileOutcome> = {}): FileOutcome => ({
  outcome: "problems-left",
  untraced: [],
  problemsLeft: [],
  spentUsd: 0.1,
  rounds: [],
  stopNote: null,
  answers: [],
  notes: [],
  checked: { figures: 10, tied: 0, cantTie: [] },
  ...over,
});

describe("a workbook with no figures from the inputs (XL-06)", () => {
  const noData = {
    check: "no_data",
    message:
      "The workbook holds no figures from the inputs. Do not make up figures: if nothing can be read, write nothing and say so in your summary.",
  };

  it("never shows the maker's prompt: 'Not made: none of the inputs had figures I could use. Ask for…'", async () => {
    const box = {
      kind: "fake",
      open: async () =>
        ({
          describeInputs: async () => ({}),
          run: async () => run([noData]),
          close: async () => undefined,
        }) as BoxSession,
    } as BoxDriver;
    const out = await makeFile(INPUT, { chat: model().chat, box }, { maxRounds: 3 });
    expect(out.file).toBeNull();
    expect(out.stopNote).toBe(NO_FIGURES);
    // The same material stops the same way: the job is marked so the card offers no Try again.
    expect(out.noData).toBe(true);
    const line = resultLine(outcome({ outcome: "failed", stopNote: out.stopNote }));
    expect(line).toBe(
      "Not made: none of the inputs had figures I could use. Ask for the figures in the chat first, then make the spreadsheet again."
    );
    expect(line).not.toMatch(/make up|summary|Do not/);
  });
});

describe("problems left, in the analyst's words (XL-08, XL-09, XL-16)", () => {
  it("a cell with an error is 'Worth a look: sheet X', never 'N checks still fail'", () => {
    const line = resultLine(
      outcome({
        problemsLeft: [
          "Orders!B6 shows #REF! after recalculation (formula =Sheet1!A1)",
          "Orders!B9 shows #DIV/0! after recalculation",
          'P&L!C4 holds a number stored as text: "12"',
        ],
      })
    );
    expect(line).toBe(
      "Made. Worth a look: sheet Orders (a cell shows an error); sheet P&L (a number is stored as text)."
    );
    expect(line).not.toMatch(/check|fail|round|recalculation/i);
  });

  it("the macros and the open errors are plain too", () => {
    const line = resultLine(
      outcome({
        problemsLeft: [
          "The workbook contains macros. Remove them.",
          "The file did not open or recalculate: BadZipFile: x",
        ],
      })
    );
    expect(line).toBe(
      "Made. Worth a look: the file still has macros, which don't run here; the file may not open cleanly."
    );
  });

  it("untraced figures are never named on the card, and a file with them claims only what is true", () => {
    expect(
      resultLine(
        outcome({
          outcome: "problems-left",
          untraced: [{ where: "P&L!C12", sheet: "P&L", cell: "C12", label: "Revenue", value: 1 }],
        })
      )
    ).toBe("Made.");
  });

  it("no word of ours on any card line", () => {
    const lines = [
      resultLine(
        outcome({
          problemsLeft: ["x", "Tie broken, Ties row 3"],
          outcome: "capped",
          stopNote: "It stopped at its cost limit.",
        })
      ),
      resultLine(outcome({ outcome: "clean" })),
      resultLine(
        outcome({
          outcome: "failed",
          stopNote: "The PDF a.pdf has no readable text; it looks like a scan.",
        })
      ),
    ];
    for (const l of lines) expect(l).not.toMatch(/\bchecks?\b|typed|traced|pipeline|\bfail/i);
    const facts = outcomeFacts(
      outcome({ problemsLeft: ["Orders!B6 shows #REF! after recalculation"] })
    );
    expect(facts.unresolved).toEqual(["worth a look: sheet Orders (a cell shows an error)"]);
    expect(JSON.stringify(facts)).not.toMatch(/check|traced/i);
  });
});

describe("the totals the source states without their parts (XL-18)", () => {
  it("are off the card and the voice's facts, and kept in Moe's briefing", () => {
    const o = outcome({
      outcome: "clean",
      checked: {
        figures: 5,
        tied: 0,
        cantTie: [{ what: "Total equity", reason: "not in the filing" }],
        stated: 1,
      },
    });
    expect(resultLine(o)).not.toContain("Total equity");
    expect(outcomeFacts(o).counts).toEqual({});
    expect(briefingLine(o)).toContain("Total equity");
  });
});

describe("the time limit during a box call (B3)", () => {
  /** A box whose second round is still running when the time limit fires. */
  function slowSecondRound(limitMs: number) {
    let rounds = 0;
    const box: BoxDriver = {
      kind: "fake",
      async open() {
        const session: BoxSession = {
          describeInputs: async () => ({}),
          async run(_round, signal) {
            rounds++;
            if (rounds === 1)
              return run([
                { check: "errors", message: "Orders!B6 shows #REF! after recalculation" },
              ]);
            // Round 2: held until the limit aborts the box call, as the real box does.
            await new Promise((_, reject) => {
              signal?.addEventListener(
                "abort",
                () => reject(new Error("the box call was aborted")),
                {
                  once: true,
                }
              );
              setTimeout(() => undefined, limitMs * 4);
            });
            return run([]);
          },
          close: async () => undefined,
        };
        return session;
      },
    };
    return box;
  }

  it("keeps the best file so far and says it stopped at its time limit", async () => {
    const out = await makeFile(
      INPUT,
      { chat: model().chat, box: slowSecondRound(80) },
      { timeMs: 80, maxRounds: 3 }
    );
    expect(out.file).not.toBeNull();
    expect(out.outcome).toBe("capped");
    expect(out.stopNote).toBe("It stopped at its time limit.");
    expect(out.rounds).toHaveLength(1);
    const line = resultLine({
      outcome: out.outcome,
      untraced: out.untraced,
      problemsLeft: out.problemsLeft,
      spentUsd: out.spentUsd,
      rounds: [],
      stopNote: out.stopNote,
      answers: [],
      notes: [],
    });
    expect(line).toContain("It stopped at its time limit.");
    expect(line).not.toContain("box");
  });

  it("with no file yet, the time limit is the honest reason", async () => {
    const box: BoxDriver = {
      kind: "fake",
      async open() {
        return {
          describeInputs: async () => ({}),
          run: (_r, signal) =>
            new Promise((_, reject) =>
              signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true })
            ),
          close: async () => undefined,
        } as BoxSession;
      },
    };
    const out = await makeFile(INPUT, { chat: model().chat, box }, { timeMs: 60, maxRounds: 2 });
    expect(out.file).toBeNull();
    expect(out.stopNote).toBe("It stopped at its time limit.");
  });
});
