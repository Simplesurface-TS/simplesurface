/**
 * The staging re-walk after #1106 (thread 152cf6dd, 12 Nov), replayed from the record at the level each fault
 * happened: where content Moe names a part goes (parts headed "1" and "2"), what a filing into a simpledoc cites (the
 * simpledoc itself), and which sentences with no mark of their own stay (the analyst's own rate, a sentence its line's
 * closing mark fingerprints, a figure restated from a cited row), with the PR 1073 attacks still out.
 */
import { describe, expect, it } from "vitest";
import { checkFigures } from "../figure-check.js";
import { contentChanges } from "../engine.js";
import { FINGERPRINT_SPAN, fingerprinted } from "../covered.js";
import { ledgerOf, yReport, DOC } from "./helpers.js";
import { figuresInUnits } from "../../figures-ledger.js";
import { addPassage, newEvidence, webSource } from "../../evidence.js";
import { prepareContent } from "../../put-in-report.js";
import { POWER_CONTENT, S9_PAGES } from "./atlas-copco-record.js";
import {
  LEFT_OUT_THEN,
  REPORT_URL,
  SIMPLEDOC_F1_1,
  SIMPLEDOC_MD,
  SIMPLEDOC_URL,
  STEP2_ARGS,
  STEP2_ASK,
  STEP4_CONTENT_ARGS,
  STEP4_WRITER_MD,
} from "./filing-walk-record.js";

const report = ledgerOf(S9_PAGES, "s2");

async function docInput() {
  const r = yReport(SIMPLEDOC_MD);
  const loaded = await r.port.load(DOC);
  if (!loaded.ok) throw new Error("load");
  return { r, doc: { json: loaded.json, map: loaded.map, analystEdited: [] } };
}

describe("content Moe names a part for goes into that part (items 1 and 2: parts headed '1' and '2')", () => {
  it("reads the part numbers Moe is shown (whereOf): the map's own when no title writes one", async () => {
    const { r, doc } = await docInput();
    const compressor = r.sid("Compressor Technique: 2024 results");
    const vacuum = r.sid("Vacuum Technique: 2024 results and growth drivers");
    // Step 2: "part": "1" with a real title. The record made a new part headed "1".
    expect(contentChanges(doc, { part: STEP2_ARGS.part, title: STEP2_ARGS.title }, ["A1"])).toEqual(
      [expect.objectContaining({ kind: "append_to_section", targetSid: compressor })]
    );
    // Step 4: "part": "2" and no title. The record made a second new part, headed "2".
    expect(contentChanges(doc, { part: STEP4_CONTENT_ARGS.part, title: null }, ["A1"])).toEqual([
      expect.objectContaining({ kind: "append_to_section", targetSid: vacuum }),
    ]);
    // A section by its number, and the part by the name the line gave it ("2 · Vacuum …").
    expect(contentChanges(doc, { part: "2.2", title: null }, ["A1"])).toEqual([
      expect.objectContaining({ kind: "append_to_section", targetSid: r.sid("Growth drivers") }),
    ]);
    expect(
      contentChanges(
        doc,
        { part: "2 · Vacuum Technique: 2024 results and growth drivers", title: null },
        ["A1"]
      )
    ).toEqual([expect.objectContaining({ kind: "append_to_section", targetSid: vacuum })]);
  });

  it("never heads a new part with a number: Moe's title, else the planner places it", async () => {
    const { doc } = await docInput();
    expect(contentChanges(doc, { part: "7", title: "Outlook" }, ["A1"])).toEqual([
      expect.objectContaining({ kind: "add_section", title: "Outlook" }),
    ]);
    expect(contentChanges(doc, { part: "7", title: null }, ["A1"])).toBeUndefined();
    expect(contentChanges(doc, { part: "part 9", title: null }, ["A1"])).toBeUndefined();
    // A name the simpledoc has no part for is still a new part of that name.
    expect(contentChanges(doc, { part: "Pricing", title: null }, ["A1"])).toEqual([
      expect.objectContaining({ kind: "add_section", title: "Pricing" }),
    ]);
  });
});

/** The correction round's evidence in step 2: the simpledoc as the source Moe read earlier (S1), its passage S1.1. */
function step2Evidence() {
  const ev = newEvidence();
  const doc = webSource(ev, {
    url: SIMPLEDOC_URL,
    title: "Atlas Copco’s 2024 Annual Report reports the following for Compressor",
  });
  addPassage(ev, doc, SIMPLEDOC_F1_1);
  return ev;
}

