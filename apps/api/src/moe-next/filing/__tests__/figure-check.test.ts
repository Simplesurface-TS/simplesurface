/** #97 step 2 — no figure without its source: the figure check, carry-over, citation tidying and table rows. */
import { describe, expect, it } from "vitest";
import { calcRecords, checkFigures, writtenCalculations } from "../figure-check.js";
import type { SourceFigures } from "@simplesurface/shared/figures";
import { readFigures } from "../../numbers.js";
import { linkCitations, tidyAfterMarkers } from "../../update/guards.js";
import { buildMaterial, type ThreadMessage } from "../../update/material.js";
import { DOC, ledgerOf } from "./helpers.js";

/** What Moe stored for a source: its text, whether that is only part of the page, whether it was only a search result. */
type SourceText = { text: string; partial: boolean; snippet?: boolean };

/** The sources' ledgers by local number, each built from its text in the state the fixture says. */
const texts =
  (byN: Record<number, SourceText>) =>
  (n: number): SourceFigures | null => {
    const t = byN[n];
    if (!t) return null;
    return ledgerOf(t.text, `s${n}`, {
      state: t.snippet ? "search" : t.partial ? "excerpt" : "full",
    });
  };

describe("reading figures", () => {
  it("reads per cent words, ranges, scale words and letters, commas, currencies and qualifiers", () => {
    const f = (t: string) => readFigures(t).map((x) => [x.value, x.unit, x.qualifier]);
    expect(f("60 per cent")).toEqual([[60, "%", null]]);
    expect(f("15 to 30 per cent")).toEqual([
      [15, "%", null],
      [30, "%", null],
    ]);
    expect(f("15–30%")).toEqual([
      [15, "%", null],
      [30, "%", null],
    ]);
    expect(f("over €430,000")).toEqual([[430_000, "€", "over"]]);
    expect(f("€430K")).toEqual([[430_000, "€", null]]);
    expect(f("$2.5m+")).toEqual([[2_500_000, "$", "over"]]);
    expect(f("USD 7.43 billion")).toEqual([[7.43e9, "$", null]]);
    expect(f("more than 60 per cent")).toEqual([[60, "%", "over"]]);
    expect(f(">60%")).toEqual([[60, "%", "over"]]);
    // Years and small counts are not figures to source.
    expect(f("in 2022, 3 firms and 12 sites")).toEqual([]);
  });
});

