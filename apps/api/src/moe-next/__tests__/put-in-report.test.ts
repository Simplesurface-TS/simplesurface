/**
 * #96 — Moe's put_in_report tool: what the arguments ask for, content made ready for filing (its figures checked
 * against the ids Moe was shown), a contents list read as planned parts, the one line Moe relays, and the tool in
 * Moe's turn (offered only when the turn can file, its line back to the model). The filing itself:
 * routes/moe/__tests__/put-in-report.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Filing, FilingEntry } from "@simplesurface/shared";
import { holdsOf, writerFoundNothing } from "../filing/engine.js";
import type { CallOpts, CallResult, ReplyMsg as Msg } from "../llm.js";
import {
  answerBack,
  contentsOf,
  droppedLine,
  earlierAnswerSeq,
  asksBack,
  asksInAskingTurn,
  heldAnswerSeq,
  prepareContent,
  putAsk,
  PUT_IN_REPORT_SPEC,
  putLine,
  reportTitle,
} from "../put-in-report.js";
import { addPassage, calcSource, newEvidence, webSource } from "../evidence.js";

const calls: CallOpts[] = [];
let script: Msg[] = [];
const result = (message: Msg, model: CallOpts["model"]): CallResult => ({
  message,
  finish: "stop",
  host: "fireworks",
  model,
  ms: 1,
  inTok: 10,
  cachedTok: 0,
  outTok: 5,
  thinkTok: 0,
  usd: 0.0001,
});
vi.mock("../llm.js", () => ({
  chat: vi.fn(async (o: CallOpts) => {
    calls.push({ ...o, messages: [...o.messages] });
    return result(script.shift() ?? { role: "assistant", content: "Done." }, o.model);
  }),
  chatJSON: vi.fn(async (o: CallOpts) => ({
    data: { results: [], replacements: [] },
    calls: [result({ role: "assistant", content: "{}" }, o.model)],
  })),
}));

import { runAgentTurn } from "../run.js";
import { MOE } from "../agent.js";

describe("which simpledoc Moe names (11 Nov)", () => {
  it("“open” or “new”, with Moe's title; anything else is not a choice", () => {
    expect(
      putAsk({ answer: "previous", which_simpledoc: "new", title: "Vacuum pumps in Europe" })
    ).toEqual({
      kind: "answer",
      back: 1,
      title: "Vacuum pumps in Europe",
      into: "new",
      named: null,
      insteadOf: null,
    });
    expect(putAsk({ answer: "this", which_simpledoc: " Open " })).toEqual({
      kind: "this",
      title: null,
      into: "open",
      named: null,
      insteadOf: null,
    });
    expect(putAsk({ content: "Text.", which_simpledoc: "the revenue model" })).toMatchObject({
      into: null,
    });
  });
  it("the tool offers the choice, and says a new simpledoc is titled for the work", () => {
    const props = PUT_IN_REPORT_SPEC.function.parameters as {
      properties: Record<string, { enum?: string[]; description?: string }>;
    };
    expect(props.properties.which_simpledoc?.enum).toEqual(["open", "new"]);
    expect(props.properties.which_simpledoc?.description).toMatch(/ask them once/);
    expect(props.properties.title?.description).toMatch(/never the analyst's request or question/);
  });
});

describe("which answer Moe names", () => {
  it('reads "previous" (the default), "N back" and "this"; anything else is unreadable', () => {
    expect(answerBack({})).toBe(1);
    expect(answerBack({ answer: "previous" })).toBe(1);
    expect(answerBack({ answer: "2 back" })).toBe(2);
    expect(answerBack({ answer: "3" })).toBe(3);
    expect(answerBack({ answer: "this" })).toBe("this");
    expect(answerBack({ answer: "the table" })).toBeNull();
    expect(answerBack({ answer: "0 back" })).toBeNull();
  });

  it("resolves to a real answer before the turn's question, skipping questions and filing lines", () => {
    const thread = [
      { role: "user", sequenceNum: 1, text: "Contents for a US entry report?" },
      { role: "assistant", sequenceNum: 2, text: "**1. Executive summary** …" },
      { role: "assistant", sequenceNum: 3, text: "" }, // a filing line: no text
      { role: "user", sequenceNum: 4, text: "And the market size?" },
      { role: "assistant", sequenceNum: 5, text: "The market reached $7.43B in 2025." },
      { role: "assistant", sequenceNum: 6, text: "" }, // the thread's state
      { role: "user", sequenceNum: 7, text: "Send the toc to a simple.doc" },
    ];
    expect(earlierAnswerSeq(thread, 7, 1)).toBe(5);
    expect(earlierAnswerSeq(thread, 7, 2)).toBe(2);
    expect(earlierAnswerSeq(thread, 7, 3)).toBeNull();
    // Only answers before the question count.
    expect(earlierAnswerSeq(thread, 4, 1)).toBe(2);
  });
});

describe("what the arguments ask for", () => {
  it("an answer, this answer, or content with its title and part; never both", () => {
    const none = { title: null, into: null, named: null, insteadOf: null };
    expect(putAsk({})).toEqual({ kind: "answer", back: 1, ...none });
    expect(putAsk({ answer: "2 back" })).toEqual({ kind: "answer", back: 2, ...none });
    expect(putAsk({ answer: "this" })).toEqual({ kind: "this", ...none });
    expect(putAsk({ content: "## Plan", title: " US entry ", part: "" })).toEqual({
      kind: "content",
      content: "## Plan",
      title: "US entry",
      part: null,
      into: null,
      named: null,
      insteadOf: null,
    });
    // F1: a simpledoc of the workspace named by its address, and the one the analyst chose not to use.
    const ID = "00000000-0000-4000-8000-0000000000e1";
    expect(
      putAsk({ answer: "previous", simpledoc: `document://${ID}`, instead_of: "not an address" })
    ).toMatchObject({ named: { id: ID, raw: `document://${ID}` }, insteadOf: null });
    expect(putAsk({ content: "x", simpledoc: "my notes" })).toMatchObject({
      named: { id: null, raw: "my notes" },
    });
    expect(putAsk({ answer: "previous", content: "text" })).toMatchObject({ kind: "wrong" });
    expect(putAsk({ answer: "the table" })).toMatchObject({ kind: "wrong" });
  });
});

/** What Moe read this turn: one web page with two passages, one calculation. */
function evidence() {
  const ev = newEvidence();
  const s1 = webSource(ev, { url: "https://example.com/ev", title: "EV outlook" });
  addPassage(ev, s1, "The global EV market reached $18.2B in 2025.");
  addPassage(ev, s1, "Sales grew 25% a year.");
  calcSource(ev, { expression: "18.2 * 1.25", result: "22.75", label: "2026 estimate" });
  return ev;
}

