/**
 * Where a simplesheet's inputs come from (walk 18 Nov, defect 4): the figures the chat cites carry their source, link
 * and words to inputs.json, the Sources sheet and the Inputs sheet's provenance column; an input whose value the chat
 * cites is a source, never Moe's assumption; an input taken from Facts that the model left undeclared is declared by
 * code. The engine runs for real (IronCalc) on what code writes.
 */
import { describe, expect, it } from "vitest";
import {
  computeValues,
  declaredInputs,
  readCells,
  readParts,
  sheetsOf,
  withValues,
  writeSources,
  type Cell,
  type Declared,
  type WorkbookCells,
} from "@simplesurface/sheets-engine";
import type { MakerSource } from "../../file-maker/types.js";
import { finishSimplesheet } from "../../file-maker/simplesheet.js";
import { citedFacts, reconcileInputs } from "../provenance.js";
import { sourcesWords } from "../words.js";
import { FIXED_INPUTS, WALK_ASK, walkFixture } from "./fixtures/walk.js";

/** The 18 Nov walk's three cited figures, as the chat's sources print them. */
const IEA: MakerSource = {
  n: 1,
  title: "The Future of Heat Pumps (IEA)",
  url: "https://www.iea.org/reports/the-future-of-heat-pumps",
  text:
    "Page 3: Executive summary\nIn the Announced Pledges Scenario, global heat pump sales grow 13% a year to 2030. " +
    "Installed costs vary widely by country.",
};
const COSTS: MakerSource = {
  n: 2,
  title: "Heat pump installation costs in Europe (Nesta, 2024)",
  url: "https://www.nesta.org.uk/report/heat-pump-costs",
  text:
    "A typical air-to-water installation costs around €13,000 in Sweden. In the UK the average grant-supported " +
    "install came to £3,760 after the Boiler Upgrade Scheme.",
};
const ANSWER =
  "## Answer 1\n\nThe IEA expects heat pump sales to grow 13% a year to 2030 [1]. An installation costs about " +
  "€13,000 in Sweden and £3,760 in the UK after grants [2].\n\n## Sources\n[1] The Future of Heat Pumps (IEA) — " +
  "https://www.iea.org/reports/the-future-of-heat-pumps\n[2] Heat pump installation costs in Europe (Nesta, 2024) — " +
  "https://www.nesta.org.uk/report/heat-pump-costs";

const page = (n: number) => `page ${n}`;

/** A small Inputs sheet, as code reads it: label in A, value in B; B5 taken from Facts by a lone reference. */
function bookOf(): WorkbookCells {
  const cells = (rows: [string, Cell][]) => new Map(rows);
  return {
    sheets: [
      {
        name: "Inputs",
        cells: cells([
          ["A1", { v: "Input" }],
          ["B1", { v: "Value" }],
          ["A2", { v: "High growth" }],
          ["B2", { v: 0.13 }],
          ["A3", { v: "Install cost, Sweden (EUR)" }],
          ["B3", { v: 13000 }],
          ["A4", { v: "Base share" }],
          ["B4", { v: 0.04 }],
          ["A5", { v: "Install cost, UK (GBP)" }],
          ["B5", { f: "'Facts'!C2" }],
        ]),
      },
      { name: "Facts", cells: cells([["C2", { v: 3760 }]]) },
    ],
    names: [],
    wouldLose: [],
  };
}

const declared = (over: Partial<Declared> & Pick<Declared, "cell" | "label">): Declared => ({
  sheet: "Inputs",
  basis: "assumption",
  source: "",
  where: "",
  quote: "",
  url: "",
  switch: false,
  ...over,
});