describe("the figure check", () => {
  const page = {
    text: "Harris County awarded a $2.5m+ contract. Fees run at 15 to 30 per cent.",
    partial: false,
  };
  it("puts a dropped qualifier back, and passes what the page states", () => {
    const out = checkFigures(
      "Harris County signed a $2.5M contract [1]. Fees are 15–30% [1].",
      texts({ 1: page })
    );
    expect(out.markdown).toBe("Harris County signed a $2.5M+ contract [1]. Fees are 15–30% [1].");
    expect(out).toMatchObject({ restored: 1, flagged: 0 });
  });

  it("starts a sentence with a qualifier it puts back with a capital", () => {
    const out = checkFigures(
      "€430K in savings [1].",
      texts({ 1: { text: "over €430,000", partial: false } })
    );
    expect(out.markdown).toBe("Over €430K in savings [1].");
  });

  it("writes the source's own figure where the qualifier differs, and leaves out a figure the cited source lacks", () => {
    const out = checkFigures(
      "About $2.5M went to Harris County [1]. Fees reach 45% [1].",
      texts({ 1: page })
    );
    expect(out.markdown).toBe("$2.5m+ went to Harris County [1].");
    expect(out.replaced).toEqual([{ from: "About $2.5M", to: "$2.5m+" }]);
    // "Fees reach 45%" has no clause to spare: the sentence goes.
    expect(out.leftOut).toEqual([{ level: "sentence", text: "Fees reach 45% [1]." }]);
  });

  it("leaves out only the figure's clause when the sentence still reads", () => {
    const out = checkFigures(
      "Harris County awarded the contract, with fees of 45% on top [1].",
      texts({ 1: page })
    );
    expect(out.markdown).toBe("Harris County awarded the contract [1].");
    expect(out.leftOut).toEqual([{ level: "clause", text: ", with fees of 45% on top" }]);
  });

  it("leaves out a figure not in an excerpt, with no note in the simpledoc (CEO, 22 Oct)", () => {
    const out = checkFigures(
      "Fees reach 45% [1].",
      texts({ 1: { text: "An excerpt only.", partial: true } })
    );
    expect(out.markdown).toBe("");
    expect(out.leftOut).toEqual([{ level: "sentence", text: "Fees reach 45% [1]." }]);
  });

  it("leaves out a figure with no source, and says what went; a source with no stored text says nothing", () => {
    const out = checkFigures("The market is $7.43B.", texts({}));
    expect(out.markdown).toBe("");
    expect(out.leftOut).toEqual([{ level: "sentence", text: "The market is $7.43B." }]);
    expect(out.noSource).toBe(1);
    expect(checkFigures("The market is $7.43B [4].", texts({})).markdown).toBe(
      "The market is $7.43B [4]."
    );
    // A count worth no source stays.
    expect(checkFigures("There are 3 main players.", texts({})).markdown).toBe(
      "There are 3 main players."
    );
  });

  it("a table row with no source loses its cell, else the row", () => {
    const md =
      "| Brand | Share | Notes |\n| --- | --- | --- |\n| Nespresso | 38% | Premium pods |\n| Lavazza | 12% |";
    const out = checkFigures(md, texts({}));
    expect(out.markdown.split("\n").slice(2)).toEqual(["| Nespresso |  | Premium pods |"]);
    expect(out.leftOut.map((l) => l.level)).toEqual(["cell", "row"]);
  });

  it("checks table rows on their own citations, else the caption's, and never checks its own notes again", () => {
    const md = [
      "Awards by county [1]:",
      "",
      "| County | Award |",
      "| --- | --- |",
      "| Harris | $2.5M |",
      "| Dallas | $9.9M [2] |",
    ].join("\n");
    const out = checkFigures(md, texts({ 1: page, 2: { text: "Dallas: $9.9M.", partial: false } }));
    expect(out.markdown).toContain("| Harris | $2.5M+ |");
    expect(out.markdown).toContain("| Dallas | $9.9M [2] |");
    expect(checkFigures(out.markdown, texts({ 1: page })).markdown).toBe(out.markdown);
  });
});

describe("citations removed cleanly", () => {
  it("leaves no broken punctuation behind an unknown citation", () => {
    const out = linkCitations(
      "The value chain, [7]. Prices rose [1].",
      new Map([[1, "https://a.com"]])
    );
    expect(out.markdown).toBe("The value chain. Prices rose [[1]](https://a.com).");
  });

  it("never glues a stop to the word before it in a name like .docx", () => {
    expect(tidyAfterMarkers("Save it as the .docx file , then open it .")).toBe(
      "Save it as the .docx file, then open it."
    );
  });
});

describe("carry-over and table rows in the material", () => {
  const SRC = [
    { sourceId: "s1", url: "https://a.com", title: "A" },
    { sourceId: "s2", url: "https://b.com", title: "B" },
  ];
  const msg = (seq: number, segments: ThreadMessage["segments"]): ThreadMessage => ({
    sequenceNum: seq,
    role: "assistant",
    segments,
    toolCalls: [],
  });

  it("an uncited figure gets the sources an earlier answer gave the same figure (same value, same unit)", () => {
    const messages = [
      msg(1, [
        { type: "text", text: "Revenue was $10bn" },
        { type: "cite", sourceIds: ["s1"] },
        { type: "text", text: ". Margin was 40%" },
        { type: "cite", sourceIds: ["s2"] },
        { type: "text", text: "." },
      ]),
      msg(2, [
        { type: "text", text: "Revenue was $10bn. Margin was 40 per cent. Staff were 10,000." },
      ]),
    ];
    const m = buildMaterial({
      messages,
      sources: SRC,
      documentId: DOC,
      sinceSeq: 1,
      noReuse: true,
    });
    expect(m.answers[0]!.markdown).toBe(
      "Revenue was $10bn [1]. Margin was 40 per cent [2]. Staff were 10,000."
    );
    expect(m.answers[0]!.sourceNs).toEqual([1, 2]);
    expect(m.sources.map((s) => s.url)).toEqual(["https://a.com", "https://b.com"]);
  });

  it("a table's Source column, in the chat's numbers, reads in the update's numbers", () => {
    const messages = [
      msg(1, [
        { type: "text", text: "Margins are high" },
        { type: "cite", sourceIds: ["s2"] },
        {
          type: "text",
          text: ".\n\n| Metric | Value | Source |\n| --- | --- | --- |\n| Revenue | $10bn | [2] |\n| Margin | 40% | [1] |\n",
        },
        { type: "cite", sourceIds: ["s1", "s2"] },
      ]),
    ];
    const m = buildMaterial({ messages, sources: SRC, documentId: DOC });
    // s2 is the chat's [1] and the update's [1]; s1 is the chat's [2] and the update's [2].
    expect(m.answers[0]!.markdown).toContain("| Revenue | $10bn | [2] |");
    expect(m.answers[0]!.markdown).toContain("| Margin | 40% | [1] |");
    expect(m.sourceFigures).toEqual({});
  });
});

