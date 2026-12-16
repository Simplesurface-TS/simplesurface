/**
 * Moe reads the workspace's own files through the read tool, on any turn (13 Oct, local): asked what CAGR "the
 * report" gives, Moe said it had no report and could not read the simple.docs, then searched the web. A file read in
 * turn 1 came back in turn 2 as a source at its document:// address, which the web reader could not open; and no
 * turn could read a workspace file it was not given with the question.
 *
 * The models are scripted and the workspace file is a fake reader: no paid call, no database.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CallOpts, CallResult, ReplyMsg as Msg } from "../llm.js";
import type * as Exa from "../../lib/search-providers/exa.js";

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
const exaRead = vi.fn();
const exaSearch = vi.fn();
vi.mock("../../lib/search-providers/exa.js", async (orig) => ({
  ...(await orig<typeof Exa>()),
  exaRead: (...a: unknown[]) => exaRead(...a),
  exaSearch: (...a: unknown[]) => exaSearch(...a),
}));

import { runAgentTurn } from "../run.js";
import { MOE, moeReach, turnContext } from "../agent.js";
import { reachOf, renderReach } from "../situation.js";
import { pickPassages, type ReadDocument } from "../tools.js";
import { readSimpleDoc } from "../readers/index.js";

const REPORT = "00000000-0000-4000-8000-0000000000a1";
const REPORT_MD = [
  "# AI in procurement",
  "",
  "## 1 · Market size",
  "",
  "AI in procurement: $3.32B (2025) → $39.20B (2035), 28% CAGR.",
  "",
  "## 2 · Vendors",
  "",
  "Coupa, SAP Ariba and Zycus lead.",
].join("\n");

const toolCall = (source: string, focus = "CAGR"): Msg => ({
  role: "assistant",
  content: "",
  tool_calls: [
    {
      id: "r1",
      type: "function",
      function: { name: "read", arguments: JSON.stringify({ source, focus }) },
    },
  ],
});
const toolReply = () => String(calls[1]!.messages.find((m) => m.role === "tool")?.content);

let asked: string[] = [];
const readDocument: ReadDocument = async (ref) => {
  asked.push(ref);
  if (ref !== `document://${REPORT}` && ref !== "Untitled simple.doc 2") return null;
  return {
    documentId: REPORT,
    name: "Untitled simple.doc 2",
    reading: await readSimpleDoc(REPORT_MD, "Untitled simple.doc 2"),
  };
};

beforeEach(() => {
  calls.length = 0;
  script = [];
  asked = [];
  exaRead.mockReset();
  exaSearch.mockReset();
});

describe("Moe reads a workspace file with the read tool", () => {
  it('"what does the report say about X": read from the report, cited by its part, no web', async () => {
    const question = "Quick one: what CAGR does the report give for AI in procurement?";
    script = [
      toolCall(`document://${REPORT}`),
      { role: "assistant", content: "The report gives a 28% CAGR, 2025–2035 [F1.1]." },
    ];
    const done = await runAgentTurn({ agent: MOE, question, depth: "quick", readDocument });
    expect(asked).toEqual([`document://${REPORT}`]);
    expect(toolReply()).toMatch(
      /^\[F1\] Untitled simple\.doc 2\. Quote and cite it with these ids:/
    );
    expect(toolReply()).toContain("1 · Market size");
    expect(toolReply()).toContain("$3.32B (2025) → $39.20B (2035), 28% CAGR");
    const src = done.evidence.sources.find((s) => s.id === "F1")!;
    expect(src).toMatchObject({ kind: "file", url: `document://${REPORT}` });
    expect(exaRead).not.toHaveBeenCalled();
    expect(exaSearch).not.toHaveBeenCalled();
    expect(done.answer).toContain("[F1.1]");
  });

  it("turn 2+: a file read before comes back as a source at its document:// address, and reads again", async () => {
    script = [
      toolCall("S1", "vendors"),
      { role: "assistant", content: "Coupa, SAP Ariba and Zycus lead [F1.2]." },
    ];
    const done = await runAgentTurn({
      agent: MOE,
      question: "Who are the vendors in the report?",
      depth: "quick",
      readDocument,
      // As the orchestrator passes it on a later turn: the report, read in turn 1.
      earlierSources: [
        {
          url: `document://${REPORT}`,
          title: "Untitled simple.doc 2",
          passages: ["AI in procurement: 28% CAGR."],
        },
      ],
    });
    expect(asked).toEqual([`document://${REPORT}`]);
    expect(exaRead).not.toHaveBeenCalled();
    expect(toolReply()).toContain("Coupa, SAP Ariba and Zycus lead.");
    expect(done.evidence.sources.some((s) => s.kind === "file")).toBe(true);
  });

  it("by its exact name too; a web link still reads the web", async () => {
    script = [toolCall("Untitled simple.doc 2"), { role: "assistant", content: "28% [F1.1]." }];
    await runAgentTurn({ agent: MOE, question: "CAGR?", depth: "quick", readDocument });
    expect(toolReply()).toContain("28% CAGR");

    calls.length = 0;
    exaRead.mockResolvedValue({ ok: false, error: "fetch_failed", usd: 0 });
    script = [toolCall("https://example.com/report"), { role: "assistant", content: "No." }];
    await runAgentTurn({ agent: MOE, question: "Read this", depth: "quick", readDocument });
    expect(exaRead).toHaveBeenCalledTimes(1);
  });

  it("a file that can't be read says why, and nothing is cited from it", async () => {
    const unreadable: ReadDocument = async () => ({
      documentId: null,
      name: "That file",
      reading: { ok: false, reason: "Moe couldn't find this file in this workspace." },
    });
    script = [
      toolCall("document://00000000-0000-4000-8000-0000000000ff"),
      { role: "assistant", content: "Not found." },
    ];
    const done = await runAgentTurn({
      agent: MOE,
      question: "What does it say?",
      depth: "quick",
      readDocument: unreadable,
    });
    expect(toolReply()).toContain("Moe couldn't find this file in this workspace.");
    expect(done.evidence.sources.filter((s) => s.kind === "file")).toEqual([]);
  });

  it("Moe is told it can read any workspace file and to answer about the report from it", () => {
    // H3: the read line is MOE_REACH's {{tools}} line for read, filled from the turn's reach.
    const reachText = renderReach(moeReach(), reachOf({ tools: MOE.tools, has: () => true }));
    const prompt = turnContext({ ...MOE, reachText }).replace(/\s+/g, " ");
    expect(prompt).toContain(
      "read: any file in the workspace, on any turn. Pass its document:// address from FILES in the briefing; a saved source by its saved:// address from SAVED SOURCES."
    );
    expect(prompt).toContain(
      "When the analyst asks about the simpledoc or one of their files, read it first and answer from it, citing the part the fact comes from"
    );
  });
});

describe("which passages a long file gives back", () => {
  it("those closest to the focus, in reading order", () => {
    const passages = Array.from({ length: 30 }, (_, i) => `Passage ${i} about filler.`);
    passages[25] = "Market size: 28% CAGR to 2035.";
    passages[3] = "The CAGR is computed from 2025.";
    const got = pickPassages(passages, "CAGR market size", 2);
    expect(got).toEqual([passages[3], passages[25]]);
    expect(pickPassages(passages.slice(0, 5), "anything")).toHaveLength(5);
  });
});

describe("read with pages (wave 1 batch 1, C3)", () => {
  // A long PDF as the reader gives it: passages labelled by page, read to page 40 of 212.
  const pdfPassages = Array.from(
    { length: 40 },
    (_, i) =>
      `Page ${i + 1}: ${i + 1 === 22 ? "Segment revenue was $41.25 billion." : "Notes on filler matters."}`
  );
  const pdfDoc: ReadDocument = async () => ({
    documentId: REPORT,
    name: "annual.pdf",
    reading: { ok: true, passages: pdfPassages, note: "Read pages 1–40 of 212." },
  });
  const withPages = (pages: string): Msg => ({
    role: "assistant",
    content: "",
    tool_calls: [
      {
        id: "r1",
        type: "function",
        function: {
          name: "read",
          arguments: JSON.stringify({ source: "annual.pdf", focus: "revenue", pages }),
        },
      },
    ],
  });

  it("gives the passages on the pages asked for, says which, and keeps the whole reading in the record", async () => {
    script = [withPages("20-23"), { role: "assistant", content: "Done." }];
    const done = await runAgentTurn({
      agent: MOE,
      question: "What was segment revenue?",
      depth: "quick",
      readDocument: pdfDoc,
    });
    const reply = toolReply();
    expect(reply).toContain("Showing pages 20–23 of 212.");
    expect(reply).toContain("Page 22: Segment revenue was $41.25 billion.");
    expect(reply).toContain("Page 20:");
    expect(reply).not.toContain("Page 1:");
    expect(reply).not.toContain("Page 24:");
    // The whole reading is the record's; the figure on page 22 is in the ledger.
    expect(done.evidence.pages["F1"]).toMatchObject({ state: "cut" });
    expect(done.evidence.pages["F1"]!.text).toContain("Page 40:");
    await done.evidence.settled();
    expect(done.evidence.figures.find((f) => f.value === 41.25e9)).toMatchObject({ page: 22 });
  });

  it("says plainly when none of the pages was read, or the range is not one", async () => {
    script = [withPages("100-102"), { role: "assistant", content: "Done." }];
    await runAgentTurn({ agent: MOE, question: "q", depth: "quick", readDocument: pdfDoc });
    expect(toolReply()).toContain("None of those pages was read (it was read to page 40).");
    calls.length = 0;
    script = [withPages("the end"), { role: "assistant", content: "Done." }];
    await runAgentTurn({ agent: MOE, question: "q", depth: "quick", readDocument: pdfDoc });
    expect(toolReply()).toContain('"the end" is not a page range');
  });

  it("without pages, tells Moe that pages exist when the focus picks fewer than the file has", async () => {
    script = [
      {
        ...withPages("1"),
        tool_calls: [
          {
            id: "r1",
            type: "function",
            function: {
              name: "read",
              arguments: JSON.stringify({ source: "annual.pdf", focus: "revenue" }),
            },
          },
        ],
      },
      { role: "assistant", content: "Done." },
    ];
    await runAgentTurn({ agent: MOE, question: "q", depth: "quick", readDocument: pdfDoc });
    expect(toolReply()).toContain("read it again with another focus, or with pages, for others.");
  });
});