describe("content made ready for filing", () => {
  it("cited figures get the filing's local numbers and the passages behind them", () => {
    const ev = evidence();
    const { material, dropped } = prepareContent(
      "## Market size\n\nThe market reached $18.2B in 2025 [S1.1]. It grew 25% a year [S1].",
      ev,
      "Write the market part"
    );
    expect(dropped).toEqual([]);
    expect(material.answers).toHaveLength(1);
    expect(material.answers[0]).toMatchObject({
      id: "A1",
      question: "Write the market part",
      sourceNs: [1],
    });
    expect(material.answers[0]!.markdown).toBe(
      "## Market size\n\nThe market reached $18.2B in 2025 [1]. It grew 25% a year [1]."
    );
    expect(material.sources).toEqual([
      { localN: 1, title: "EV outlook", url: "https://example.com/ev" },
    ]);
    expect(material.sourceFigures?.[1]?.figures.map((f) => f.raw)).toContain("$18.2B");
    expect(material.figureText).toContain("$18.2B");
    // The calculation's result backs a figure that is it, though it has no page to list.
    expect(material.calcText).toBe("22.75");
    // Content covers no answer of the chat.
    expect(material.throughSeq).toBe(0);
  });

  it("a figure with no id, or an id Moe was never shown, is left out; words without figures stay", () => {
    const ev = evidence();
    const { material, dropped, leftOut } = prepareContent(
      "The market reached $18.2B in 2025 [S1.1]. China holds 60% of it. Europe sold 3.2 million cars [S9]. " +
        "Demand is rising.",
      ev,
      null
    );
    expect(dropped).toEqual(["China holds 60% of it.", "Europe sold 3.2 million cars."]);
    expect(material.answers[0]!.markdown).toBe(
      "The market reached $18.2B in 2025 [1]. Demand is rising."
    );
    expect(droppedLine(leftOut)).toBe(
      " I left out 2 sentences: their figures had no source. What went: “China holds 60% of it”; “Europe sold 3.2 million cars”."
    );
  });

  it("only the figure's clause goes when the sentence still reads without it", () => {
    const ev = evidence();
    const { material, leftOut } = prepareContent(
      "Europe is the largest market, with sales of 3.2 million cars a year [S9]. Demand is rising.",
      ev,
      null
    );
    expect(material.answers[0]!.markdown).toBe("Europe is the largest market. Demand is rising.");
    expect(leftOut.map((l) => l.level)).toEqual(["clause"]);
    expect(droppedLine(leftOut)).toBe(
      " I left out 1 phrase: its figure had no source. What went: “with sales of 3.2 million cars a year”."
    );
  });

  it("a calculation backs its figure but lists no source; a table row without an id is left out", () => {
    const ev = evidence();
    const { material, dropped } = prepareContent(
      "The 2026 estimate is $22.75B [C1].\n\n| Year | Size |\n| --- | --- |\n| 2025 | $18.2B [S1.1] |\n| 2030 | $40B |",
      ev,
      null
    );
    expect(dropped).toEqual(["| 2030 | $40B |"]);
    expect(material.answers[0]!.markdown).toContain("The 2026 estimate is $22.75B.");
    expect(material.answers[0]!.markdown).toContain("| 2025 | $18.2B [1] |");
    expect(material.sources).toHaveLength(1);
    expect(material.figureText).toContain("22.75");
  });

  it("nothing left: no answer to file", () => {
    const { material, dropped } = prepareContent("China holds 60% of it.", evidence(), null);
    expect(material.answers).toEqual([]);
    expect(dropped).toHaveLength(1);
  });

  // Walk of 11 Nov (Atlas Copco revenue model): a model's rows are calculations from a cited figure; a row that cites
  // no id is not "no source" when its figures are a calculation Moe ran and the working it ran from.
  it("a model's row with no id keeps its figures when they are a calculation Moe ran, and its input", () => {
    const ev = evidence();
    calcSource(ev, {
      expression: "176771 * 1.05 ^ 5",
      result: "225,609",
      unit: "MSEK",
      label: "2029 base case",
    });
    const table = [
      "| Case | Growth rate | 2029 revenue (MSEK) |",
      "| --- | --- | --- |",
      "| Base case | 5% | 225 609 |",
      "| High case | 8% | 259 735 |",
    ].join("\n");
    const { material, leftOut } = prepareContent(table, ev, null);
    expect(material.answers[0]!.markdown).toContain("| Base case | 5% | 225 609 |");
    expect(material.answers[0]!.markdown).not.toContain("High case");
    expect(leftOut).toEqual([
      {
        level: "row",
        text: "| High case | 8% | 259 735 |",
        table: "Case · Growth rate · 2029 revenue (MSEK)",
      },
    ]);
    expect(material.calcRecords?.map((f) => f.derived?.expression)).toContain("176771 * 1.05 ^ 5");
  });
});