describe("outline numbers are not figures", () => {
  it("skips an outline number opening a line or list item, keeps the figures after it", () => {
    const text =
      '- 2.1 Defining "AI in procurement"\n- **3.1** AI in procurement: $3.32B (2025)\n3.2 Generative AI: 24.1% CAGR';
    const raws = readFigures(text).map((f) => f.raw);
    expect(raws).not.toContain("2.1");
    expect(raws).not.toContain("3.1");
    expect(raws).not.toContain("3.2");
    expect(raws).toContain("$3.32B");
    expect(raws).toContain("24.1%");
  });
  it("still reads a decimal figure in running text", () => {
    expect(readFigures("Growth was 3.2 points faster.").map((f) => f.raw)).toContain("3.2");
  });
  it("flags nothing on outline numbers when the figures match the source", () => {
    const out = checkFigures("- 3.1 AI in procurement: $3.32B (2025) [1].", () =>
      ledgerOf("The market was $3.32 billion in 2025.")
    );
    expect(out.flagged).toBe(0);
    expect(out.markdown).not.toMatch(/to check/);
  });
});

describe("numbers that name things are not figures", () => {
  it("skips a standard's number, keeps money and shares next to it", () => {
    const raws = readFigures(
      "NIST RMF, ISO/IEC 42001, EU AI Act; IEEE 3119-2025 procurement standard; GDP grew 3.2% to USD 5 billion."
    ).map((f) => f.raw);
    expect(raws).not.toContain("3119");
    expect(raws).not.toContain("42001");
    expect(raws).toContain("3.2%");
    expect(raws.some((r) => r.includes("5"))).toBe(true);
  });
});

describe("Indian writing and calculation results (wave 1.1, points 26, 27 and 69)", () => {
  const coffee = {
    text: "The India ready-to-drink coffee market was valued at USD 87.45 million in 2024.",
    partial: false,
  };
  const row = (cell: string) =>
    `| Market | Size 2024 |\n|---|---|\n| India RTD coffee | ${cell} [1] |`;

  it("the coffee cell: a figure that is a calculation's result is backed by it, in any scale", () => {
    const calcs = "7,258.4 INR million = 725.8 INR crore";
    const out = checkFigures(row("≈Rs 726 cr"), texts({ 1: coffee }), calcs);
    expect(out.flagged).toBe(0);
    expect(out.markdown).toBe(row("≈Rs 726 cr"));
    expect(checkFigures(row("Rs 7,258 million"), texts({ 1: coffee }), calcs).flagged).toBe(0);
    // The 10x slip is not one of the results.
    expect(checkFigures(row("Rs 7,258 cr"), texts({ 1: coffee }), calcs).flagged).toBe(1);
  });

  it("a sentence backed only by a calculation is not 'no source'", () => {
    const out = checkFigures("The market is about Rs 726 crore.", texts({}), "725.8 INR crore");
    expect(out.noSource).toBe(0);
    expect(out.markdown).toBe("The market is about Rs 726 crore.");
  });

  it("a note sits after the whole figure, never inside '726 … cr'", () => {
    const out = checkFigures(row("≈Rs 726 cr"), texts({ 1: coffee }));
    // Marked approximate and in no cited source: Moe's own estimate.
    expect(out.markdown).toContain("≈Rs 726 cr (estimate)");
    // In no cited source and not marked approximate: left out, and said so.
    const after = checkFigures("Sales were 900 INR million [1].", texts({ 1: coffee }));
    expect(after.markdown).toBe("");
    expect(after.leftOut).toHaveLength(1);
  });

  it("reads 11,49,307 and 1,149,307 as the same figure", () => {
    const page = { text: "Registered users: 11,49,307 at year end.", partial: false };
    expect(checkFigures("There were 1,149,307 users [1].", texts({ 1: page })).flagged).toBe(0);
    const western = { text: "Registered users: 1,149,307 at year end.", partial: false };
    expect(checkFigures("There were 11,49,307 users [1].", texts({ 1: western })).flagged).toBe(0);
  });
});

