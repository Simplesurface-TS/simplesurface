/**
 * The staging walk of 12 Nov after #1114 (answer-sourcing-record.ts), replayed at the level each fault happened, no
 * paid call: the analyst's 6% pointed away from in a filed part (item 3), the simpledoc cited as the source of the
 * annual report's figures (item 2), the same report listed twice (item 4), and a worked-out share kept once and
 * dropped once (item 5).
 */
import { describe, expect, it } from "vitest";
import type { SimpleDocJSON } from "@simplesurface/simpledoc";
import { arithmeticFrom } from "../derived.js";
import { checkFigures } from "../figure-check.js";
import { moeWrote, writtenByMoe } from "../authorship.js";
import { sameText } from "../same-document.js";
import { runFiling } from "../engine.js";
import { figuresInUnits } from "../../figures-ledger.js";
import { addPassage, fileSource, newEvidence, webSource } from "../../evidence.js";
import { prepareContent } from "../../put-in-report.js";
import { draftLine, draftPassages } from "../../tools.js";
import { buildMaterial } from "../../update/material.js";
import { DOC, ledgerOf, model, yReport } from "./helpers.js";
import { mintEvidenceSources } from "../../../routes/moe/harness-turn.js";
import {
  ATLAS_DOC,
  B3_ASK,
  B3_CONTENT,
  B3_LEFT_OUT_THEN,
  B3_SOURCES,
  REPORT_URL,
  STEP1_ALREADY_THEN,
  STEP1_ASK,
  STEP1_CONTENT,
  STEP1_DOC_MD,
  STEP1_FILED_THEN,
  STEP2_F1_4,
  UPLOAD_TITLE,
  UPLOAD_URL,
} from "./answer-sourcing-record.js";

/** B3's evidence: the five pages its markers cite, S1…S5 in the order the content names them. */
function heatPumpEvidence() {
  const ev = newEvidence();
  for (const s of B3_SOURCES) addPassage(ev, webSource(ev, { url: s.url }), s.text);
  return ev;
}

describe("item 5: a share worked out from backed figures beside it is kept, by every path (thread b2d44779)", () => {
  it("B3's content keeps the Gap line, and the filing's check backs 8.65% and 10% by recomputing them", () => {
    const ev = heatPumpEvidence();
    const prepared = prepareContent(B3_CONTENT, ev, B3_ASK);
    // The record left the Gap line out ("its figure had no source"): now nothing is.
    expect(prepared.dropped).toEqual([]);
    const md = prepared.material.answers[0]!.markdown;
    expect(md).toContain("8.65% of the 600,000 target");
    expect(md).toContain("is 10% of it");
    expect(B3_LEFT_OUT_THEN).toContain("8.65%");
    // The filing's check reads the same rule: the shares stay, backed by their recomputation.
    const checked = checkFigures(md, (n) => prepared.material.sourceFigures?.[n] ?? null, "", {
      said: [B3_ASK],
    });
    expect(checked.markdown).toContain("8.65% of the 600,000 target");
    expect(checked.markdown).toContain("is 10% of it");
    expect(checked.leftOut).toEqual([]);
    expect(checked.backedBy.some((id) => id.startsWith("share:"))).toBe(true);
  });

  it("recomputes within the rounding shown: share, change, difference, sum", () => {
    const [a, b] = figuresInUnits("51,886 and 600,000");
    const [pct] = figuresInUnits("8.65%");
    expect(arithmeticFrom(pct!, [a!, b!], () => true)).toMatchObject({ op: "share" });
    // 8.6477% is 8.6% at one decimal, never 8.7%.
    const [p2] = figuresInUnits("8.6%");
    expect(arithmeticFrom(p2!, [a!, b!], () => true)).toMatchObject({ op: "share" });
    const [p3] = figuresInUnits("8.7%");
    expect(arithmeticFrom(p3!, [a!, b!], () => true)).toBeNull();
    // "up 7% on 48,677": 51,886 / 48,677 − 1 = 6.59%, 7% at no decimals.
    const [c, d, up] = figuresInUnits("51,886 against 48,677, up 7%");
    expect(arithmeticFrom(up!, [c!, d!], () => true)).toMatchObject({ op: "change" });
    const [x, y, diff, sum] = figuresInUnits("£1.3bn less £0.9bn is £0.4bn; together £2.2bn");
    expect(arithmeticFrom(diff!, [x!, y!], () => true)).toMatchObject({ op: "difference" });
    expect(arithmeticFrom(sum!, [x!, y!], () => true)).toMatchObject({ op: "sum" });
  });

  it("never pairs figures from elsewhere in the text, and never an operand nothing backs", () => {
    const ev = heatPumpEvidence();
    // 8.65% alone in its sentence: 51,886 and 600,000 stand elsewhere in the part. It has no source, and goes.
    const content =
      "- DESNZ records 51,886 retrofit installations [S1.1].\n- The target is at least 600,000 a year [S4.1].\n- The pace is 8.65% of what is needed.";
    const prepared = prepareContent(content, ev, B3_ASK);
    expect(prepared.dropped).toEqual(["The pace is 8.65% of what is needed."]);
    // Operands nobody backs work out nothing.
    const [a, b, pct] = figuresInUnits("51,886 of 600,000 is 8.65%");
    expect(arithmeticFrom(pct!, [a!, b!], () => false)).toBeNull();
  });
});

