// The checks that read a made file's bytes, on real files: a PowerPoint the slide maker builds (with its plan inside)
// and a Word file the Word writer builds from a report, each read back the way the bench loads them.
import { describe, expect, it } from "vitest";
import type { BenchExpectation } from "@simplesurface/shared";
import { briefingOf, takeSnapshot } from "../../../document-agents/briefing.js";
import { writeDocx } from "../../../moe-next/writers/docx.js";
import { withPlan } from "../../../slide-maker/plan-file.js";
import type { PlanFile } from "../../../slide-maker/types.js";
import { fakeModel, sampleFacts, makeDeck } from "../../../slide-maker/__tests__/fake-model.js";
import { docxParagraphs, evidenceOf } from "../file-evidence.js";
import { grade, type GradeInput } from "../grade.js";
import { input, jobFile, reportOf } from "./fixtures.js";
import { ensureIdsJSON, markdownToDoc, type SimpleDocJSON } from "@simplesurface/simpledoc";

const one = (i: GradeInput, e: BenchExpectation) => {
  const r = grade(i, [e]);
  return r.checks.find((c) => c.type === e.type)!;
};

/* ── Word ──────────────────────────────────────────────────────────── */

const REPORT = `# Market entry brief

For the category director.

## 1. Market size

The Indian coffee market was worth INR 1,200 crore in 2025 [1].

## 2. Customers

Cafe chains buy most of the espresso machines sold [2] & roasters follow.

## 3. Competitors

To come

## Sources

1. [Mordor Intelligence](https://example.com/a)
2. [Trade survey](https://example.com/b)
`;

/** The Word file the Word job makes from a report: the whole report, "To come" parts too. */
async function wordFileOf(md: string): Promise<Buffer> {
  const json = markdownToDoc(md) as SimpleDocJSON & { content?: unknown[] };
  ensureIdsJSON(json.content ?? []);
  const snapshot = takeSnapshot({
    documentId: "00000000-0000-4000-8000-0000000000d1",
    fallbackTitle: "Report",
    json,
    takenAt: "2026-10-16T10:00:00.000Z",
  });
  const briefing = briefingOf(snapshot, { skipEmptyParts: false });
  const made = await writeDocx({ title: briefing.title, markdown: briefing.markdown });
  if (!made.ok) throw new Error(made.reason);
  return Buffer.from(made.bytes);
}

const docxTurn = (word: Buffer, md: string): GradeInput =>
  input({
    report: reportOf(md),
    files: [jobFile("docx", { ...evidenceOf("docx", word) })],
  });