/** Wave 1.2: the heat pump (668cd227) and cold chain (b22d7c70) reports' false notes, on their stored source texts. */
describe("the figures a report states as Moe found them (wave 1.2)", () => {
  const hetapro = {
    text: "For all of 2024 the MCS-certified total was 58,176 units, a new annual record. The Heat Pump Association (HPA) reports 98,469 hydronic heat pumps sold in 2024 (up 63% from 2023).",
    partial: false,
  };
  const payaca = {
    text: "Heat pump sales in the UK hit 125,037 units in 2025, up 27% on 2024's record of 98,345.",
    partial: false,
  };

  it("A2: '~58,000' and '~125,000' are backed by 58,176 and 125,037; '~10%' is not backed by 14%", () => {
    const md =
      "MCS-certified heat pump installations reached a record ~58,000 in 2024 [1]. The Heat Pump Association reports ~125,000 in 2025 [2].";
    const out = checkFigures(md, texts({ 1: hetapro, 2: payaca }));
    expect(out.flagged).toBe(0);
    expect(out.markdown).toBe(md);
    const share = { text: "Heat pumps were 14% of new heating installs.", partial: false };
    expect(checkFigures("They were ~10% of installs [1].", texts({ 1: share })).flagged).toBe(1);
    // Without "~" the match stays strict.
    expect(checkFigures("A record 58,000 in 2024 [1].", texts({ 1: hetapro })).flagged).toBe(1);
  });

  const mordor = {
    text: "| Study Period | 2020 - 2031 | | Base Year Market Size (2025) | USD 23.28 Billion | | Market Size (2026) | USD 24.85 Billion |",
    partial: false,
  };
  const et = {
    text: "The Indian rupee closed at 95.15 against the US dollar, marking the fourth consecutive day of gains.",
    partial: false,
  };
  const calcs = "23.28 USD billion = 23,280 USD million\n2,215.1 INR billion = 221,509.2 INR crore";
  /** The cold chain report as filed, its rows citing Mordor [1] and ET [2] (wave 1.2 C). */
  const coldChain =
    "India's cold chain logistics market is estimated at USD 23.28 billion in 2025, which converts to INR 2,21,509 crore (INR 2.22 lakh crore) at 95.15 INR/USD [1], [2]. Mordor Intelligence's figure is the most recent and is specific to cold chain logistics, so it serves as the headline number [1].\n\n" +
    "| Step | Value | Cited |\n| --- | --- | --- |\n" +
    "| Market size (2025) | USD 23.28 billion | [1] |\n" +
    "| In USD million | 23,280 million |  |\n" +
    "| Exchange rate (15 Oct 2026) | 95.15 INR/USD | [2] |\n" +
    "| × rate | 23.28 × 95.15 = INR 2,215.1 billion |  |\n" +
    "| In INR crore | 2,21,509 crore |  |";

  it("A3: a row with no citation is backed by the whole caption paragraph and the table, digits as written", () => {
    const out = checkFigures(coldChain, texts({ 1: mordor, 2: et }), calcs);
    expect(out).toMatchObject({ flagged: 0, noSource: 0 });
    expect(out.markdown).toBe(coldChain);
    // The "× rate" row on its own under a caption whose last sentence cites only Mordor: 95.15 is ET's, and the
    // paragraph cites ET; 23.28 is Mordor's "USD 23.28 Billion" as written.
    const row =
      "The market converts at today's rate [2]. Mordor's figure is the headline number [1].\n\n| Step | Value |\n| --- | --- |\n| × rate | 23.28 × 95.15 = INR 2,215.1 billion |";
    expect(checkFigures(row, texts({ 1: mordor, 2: et }), calcs).markdown).toBe(row);
    // A table's citations after it (the chat's chip after a table) back its rows too.
    const after = "| Step | Value |\n| --- | --- |\n| × rate | 23.28 × 95.15 |\n[1, 2]";
    expect(checkFigures(after, texts({ 1: mordor, 2: et })).markdown).toBe(after);
    // A number with a unit still needs its scale: "USD 23.28 million" is not Mordor's figure.
    expect(
      checkFigures(
        "| Step | Value |\n| --- | --- |\n| Size | USD 23.28 million | [1] |",
        texts({ 1: mordor })
      ).flagged
    ).toBe(1);
  });

  it("A4: a flagged rate gets its note after the whole rate, never inside 'INR/USD'", () => {
    // The cold chain as filed cited a paper for the rate: the note once read "95.15 INR (to check: …)/USD".
    const paper = { text: "Cold rooms in India: an evaluation framework.", partial: false };
    const head = "| Step | Value | Cited |\n| --- | --- | --- |\n";
    const out = checkFigures(`${head}| Rate | 95.15 INR/USD | [4] |`, texts({ 4: paper }));
    expect(out.flagged).toBe(1);
    // The paper has no rate: the row had only its label and the rate, so the row goes whole.
    expect(out.markdown).toBe(head.trimEnd());
    expect(out.leftOut).toEqual([
      { level: "row", text: "| Rate | 95.15 INR/USD | [4] |", table: "Step · Value · Cited" },
    ]);
    expect(checkFigures("At 95.15 rupees per dollar [2].", texts({ 2: et })).flagged).toBe(0);
  });
});