describe("a contents list", () => {
  it("a TOC is read as parts, numbers and status words off, nested entries under theirs", () => {
    const list = contentsOf(
      "# US market entry\n\n**Table of contents**\n\n1. Executive summary\n2. Market size (to come)\n" +
        "   - 2.1 Segments\n   - 2.2 Growth\n3. Part 3 — Competitors"
    );
    expect(list).toEqual({
      title: "US market entry",
      entries: [
        { title: "Executive summary", parent: null },
        { title: "Market size", parent: null },
        { title: "Segments", parent: 1 },
        { title: "Growth", parent: 1 },
        { title: "Competitors", parent: null },
      ],
    });
  });

  it("headings alone are an outline too", () => {
    expect(contentsOf("## Part 1: Demand\n\n### Buyers\n\n## Part 2: Supply")).toEqual({
      title: null,
      entries: [
        { title: "Demand", parent: null },
        { title: "Buyers", parent: 0 },
        { title: "Supply", parent: null },
      ],
    });
  });

  it("prose, a figure or a single entry is not a contents list", () => {
    expect(contentsOf("## Market size\n\nThe market reached $18.2B [S1].")).toBeNull();
    expect(contentsOf("- Market of $18.2B\n- Growth")).toBeNull();
    expect(contentsOf("- Market size")).toBeNull();
    // A year is no figure.
    expect(contentsOf("- Outlook to 2030\n- Risks")).not.toBeNull();
  });
});

