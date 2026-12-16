/**
 * The staging walk of 12 Nov (thread 8fbc4efa): every figure a filing blanked, replayed from the record at the level
 * the fault happened. The report writes its numbers with plain spaces ("Revenues: MSEK 78 259"), the forecast rows were
 * worked out from it at the analyst's 6% a year, and the filing that wrote them ran before the answer's calculations
 * were saved.
 */
import { describe, expect, it } from "vitest";
import { calcRecords, checkFigures } from "../figure-check.js";
import { analystRates, derivedFrom } from "../derived.js";
import { ledgerOf } from "./helpers.js";
import { figuresInUnits } from "../../figures-ledger.js";
import { addPassage, newEvidence, webSource } from "../../evidence.js";
import { prepareContent } from "../../put-in-report.js";
import {
  ASKED,
  D63_WRITER_MD,
  POWER_CONTENT,
  S9_PAGES,
  SEQ15_CALC_RECORDS,
  SEQ15_CALCS,
  VACUUM_CONTENT,
} from "./atlas-copco-record.js";

const s9 = ledgerOf(S9_PAGES, "s9");
const ledgers = (n: number) => (n === 1 ? s9 : null);
const said = [ASKED["1"]!, ASKED["5"]!, ASKED["8"]!, ASKED["11"]!, ASKED["14"]!];
const calcs = [...SEQ15_CALC_RECORDS, ...calcRecords(SEQ15_CALCS.join("\n"))];
const cells = (md: string) =>
  md
    .split("\n")
    .filter((l) => /^\| 20\d\d \|/.test(l))
    .map((l) => l.split("|")[3]!.trim());

describe("the report's own numbers are in its ledger, whole", () => {
  it("holds 78,259, 29,622 and the −6% the filings looked for", () => {
    const values = s9.figures.map((f) => f.value);
    expect(values).toContain(78_259);
    expect(values).toContain(29_622);
    expect(values).toContain(-6);
    // Never the halves the old reader made of them.
    expect(s9.figures.some((f) => f.raw === "259")).toBe(false);
  });
});

describe("round d63a9b99: the Compressor Technique table (seq 15)", () => {
  it("keeps every revenue cell when the answer's calculations reach the filing", () => {
    const r = checkFigures(D63_WRITER_MD, ledgers, calcs, { said });
    expect(r.noSource).toBe(0);
    expect(r.leftOut).toEqual([]);
    expect(cells(r.markdown)).toEqual([
      "78,259",
      "82,954.5",
      "87,931.8",
      "93,207.7",
      "98,800.2",
      "104,728.2",
    ]);
  });

  it("keeps the forecasts with no calculation at all: worked out from the reported 78,259 at the analyst's 6%", () => {
    const r = checkFigures(D63_WRITER_MD, ledgers, [], { said });
    expect(r.leftOut).toEqual([]);
    expect(cells(r.markdown)).toHaveLength(6);
    expect(r.backedBy.some((id) => id.startsWith("derived:"))).toBe(true);
    // The rate is the analyst's, from their message.
    expect(r.backedBy).toContain("analyst:6%");
    // Already marked as forecasts by the table (Status: Forecast): no note added.
    expect(r.markdown).not.toContain("(forecast)");
  });

  it("still leaves out a forecast nothing derives: no calculation, no rate from the analyst", () => {
    const r = checkFigures(D63_WRITER_MD, ledgers, [], { said: [] });
    // The reported figure is the report's; the forecasts have no source and no working.
    expect(cells(r.markdown)).toEqual(["78,259", "", "", "", "", ""]);
    expect(r.leftOut.map((l) => l.text)).toEqual([
      "82,954.5",
      "87,931.8",
      "93,207.7",
      "98,800.2",
      "104,728.2",
    ]);
  });
});