/** Wave 1.2 A5: the notes say what the analyst needs, in plain words, never "stored text". */
describe("the three kinds of note (wave 1.2 A5)", () => {
  const mcs = {
    text: "As MCS approaches 2,000 certified heat pump businesses, the UK nears 10,000 installers.",
    partial: false,
  };
  const snippet = {
    text: "Boiler Upgrade Scheme statistics: 49,136 low-carbon heating systems supported.",
    partial: false,
    snippet: true,
  };
  const page = { text: "Heat pumps were 14% of new heating installs in 2024.", partial: false };

  it("Moe's own estimate or range: '(estimate)', once, after the whole range", () => {
    const md = "That is a high share, 58% of them, in the UK (~2,000–3,000 businesses) [15].";
    // The 58% clause goes (no source); the estimate is noted once, after the whole range.
    expect(checkFigures(md, texts({ 15: mcs })).markdown).toBe(
      "That is a high share, in the UK (~2,000–3,000 (estimate) businesses) [15]."
    );
    // Neither end in the source: still one note, after the range.
    expect(checkFigures("Some 4,000–5,000 installers [15].", texts({ 15: mcs })).markdown).toBe(
      "Some 4,000–5,000 (estimate) installers [15]."
    );
  });

  it("a figure a search result does not hold is left out, with no note in the simpledoc (CEO, 22 Oct)", () => {
    const out = checkFigures(
      "The Boiler Upgrade Scheme, a £7,500 grant [16].",
      texts({ 16: snippet })
    );
    expect(out.markdown).toBe("The Boiler Upgrade Scheme [16].");
    expect(out.leftOut).toEqual([{ level: "clause", text: ", a £7,500 grant" }]);
    // A figure the search result does hold needs no note.
    expect(checkFigures("It supported 49,136 systems [16].", texts({ 16: snippet })).flagged).toBe(
      0
    );
  });

  it("anything else is left out, with no note in the report", () => {
    const one = checkFigures("They were 12% of installs [1].", texts({ 1: page }));
    expect(one.markdown).toBe("");
    expect(one.leftOut).toEqual([{ level: "sentence", text: "They were 12% of installs [1]." }]);
    expect(
      checkFigures("They were 12% of installs [1], [2].", texts({ 1: page, 2: page })).markdown
    ).toBe("");
  });

  it("no check note is ever written into the simpledoc: only Moe's '(estimate)'", () => {
    const notes = [
      checkFigures("Fees reach 45% [1].", texts({ 1: page })),
      checkFigures("Fees reach 45% [1].", texts({ 1: { text: "An excerpt.", partial: true } })),
      checkFigures("Fees reach ~45% [1].", texts({ 1: page })),
      checkFigures("Fees reach 45% [1].", texts({ 1: snippet })),
      checkFigures(
        "Fees reach about 14.0% [1].",
        texts({ 1: { ...page, text: "Fees: over 14%." } })
      ),
      checkFigures("Fees reach 45%.", texts({})),
    ].map((r) => r.markdown);
    for (const n of notes) expect(n).not.toMatch(/stored|to check|source not read|no source/);
    expect(notes.join(" ")).toContain("(estimate)");
  });
});

