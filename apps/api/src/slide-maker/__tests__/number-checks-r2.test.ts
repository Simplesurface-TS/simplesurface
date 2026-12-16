/**
 * Round 2 (10 Nov) fallbacks that stood on a check misreading a figure its source bears out. Each case is built from the
 * job's own record (records-r2, the job id in the test name); each loosened check has a case where a wrong value still
 * fails.
 */
import { describe, expect, it } from "vitest";
import { labelFailures, verifyFacts } from "../claims.js";
import { readFacts } from "../facts.js";

/** Job 5b46ad24 (c-dd07): the answer's table, its unit only in the heading directly above it (not given to its cells). */
const dd07 = readFacts({
  title: "AI investment",
  sources: [
    {
      id: "A1",
      title: "Answer",
      publisher: "",
      text:
        "Here's the table, built from the AI Index 2026 (latest year, 2025) and the AI Index 2025 (year before, 2024).\n\n" +
        "## Private AI investment by country, 2024 vs 2025 (US$ billions)\n\n" +
        "| Country | 2024 | 2025 | Source |\n| --- | --- | --- | --- |\n" +
        "| United States | 109.1 | 285.9 | [1, 2] |\n| China | 9.3 | 12.4 | [1, 2] |\n| United Kingdom | 4.5 | 5.9 | [1, 2] |\n\n" +
        "## Shares\n\nSome words in between.\n\n" +
        "| Country | Share |\n| --- | --- |\n| United States | 61.2 |\n",
    },
  ],
});
const refOf = (facts: typeof dd07, written: string, row?: string) =>
  [...facts.figures.values()].find(
    (f) => f.written === written && (!row || f.context.startsWith(row))
  )!.key;

const tile = (label: string, ref: string, fact: Record<string, string>) => ({
  blocks: [{ type: "kpi_tiles", tiles: [{ value: { ref }, label }] }],
  facts: [{ ref, quote: "", ...fact }],
});

/**
 * Review 3 of PR 1071: a table's heading never gives its cells a unit (three rounds found no simple rule that tells one
 * measure laid out by year from several measures under one heading). A cell carries a unit only from itself or its
 * own column header, as on staging; Moe states the unit in each value column's header.
 */
const byColumn = readFacts({
  title: "AI investment",
  sources: [
    {
      id: "A1",
      title: "Answer",
      publisher: "",
      text:
        "## Private AI investment by country, 2024 vs 2025\n\n" +
        "| Country | 2024 (US$ bn) | 2025 (US$ bn) |\n| --- | --- | --- |\n" +
        "| United States | 109.1 | 285.9 |\n| China | 9.3 | 12.4 |\n",
    },
  ],
});