describe("item 3: the analyst's own rate stays in the filed text, and no part is named by number (thread a44793f8)", () => {
  it("step 1: the writer is never told the analyst's 6% is already in the simpledoc", async () => {
    const ev = newEvidence();
    const report = webSource(ev, { url: REPORT_URL, title: "Annual Report 2024" });
    addPassage(ev, report, "Compressor Technique revenue was MSEK 78,259 in 2024.");
    const prepared = prepareContent(STEP1_CONTENT, ev, STEP1_ASK);
    expect(prepared.material.answers[0]!.markdown).toContain("6% annual compound growth");
    const r = yReport(STEP1_DOC_MD);
    const loaded = await r.port.load(DOC);
    if (!loaded.ok) throw new Error("load");
    const writerUsers: string[] = [];
    const call = model({
      planner: { changes: [] },
      writer: (user) => {
        writerUsers.push(user);
        return {
          markdown:
            "Compressor Technique reported revenue of MSEK 78,259 in 2024 [1]. Forecasts apply your assumption of 6% annual compound growth.",
          conflicts: [],
        };
      },
    });
    const out = await runFiling({
      filingId: "fil-step1",
      threadId: "t",
      documentId: DOC,
      docTitle: loaded.map.title,
      doc: { json: loaded.json, map: loaded.map, analystEdited: [] },
      material: prepared.material,
      answerAt: null,
      force: false,
      offerOffPlan: false,
      createdReport: false,
      forcedChanges: [
        {
          kind: "add_section",
          uses: ["A1"],
          what: "new part",
          label: "Add Compressor Technique revenue: 2024–2029",
          level: 2,
          title: "Compressor Technique revenue: 2024–2029",
          afterSid: r.sid("Vacuum Technique: 2024 results and growth drivers"),
        },
      ],
      call,
      port: r.port,
    });
    expect(out.stored.filing.entries.length).toBe(1);
    const user = writerUsers.join("\n");
    // The record told the writer the 6% was "already in the report" and to point to "part 1".
    expect(STEP1_ALREADY_THEN).toContain("- 6%: 1 ·");
    expect(user).not.toMatch(/^- 6%/m);
    expect(user).not.toMatch(/as part \d/);
    expect(r.md()).toContain("6% annual compound growth");
    expect(r.md()).not.toContain(STEP1_FILED_THEN);
  });
});