describe("the figures the chat cites", () => {
  it("takes each figure an answer cites with [n] from its source, with the source's link, page and words", () => {
    const facts = citedFacts({ answer: ANSWER, sources: [IEA, COSTS] });
    const iea = facts.find((f) => f.values.includes(13) && f.pct)!;
    expect(iea).toMatchObject({
      source: IEA.title,
      url: IEA.url,
      page: 3,
      quote: "In the Announced Pledges Scenario, global heat pump sales grow 13% a year to 2030",
    });
    expect(facts.find((f) => f.values.includes(13000))).toMatchObject({ source: COSTS.title });
    expect(facts.find((f) => f.values.includes(3760))).toMatchObject({ url: COSTS.url });
    // The citation marks are never read as figures, nor a year.
    expect(facts.some((f) => f.values.includes(1) || f.values.includes(2030))).toBe(false);
  });

  it("never makes a fact of a figure the cited source does not hold", () => {
    const facts = citedFacts({ answer: "Sales will grow 17% a year [1].", sources: [IEA] });
    expect(facts).toEqual([]);
  });
});

describe("reconciling the model's declarations", () => {
  const facts = citedFacts({ answer: ANSWER, sources: [IEA, COSTS] });

  it("an input whose value the chat cites is a source, never Moe's assumption; an undeclared Facts link is declared", () => {
    const rec = reconcileInputs({
      book: bookOf(),
      inputs: [
        declared({ cell: "B2", label: "High growth" }),
        declared({ cell: "B3", label: "Install cost, Sweden (EUR)" }),
        declared({ cell: "B4", label: "Base share" }),
      ],
      facts,
      said: WALK_ASK,
      sources: [IEA, COSTS],
      page,
    });
    const by = new Map(rec.inputs.map((d) => [d.cell, d]));
    expect(by.get("B2")).toMatchObject({
      basis: "source",
      source: IEA.title,
      url: IEA.url,
      where: "page 3",
    });
    expect(by.get("B3")).toMatchObject({ basis: "source", source: COSTS.title, url: COSTS.url });
    // No source holds 4%: it stays Moe's.
    expect(by.get("B4")).toMatchObject({ basis: "assumption", source: "" });
    // B5 (='Facts'!C2) was never declared: code declares it, from the chat's citation.
    expect(by.get("B5")).toMatchObject({
      basis: "source",
      label: "Install cost, UK (GBP)",
      source: COSTS.title,
    });
    expect(rec.changes).toEqual(
      expect.arrayContaining([
        "Inputs!B2 assumption → source (The Future of Heat Pumps (IEA))",
        "Inputs!B5 undeclared → source (Heat pump installation costs in Europe (Nesta, 2024))",
      ])
    );
  });

  it("does not choose between two sources that cite the same figure: it asks the model", () => {
    const other: MakerSource = {
      ...IEA,
      n: 3,
      title: "EHPA market report",
      url: "https://ehpa.org/r",
    };
    const twice = citedFacts({
      answer: "Sales grow 13% a year [1]. Sales grow 13% a year [3].",
      sources: [IEA, other],
    });
    const rec = reconcileInputs({
      book: bookOf(),
      inputs: [declared({ cell: "B2", label: "High growth" })],
      facts: twice,
      said: "",
      sources: [IEA, other],
      page,
    });
    expect(rec.inputs.find((d) => d.cell === "B2")?.basis).toBe("assumption");
    expect(rec.choices[0]).toMatchObject({ cell: "Inputs!B2", label: "High growth" });
  });

  it("keeps the analyst's own figure theirs, and fills a source input's link from its title", () => {
    const rec = reconcileInputs({
      book: bookOf(),
      inputs: [
        declared({ cell: "B4", label: "Base share", basis: "analyst" }),
        declared({
          cell: "B3",
          label: "Install cost, Sweden (EUR)",
          basis: "source",
          source: COSTS.title,
          quote: "A typical air-to-water installation costs around €13,000 in Sweden",
        }),
      ],
      facts,
      said: "Use a 4% base share.",
      sources: [IEA, COSTS],
      page,
    });
    expect(rec.inputs.find((d) => d.cell === "B4")?.basis).toBe("analyst");
    expect(rec.inputs.find((d) => d.cell === "B3")).toMatchObject({
      basis: "source",
      url: COSTS.url,
      quote: "A typical air-to-water installation costs around €13,000 in Sweden",
    });
  });
});