describe("a new report's title", () => {
  it("Moe's title, else the list's own, else the content's heading, else a neutral name; never a sentence (R10)", () => {
    expect(
      reportTitle({ title: "US market entry", contentTitle: "Plan", content: "Make a TOC" })
    ).toBe("US market entry");
    expect(reportTitle({ title: null, contentTitle: "Plan of work", content: "x" })).toBe(
      "Plan of work"
    );
    expect(
      reportTitle({
        title: null,
        contentTitle: null,
        content: "## Vacuum pumps in Europe\n\nThe market is led by Atlas Copco [S1].",
      })
    ).toBe("Vacuum pumps in Europe");
    expect(
      reportTitle({
        title: null,
        contentTitle: null,
        content: "The European vacuum pump market is led by Atlas Copco [S1]. Busch is second.",
      })
    ).toBe("Untitled simpledoc");
  });
});

const filing = (over: Partial<Filing>): Filing => ({
  id: "fil-x",
  threadId: "t",
  documentId: "00000000-0000-4000-8000-00000000f001",
  documentTitle: "US market entry",
  createdReport: false,
  versionId: null,
  entries: [],
  question: null,
  offPlan: null,
  next: [],
  nudge: null,
  notFiled: null,
  undone: false,
  costUsd: 0,
  createdAt: "2026-10-12T00:00:00.000Z",
  ...over,
});