describe("item 2: a simpledoc passage is cited by what it rests on (thread a44793f8, step 2)", () => {
  const draftOf = () => {
    const ev = newEvidence();
    const draft = fileSource(
      ev,
      "doc-5926dab6",
      "Atlas Copco’s 2024 Annual Report",
      ATLAS_DOC,
      "simpledoc"
    );
    return { ev, draft };
  };

  it("F1.4 cites the annual report: it is given under the report's id, marked as the simpledoc's wording", () => {
    const { ev, draft } = draftOf();
    const read = draftPassages(ev, draft, STEP2_F1_4, STEP2_F1_4, []);
    expect(read.by).toBe("pages");
    const [p] = read.passages;
    const src = ev.sources.find((s) => s.id === p!.sourceId)!;
    expect(src.url).toBe(REPORT_URL);
    expect(p!.via).toBe(draft.id);
    // Never the simpledoc: its own source holds no passage to cite.
    expect(ev.passages.some((x) => x.sourceId === draft.id)).toBe(false);
    expect(draftLine(read, STEP2_F1_4)).toMatch(/^\[S1\.1\] /);
  });

  it("a sentence the analyst wrote is their own words, cited to the simpledoc; one Moe wrote unsourced backs nothing", () => {
    const { ev, draft } = draftOf();
    const theirs = "Section: Notes: Our client expects Vacuum Technique orders to grow 5% in 2025.";
    const mine =
      "Section: Notes: Demand for vacuum equipment looks set to recover strongly in 2025.";
    const moe = ["Demand for vacuum equipment looks set to recover strongly in 2025."];
    const a = draftPassages(ev, draft, theirs, theirs, moe);
    expect(a.by).toBe("analyst");
    expect(a.passages[0]!.sourceId).toBe(draft.id);
    expect(draftLine(a, theirs)).toContain("(the analyst's own words)");
    const m = draftPassages(ev, draft, mine, mine, moe);
    expect(m).toEqual({ by: "moe", passages: [] });
    expect(draftLine(m, mine)).toMatch(/^\[no source/);
  });

  it("who wrote a block is read from Moe's filing marks and the section hashes Moe recorded", () => {
    const json = {
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { sid: "s1", level: 2 },
          content: [{ type: "text", text: "Notes" }],
        },
        {
          type: "paragraph",
          attrs: { moeFiling: "fil-t-1" },
          content: [
            { type: "text", text: "Demand for vacuum equipment looks set to recover strongly." },
          ],
        },
        {
          type: "paragraph",
          content: [{ type: "text", text: "Our client expects orders to grow 5% in 2025." }],
        },
      ],
    } as unknown as SimpleDocJSON;
    const wrote = moeWrote(json, null);
    expect(wrote).toEqual(["Demand for vacuum equipment looks set to recover strongly."]);
    expect(
      writtenByMoe(
        "Section: Notes: Demand for vacuum equipment looks set to recover strongly.",
        wrote
      )
    ).toBe(true);
    expect(
      writtenByMoe("Section: Notes: Our client expects orders to grow 5% in 2025.", wrote)
    ).toBe(false);
    // The analyst changed Moe's section since: whose words are whose is not known, so they are the analyst's.
    expect(moeWrote(json, { s1: "not-its-hash" })).toEqual([]);
  });
});

describe("item 4: the same report is listed once (thread a44793f8, step 3)", () => {
  // The two bodies the record holds (moe_sources s2 and s3): 785,489 characters each, the same text.
  const body = Array.from(
    { length: 60 },
    (_, i) => `Page ${i + 1}: Atlas Copco Group annual report 2024, figures for the year ${i}.`
  ).join("\n\n");

  it("a workspace file with the web page's text is that page, in content Moe files", () => {
    expect(sameText(body, body.replace(/\n\n/g, "\n"))).toBe(true);
    expect(sameText(body, body.slice(0, -10))).toBe(false);
    const ev = newEvidence();
    const page = webSource(ev, { url: REPORT_URL, title: "atlascopcogroup.com" });
    ev.setPage(page.id, body, { state: "full", how: "read" });
    const upload = fileSource(ev, "doc-fd488bfd", UPLOAD_TITLE, UPLOAD_URL, "pdf");
    ev.setPage(upload.id, body, { state: "full", how: "file" });
    const p = addPassage(
      ev,
      upload,
      "Page 3: Atlas Copco Group annual report 2024, figures for the year 2."
    );
    const prepared = prepareContent(`Figures for the year are in the report [${p.id}].`, ev, null);
    expect(prepared.material.sources.map((s) => s.url)).toEqual([REPORT_URL]);
  });

  it("in an answer's material too: the upload's citation is the page's", () => {
    const material = buildMaterial({
      messages: [
        {
          sequenceNum: 1,
          role: "user",
          segments: [{ type: "text", text: "Vacuum orders?" }],
          toolCalls: [],
        },
        {
          sequenceNum: 2,
          role: "assistant",
          segments: [
            { type: "text", text: "Orders rose 3% in 2024." },
            { type: "cite", sourceIds: ["s3"] },
          ],
          toolCalls: [],
        },
      ],
      sources: [
        { sourceId: "s2", url: REPORT_URL, title: "atlascopcogroup.com", bodyText: body },
        { sourceId: "s3", url: UPLOAD_URL, title: UPLOAD_TITLE, bodyText: body },
      ],
      documentId: DOC,
    });
    expect(material.sources.map((s) => s.url)).toEqual([REPORT_URL]);
  });
});