/**
 * Wave 1.2 F2: the cold chain filing of run 54799dc8 (15 Oct). The table's bare cells read in their column's unit, and
 * the answer's written "92,500 ÷ 95.15" backs the USD cell it made.
 */
describe("a table cell in its column's unit, and the answer's written sums (wave 1.2 F2)", () => {
  const itln = {
    text: "Within this, the cold-chain logistics segment is expected to expand from USD 10.5 billion (INR 925 billion) in 2024 to USD 31.7 billion (INR 2,800 billion) by 2033.",
    partial: false,
  };
  const dpiit = {
    text: "India's cold chain Industry, will grow to ₹5 lakh crore by 2030 from ₹2 lakh crore now: DPIIT ... the cold chain sector currently boasts a turnover of about ₹2 lakh crore.",
    partial: false,
    snippet: true,
  };
  const head = "| Figure | INR crore | USD million | Source |\n| --- | --- | --- | --- |\n";
  const filed =
    head +
    "| Cold chain logistics segment (2024) | 92,500 | 9,721 | [1] |\n" +
    "| Overall cold chain sector (DPIIT) | 2,00,000 | 21,019 | [2] |";
  /** The chat answer's own table, with the sums Moe wrote out and never ran through calculate. */
  const answer =
    "India's cold chain logistics market was about **Rs 92,500 crore (INR 925 billion)** in 2024. The DPIIT pegs the sector at about **₹2 lakh crore (Rs 2,00,000 crore)**.\n\n" +
    "**Conversion at today's rate (95.15 INR/USD, 15 Oct 2026):**\n\n" +
    "| Figure | INR crore | ÷ 95.15 | USD million |\n|---|---|---|---|\n" +
    "| Cold chain logistics segment (2024) | 92,500 | 92,500 ÷ 95.15 | **9,721** |\n" +
    "| Overall cold chain sector (DPIIT) | 2,00,000 | 2,00,000 ÷ 95.15 | **21,019** |";

  it("reads a bare cell under 'INR crore' as INR crore: 92,500 is the source's INR 925 billion", () => {
    const out = checkFigures(filed, texts({ 1: itln, 2: dpiit }));
    const row = (label: string) => out.markdown.split("\n").find((l) => l.includes(label))!;
    expect(row("logistics segment")).toContain("| 92,500 |");
    // 2,00,000 crore is the search result's "₹2 lakh crore": it holds the figure, so no note.
    expect(row("DPIIT")).toContain("| 2,00,000 |");
    // The USD cells are no source's: left out until a calculation backs them.
    expect(row("logistics segment")).toBe(
      "| Cold chain logistics segment (2024) | 92,500 |  | [1] |"
    );
    // 21,019 is not in the search result either: left out, with no note.
    expect(row("DPIIT")).toBe("| Overall cold chain sector (DPIIT) | 2,00,000 |  | [2] |");
  });

  it("keeps a cell's own unit, takes a row label's unit when its column has none, and keeps digits as written", () => {
    const t = (rows: string, src: SourceText) =>
      checkFigures(`| Item | Value | Source |\n| --- | --- | --- |\n${rows}`, texts({ 1: src }))
        .flagged;
    // The row label gives the unit: "92,500" in "(INR crore)" is INR 925 billion; in "(INR million)" it is not.
    expect(t("| Logistics (INR crore) | 92,500 | [1] |", itln)).toBe(0);
    expect(t("| Logistics (INR million) | 92,500 | [1] |", itln)).toBe(1);
    // A cell's own scale wins over its column's.
    expect(
      checkFigures(`${head}| Segment | 925 billion | | [1] |`, texts({ 1: itln })).flagged
    ).toBe(0);
    // Wrong scale under the header: 9,250 INR crore is not INR 925 billion. The digits as written still match the
    // source's number with its own scale (A3): "925" under "INR crore" is the source's "INR 925 billion" as written.
    expect(checkFigures(`${head}| Segment | 9,250 | | [1] |`, texts({ 1: itln })).flagged).toBe(1);
    expect(checkFigures(`${head}| Segment | 925 | | [1] |`, texts({ 1: itln })).flagged).toBe(0);
  });

  it("works out '92,500 ÷ 95.15' in its units: INR crore over INR/USD is USD crore", () => {
    expect(writtenCalculations(answer)).toEqual([
      "972.149238045 USD crore",
      "2101.94429848 USD crore",
    ]);
    // Times a rate turns USD into INR; a sum keeps its unit.
    expect(writtenCalculations("USD 23.28 billion at 95.15 INR/USD: 23.28 × 95.15.")).toEqual([
      "2215.092 INR billion",
    ]);
    expect(writtenCalculations("Rs 40 crore and Rs 2 crore: 40 + 2 = 42.")).toEqual([
      "42 INR crore",
    ]);
    // A number written nowhere else with a unit gives a bare result.
    expect(writtenCalculations("Then 1,200 ÷ 4 = 300.")).toEqual(["300"]);
  });

  it("reads only 'a op b': never a chain, a range, a fiscal year or a ratio of units", () => {
    expect(writtenCalculations("It is 12 × 4 × 3 = 144.")).toEqual([]);
    expect(writtenCalculations("Between 2,000-3,000 firms.")).toEqual([]);
    expect(writtenCalculations("In 2023/24 and FY 2024/25.")).toEqual([]);
    expect(writtenCalculations("A **bold** 2*3 and 2.5M+ 3")).toEqual([]);
    expect(writtenCalculations("Rs 92,500 crore and Rs 925 billion: 92,500 ÷ 925 crore.")).toEqual(
      []
    );
  });

  it("the filed 9,721 and 21,019 are backed by the sums the answer wrote out, with no calculate call", () => {
    const out = checkFigures(
      filed,
      texts({ 1: itln, 2: dpiit }),
      writtenCalculations(answer).join("\n")
    );
    expect(out).toMatchObject({ flagged: 0, noSource: 0 });
    expect(out.markdown).toBe(filed);
    // A USD cell that is not the sum stays noted.
    const off = filed.replace("9,721", "9,821");
    expect(
      checkFigures(off, texts({ 1: itln, 2: dpiit }), writtenCalculations(answer).join("\n"))
        .markdown
    ).toContain("| Cold chain logistics segment (2024) | 92,500 |  | [1] |");
  });
});