describe("the line Moe relays", () => {
  it("an answer: where it went, or why nothing was added", () => {
    expect(
      putLine(
        filing({
          entries: [
            {
              changeId: "c1",
              where: "3 · Market size",
              sid: "s",
              kind: "added_to_part",
              what: "",
            },
          ],
        })
      )
    ).toBe('Filed in "US market entry": text added to part 3 · Market size.');
    expect(putLine(filing({ notFiled: "Your balance is empty, so nothing was added." }))).toBe(
      "Your balance is empty, so nothing was added."
    );
  });

  it("names the kind of each change, as the engine wrote it", () => {
    const entry = (over: Partial<FilingEntry>): FilingEntry => ({
      changeId: "c1",
      where: "3 · Market size",
      sid: "s",
      kind: "added_to_part",
      what: "",
      ...over,
    });
    expect(
      putLine(
        filing({
          entries: [
            entry({ holds: "a table and a paragraph" }),
            entry({ kind: "new_part", where: "4 · Prices", holds: "2 paragraphs" }),
            entry({ kind: "filled_planned_part", where: "2 · Players", holds: "a list" }),
            entry({
              kind: "figure_updated",
              where: "1 · Summary",
              what: "$3.20 in place of $3.90",
            }),
          ],
        })
      )
    ).toBe(
      'Filed in "US market entry": a table and a paragraph added to part 3 · Market size; new part 4 · ' +
        'Prices with 2 paragraphs; planned part 2 · Players written with a list in place of "To come"; a ' +
        "figure replaced in part 1 · Summary ($3.20 in place of $3.90)."
    );
    // A contents list: its parts named together, nothing in them yet.
    expect(
      putLine(
        filing({
          entries: [
            entry({ kind: "new_part", where: "1 · Cover", empty: true }),
            entry({ kind: "new_part", where: "2 · Market size", empty: true }),
          ],
        })
      )
    ).toBe(
      'Filed in "US market entry": 2 new parts with nothing in them yet: 1 · Cover, 2 · Market size.'
    );
  });

  it("holdsOf counts what a write holds: tables, lists and paragraphs; headings and To come aside", () => {
    expect(holdsOf("| A | B |\n|---|---|\n| 1 | 2 |\n\nBosch leads [1].")).toBe(
      "a table and a paragraph"
    );
    expect(holdsOf("## 4 · Prices\n\nOne.\n\nTwo\nstill two.\n\n- a\n- b")).toBe(
      "a list and 2 paragraphs"
    );
    expect(holdsOf("## 1 · Cover\n\nTo come")).toBeUndefined();
  });
});

describe("put_in_report in Moe's turn", () => {
  beforeEach(() => {
    calls.length = 0;
    script = [];
  });

  it("is one of Moe's tools, offered only when the turn can file", async () => {
    expect(MOE.tools).toContain("put_in_report");
    await runAgentTurn({ agent: MOE, question: "Hi", depth: "quick" });
    expect(calls[0]!.tools!.map((t) => t.function.name)).not.toContain("put_in_report");
  });

  it("files the answer Moe names and gives its line back to the model, with a step in the chat", async () => {
    script = [
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "p1",
            type: "function",
            function: { name: "put_in_report", arguments: JSON.stringify({ answer: "previous" }) },
          },
        ],
      },
      { role: "assistant", content: "Your answer is now in the report." },
    ];
    const asked: unknown[] = [];
    const steps: string[] = [];
    let given: unknown = null;
    const turn = await runAgentTurn({
      agent: MOE,
      question: "Send the toc to a simple.doc",
      depth: "quick",
      putInReport: async (args, ev) => {
        asked.push(args);
        given = ev;
        return {
          text: 'Added it to "US market entry": 3. Market size.',
          step: "Put an answer into the report",
        };
      },
      onActivity: (a) => steps.push(a.text),
    });
    expect(calls[0]!.tools!.map((t) => t.function.name)).toContain("put_in_report");
    expect(asked).toEqual([{ answer: "previous" }]);
    // The turn's evidence goes with the call, so content's citation ids resolve.
    expect(given).toMatchObject({ sources: [], passages: [] });
    expect(calls[1]!.messages.find((m) => m.role === "tool")?.content).toBe(
      'Added it to "US market entry": 3. Market size.'
    );
    expect(steps).toContain("Put an answer into the report");
    expect(turn.stats).toMatchObject({ searches: 0, reads: 0 });
  });
});

