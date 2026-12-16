/**
 * The facts a chat file is made from, the words its card and Moe's briefing say about it, and what make_file passes
 * on. No database, no network: `readFull` is faked.
 */
import { describe, expect, it } from "vitest";
import type { ThreadMessage } from "../../moe-next/update/material.js";
import { gatherMaterial, matchUploads, pickAnswers, SOURCE_CAP_CHARS } from "../material.js";
import { briefingLine, figureWords, resultLine, type FileOutcome } from "../outcome.js";
import { fileNameFrom, requestText, unitsOf } from "../job.js";
import { requestOf } from "../../document-agents/make-file.js";
import { formatBriefing, type BriefingInput } from "../../moe-next/briefing.js";
import { fileJobLine } from "../../routes/moe/briefing.js";

const text = (t: string) => ({ type: "text", text: t });
const cite = (...ids: string[]) => ({ type: "cite", sourceIds: ids });

const MESSAGES: ThreadMessage[] = [
  { sequenceNum: 1, role: "user", segments: [text("GSK India income?")], toolCalls: [] },
  {
    sequenceNum: 2,
    role: "assistant",
    segments: [text("Income was 379,020 lakh in FY26."), cite("s1")],
    toolCalls: [],
  },
  { sequenceNum: 3, role: "user", segments: [text("And the balance sheet?")], toolCalls: [] },
  {
    sequenceNum: 4,
    role: "assistant",
    segments: [text("Total assets were 427,491 lakh."), cite("s2")],
    toolCalls: [],
  },
  // The offer rides on its own message after answer 2.
  {
    sequenceNum: 5,
    role: "assistant",
    segments: [{ type: "file_offer", offerId: "offer-1" }],
    toolCalls: [],
  },
];
const SOURCES = [
  {
    sourceId: "s1",
    url: "https://x.test/r.pdf",
    title: "GSK results",
    bodyText: "Income 379020",
    readStatus: "cut",
  },
  {
    sourceId: "s2",
    url: "https://x.test/bs",
    title: "Balance sheet",
    bodyText: "Total assets 427491",
    readStatus: "cut",
  },
];

describe("which answers", () => {
  it("the ones the analyst named, else the one the offer sits under, else the newest", () => {
    expect(pickAnswers(MESSAGES, { answers: [1] }, null).numbers).toEqual([1]);
    expect(pickAnswers(MESSAGES, { answers: [9, 0] }, "offer-1").numbers).toEqual([2]);
    expect(pickAnswers(MESSAGES, {}, "offer-1").numbers).toEqual([2]);
    expect(pickAnswers(MESSAGES, {}, null).numbers).toEqual([2]);
    expect(pickAnswers([], {}, null).numbers).toEqual([]);
  });
});

describe("gatherMaterial", () => {
  it("reads each cited source in full, cuts at the cap and says so, and falls back to the stored text", async () => {
    const reads: string[] = [];
    const got = await gatherMaterial({
      messages: MESSAGES,
      sessionSources: SOURCES,
      req: { what: "both", answers: [1, 2] },
      offerId: null,
      uploads: [{ name: "sales.csv", bytes: Buffer.from("a,b\n") }],
      readFull: async (url) => {
        reads.push(url);
        return url.endsWith(".pdf")
          ? { text: "x".repeat(SOURCE_CAP_CHARS + 50), usd: 0.001, how: "pdf" }
          : null;
      },
    });
    expect(reads).toEqual(["https://x.test/bs", "https://x.test/r.pdf"]);
    expect(got.answerNumbers).toEqual([1, 2]);
    expect(got.answer).toContain("## Answer 1");
    expect(got.answer).toContain("The analyst asked: GSK India income?");
    expect(got.answer).toMatch(/\[\d\] GSK results — https:\/\/x\.test\/r\.pdf/);
    const pdf = got.sources.find((s) => s.url.endsWith(".pdf"))!;
    expect(pdf.text.length).toBe(SOURCE_CAP_CHARS);
    const page = got.sources.find((s) => s.url.endsWith("/bs"))!;
    expect(page.text).toBe("Total assets 427491");
    expect(got.notes.join(" ")).toMatch(/was cut at 200,000 of 200,050 characters/);
    expect(got.usd).toBeCloseTo(0.001);
    expect(got.uploads.map((u) => u.name)).toEqual(["sales.csv"]);
  });

  it("a stop during a source read ends the gather instead of reading the next source", async () => {
    const controller = new AbortController();
    const reads: string[] = [];
    await expect(
      gatherMaterial({
        messages: MESSAGES,
        sessionSources: SOURCES,
        req: { what: "both", answers: [1, 2] },
        offerId: null,
        uploads: [],
        signal: controller.signal,
        readFull: async (url) => {
          reads.push(url);
          controller.abort(new Error("stopped"));
          return { text: "kept going", usd: 0, how: "page" };
        },
      })
    ).rejects.toThrow(/stopped/);
    expect(reads).toHaveLength(1);
  });

  it("matches uploads by name, forgiving case and extension, and names what is missing", () => {
    const files = [{ name: "Sales Q3.xlsx" }, { name: "notes.pdf" }];
    expect(matchUploads(files, ["sales q3", "NOTES.PDF", "budget.csv"])).toEqual({
      found: [files[0], files[1]],
      missing: ["budget.csv"],
    });
  });
});