describe("item 2 holds past one turn, and with the record's own titles", () => {
  it("a part title with ': ' in it: Moe's sentence under it is still Moe's", () => {
    const moe = [
      "Organic order growth was 2%, with structural changes contributing +2% and currency effects −1%.",
    ];
    const passage =
      "Section: Vacuum Technique: 2024 results and growth drivers: Organic order growth was 2%, with structural changes contributing +2% and currency effects −1%.";
    expect(writtenByMoe(passage, moe)).toBe(true);
    const theirs =
      "Section: Vacuum Technique: 2024 results and growth drivers: Our client sees orders flat in 2025.";
    expect(writtenByMoe(theirs, moe)).toBe(false);
  });

  it("the simpledoc's sentence is never stored as the report's page: the next turn cannot read it as the report", async () => {
    const ev = newEvidence();
    const draft = fileSource(ev, "doc-5926dab6", "Atlas", ATLAS_DOC, "simpledoc");
    const [p] = draftPassages(ev, draft, STEP2_F1_4, STEP2_F1_4, []).passages;
    await ev.settled();
    // This turn's checks may read it (as filing did since #1114), marked as the simpledoc's.
    expect(ev.ledger(p!.sourceId)?.head.shown?.[0]).toContain("Organic order growth was 2%");
    // What is stored for the page holds none of it: no passage, no figure.
    const own = ev.ledger(p!.sourceId, { own: true });
    expect(own).toBeNull();
    const n = { i: 0 };
    const minted = mintEvidenceSources(ev, (raw) => ({ ...raw, source_id: `s${++n.i}` }));
    const report = minted.minted.find((m) => m.url === REPORT_URL)!;
    expect(report.excerpt).toBe("");
    expect(minted.bodies.get(report.source_id)).toBeUndefined();
    expect(minted.ledgers.get(report.source_id)).toBeUndefined();
  });
});

describe("item 4 on step 3's own path: the report's page from an earlier turn (its stored ledger only)", () => {
  const body = Array.from(
    { length: 60 },
    (_, i) =>
      `Page ${i + 1}: Atlas Copco Group annual report 2024, orders of MSEK ${36_000 + i * 7} in year ${i}.`
  ).join("\n\n");

  it("the upload read this turn is the report the simpledoc already lists", async () => {
    const ev = newEvidence();
    // Turn 2 read the report online; turn 3 gets it back as an earlier source: its ledger, no page text.
    const page = webSource(ev, { url: REPORT_URL, title: "atlascopcogroup.com" });
    ev.loadFigures(page, ledgerOf(body, "s2"));
    addPassage(
      ev,
      page,
      "Page 3: Atlas Copco Group annual report 2024, orders of MSEK 36014 in year 2."
    );
    // Turn 3 reads the uploaded copy.
    const upload = fileSource(ev, "doc-fd488bfd", UPLOAD_TITLE, UPLOAD_URL, "pdf");
    ev.setPage(upload.id, body, { state: "full", how: "file" });
    const p = addPassage(
      ev,
      upload,
      "Page 4: Atlas Copco Group annual report 2024, orders of MSEK 36021 in year 3."
    );
    await ev.settled();
    expect(ev.pages[page.id]).toBeUndefined();
    const prepared = prepareContent(`Orders were MSEK 36021 in year 3 [${p.id}].`, ev, null);
    expect(prepared.material.sources.map((s) => s.url)).toEqual([REPORT_URL]);
  });
});