// R2b (5 Dec walk, chat 2a4549c9): answer (2), "Add that…" (3) sent back with the `which` line, Moe's question (4),
// the chip (5). "previous" in the chip turn is the question; the held answer is 2.
describe("the answer held for the call again (R2b)", () => {
  const chat = [
    { role: "user", sequenceNum: 1, text: "How many heat pumps were installed in the UK?" },
    { role: "assistant", sequenceNum: 2, text: "About 98,000 in 2025." },
    { role: "user", sequenceNum: 3, text: "Add that to the simpledoc." },
    {
      role: "assistant",
      sequenceNum: 4,
      text: "Add it to the open one, or a new simpledoc?",
      asks: true,
    },
    { role: "user", sequenceNum: 5, text: "Start a new simpledoc for it" },
  ];
  const held = { seq: 2, askedAt: 3 };
  const resolve = (messages: typeof chat, q: number, back: number) =>
    heldAnswerSeq(messages, held, q, earlierAnswerSeq(messages, q, back));

  it('"previous" in the next turn files the held answer; "2 back" was it already', () => {
    expect(earlierAnswerSeq(chat, 5, 1)).toBe(4);
    expect(resolve(chat, 5, 1)).toBe(2);
    expect(resolve(chat, 5, 2)).toBe(2);
  });

  it("no hold, a later turn, a rolled-back asking turn or a held answer gone: as Moe wrote it", () => {
    expect(heldAnswerSeq(chat, null, 5, 4)).toBe(4);
    const later = [
      ...chat,
      { role: "assistant", sequenceNum: 6, text: "Filed." },
      { role: "user", sequenceNum: 7, text: "And in Germany?" },
      { role: "assistant", sequenceNum: 8, text: "About 356,000." },
      { role: "user", sequenceNum: 9, text: "Add that too." },
    ];
    expect(resolve(later, 9, 1)).toBe(8);
    const rolledBack = chat.filter((m) => m.sequenceNum !== 3);
    expect(heldAnswerSeq(rolledBack, held, 5, 4)).toBe(4);
    const gone = chat.filter((m) => m.sequenceNum !== 2);
    expect(heldAnswerSeq(gone, held, 5, 4)).toBe(4);
    // A real answer in the asking turn (the Germany figure beside the question) is what "previous" means.
    const answered = chat.map((m) => (m.sequenceNum === 4 ? { ...m, asks: false } : m));
    expect(heldAnswerSeq(answered, held, 5, 4)).toBe(4);
    // The asking turn itself: "previous" is still the answer.
    expect(heldAnswerSeq(chat.slice(0, 3), held, 3, 2)).toBe(2);
  });
});