describe("the request and the file", () => {
  it("make_file passes on the analyst's words; anything else (the slide maker's fields) rides along", () => {
    expect(
      requestOf({
        format: "xlsx",
        what: " a DCF ",
        sources: { answers: [3, "x", -1], uploads: ["sales.csv", 4] },
        assumptions: "8% growth",
        slides: 12,
      })
    ).toEqual({
      what: "a DCF",
      assumptions: "8% growth",
      answers: [3],
      uploads: ["sales.csv"],
      extra: { slides: 12 },
    });
    expect(requestOf({ what: "x" })).toEqual({
      what: "x",
      assumptions: null,
      answers: null,
      uploads: null,
    });
  });

  it("the model reads the assumptions as the analyst's, missing uploads, and that macros never run", () => {
    const t = requestText(
      { what: "A model", assumptions: "price $4" },
      ["budget.csv"],
      ["book.xlsm"]
    );
    expect(t).toContain('"assumption, from the analyst"');
    expect(t).toContain("budget.csv");
    expect(t).toContain("book.xlsm has macros. Macros never run here");
  });

  it("an assumption that starts \"Moe's assumption:\" is Moe's own, and the Notes must say so", () => {
    const t = requestText({
      what: "A model",
      assumptions: "growth 8%. Moe's assumption: discount rate 10%",
    });
    expect(t).toContain("\"Moe's assumption:\" is Moe's own, not the analyst's");
    expect(t).toContain("assumption, Moe's own, not given by the analyst");
    expect(t).toContain("Moe's assumption: discount rate 10%");
  });

  it("names the file safely and counts it", () => {
    expect(fileNameFrom("../GSK P&L.xlsx", "x", "xlsx")).toBe("GSK P&L.xlsx");
    expect(fileNameFrom("..\\..\\x\\Model.xlsx", "x", "xlsx")).toBe("Model.xlsx");
    expect(fileNameFrom("...", "My model", "xlsx")).toBe("My model.xlsx");
    expect(fileNameFrom("", "Give me a: model?", "xlsx")).toBe("Give me a model.xlsx");
    expect(unitsOf({ sheets: [{}, {}], formulas: 1 })).toBe("2 sheets, 1 formula");
    expect(unitsOf({})).toBe("workbook");
  });
});

const outcome = (over: Partial<FileOutcome> = {}): FileOutcome => ({
  outcome: "clean",
  untraced: [],
  problemsLeft: [],
  spentUsd: 0.1,
  rounds: [],
  stopNote: null,
  answers: [2],
  notes: [],
  ...over,
});