describe("step 2: the table filed into the simpledoc it was read from (items 3 and 4)", () => {
  it("keeps the analyst's own 6% where the text says it is theirs (the record left the sentence out)", () => {
    const prepared = prepareContent(STEP2_ARGS.content, step2Evidence(), STEP2_ASK, {
      self: SIMPLEDOC_URL,
    });
    expect(prepared.leftOut.map((l) => l.text)).not.toContain(LEFT_OUT_THEN.step2);
    expect(prepared.leftOut).toEqual([]);
    expect(prepared.material.answers[0]!.markdown).toContain(
      "It applies your assumption of 6% annual growth, compounded annually."
    );
  });

  it("cites the report the simpledoc's passage cites, never the simpledoc itself", () => {
    const prepared = prepareContent(STEP2_ARGS.content, step2Evidence(), STEP2_ASK, {
      self: SIMPLEDOC_URL,
    });
    expect(prepared.material.sources).toEqual([
      expect.objectContaining({ localN: 1, url: REPORT_URL }),
    ]);
    expect(JSON.stringify(prepared.material.sources)).not.toContain("document://");
    // Its figures are checked in what the passage says: MSEK 78,259 is there.
    const ledger = prepared.material.sourceFigures![1]!;
    expect(ledger.figures.map((f) => f.value)).toContain(78_259);
    expect(prepared.material.answers[0]!.markdown).toMatch(/MSEK 78,259 \[1\]/);
  });

  it("before the fix: the simpledoc was its own source (the record's [2] → document://)", () => {
    const prepared = prepareContent(STEP2_ARGS.content, step2Evidence(), STEP2_ASK);
    expect(prepared.material.sources).toEqual([expect.objectContaining({ url: SIMPLEDOC_URL })]);
  });

  it("a passage of the simpledoc that cites nothing sources nothing: its figure is left out", () => {
    const ev = newEvidence();
    const doc = webSource(ev, { url: SIMPLEDOC_URL, title: "The simpledoc" });
    addPassage(ev, doc, "The analyst's own note: revenue was MSEK 78,259.");
    const prepared = prepareContent("Revenue was MSEK 78,259 [S1.1].", ev, null, {
      self: SIMPLEDOC_URL,
    });
    expect(prepared.material.sources).toEqual([]);
    expect(prepared.material.answers[0]?.markdown ?? "").not.toContain("78,259 [1]");
  });
});

describe("step 4: a sentence whose line's closing mark fingerprints it (item 3)", () => {
  it("the record: the writer's sentence is kept with the report's mark (filing 57a25593 left it out)", () => {
    const r = checkFigures(STEP4_WRITER_MD, (n) => (n === 1 ? report : null));
    expect(r.leftOut.map((l) => l.text)).not.toContain(LEFT_OUT_THEN.step4);
    expect(r.markdown).toContain(
      "Vacuum Technique’s orders received rose 3% to MSEK 36,629 in 2024, from MSEK 35,723 in 2023 [1]."
    );
  });

  it("the content Moe wrote again: its first sentence takes [S1.7] and goes in", () => {
    const ev = newEvidence();
    const src = webSource(ev, { url: REPORT_URL, title: "Annual report 2024" });
    ev.loadFigures(src, report);
    for (let i = 1; i <= 7; i++) addPassage(ev, src, `Passage ${i} of the report.`);
    const prepared = prepareContent(STEP4_CONTENT_ARGS.content, ev, null);
    expect(prepared.dropped).toEqual([]);
    expect(prepared.material.answers[0]!.markdown).toMatch(
      /from MSEK 35,723 in 2023 \[1\]\. Organic order growth/
    );
  });

  it("round cc21a2f5 (thread 8fbc4efa): the Power brief's revenue sentence, fingerprinted by the report", () => {
    const ev = newEvidence();
    const other = webSource(ev, { url: "https://example.com/other", title: "Other" });
    addPassage(ev, other, "Other.");
    const src = webSource(ev, { url: REPORT_URL, title: "Annual report 2024" });
    ev.loadFigures(src, ledgerOf(S9_PAGES, src.id));
    for (let i = 1; i <= 6; i++) addPassage(ev, src, `Passage ${i} of the report.`);
    const prepared = prepareContent(POWER_CONTENT, ev, null);
    // MSEK 29 622 and 2% sit together in the report's sales bridge: kept with [S2.5, S2.6].
    expect(prepared.material.answers[0]!.markdown).toContain("MSEK 29 622");
    // "18.5%, compared with 19.3%" is per cents alone: they coincide too easily, so it stays out (a limit).
    expect(prepared.dropped).toEqual([
      expect.stringMatching(/^Its \*\*operating margin was 18\.5%/),
    ]);
  });
});