describe("Moe's question back in the asking turn (R2b, B1/B2)", () => {
  const text = (t: string) => [{ type: "text", text: t }];
  const asks = (t: string) => asksBack({ segments: text(t) });
  /** The walk's chat with Moe's question (4) as given, read the way the route reads it. */
  const chatWith = (question: string) => [
    { role: "user", sequenceNum: 1, text: "How many heat pumps were installed in the UK?" },
    { role: "assistant", sequenceNum: 2, text: "About 98,000 in 2025." },
    { role: "user", sequenceNum: 3, text: "Add that to the simpledoc." },
    { role: "assistant", sequenceNum: 4, text: question, asks: asks(question) },
    { role: "user", sequenceNum: 5, text: "Start a new simpledoc for it" },
  ];
  const held = { seq: 2, askedAt: 3 };
  const resolve = (question: string) => {
    const chat = chatWith(question);
    return heldAnswerSeq(chat, held, 5, earlierAnswerSeq(chat, 5, 1));
  };

  it("the reviewer's question shapes: the chip turn's \"previous\" files the held answer, never the question", () => {
    // Two sentences, the question the shorter one.
    expect(
      resolve(
        "I can add this to the open simpledoc, UK heat pumps, or start a new one on the German market. Which would " +
          "you like?"
      )
    ).toBe(2);
    // A question with a list of the choices.
    expect(resolve("Where should this go?\n\n- **UK heat pumps** (open)\n- a new simpledoc?")).toBe(
      2
    );
    // The one shape that already passed.
    expect(resolve("Should I add it to **UK heat pumps**, or start a new simpledoc?")).toBe(2);
    // S3 (re-review of #1401): the question ends on a numbered list, with no "?" at the end.
    expect(
      resolve("Where should it go?\n\n1. UK heat pumps\n2. German market\n3. A new simpledoc")
    ).toBe(2);
  });

  it("an answer in the asking turn that cites, states a figure or ran a sum is no question back", () => {
    expect(
      asksBack({
        segments: [...text("About 98,000 in 2025"), { type: "cite" }, ...text(". More?")],
      })
    ).toBe(false);
    expect(asks("About 98,000 were installed in 2025. Want more?")).toBe(false);
    expect(
      asksBack({ segments: [...text("Shall I add the base case?"), { type: "run_summary" }] })
    ).toBe(false);
    expect(asks("Heat pumps move heat rather than make it.")).toBe(false);
    // A question it answers itself has no citation or figure either: read as a question back, as only the asking turn
    // reads it (S3: no "?" at the end is needed).
    expect(asks("What drives demand? Grants and gas prices.")).toBe(true);
    expect(resolve("About 356,000 in Germany in 2025. Add that too?")).toBe(4);
  });

  /** Real answers with no citation and no figure that close on an offer (the reviewer's B2 rows). */
  const REAL = [
    "Revenue grew last year. Would you like me to break it down by region and by quarter for the board?",
    "Yes, it is cheaper to run than a gas boiler in most homes. Do you want the running-cost comparison?",
    "Heat pumps move heat rather than make it, so a home uses far less energy for the same warmth, and they run on " +
      "electricity, which gets cleaner as the grid adds wind and solar. Gas boilers burn fuel on site. The obstacles " +
      "to switching are upfront cost, the number of trained installers and older homes that need insulation before " +
      "a heat pump can keep them warm. Would you like me to go deeper on the costs and the installer shortage and " +
      "then add all of it to the simpledoc as a new part?",
  ];

  it("guard 1 refuses only Moe's question in the asking turn; a real answer ending on a question is filed", () => {
    const chat = chatWith("Add it to the open one, or a new simpledoc?");
    // The chip turn reaching Moe's question (the held answer gone, so not redirected): refused.
    expect(asksInAskingTurn(chat, held, 4)).toBe(true);
    // No hold: as before (the writer's refusal is the backstop).
    expect(asksInAskingTurn(chat, null, 4)).toBe(false);
    // The held answer itself, or an answer before the asking turn: never.
    expect(asksInAskingTurn(chat, held, 2)).toBe(false);
    // A later turn's message that ends on a question is no part of the asking turn.
    const later = [
      ...chat,
      { role: "assistant", sequenceNum: 6, text: "Want more?", asks: true },
      { role: "user", sequenceNum: 7, text: "Add that." },
    ];
    expect(asksInAskingTurn(later, held, 6)).toBe(false);
    expect(REAL[2]!.length).toBeGreaterThan(400);
    for (const answer of REAL) {
      // Read alone each is shaped as a question back: only the asking turn tells them apart.
      expect(asks(answer)).toBe(true);
      const named = [
        ...chat,
        { role: "assistant", sequenceNum: 6, text: answer, asks: asks(answer) },
        { role: "user", sequenceNum: 7, text: "Add that to the simpledoc." },
      ];
      // Named with no hold, or with the hold of an earlier turn still there: filed.
      expect(asksInAskingTurn(named, null, 6)).toBe(false);
      expect(asksInAskingTurn(named, held, 6)).toBe(false);
    }
  });
});

describe("content's table rows on the way into a simpledoc (T12 on the content path, 5 Dec walk)", () => {
  const TABLE = "| Year | Installations |\n| --- | --- |\n| 2025 | 98,000 |";
  it("filed: the uncited row is kept as written and listed to check, never left out", () => {
    const { material, leftOut, unchecked, dropped } = prepareContent(TABLE, newEvidence(), null, {
      filing: true,
    });
    expect(material.answers[0]!.markdown).toContain("| 2025 | 98,000 |");
    expect(leftOut).toEqual([]);
    expect(dropped).toEqual([]);
    expect(unchecked).toEqual([
      { level: "row", text: "| 2025 | 98,000 |", table: "Year · Installations" },
    ]);
  });

  it("any other caller (edit_simpledoc): the row is left out, as before", () => {
    const { material, leftOut, unchecked } = prepareContent(TABLE, newEvidence(), null);
    expect(material.answers[0]?.markdown ?? "").not.toContain("98,000");
    expect(leftOut.map((l) => l.level)).toEqual(["row"]);
    expect(unchecked).toEqual([]);
  });
});