/** Wave 1 batch 1 (C5): the check looks figures up in the source's ledger, whatever the length of the page. */
describe("the figure check on the ledger", () => {
  const filler = (n: number) =>
    "The segment grew steadily through the year. ".repeat(Math.ceil(n / 44));

  it("a figure deep in a long page is found: no 'not in the cited source' note", () => {
    const page = `${filler(40_000).slice(0, 40_000)} Net sales were $12.5 billion in 2024. ${filler(20_000)}`;
    expect(page.length).toBeGreaterThan(60_000);
    const ledger = ledgerOf(page);
    expect(ledger.state).toBe("full");
    const out = checkFigures("Net sales were $12.5 billion [1].", () => ledger);
    expect(out.flagged).toBe(0);
    expect(out.markdown).toBe("Net sales were $12.5 billion [1].");
    expect(out.backedBy).toHaveLength(1);
    // A figure the page does not have is still noted as missing from a page read whole.
    expect(checkFigures("Net sales were $13.5 billion [1].", () => ledger).markdown).toBe("");
  });

  it("a page cut at the fetch cap: a figure not in what was read is left out, with no note", () => {
    const cut = ledgerOf("Net sales were $12.5 billion in 2024.", "s1", { state: "cut" });
    const out = checkFigures("Net sales were $13.5 billion [1].", () => cut);
    expect(out.markdown).toBe("");
    expect(out.leftOut).toEqual([{ level: "sentence", text: "Net sales were $13.5 billion [1]." }]);
  });

  it("a bare table cell takes the unit its header or row label states, in words", () => {
    const itln = ledgerOf("The segment is INR 925 billion in 2024.");
    const md = "| Item | INR crore |\n| --- | --- |\n| Logistics | 92,500 [1] |";
    expect(checkFigures(md, () => itln).flagged).toBe(0);
    const million = "| Item | INR million |\n| --- | --- |\n| Logistics | 92,500 [1] |";
    expect(checkFigures(million, () => itln).flagged).toBe(1);
  });
});

/**
 * Walk of 11 Nov: "Atlas Copco revenue model" (c7767daf) was made by put_in_report content whose 2029 part held a
 * caption with the working and three cases, each total cited to the calculation that gave it ([C6]–[C8]: "176771 *
 * 1.04^5" = 215,069 MSEK, …). The simpledoc got the header and no rows, and the line said "I left out 2 sentences and
 * 3 table rows". The record (moe_run_steps, run 77049d98) shows why: "215 069" reads as two numbers (215 and 069), so no
 * total was its calculation, and the caption's rates and base are the calculations' inputs, which the filing did not
 * count. Content, calculations and the filed shape are the record's.
 */