describe("what still never sources a sentence (PR 1073 review, M1, with this rule)", () => {
  const ledgers = (byN: Record<number, string>) => (n: number) =>
    byN[n] ? ledgerOf(byN[n]!, `s${n}`) : null;

  it("one number, however it coincides", () => {
    const out = checkFigures(
      "Wipro's revenue rose 3.88% in the quarter. Brent settled at $98.29 [1].",
      ledgers({
        1: "Brent crude futures rose 3.88% to settle at $98.29 a barrel.",
      })
    ).markdown;
    expect(out).not.toContain("3.88%");
  });

  it("two per cents that coincide, even side by side in the source", () => {
    const out = checkFigures(
      "Infosys cut 7% of jobs and raised pay 12%. GDP grew [1].",
      ledgers({
        1: "The repo rate is 5.50 per cent. Inflation was 12% in 2022 and GDP grew 7% last year.",
      })
    ).markdown;
    expect(out).not.toContain("Infosys");
    expect(out).toContain("GDP grew [1].");
  });

  it("two numbers the source states far apart", () => {
    const page = `Wipro's headcount fell 4% this year. ${"Filler text. ".repeat(40)} Brent settled at $98.29, up 7.5%.`;
    const out = checkFigures(
      "Wipro cut 4% of staff after a 7.5% revenue gain. Brent settled at $98.29 [1].",
      ledgers({ 1: page })
    ).markdown;
    expect(out).not.toContain("7.5%");
    const claims = figuresInUnits("Wipro cut 4% of staff after a 7.5% revenue gain.");
    expect(fingerprinted(claims, [ledgerOf(page, "s1")])).toBe(false);
    expect(page.indexOf("7.5%") - page.indexOf("4%")).toBeGreaterThan(FINGERPRINT_SPAN);
  });

  it("a per cent restated from a cited sentence of the same text (the same number, another thing)", () => {
    const out = checkFigures(
      "Brent rose 3.88% in the week [1]. Wipro's revenue also rose 3.88%.",
      ledgers({ 1: "Brent crude futures rose 3.88% to settle at $98.29 a barrel." })
    ).markdown;
    expect(out).not.toContain("Wipro");
  });

  it("an amount restated from a cited row of the same text takes that row's citation", () => {
    const md =
      "Starting from MSEK 78,259, the table grows revenue at your 6% a year.\n\n| Year | Revenue (MSEK) | Source |\n| --- | --- | --- |\n| 2024 | 78,259 | [1] |";
    const r = checkFigures(md, (n) => (n === 1 ? report : null), "", { said: [STEP2_ASK] });
    expect(r.leftOut).toEqual([]);
    expect(r.markdown).toContain(
      "Starting from MSEK 78,259, the table grows revenue at your 6% a year [1]."
    );
  });
});

describe("the other replayed threads (06440af9, 11 Nov)", () => {
  it("round 2df82ad9: Moe's title written with the part handle ('9 · …') heads the new part without it", async () => {
    const { doc } = await docInput();
    expect(
      contentChanges(
        doc,
        { part: null, title: "9 · Aftermarket: service, spare parts and refurbishment" },
        ["A1"]
      )
    ).toEqual([
      expect.objectContaining({
        kind: "add_section",
        title: "Aftermarket: service, spare parts and refurbishment",
      }),
    ]);
  });

  it("round 7293e0ab: a figure's 'Mio.' never ends its sentence, so the sentence keeps its own citation", () => {
    const ev = newEvidence();
    const src = webSource(ev, {
      url: "https://example.com/pfeiffer-2024",
      title: "Geschäftsbericht 2024",
    });
    addPassage(ev, src, "Umsatzerlöse 2024: 884,6 Mio. Euro.");
    const prepared = prepareContent(
      "Pfeiffer reports revenue of 884,6 Mio. Euro for 2024 [S1.1].",
      ev,
      null
    );
    expect(prepared.dropped).toEqual([]);
    expect(prepared.material.answers[0]!.markdown).toContain("884,6 Mio. Euro for 2024 [1]");
  });
});