describe("a table cell's unit comes from itself or its own column, never the table's heading (review 3)", () => {
  it("job 5b46ad24: the cells do NOT take the heading's unit; US$ billions is rejected, as on staging", () => {
    const r = refOf(dd07, "109.1");
    const out = verifyFacts(
      tile("United States", r, {
        label: "US private AI investment",
        period: "2024",
        unit: "US$ billions",
      }),
      dd07
    );
    expect(out.failures.join(" ")).toMatch(/don't give it in US\$ billions/);
  });

  it("the same table with the unit in each value column's header passes; another unit still fails", () => {
    const r = refOf(byColumn, "109.1");
    const as = (unit: string) =>
      verifyFacts(
        tile("United States", r, { label: "US private AI investment", period: "2024", unit }),
        byColumn
      ).failures.join(" ");
    expect(as("US$ billions")).toBe("");
    expect(as("$ bn")).toBe("");
    for (const unit of ["€ billions", "%", "US$ millions"])
      expect(as(unit)).toMatch(/don't give it in/);
  });
});

/** The review of PR 1071 (10 Nov): tables whose heading states a unit some of their cells do not carry. */
const statement = readFacts({
  title: "Accounts",
  sources: [
    {
      id: "A1",
      title: "Answer",
      publisher: "",
      text:
        "## Income statement (US$ billions, except per-share data)\n\n" +
        "| Item | 2024 | 2023 |\n| --- | --- | --- |\n| Revenue | 391.0 | 383.3 |\n| Diluted EPS | 6.11 | 6.13 |\n| Gross margin | 46.2 | 44.1 |\n\n" +
        "## Key financials (US$ billions)\n\n" +
        "| Company | 2024 |\n| --- | --- |\n| Gross margin | 47.5 |\n| Headcount | 164 |\n",
    },
  ],
});

describe("no heading's unit reaches any cell (reviews 1 and 3 of PR 1071)", () => {
  it("EPS, gross margin, revenue and headcount under a US$ billions heading are not US$ billions", () => {
    for (const written of ["6.11", "46.2", "391.0", "47.5", "164"])
      expect(
        verifyFacts(
          tile("X", refOf(statement, written), { label: "X", unit: "US$ billions" }),
          statement
        ).failures.join(" ")
      ).toMatch(/don't give it in US\$ billions/);
  });
});

describe("a scale word is checked in either number (the replay of 5b46ad24, 10 Nov)", () => {
  it("a prose figure in millions declared in billions fails; declared in millions passes", () => {
    const prose = readFacts({
      title: "EV",
      sources: [
        { id: "S1", title: "IEA", text: "Electric car sales exceeded 17 million in 2024." },
      ],
    });
    const r = refOf(prose, "17 million");
    expect(
      verifyFacts(tile("Sales", r, { label: "Sales", period: "2024", unit: "millions" }), prose)
        .failures
    ).toEqual([]);
    expect(
      verifyFacts(
        tile("Sales", r, { label: "Sales", period: "2024", unit: "billions" }),
        prose
      ).failures.join(" ")
    ).toMatch(/don't give it in billions/);
  });
});

/** Periods as the round 2 answers wrote them. */
const answers = readFacts({
  title: "Periods",
  sources: [
    {
      id: "A1",
      title: "Answer",
      publisher: "",
      text:
        // job cbc7c18e (c-dd01), slide 2
        "India's cold-chain sector was estimated at INR 175–177 billion (~USD 2.9 billion) in 2013-14 [1]. " +
        "Cold storage capacity grew at a CAGR of 2.35% from 2015 to 2023 [2].\n\n" +
        // job 572c6d93 (c-dd03), slide 6
        "- Big Tech cut new-graduate hiring 25% in 2024 vs 2023; startups cut it 11% (SignalFire) [6]\n\n" +
        // job 1cd99503 (the tester's deck), slide 7
        "The Nifty 50 returned 10.12% in the six months after the 2018 midterms, November-end to May-end.\n\n" +
        // job a7d33ab8 (c-dd05), slide 9: the year opens a sentence longer than the 240 characters a record keeps
        "**Census import values, 2025** (goods, customs basis): Mexico $534bn (15.6% of imports, +6.2% vs 2024), " +
        "Canada $382bn (−7.2%), China $309bn (−29.9%), Taiwan $201bn (+73.2%), Vietnam $194bn (+42.2%), Germany $156bn, " +
        "Japan $146bn, Ireland $134bn, Switzerland $120bn, India $95bn, Korea $90bn, Italy $80bn, France $75bn, " +
        "the UK $70bn and Thailand $65bn, all well above their 2019 levels. Total goods imports were about $3.4 trillion.\n" +
        // the review of PR 1071: a year bound to another figure late in a long sentence
        "In 2019 coal generation in the region stood at 41% of the total mix, according to the national grid operator's " +
        "long-running annual statistical series, which also notes that hydro, nuclear and gas each held smaller shares, " +
        "and that by 2024 solar alone had reached 18% of the mix.\n",
    },
  ],
});
const bar = (label: string, ref: string, fact: Record<string, string>, text?: string) => ({
  ...(text ? { takeaways: [{ lead: "", text }] } : {}),
  blocks: [{ type: "bar_ranked", items: [{ label, value: { ref } }] }],
  facts: [{ ref, quote: "", ...fact }],
});

describe("a shown period matches the fact's own period or span as the source writes it", () => {
  it('job cbc7c18e slide 2: "2013-14" and "2015-23" are the facts\' spans, not 2013 and 2015', () => {
    const inr = refOf(answers, "INR 175–177 billion");
    const cagr = refOf(answers, "2.35%");
    const check = (label: string, r: string, period: string) =>
      labelFailures(bar(label, r, { label: label.split(",")[0]!, period }), answers);
    expect(check("Cold-chain sector value, 2013-14", inr, "2013-14")).toEqual([]);
    expect(check("Cold storage capacity CAGR, 2015-23", cagr, "2015-2023")).toEqual([]);
    // Another span, or a year inside a span that is not its end, still fails.
    expect(check("Cold-chain sector value, 2012-13", inr, "2013-14").join(" ")).toMatch(
      /its fact is for 2013-14/
    );
    expect(check("Cold storage capacity CAGR, 2015", cagr, "2015-2023").join(" ")).toMatch(
      /its fact is for 2015-2023/
    );
  });

  it('job 572c6d93 slide 6: "in 2024" for a fact for "2024 vs 2023" passes; "in 2023", its base, fails', () => {
    const r = refOf(answers, "25%");
    const words = (y: string) =>
      labelFailures(
        bar(
          "Big Tech",
          r,
          { label: "Big Tech", period: "2024 vs 2023" },
          `Big Tech cut new-grad hiring {${r}} in ${y}`
        ),
        answers
      );
    expect(words("2024")).toEqual([]);
    expect(words("2023").join(" ")).toMatch(
      /The words give 25% for 2023; its fact is for 2024 vs 2023/
    );
    expect(words("2022").join(" ")).toMatch(/for 2022/);
  });

  it('job 1cd99503 slide 7: a bar labelled "2018" for a fact for "2018: November-end to May-end" passes; 2022 fails', () => {
    const r = refOf(answers, "10.12%");
    const fact = {
      label: "Nifty 50 total return over following six months",
      period: "2018: November-end to May-end",
    };
    expect(labelFailures(bar("2018", r, fact), answers)).toEqual([]);
    expect(labelFailures(bar("2022", r, fact), answers).join(" ")).toMatch(/shows 10.12% for 2022/);
  });

  it("job a7d33ab8 slide 9 stays as on staging: the year in a long sentence's opening title is not read (review 2)", () => {
    // A title before a colon can name a period the rest of its list does not share ("… and China, which in 2022 stood
    // at $440bn"); the review of PR 1071 found no simple rule that keeps it safe, so it is not read.
    const r = refOf(answers, "−29.9%");
    const out = (period: string) =>
      verifyFacts(bar("China", r, { label: "China import change", unit: "%", period }), answers)
        .failures;
    expect(out("2025").join(" ")).toMatch(/the sources give it next to no 2025/);
    expect(out("2019").join(" ")).toMatch(/the sources give it next to no 2019/);
  });

  it("the review of PR 1071: another figure's year in a long sentence does not date this one", () => {
    const r = refOf(answers, "18%");
    const out = (period: string) =>
      verifyFacts(bar("Solar", r, { label: "Solar share", unit: "%", period }), answers).failures;
    expect(out("2019").join(" ")).toMatch(/the sources give it next to no 2019/);
    expect(out("2024")).toEqual([]);
  });

  it("the review of PR 1071: a comparison is met only by the year the figure's own record gives (here 2024)", () => {
    const r = refOf(answers, "25%");
    const shown = (label: string, period: string) =>
      labelFailures(bar(label, r, { label: "Big Tech", period }), answers).join(" ");
    expect(shown("Big Tech, 2023", "2023 vs 2024")).toMatch(/shows 25% for 2023/);
    expect(shown("Big Tech, 2024", "2023 vs 2024")).toBe("");
    expect(shown("Big Tech, 2024", "2024 vs 2023")).toBe("");
  });

  it("the review of PR 1071: a half or quarter is not its year; a year and month is neither its year nor a span", () => {
    const r = refOf(answers, "25%");
    const shown = (label: string, period: string) =>
      labelFailures(bar(`Big Tech, ${label}`, r, { label: "Big Tech", period }), answers).join(" ");
    expect(shown("2024 H2", "2024 H1")).toMatch(/its fact is for 2024 H1/);
    expect(shown("2024", "2024 H2")).toMatch(/its fact is for 2024 H2/);
    expect(shown("2025-03", "2025")).toMatch(/its fact is for 2025/);
    expect(shown("2025-03", "2003")).toMatch(/its fact is for 2003/);
    expect(shown("1999-00", "1999-2000")).toBe("");
  });

  it("the review of PR 1071: a chart titled with a span shows only figures inside it", () => {
    const r = refOf(answers, "INR 175–177 billion");
    const titled = (title: string, period: string) =>
      labelFailures(
        {
          blocks: [
            { type: "bar_ranked", title, items: [{ label: "Cold chain", value: { ref: r } }] },
          ],
          facts: [{ ref: r, label: "Cold chain", period, quote: "" }],
        },
        answers
      ).join(" ");
    expect(titled("Sales, FY2024-25", "FY2022")).toMatch(/is titled FY2024-25, but it shows/);
    expect(titled("Sales, 2019-2025", "2018")).toMatch(/is titled 2019-2025/);
    expect(titled("Sales, FY2024-25", "FY2025")).toBe("");
    expect(titled("Sales, 2010-2015", "2013-14")).toBe("");
  });
});

describe("a label identifies its own fact, never another's, and no two figures share one", () => {
  it("job 5b46ad24 slide 3: a row's name is not the fact's label (review 3: as on staging); another row's fails", () => {
    const us = refOf(dd07, "285.9");
    const fact = { label: "US private AI investment, 2025", period: "2025", unit: "US$ billions" };
    expect(labelFailures(bar("United States", us, fact), dd07).join(" ")).toMatch(
      /is not the label/
    );
    expect(labelFailures(bar("United Kingdom", us, fact), dd07).join(" ")).toMatch(
      /"United Kingdom" is not the label of 285.9's fact/
    );
  });

  it('job 065da5ac slide 2: "Coal share" on the renewables share names another fact and fails', () => {
    const f = readFacts({
      title: "Power",
      sources: [
        {
          id: "P1",
          title: "Ember",
          text: "Renewables reached 33.8% of global electricity in 2025, overtaking coal at 33.0%.",
        },
      ],
    });
    const r = refOf(f, "33.8%");
    const fact = { label: "Renewables share of global generation", period: "2025", unit: "%" };
    expect(labelFailures(bar("Coal share, 2025", r, fact), f).join(" ")).toMatch(
      /"Coal share, 2025" is not the label/
    );
    expect(labelFailures(bar("Renewables share, 2025", r, fact), f)).toEqual([]);
    // The review of PR 1071: another fact's word put into the period ("2025, overtaking coal") is not a word of time.
    expect(
      labelFailures(
        bar("Coal", r, { label: "Renewables share", period: "2025, overtaking coal" }),
        f
      ).join(" ")
    ).toMatch(/"Coal" is not the label/);
  });

  it("a period in the model's own words is not the fact's (\"After expiry\", job 6653fbfc slide 7)", () => {
    const f = readFacts({
      title: "ACA",
      sources: [
        {
          id: "P6",
          title: "KFF",
          text: "The lapse drove about 3 million people out of coverage [17].",
        },
      ],
    });
    const r = refOf(f, "3 million");
    expect(
      labelFailures(
        bar("After expiry", r, { label: "People who lost coverage", period: "after expiry" }),
        f
      ).join(" ")
    ).toMatch(/"After expiry" is not the label/);
  });

  it("job 1cd99503 slide 7: two bars for two facts under one label fail; each under its own period passes", () => {
    const f = readFacts({
      title: "Nifty",
      sources: [
        {
          id: "P5",
          title: "NSE",
          text: "The Nifty 50 returned 10.12% after the 2018 midterms and -0.8% after the 2022 midterms.",
        },
      ],
    });
    const a = refOf(f, "10.12%");
    const b = refOf(f, "-0.8%");
    const label = "Nifty 50 total return over following six months";
    const chart = (la: string, lb: string) => ({
      blocks: [
        {
          type: "bar_ranked",
          items: [
            { label: la, value: { ref: a } },
            { label: lb, value: { ref: b } },
          ],
        },
      ],
      facts: [
        { ref: a, label, period: "2018", quote: "" },
        { ref: b, label, period: "2022", quote: "" },
      ],
    });
    expect(labelFailures(chart(label, label), f).join(" ")).toMatch(
      /Two figures in one block show the same label/
    );
    expect(labelFailures(chart("2018", "2022"), f)).toEqual([]);
  });
});

/**
 * The second review of PR 1071 (attack2, 10 Nov): every case staging rejects is rejected here. Each input is the
 * reviewer's own.
 */
describe("review 2 of PR 1071: every wrong value staging rejects stays rejected", () => {
  const one = (text: string) =>
    readFacts({ title: "T", sources: [{ id: "A1", title: "Answer", publisher: "", text }] });
  const unitFails = (text: string, written: string, unit: string) => {
    const f = one(text);
    return verifyFacts(tile("X", refOf(f, written), { label: "X", unit }), f).failures.length > 0;
  };
  const yr = (h: string, col: string, row: string, first = "Item") =>
    `## ${h}\n\n| ${first} | ${col} |\n| --- | --- |\n| ${row} | 12.5 |\n`;

  it("units: no table heading gives its cells a unit", () => {
    const cases: [string, string, string][] = [
      // [heading, column, row] declared "US$ billions", all with an "Item" first column
      ...["2024E", "FY24", "2024-25", "Q2 2025", "2025 H1"].map((c): [string, string, string] => [
        "Results (US$ billions)",
        c,
        "Revenue",
      ]),
      ...["Gross margin", "Headcount", "Stores", "Diluted EPS", "Growth", "Market share"].map(
        (r): [string, string, string] => ["Key financials (US$ billions)", "2024", r]
      ),
      ...[
        "Key financials (US$ billions, save for EPS)",
        "Key financials (US$ billions; EPS in dollars)",
        "Key financials (US$ bn, excl. per-share)",
        "Key financials (US$ bn, ex-margins)",
        "Key financials (US$ billions but margins in %)",
        "Key financials (US$ billions, margins as %)",
        "Revenue (US$ billions) and margin (%)",
        "Key financials (US$ billions and %)",
      ].map((h): [string, string, string] => [h, "2024", "Diluted EPS"]),
    ];
    for (const [h, c, r] of cases)
      expect([h, c, r, unitFails(yr(h, c, r), "12.5", "US$ billions")]).toEqual([h, c, r, true]);
    // Two units in one heading: neither reaches a cell.
    for (const h of [
      "Key financials (US$ billions but margins in %)",
      "Key financials (US$ billions, margins as %)",
      "Revenue (US$ billions) and margin (%)",
      "Key financials (US$ billions and %)",
    ])
      for (const r of ["Gross margin", "Revenue"])
        expect([h, r, unitFails(yr(h, "2024", r), "12.5", "%")]).toEqual([h, r, true]);
    // Even with a things-of-one-kind first column, a heading naming two units or none gives none.
    expect(
      unitFails(yr("Revenue (US$ billions) and margin (%)", "2024", "Acme", "Firm"), "12.5", "%")
    ).toBe(true);
    expect(
      unitFails(
        "## Firms with over $1 billion in revenue, 2024\n\n| Firm | 2024 |\n| --- | --- |\n| Acme | 12,000 |\n",
        "12,000",
        "US$ billions"
      )
    ).toBe(true);
    const metric =
      "## Results (US$ billions)\n\n| Metric | 2024 | 2023 |\n| --- | --- | --- |\n| Revenue | 391.0 | 383.3 |\n| Gross margin | 46.2 | 44.1 |\n| Headcount | 164 | 161 |\n";
    expect(unitFails(metric, "46.2", "US$ billions")).toBe(true);
    expect(unitFails(metric, "164", "US$ billions")).toBe(true);
    // Review 3: no heading gives a unit, so job 5b46ad24's table cells do not take it either.
    expect(
      unitFails(
        yr(
          "Private AI investment by country, 2024 vs 2025 (US$ billions)",
          "2024",
          "United States",
          "Country"
        ),
        "12.5",
        "US$ billions"
      )
    ).toBe(true);
  });

  it("periods: a long list's opening title does not date a figure late in it", () => {
    const long =
      "**Import values, 2025** (goods): Mexico $534bn, Canada $382bn, Taiwan $201bn, Vietnam $194bn, Germany $156bn, Japan $146bn, Ireland $134bn, Switzerland $120bn, India $95bn, Korea $90bn, Italy $80bn, France $75bn, the UK $70bn, Thailand $65bn, Brazil $40bn, Spain $38bn, Israel $30bn, and China, which in 2022 stood at $440bn before the tariffs.\n";
    const two =
      "Note: Import values, 2025: Mexico $534bn, Canada $382bn, Taiwan $201bn, Vietnam $194bn, Germany $156bn, Japan $146bn, Ireland $134bn, Switzerland $120bn, India $95bn, Korea $90bn, Italy $80bn, France $75bn, the UK $70bn, Thailand $65bn, Brazil $40bn, and Spain $38bn.\n";
    const span =
      "**Imports, 2019-2025**: Mexico $534bn, Canada $382bn, Taiwan $201bn, Vietnam $194bn, Germany $156bn, Japan $146bn, Ireland $134bn, Switzerland $120bn, India $95bn, Korea $90bn, Italy $80bn, France $75bn, the UK $70bn, Thailand $65bn, Brazil $40bn, and Spain $38bn.\n";
    const fails = (text: string, written: string, period: string) => {
      const f = one(text);
      return (
        verifyFacts(tile("X", refOf(f, written), { label: "X", period }), f).failures.length > 0
      );
    };
    expect(fails(long, "$440bn", "2025")).toBe(true);
    expect(fails(long, "$440bn", "2022")).toBe(false);
    expect(fails(two, "$38bn", "2025")).toBe(true);
    expect(fails(span, "$38bn", "2019")).toBe(true);
    expect(fails(span, "$38bn", "2025")).toBe(true);
  });

  it("labels: periods, comparisons, year-months, row names and words of time", () => {
    const PTEXT =
      "Big Tech cut hiring 25% in 2024 vs 2023, and revenue was 5.1 in 2023 vs 6.0 in 2024. Fiscal sales were 4.4 in FY2022.\n";
    const fails = (
      label: string,
      period: string,
      extra: Record<string, unknown> = {},
      flabel = "Fiscal sales",
      text = PTEXT,
      written = "4.4"
    ) => {
      const f = one(text);
      const r = refOf(f, written);
      return (
        labelFailures(
          {
            ...extra,
            blocks: [
              {
                type: "bar_ranked",
                ...(extra.title ? { title: extra.title } : {}),
                items: [{ label, value: { ref: r } }],
              },
            ],
            facts: [{ ref: r, quote: "", label: flabel, ...(period ? { period } : {}) }],
          },
          f
        ).length > 0
      );
    };
    const cases: [string, boolean][] = [
      ["2025-07 label vs 2025-03 fact", fails("Fiscal sales, 2025-07", "2025-03")],
      ["2010-12 label vs 2012 fact", fails("Fiscal sales, 2010-12", "2012")],
      ["FY24 label vs FY2024-25 fact", fails("Fiscal sales, FY24", "FY2024-25")],
      ["2023-24 label vs 2024-25 fact", fails("Fiscal sales, 2023-24", "2024-25")],
      [
        "2024 vs 2022 label vs 2024 vs 2023 fact",
        fails("Fiscal sales, 2024 vs 2022", "2024 vs 2023"),
      ],
      ["2022 label vs 'since 2019'", fails("Fiscal sales, 2022", "since 2019")],
      ["title since 2019, 2024 fact", fails("Fiscal sales", "2024", { title: "Sales since 2019" })],
      ["title 2024, Q1 2025 fact", fails("Fiscal sales", "Q1 2025", { title: "Sales, 2024" })],
      [
        "title 2025-03, 2025-09 fact",
        fails("Fiscal sales", "2025-09", { title: "Sales, 2025-03" }),
      ],
      [
        "base value 5.1 (2023) declared '2024 vs 2023', labelled 2024",
        fails("Revenue, 2024", "2024 vs 2023", {}, "Revenue", PTEXT, "5.1"),
      ],
    ];
    const tbl =
      "## Investment, 2025 (US$ billions)\n\n| Region | 2025 |\n| --- | --- |\n| World excluding China | 300.1 |\n| China | 12.4 |\n| Rest of world (ex-US) | 50.2 |\n";
    cases.push(
      [
        "'China' on 'World excluding China'",
        fails("China", "2025", {}, "Rest of world AI investment", tbl, "300.1"),
      ],
      [
        "'US' on 'Rest of world (ex-US)'",
        fails("US", "2025", {}, "Rest of world AI investment", tbl, "50.2"),
      ],
      [
        "'China revenue' for 'Revenue excluding China'",
        fails("China revenue", "", {}, "Revenue excluding China"),
      ],
      [
        "'Second half' via period 'first half 2024'",
        fails(
          "Second half",
          "first half 2024",
          {},
          "Revenue",
          "Revenue was 4.4 in the first half of 2024, the second best on record.\n"
        ),
      ],
      [
        "'Year end' via period 'end 2024'",
        fails(
          "Year end",
          "end 2024",
          {},
          "Revenue",
          "Revenue was 4.4 at end 2024, the year it peaked.\n"
        ),
      ],
      [
        "'33' via period '2025 33'",
        fails(
          "33",
          "2025 33",
          {},
          "Renewables share",
          "Renewables reached 33.8% in 2025, overtaking coal at 33 per cent.\n",
          "33.8%"
        ),
      ],
      [
        "'Calendar' via period 'calendar 2024'",
        fails(
          "Calendar",
          "calendar 2024",
          {},
          "Revenue",
          "Revenue was 4.4 in calendar 2024, versus fiscal 2023.\n"
        ),
      ]
    );
    expect(cases.filter(([, rejected]) => !rejected).map(([name]) => name)).toEqual([]);
    // The right reading still passes: the comparison's year that the figure's own record gives.
    expect(fails("Big Tech, 2024", "2024 vs 2023", {}, "Big Tech", PTEXT, "25%")).toBe(false);
  });
});

/** Review 3 of PR 1071 (attack3): wrong values that passed after review 2 and staging rejects. */
describe("review 3 of PR 1071: every wrong value staging rejects stays rejected", () => {
  const one = (text: string) =>
    readFacts({ title: "T", sources: [{ id: "A1", title: "Answer", publisher: "", text }] });
  const rejected = (text: string, written: string, label: string, fact: Record<string, string>) => {
    const f = one(text);
    const r = refOf(f, written);
    const slide = bar(label, r, fact);
    return verifyFacts(slide, f).failures.length + labelFailures(slide, f).length > 0;
  };
  it("comparisons, year-months, month words and row names", () => {
    const cases: [string, boolean][] = [
      [
        "5.1 with no year of its own, declared '2024 vs 2023', labelled 2024",
        rejected("Revenue was 5.1 and 6.0 for 2023 and 2024.\n", "5.1", "Revenue, 2024", {
          label: "Revenue",
          period: "2024 vs 2023",
        }),
      ],
      [
        "an annual 2025 figure declared '2025-03'",
        rejected("Sales were 4.4 in 2025.\n", "4.4", "Sales, 2025-03", {
          label: "Sales",
          period: "2025-03",
        }),
      ],
      [
        "a September figure declared '2025-09', labelled March 2025",
        rejected("Sales were 4.4 in September 2025.\n", "4.4", "Sales, March 2025", {
          label: "Sales",
          period: "2025-09",
        }),
      ],
      [
        "'March' from a company name",
        rejected("March Networks reported revenue of 4.4 in 2025.\n", "4.4", "March", {
          label: "Revenue",
          period: "March 2025",
        }),
      ],
      [
        "'February' for a January figure",
        rejected("Sales were 4.4 in January 2025 and 5.0 in February 2025.\n", "4.4", "February", {
          label: "Sales",
          period: "January 2025",
        }),
      ],
      [
        "a row's name for a figure declared under another measure",
        rejected("| Country | 2025 |\n| --- | --- |\n| China | 90 |\n", "90", "China", {
          label: "Revenue",
          period: "2025",
        }),
      ],
    ];
    expect(cases.filter(([, r]) => !r).map(([name]) => name)).toEqual([]);
  });
});