describe("a figure worked out from a sourced one at the analyst's rate", () => {
  const rates = analystRates([ASKED["14"]!]);

  it("reads the analyst's rate as a growth rate", () => {
    expect(rates.map((r) => r.rate)).toEqual([0.06]);
    expect(analystRates(["Assume revenue falls 3% a year"]).map((r) => r.rate)).toEqual([-0.03]);
    // A share is not a rate.
    expect(analystRates(["Electronics is 63% of orders"])).toEqual([]);
  });

  it("is recomputed, never trusted: within the rounding both figures show", () => {
    const [base] = figuresInUnits("Revenue was 78,259.");
    expect(derivedFrom(figuresInUnits("104,728.2")[0]!, [base!], rates)?.periods).toBe(5);
    expect(derivedFrom(figuresInUnits("104,800")[0]!, [base!], rates)).toBeNull();
  });

  it("is marked as a forecast when nothing around it says so", () => {
    const md =
      "Compressor Technique revenue was MSEK 78,259 in 2024 [1]. At your growth rate it reaches MSEK 104,728.2 in 2029.";
    const r = checkFigures(md, ledgers, [], { said });
    expect(r.markdown).toContain("104,728.2 (forecast)");
    expect(r.leftOut).toEqual([]);
  });

  it("leaves out an unsourced figure that only looks like one", () => {
    const md =
      "Compressor Technique revenue was MSEK 78,259 in 2024 [1]. Orders reached MSEK 91,000.";
    const r = checkFigures(md, ledgers, [], { said });
    expect(r.markdown).not.toContain("91,000");
    expect(r.noSource).toBe(1);
  });
});

describe("round 2549c887: the Vacuum Technique table", () => {
  it("keeps the cited −6% organic growth the report states as a 6% organic decline", () => {
    const md =
      "| Metric | 2024 result | Annual report page |\n| --- | --- | --- |\n| Revenue (MSEK) | 40 441 | Printed p. 23; PDF p. 25 [1] |\n| Organic revenue growth (%) | −6% | Printed p. 23; PDF p. 25 [1] |";
    const r = checkFigures(md, ledgers);
    expect(r.leftOut).toEqual([]);
    expect(r.markdown).toContain("| −6% |");
    expect(r.markdown).toContain("| 40 441 |");
  });

  it("still leaves out a fall the report does not state", () => {
    const md = "| Metric | 2024 |\n| --- | --- |\n| Organic revenue growth (%) | −9% [1] |";
    const r = checkFigures(md, ledgers);
    expect(r.noSource).toBe(1);
    expect(r.markdown).not.toContain("−9%");
  });
});

describe("round 38ed28b4 / 2f62d85b: Power Technique", () => {
  it("keeps the revenue the report prints as MSEK 29 622, written either way", () => {
    for (const written of ["MSEK 29 622", "MSEK 29,622"]) {
      const r = checkFigures(`Power Technique recorded 2024 revenue of ${written} [1].`, ledgers);
      expect(r.leftOut).toEqual([]);
      expect(r.markdown).toContain(written);
    }
  });
});

describe("a reference's abbreviation never ends a sentence (rounds cd01b858 and cc21a2f5)", () => {
  /** The turn's evidence as Moe cited it: S1, then the report as S2 with its passages S2.1 … S2.15. */
  const evidence = () => {
    const ev = newEvidence();
    addPassage(ev, webSource(ev, { url: "https://example.com/other", title: "Other" }), "Other.");
    const report = webSource(ev, {
      url: "https://www.atlascopcogroup.com/annual-report-2024.pdf",
      title: "Annual report 2024",
    });
    for (let i = 1; i <= 15; i++) addPassage(ev, report, `Passage ${i} of the report.`);
    return ev;
  };

  it("keeps the Vacuum brief's order-share sentence with its citation", () => {
    const prepared = prepareContent(VACUUM_CONTENT, evidence(), ASKED["8"]!);
    expect(prepared.dropped.join(" ")).not.toContain("Electronics accounted for 63%");
    expect(prepared.material.answers[0]!.markdown).toContain("Electronics accounted for 63%");
  });

  it("leaves out the Power brief's two uncited sentences whole, never cut at a page reference", () => {
    const prepared = prepareContent(POWER_CONTENT, evidence(), ASKED["20"]!);
    // Both sentences cite nothing of their own: the mark [S2.5, S2.6] closes the sentence after the first, and [S2.6]
    // the one after the second. A nearby mark never sources a sentence (PR 1073 review, M1), so both go, and the line
    // says so; what goes is the whole sentence, its page reference included (the record cut it at "(PDF p.").
    expect(prepared.leftOut.map((l) => l.text)).toEqual([
      expect.stringMatching(/MSEK 29 622.*\(PDF p\. 16\)\.$/),
      expect.stringMatching(/^Its \*\*operating margin was 18\.5%\*\*/),
    ]);
  });
});