describe("the card's line and Moe's briefing, written by code", () => {
  it("clean, untraced, failing checks, capped, failed", () => {
    expect(resultLine(outcome())).toMatch(/^Made\. Every figure is from your material/);
    const four = [1, 2, 3, 4].map((i) => ({
      where: `P&L!C${i}`,
      label: `Line ${i}`,
      value: i * 1000,
    }));
    // Untraced inputs are labelled "Assumption" in the Sources sheet and never named on the card (CEO, 22 Oct).
    expect(resultLine(outcome({ outcome: "problems-left", untraced: four }))).toBe("Made.");
    expect(
      resultLine(
        outcome({
          outcome: "capped",
          problemsLeft: ["Orders!B6 shows #REF! after recalculation", "x"],
          stopNote: "It stopped at its cost limit.",
        })
      )
    ).toBe(
      "Made. Worth a look: sheet Orders (a cell shows an error); something in the file didn't come out right. It stopped at its cost limit."
    );
    expect(resultLine(outcome({ outcome: "failed", stopNote: "No file was made." }))).toBe(
      "Not made. No file was made."
    );
    expect(figureWords({ where: "Sheet 1!B2", value: 12345 })).toBe("12,345 (sheet Sheet 1, B2)");
  });

  it("the briefing lists the chat's files with what happened, so Moe never calls a failed file done", () => {
    const made = fileJobLine({
      id: "j1",
      format: "xlsx",
      status: "done",
      detail: {
        title: "GSK P&L",
        result: outcome({ untraced: [{ where: "P&L!C12", label: "Revenue FY25", value: 1 }] }),
      },
    });
    const failed = fileJobLine({
      id: "j2",
      format: "xlsx",
      status: "failed",
      detail: {
        title: "DCF",
        result: outcome({ outcome: "failed", stopNote: "The box was unavailable." }),
      },
    });
    const slides = fileJobLine({
      id: "j3",
      format: "pptx",
      status: "done",
      detail: { title: "Board", units: "12 slides" },
    });
    expect(made.line).toBe(
      "made; nothing left to fix. From answer 2. Figures with no source: Revenue FY25 (sheet P&L, C12)."
    );
    expect(failed.line).toMatch(/^not made \(The box was unavailable\.\)/);
    const input = {
      files: [],
      filesMade: [made, failed, slides],
      report: null,
      lastAddedTo: null,
      lastFiledAt: null,
      attention: null,
      canvas: { open: false, blockCount: 0, titles: [] },
      thread: { exploring: false, answers: 2, nudges: [], questionPending: null },
    } as BriefingInput;
    const text = formatBriefing(input);
    expect(text).toContain("FILES MADE IN THIS CHAT (newest first)");
    expect(text).toContain(
      '- XLSX "GSK P&L" · job://j1: made; nothing left to fix. From answer 2.'
    );
    expect(text).toContain('- XLSX "DCF" · job://j2: not made (The box was unavailable.).');
    expect(text).toContain('- Slides "Board" · job://j3: made (12 slides).');
    expect(briefingLine(outcome({ problemsLeft: ["Tie broken. Fix it."] }))).toContain(
      "Worth a look: a total doesn't add up."
    );
    // No file jobs: no block.
    expect(formatBriefing({ ...input, filesMade: [] })).not.toContain("FILES MADE");
  });
});

describe("a page the session read whole is not read again (wave 1 batch 1, C10)", () => {
  it("uses the stored page and its figure records; a cut page or an excerpt is read again", async () => {
    const reads: string[] = [];
    const sessionSources = [
      { ...SOURCES[0]!, readStatus: "full" },
      { ...SOURCES[1]!, readStatus: "cut" },
    ];
    const got = await gatherMaterial({
      messages: MESSAGES,
      sessionSources,
      req: { what: "both", answers: [1, 2] },
      offerId: null,
      uploads: [],
      readFull: async (url) => {
        reads.push(url);
        return { text: "Total assets 427,491 lakh", usd: 0, how: "html" };
      },
    });
    expect(reads).toEqual(["https://x.test/bs"]);
    const whole = got.sources.find((s) => s.url.endsWith(".pdf"))!;
    expect(whole.text).toBe("Income 379020");
    expect(whole.figures?.state).toBe("full");
    expect(whole.figures?.figures.map((f) => f.raw)).toEqual(["379020"]);
    const again = got.sources.find((s) => s.url.endsWith("/bs"))!;
    expect(again.figures).toBeUndefined();
  });
});
