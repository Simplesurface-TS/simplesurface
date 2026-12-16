/**
 * A long PDF is read in full and its citations carry their page (item 28). A 169-page report is read to its last
 * page; the prompt shows the budget it always had (the opening and the passages closest to the question), the record
 * holds every page, `pages` reaches any of it, and a citation to a passage knows its page.
 *
 * The models are scripted and the PDF is generated here: no paid call, no database.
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
vi.mock("../../lib/search-providers/exa.js", async (orig) => ({
  ...(await orig<typeof Exa>()),
  exaRead: vi.fn(),
  exaSearch: vi.fn(),
}));

import { runAgentTurn } from "../run.js";
import { MOE } from "../agent.js";
import type { ReadDocument } from "../tools.js";
import { readPdf } from "../readers/pdf.js";
import {
  MAX_PASSAGES_PER_FILE,
  PROMPT_PASSAGES_PER_FILE,
  type FileReading,
} from "../readers/types.js";
import { makePdf } from "../readers/__tests__/make-pdf.js";
import { answerToSegments, mintEvidenceSources } from "../../routes/moe/harness-turn.js";

const DOC = "00000000-0000-4000-8000-0000000000b1";

const PLANTED: Record<number, string> = {
  12: "Employees at year end: 48,213 people across 31 countries.",
  87: "Goodwill stood at EUR 2,310 million at the balance sheet date.",
  124: "Segment revenue was EUR 6,845 million, of which Industrial EUR 4,120 million.",
  160: "Auditor fees for the year totalled EUR 3.4 million.",
};
const pages = Array.from({ length: 169 }, (_, i) => {
  const n = i + 1;
  if (n === 2) return ["Contents", "Segment note ........ 124", "Auditor fees ........ 160"];
  return [
    `Section ${n}: the group continued to invest in its plants and people during the period.`,
    `Management reviewed operations at site ${n} and reported steady output and stable quality.`,
    PLANTED[n] ?? `Further notes on routine matters appear on this page, numbered ${n}.`,
  ];
});

let reading: FileReading;
beforeEach(async () => {
  calls.length = 0;
  script = [];
  reading = await readPdf({
    name: "annual-report.pdf",
    mimeType: "application/pdf",
    bytes: makePdf(pages),
  });
});

const QUESTION = "In the attached annual report, what were segment revenues in the segment note?";

describe("an attached 169-page report", () => {
  it("is read to its last page; the prompt shows no more than before, and says how to reach the rest", async () => {
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.note).toBeUndefined();
    expect(reading.passages.length).toBeGreaterThan(MAX_PASSAGES_PER_FILE);

    const turn = await runAgentTurn({
      agent: MOE,
      question: QUESTION,
      depth: "quick",
      today: "2026-10-19",
      rewrite: false,
      files: [{ name: "annual-report.pdf", documentId: DOC, reading }],
    });
    const research = calls.find((c) => c.model === MOE.model)!;
    const prompt = String(research.messages.at(-1)!.content);
    const shown = [
      ...prompt.matchAll(/^\[F1\.\d+\] (Page \d+:[\s\S]*?)(?=^\[F1\.\d+\] |\n\n)/gm),
    ].map((m) => m[1]!);

    // The same budget as ever, never the whole file.
    expect(shown.length).toBeLessThanOrEqual(PROMPT_PASSAGES_PER_FILE);
    expect(shown.length).toBe(MAX_PASSAGES_PER_FILE);
    expect(shown[0]).toMatch(/^Page 1:/);
    // What the question is about is among them: the planted figure on page 124, and the contents page that names it.
    expect(shown.some((p) => p.startsWith("Page 124:") && p.includes("EUR 6,845 million"))).toBe(
      true
    );
    expect(shown.some((p) => p.startsWith("Page 2:"))).toBe(true);
    // Said plainly, with how to reach the rest; and never "pages 1–41".
    expect(prompt).toContain(
      `showing ${shown.length} of its ${reading.passages.length} passages: the start and the ones closest to the question`
    );
    expect(prompt).toContain('read with pages (e.g. "120-125")');
    expect(prompt).not.toMatch(/Read pages 1–\d+ of/);

    // The record holds every page.
    const record = turn.evidence.pages["F1"]!;
    expect(record.state).toBe("full");
    expect(record.text).toContain("Page 169:");
    expect(record.text).toContain("Auditor fees for the year totalled EUR 3.4 million.");
  });

  it("a citation to the passage on page 124 carries page 124, not the contents page", async () => {
    const turn = await runAgentTurn({
      agent: MOE,
      question: QUESTION,
      depth: "quick",
      today: "2026-10-19",
      rewrite: false,
      files: [{ name: "annual-report.pdf", documentId: DOC, reading }],
    });
    const planted = turn.evidence.passages.find((p) => p.text.includes("EUR 6,845 million"))!;
    const contents = turn.evidence.passages.find((p) => p.text.startsWith("Page 2:"))!;
    await turn.evidence.settled();
    const minted = mintEvidenceSources(
      turn.evidence,
      (raw) => ({ ...raw, source_id: "s1" }) as never
    );
    expect(minted.pages.get(planted.id)).toBe(124);
    expect(minted.pages.get(contents.id)).toBe(2);

    const { segments } = answerToSegments(
      `Segment revenue was EUR 6,845 million [${planted.id}].`,
      [],
      minted.idMap,
      "cite-1",
      minted.pages
    );
    const cite = segments.find((s) => s.type === "cite");
    expect(cite).toMatchObject({ type: "cite", sourceIds: ["s1"], page: 124 });
    // A marker with no paged passage behind it carries no page.
    const plain = answerToSegments("Fine [F9.1].", [], new Map([["F9", "s9"]]), "c", minted.pages);
    expect(plain.segments.find((s) => s.type === "cite")).not.toHaveProperty("page");
    // Passages on several pages: the first is `page`, all are listed.
    const both = answerToSegments(
      `Both [${planted.id}, ${contents.id}].`,
      [],
      minted.idMap,
      "cite-2",
      minted.pages
    );
    expect(both.segments.find((s) => s.type === "cite")).toMatchObject({
      page: 124,
      pages: [124, 2],
    });
    // The record is kept whole for the stored source: every page, past the old 200,000-character cut.
    expect(minted.bodies.get("s1")).toContain("Page 169:");
  });

  it("read with pages reaches page 124 and page 160 of the whole file", async () => {
    const readDocument: ReadDocument = async () => ({
      documentId: DOC,
      name: "annual-report.pdf",
      reading,
    });
    const withPages = (p: string): Msg => ({
      role: "assistant",
      content: "",
      tool_calls: [
        {
          id: "r1",
          type: "function",
          function: {
            name: "read",
            arguments: JSON.stringify({
              source: "annual-report.pdf",
              focus: "auditor fees",
              pages: p,
            }),
          },
        },
      ],
    });
    script = [withPages("160"), { role: "assistant", content: "Done." }];
    const done = await runAgentTurn({ agent: MOE, question: "q", depth: "quick", readDocument });
    const reply = String(calls[1]!.messages.find((m) => m.role === "tool")?.content);
    expect(reply).toContain("Showing page 160 of 169.");
    expect(reply).toContain("Auditor fees for the year totalled EUR 3.4 million.");
    expect(reply).not.toContain("None of those pages was read");
    const passage = done.evidence.passages.find((p) => p.text.includes("EUR 3.4 million"))!;
    expect(passage.text).toMatch(/^Page 160:/);

    calls.length = 0;
    script = [withPages("120-125"), { role: "assistant", content: "Done." }];
    await runAgentTurn({ agent: MOE, question: "q", depth: "quick", readDocument });
    const range = String(calls[1]!.messages.find((m) => m.role === "tool")?.content);
    expect(range).toContain("Showing pages 120–125 of 169.");
    expect(range).toContain("Segment revenue was EUR 6,845 million");
  });

  it("the prompt for 169 pages is no larger than for 40", async () => {
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    const promptOf = async (r: FileReading) => {
      calls.length = 0;
      await runAgentTurn({
        agent: MOE,
        question: QUESTION,
        depth: "quick",
        today: "2026-10-19",
        rewrite: false,
        files: [{ name: "annual-report.pdf", documentId: DOC, reading: r }],
      });
      return String(calls.find((c) => c.model === MOE.model)!.messages.at(-1)!.content);
    };
    const small = await readPdf({
      name: "short.pdf",
      mimeType: "application/pdf",
      bytes: makePdf(pages.slice(0, 40)),
    });
    expect(small.ok).toBe(true);
    if (!small.ok) return;
    const p40 = await promptOf(small);
    const p169 = await promptOf(reading);
    console.log(`prompt chars: 40 pages ${p40.length}, 169 pages ${p169.length}`);
    // The longer file adds a line saying how to reach the rest, nothing else: a few hundred characters at most.
    expect(p169.length).toBeLessThanOrEqual(p40.length + 500);
  });
});