describe("a model's figures: calculated from cited figures, with their working (walk of 11 Nov)", () => {
  const CONTENT = [
    "## 2029 revenue by case",
    "",
    "Growth applied to the group total of MSEK 176 771 over five years (2024–2029). Rates are Moe's proposal: base 4%, high 7%, low 1%.",
    "",
    "| Case | Growth rate | 2029 revenue (MSEK) |",
    "|---|---|---|",
    "| Base | 4% | 215 069 [C1] |",
    "| High | 7% | 247 930.5 [C2] |",
    "| Low | 1% | 185 788.1 [C3] |",
  ].join("\n");

  /** The turn's calculations as calculate made them (the record's expressions and results). */
  const evidence = async () => {
    const { newEvidence, calcSource } = await import("../../evidence.js");
    const ev = newEvidence();
    for (const [rate, result, label] of [
      ["1.04", "215,069", "2029 revenue base case"],
      ["1.07", "247,930.5", "2029 revenue high case"],
      ["1.01", "185,788.1", "2029 revenue low case"],
    ] as const)
      calcSource(ev, { expression: `176771 * ${rate}^5`, result, unit: "MSEK", label });
    return ev;
  };

  /** The content made ready and then checked, as the filing does (prepareContent, then checkFigures). */
  const file = async (content: string) => {
    const { prepareContent } = await import("../../put-in-report.js");
    const prepared = prepareContent(content, await evidence(), null);
    const text = prepared.material.answers[0]?.markdown ?? "";
    const checked = checkFigures(text, () => null, [
      ...(prepared.material.calcRecords ?? []),
      ...calcRecords(prepared.material.calcText ?? ""),
    ]);
    return { markdown: checked.markdown, leftOut: [...prepared.leftOut, ...checked.leftOut] };
  };

  it("keeps the caption and every row: each total is its calculation, the rates and the base its working", async () => {
    const out = await file(CONTENT);
    expect(out.leftOut).toEqual([]);
    expect(out.markdown).toContain("Rates are Moe's proposal: base 4%, high 7%, low 1%.");
    expect(out.markdown).toContain("MSEK 176 771 over five years");
    expect(out.markdown).toContain("| Base | 4% | 215 069 |");
    expect(out.markdown).toContain("| High | 7% | 247 930.5 |");
    expect(out.markdown).toContain("| Low | 1% | 185 788.1 |");
  });

  it("a total no calculation gives is still left out, and the line says so", async () => {
    const out = await file(
      CONTENT.replace("| Low | 1% | 185 788.1 [C3] |", "| Low | 1% | 190 000 |")
    );
    expect(out.markdown).toContain("| Base | 4% | 215 069 |");
    expect(out.markdown).not.toContain("190 000");
    expect(out.leftOut).toEqual([
      {
        level: "row",
        text: "| Low | 1% | 190 000 |",
        table: "Case · Growth rate · 2029 revenue (MSEK)",
      },
    ]);
  });

  it("a calculation's working backs a figure only beside its result: a rate standing alone is left out", async () => {
    const out = await file(`${CONTENT}\n\nInflation ran at 4% in 2024.`);
    expect(out.markdown).toContain("| Base | 4% | 215 069 |");
    expect(out.markdown).not.toContain("Inflation");
    expect(out.leftOut).toEqual([{ level: "sentence", text: "Inflation ran at 4% in 2024." }]);
  });

  it("a cited row written in spaced groups is backed by its source however the source groups it", () => {
    const row = [
      "| Business area | 2024 revenue (MSEK) | Source |",
      "| --- | --- | --- |",
      "| Compressor Technique | 78 259 | [1] |",
    ].join("\n");
    const spacedSource = texts({
      1: {
        text: "Revenues for Compressor Technique increased to MSEK 78 259 (73 708).",
        partial: false,
      },
    });
    expect(checkFigures(row, spacedSource, "").markdown).toBe(row);
    const commas = texts({
      1: { text: "Compressor Technique: revenues of SEK 78,259 million in 2024.", partial: false },
    });
    // The source writes it with a comma: "78 259" read as one number is that figure (before, the row was cut).
    expect(checkFigures(row, commas, "").markdown).toBe(row);
  });
});