describe("a writer that wrote that it found nothing (R2b guard)", () => {
  it("the walk's refusal is one; a part that cites, or speaks of the market, is not", () => {
    expect(
      writerFoundNothing(
        "I could not find any figures for UK heat pump installations in the material. The material available " +
          "covers a different subject. I have left this section empty."
      )
    ).toBe(true);
    expect(writerFoundNothing("No data yet. I left the section blank until 2025 is out.")).toBe(
      true
    );
    expect(writerFoundNothing("Respondents who left the section blank were excluded.")).toBe(false);
    expect(writerFoundNothing("Phase I did not find a link between price and uptake.")).toBe(false);
    expect(writerFoundNothing("I could not find a 2026 figure; 2025 was 98,000 [1].")).toBe(false);
    expect(writerFoundNothing("Installers could not find enough trained staff in 2025.")).toBe(
      false
    );
    expect(writerFoundNothing("Demand left the market thin in 2024.")).toBe(false);
  });

  it("the refusal on its own line, after a list marker, a label or a lead-in, or with locate / see / identify", () => {
    for (const refusal of [
      "Revenue\nI could not find any figures for this part",
      "- I could not find any figures for this part.",
      "**Note:** I could not find any data on the topic.",
      "Unfortunately, I could not find any figures in the material.",
      "Sorry — I was unable to locate any data for this section.",
      "I did not see any figures for 2025.",
      "I could not identify a source for this part.",
      "*I could not find any figures for this part.*",
    ])
      expect(writerFoundNothing(refusal), refusal).toBe(true);
    // Still cited, or not the writer: no refusal.
    expect(
      writerFoundNothing("**Note:** I could not find a 2026 figure; 2025 was 98,000 [1].")
    ).toBe(false);
    expect(
      writerFoundNothing("Revenue\nPhase I did not find a link between price and uptake.")
    ).toBe(false);
    expect(writerFoundNothing("- Installers could not locate enough trained staff.")).toBe(false);
    // The reviewer's other refusal shapes (re-review of #1401, S1) are still refusals.
    for (const refusal of [
      "## Revenue\n\nI couldn't find any figures for this part.",
      "1. I could not find any figures.",
      "*I could not find any data for this part.*",
      "Note: Unfortunately, I could not find any data for this part.",
      "Revenue: I could not find anything on revenue in the material.",
      "There was no data. I have left this section empty.",
      "- I could not find any reliable figures for this part.",
      "**Note:** I could not find any sources for 2025.",
      // With no "any" (the fresh review of this change).
      "**Note:** I could not find a figure for 2025.",
      "Note: I could not find reliable data for 2025 in the material.",
      "Revenue: I could not find figures for 2025.",
      "- I was unable to locate reliable figures for this part.\n- The material covers Germany only.",
      // A list item that is the whole of a short body is the writer's own line.
      "- I could not find a figure for 2025.",
    ])
      expect(writerFoundNothing(refusal), refusal).toBe(true);
    // A long run of spaces after a full stop is read in linear time.
    const t0 = Date.now();
    expect(writerFoundNothing(`a.${" ".repeat(100_000)}b`)).toBe(false);
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it("S4 (re-review of #1401): a list item or a label that quotes a person is no refusal", () => {
    expect(
      writerFoundNothing(
        "Respondents chose from:\n- I could not find an installer\n- Too expensive"
      )
    ).toBe(false);
    expect(writerFoundNothing("Top complaint: I could not find an installer (34%).")).toBe(false);
    expect(
      writerFoundNothing("1. I could not find an installer (34%)\n2. Too expensive (29%)")
    ).toBe(false);
  });
});