describe("the Sources sheet and the Inputs sheet's provenance column", () => {
  it("carries each input's source, link and words, lists the chat's sources, and adds a live provenance column", async () => {
    const raw = walkFixture("fixed-model.xlsx");
    const names = sheetsOf(readParts(raw)).map((s) => s.name);
    const inputs = declaredInputs(FIXED_INPUTS, names).inputs.map((d) =>
      d.cell === "C6" ? { ...d, url: "https://example.com/italy" } : d
    );
    const out = writeSources(raw, inputs, sourcesWords(), "Sources", [
      { n: 1, title: "European heat pump sales 2024 (EHPA, July 2025)", url: "https://ehpa.org/x" },
      { n: 2, title: "The analyst's own file", url: "document://abc" },
    ]).bytes;
    const c = await computeValues(out);
    if (!c.ok) throw new Error(c.why);
    const book = withValues(readCells(out), c.values);
    const sources = book.sheets.find((s) => s.name === "Sources")!;
    expect(sources.cells.get("H1")?.v).toBe("Link");
    const row = [...sources.cells].find(([, x]) => x.f === "'Inputs'!C6")![0].replace(/^D/, "");
    expect(sources.cells.get(`H${row}`)?.v).toBe("https://example.com/italy");
    // The sources the chat read, below: a web link kept, an address of ours never written.
    const listed = [...sources.cells.values()].map((x) => x.v);
    expect(listed).toEqual(expect.arrayContaining(["Sources the chat read", "https://ehpa.org/x"]));
    expect(listed).not.toContain("document://abc");
    // The Inputs sheet: one column after the last used, a live formula over the Sources row.
    const inp = book.sheets.find((s) => s.name === "Inputs")!;
    const prov = [...inp.cells].filter(([, x]) => x.f?.includes("'Sources'!$B$"));
    expect(prov.length).toBeGreaterThan(0);
    const c6row = [...inp.cells].find(
      ([ref, x]) => /^[A-Z]+6$/.test(ref) && x.f?.includes("'Sources'!$B$")
    )!;
    expect(String(c6row[1].v)).toBe(
      "Moe's assumption · Source: Heat-pump market in Italy: an in-depth economic study · Moe's assumption"
    );
  });
});

describe("finishing a round: inputs.json rewritten as code holds it", () => {
  it("writes back the reconciled record, so the checks and the counts read one truth", () => {
    const raw = walkFixture("fixed-model.xlsx");
    const wire = (name: string, b: Uint8Array) => ({
      name,
      base64: Buffer.from(b).toString("base64"),
    });
    const decls = FIXED_INPUTS.map((d) =>
      d.cell === "'Inputs'!C6" ? { cell: d.cell, label: d.label, basis: "assumption" } : d
    );
    const src: MakerSource = {
      n: 1,
      title: "Heat-pump market in Italy: an in-depth economic study",
      url: "https://example.com/italy",
      text: "The residential heat pump prime cost averaged €7,374 per unit for the equipment alone (2019).",
    };
    const done = finishSimplesheet(
      [wire("Model.xlsx", raw), wire("inputs.json", Buffer.from(JSON.stringify(decls)))],
      {
        said: WALK_ASK,
        request: WALK_ASK,
        sources: [src],
        facts: citedFacts({
          answer: "The prime cost averaged €7,374 per unit [1].",
          sources: [src],
        }),
      }
    );
    const record = JSON.parse(
      Buffer.from(done.files.find((f) => f.name === "inputs.json")!.base64, "base64").toString(
        "utf8"
      )
    ) as { cell: string; basis: string; url?: string }[];
    expect(record.find((d) => d.cell === "Inputs!C6")).toMatchObject({
      basis: "source",
      url: "https://example.com/italy",
    });
  });
});