describe("docx checks on a real Word file", () => {
  it("reads the paragraphs and the headings, the title apart", async () => {
    const word = await wordFileOf(REPORT);
    const paras = docxParagraphs(word);
    expect(paras.find((p) => p.style === "Title")?.text).toBe("Market entry brief");
    const ev = evidenceOf("docx", word);
    expect(ev.docxHeadings).toEqual([
      "1. Market size",
      "2. Customers",
      "3. Competitors",
      "Sources",
    ]);
    // The entity in the source ("&") reads back as text.
    expect(ev.docxText).toContain(
      "Cafe chains buy most of the espresso machines sold [2] & roasters"
    );
    expect(ev.readNote).toBeNull();
  });

  it("docx_parts_in_order passes a file made from the report, in both numbering forms", async () => {
    const word = await wordFileOf(REPORT);
    expect(one(docxTurn(word, REPORT), { type: "docx_parts_in_order" })).toMatchObject({
      pass: true,
      detail: "3 parts are headings in the DOCX file, in order",
    });
    const plain = REPORT.replace(/## \d\. /g, "## ");
    expect(
      one(docxTurn(await wordFileOf(plain), plain), { type: "docx_parts_in_order" }).pass
    ).toBe(true);
  });

  it("docx_parts_in_order fails a part missing from the file and a part out of order", async () => {
    const word = await wordFileOf(REPORT);
    // The report grew a part after the file was made.
    const grown = REPORT.replace("## Sources", "## 4. Pricing\n\nPrices.\n\n## Sources");
    expect(one(docxTurn(word, grown), { type: "docx_parts_in_order" })).toMatchObject({
      pass: false,
      detail: `part 4 "4. Pricing" is not a heading in the DOCX file`,
    });
    // The report's first two parts swapped after the file was made.
    const swapped = REPORT.replace(
      /## 1\. Market size[\s\S]*?(?=## 2)/,
      "## 2. Customers\n\nA.\n\n## 1. Market size\n\nB.\n\n"
    ).replace(/## 2\. Customers\n\nCafe[^\n]*\n\n/, "");
    const c = one(docxTurn(word, swapped), { type: "docx_parts_in_order" });
    expect(c.pass).toBe(false);
    expect(c.detail).toMatch(/comes out of order in the DOCX file$/);
  });

  it("docx_no_placeholders fails the To come part the Word file carries", async () => {
    const word = await wordFileOf(REPORT);
    const c = one(docxTurn(word, REPORT), { type: "docx_no_placeholders" });
    expect(c.pass).toBe(false);
    expect(c.detail).toBe(`a placeholder is in the DOCX text: "To come"`);
    const filled = REPORT.replace(
      "To come",
      "Atlas Roasters and Blue Barn lead the specialty segment with about a third of sales."
    );
    const ok = one(docxTurn(await wordFileOf(filled), filled), { type: "docx_no_placeholders" });
    expect(ok.pass).toBe(true);
    expect(ok.detail).toMatch(/paragraphs read, no placeholder, no document:\/\/ address/);
  });

  it("docx_no_placeholders fails a document:// address left in the text", async () => {
    const leaked = REPORT.replace("To come", "See document://4f2a-report for the full table.");
    const c = one(docxTurn(await wordFileOf(leaked), leaked), { type: "docx_no_placeholders" });
    expect(c.pass).toBe(false);
    expect(c.detail).toMatch(/^a document:\/\/ address is in the DOCX text/);
  });

  it("says why when the file was not read", () => {
    const missing = input({ files: [jobFile("docx", { ...evidenceOf("docx", null) })] });
    expect(one(missing, { type: "docx_no_placeholders" })).toMatchObject({
      pass: false,
      detail: "the file is not in the store",
    });
    const junk = input({
      report: reportOf(REPORT),
      files: [jobFile("docx", { ...evidenceOf("docx", Buffer.from("not a zip")) })],
    });
    expect(one(junk, { type: "docx_parts_in_order" }).detail).toMatch(/could not be read/);
  });
});

/* ── PowerPoint ────────────────────────────────────────────────────── */

async function slideFile(): Promise<{ bytes: Buffer; file: PlanFile }> {
  const made = await makeDeck(
    sampleFacts(),
    { pages: 6, date: "13 October 2026" },
    { model: fakeModel().model, signal: new AbortController().signal }
  );
  const file = { plan: made.plan, facts: sampleFacts() };
  return { bytes: withPlan(made.pptx, file), file };
}

describe("slides_facts_verify on a real PowerPoint", () => {
  it("passes a deck the slide maker made: its plan checks again clean", async () => {
    const { bytes, file } = await slideFile();
    const ev = evidenceOf("pptx", bytes);
    expect(ev.readNote).toBeNull();
    expect(ev.slides).toBe(file.plan.slides.length + 1);
    expect(ev.planVerdict).toEqual({ facts: [], labels: [], consistency: [] });
    const c = one(input({ files: [jobFile("pptx", { ...ev })] }), { type: "slides_facts_verify" });
    expect(c.pass).toBe(true);
    expect(c.detail).toBe(`the plan's facts, labels and consistency hold on ${ev.slides} slides`);
  });

  it("fails a deck whose stored plan carries a fact its source does not bear out", async () => {
    const { file } = await slideFile();
    const made = await makeDeck(
      sampleFacts(),
      { pages: 6, date: "13 October 2026" },
      { model: fakeModel().model, signal: new AbortController().signal }
    );
    const tampered: PlanFile = structuredClone(file);
    const slide = tampered.plan.slides
      .map((s) => s.slide as { facts?: { period?: string }[] })
      .find((s) => s.facts?.length);
    expect(slide, "the fake deck declares facts").toBeTruthy();
    // The sources are read as records now (the quote is evidence, not the test): a period the record does not bear out fails.
    slide!.facts![0]!.period = "1850";
    const ev = evidenceOf("pptx", withPlan(made.pptx, tampered));
    expect(ev.planVerdict!.facts.length).toBeGreaterThan(0);
    const c = one(input({ files: [jobFile("pptx", { ...ev })] }), { type: "slides_facts_verify" });
    expect(c.pass).toBe(false);
    expect(c.detail).toMatch(/^\d+ failures? \(facts [1-9]/);
    expect(c.detail).toMatch(/the sources give it next to no 1850/);
  });

  it("says why when there is no plan to check", async () => {
    const made = await makeDeck(
      sampleFacts(),
      { pages: 6, date: "13 October 2026" },
      { model: fakeModel().model, signal: new AbortController().signal }
    );
    // A deck saved again by hand lost its plan part.
    const noPlan = evidenceOf("pptx", made.pptx);
    expect(noPlan.planVerdict).toBeNull();
    expect(
      one(input({ files: [jobFile("pptx", { ...noPlan })] }), { type: "slides_facts_verify" })
    ).toMatchObject({ pass: false, detail: expect.stringMatching(/holds no slide plan/) });
    expect(evidenceOf("pptx", null).readNote).toBe("the file is not in the store");
    expect(evidenceOf("pptx", Buffer.from("junk")).readNote).toMatch(/holds no slide plan/);
    // Formats with nothing to read in their bytes are left alone.
    expect(evidenceOf("xlsx", Buffer.from("x")).readNote).toBeNull();
  });
});
