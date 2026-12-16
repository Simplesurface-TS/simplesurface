import { describe, expect, it } from "vitest";

import {
  checkStoryboard,
  dateOrder,
  designInputs,
  designNumber,
  fromNumber,
  healSlide,
  reconcileHeader,
  slideStub,
  unitsOf,
  tidyMoneyWords,
  eligibility,
  publisherOf,
  sourceLine,
  layoutCover,
  layoutSlide,
  measure,
  numberBook,
  parseWritten,
  parseText,
  resolveNum,
  scopeOf,
  strayFigures,
  wrapRuns,
  wrapText,
  type DesignPalette,
  type EngineNumberIn,
  type LayoutContext,
} from "./index.js";

const PALETTE: DesignPalette = {
  paper: "#FFFFFF",
  ink: "#1A2233",
  inkMuted: "#5B6576",
  inkFaint: "#7B8494",
  rule: "#D5DAE2",
  gridline: "#E8EBF0",
  titleInk: "#14264A",
  eyebrowInk: "#15766E",
  accent: "#1F9A90",
  band: "#14264A",
  bandInk: "#FFFFFF",
  tint: "#EEF6F5",
  grey: "#B9C0CA",
  series: ["#1F9A90", "#2A5B9A", "#E3A53F", "#8A63B0", "#D46A55", "#7E8A99"],
  forecast: "#A9DAD5",
  rating: {
    Low: { bg: "#F7E6E0", fg: "#5A2A1E", mark: "#EDB8A6" },
    Medium: { bg: "#E8A48D", fg: "#3D1A10", mark: "#DA7D5F" },
    High: { bg: "#B6452C", fg: "#FFFFFF", mark: "#B6452C" },
  },
  tableRule: "#E3E7ED",
  tableHeadRule: "#14264A",
  tableHeadInk: "#14264A",
};

const n = (
  id: string,
  value: number,
  written: string,
  extra: Partial<EngineNumberIn> = {}
): EngineNumberIn => ({
  fieldId: `market-size:${id}`,
  value,
  written,
  verdict: "confirmed",
  ...extra,
});

const NUMBERS: EngineNumberIn[] = [
  n("n1", 106.08e9, "USD 106.08 billion", { currency: "USD", period: "2025" }),
  n("n2", 112.51e9, "USD 112.51 billion", { currency: "USD", period: "2026" }),
  n("n3", 148.55e9, "USD 148.55 billion", { currency: "USD", period: "2031" }),
  n("n4", 5.72, "5.72%", {
    unit: "%",
    sentence: "The market is growing at a 5.72% CAGR over 2026–2031.",
  }),
  n("n5", 140.52e9, "USD 140.52 billion", { currency: "USD", period: "2025" }),
  n("n6", 27.6, "27.6%", { unit: "%", period: "2024" }),
  n("n7", 20.7, "20.7%", { unit: "%", period: "2024" }),
  n("n8", 20.0, "20.0%", { unit: "%", period: "2024" }),
  n("n9", 31.7, "31.7%", { unit: "%", period: "2024" }),
  n("n10", 60.88e9, "USD 60.88 billion", { currency: "USD", period: "2021", verdict: "amber" }),
];
const book = numberBook([{ sectionId: "market-size", numbers: NUMBERS }]);
const scope = scopeOf(book, "market-size");

const ctx: LayoutContext = {
  palette: PALETTE,
  eyebrow: "Market size · Test report",
  footer: "Test report",
  page: 3,
  sourceFor: () => "Source: Mordor Intelligence",
};

const run = (storyboard: unknown, contentIds: string[] = ["p1", "p2", "p3", "t1"]) =>
  checkStoryboard({
    storyboard,
    context: { section: "market-size", scope, tables: [] },
    contentIds,
    layout: ctx,
  });

const column = {
  type: "column",
  title: "Europe market size",
  series: [
    {
      points: [
        { label: "2025", value: { ref: "n1" } },
        { label: "2026", value: { ref: "n2" } },
        { label: "2031", value: { ref: "n3" } },
      ],
    },
  ],
  focus: "2031",
};

const panel = (over: Record<string, unknown> = {}) => ({
  skeleton: "panel",
  headline: "Europe's consulting market grows {cagr n1 n3} a year to {n3} by 2031",
  takeaways: [
    { lead: "Regulation", text: "Sustainability reporting rules push advisory spend up." },
    { lead: "AI", text: "Generative AI programmes add implementation work." },
  ],
  blocks: [column],
  from: ["p1", "t1"],
  ...over,
});

describe("measuring text with Arial's widths", () => {
  it("measures a string from the advance table", () => {
    // "A" is 1366 units of 2048 in Liberation Sans (Arial's width).
    expect(measure("A", 12)).toBeCloseTo((1366 / 2048) * 12, 6);
    expect(measure("AA", 12, true)).toBeCloseTo(2 * measure("A", 12, true), 6);
    // ₹ is missing from Liberation Sans and is a digit's width in Arial.
    expect(measure("₹", 10)).toBeCloseTo(measure("0", 10), 6);
  });

  it("wraps greedily and never breaks inside a number", () => {
    const runs = [
      { text: "Europe's market reaches " },
      { text: "USD 148.55 billion", keep: true },
      { text: " by 2031, driven by regulation" },
    ];
    const lines = wrapRuns(runs, 200, 11);
    const joined = lines.map((l) => l.runs.map((r) => r.text).join(""));
    expect(joined.some((l) => l.includes("USD 148.55 billion"))).toBe(true);
    expect(lines.every((l) => l.width <= 200.01)).toBe(true);
  });

  it("breaks after a hyphen between words", () => {
    const lines = wrapText("the fastest-growing format", measure("the fastest-", 11) + 1, 11);
    expect(lines[0]).toBe("the fastest-");
  });

  it("holds an 18-word headline in two lines at 22 pt bold across 12 inches", () => {
    const h =
      "Europe's consulting market grows six per cent a year as new regulation and generative AI lift advisory spending";
    expect(h.split(" ").length).toBe(18);
    expect(wrapText(h, 864, 22, true).length).toBeLessThanOrEqual(2);
  });
});

describe("numbers as refs", () => {
  it("reads an engine number's measure, scale and whether it is a rate", () => {
    const d = designNumber(NUMBERS[0]!);
    expect(d.measure).toMatchObject({ currency: "USD", scale: "billion", percent: false });
    expect(d.decimals).toBe(2);
    expect(designNumber(NUMBERS[3]!).rate).toBe(true);
    expect(designNumber(NUMBERS[5]!).rate).toBe(false);
  });

  it("prints one currency marker and a lower-case scale word, the numeral as sourced", () => {
    const n = (written: string) =>
      designNumber({ fieldId: "s:n1", value: 1, currency: "USD", written });
    expect(n("US$780 million").shown).toBe("USD 780 million");
    expect(n("USD 589.1 Million").shown).toBe("USD 589.1 million");
    expect(n("$0.71 billion").shown).toBe("USD 0.71 billion");
    expect(n("USD 487.1 million").shown).toBe("USD 487.1 million");
    expect(n("Rs. 1,200 crore").shown).toBe("INR 1,200 crore");
    expect(n("41.5%").shown).toBe("41.5%");
    // The section's own spelling stays in `written` (a typed figure is matched against it).
    expect(n("US$780 million").written).toBe("US$780 million");
    const r = fromNumber(n("US$780 million"));
    expect([r.text, r.prefix, r.suffix]).toEqual(["USD 780 million", "USD ", " million"]);
    expect(tidyMoneyWords("€", "bn")).toEqual({ prefix: "EUR ", suffix: "bn", symbol: "€" });
    // A code or "Rs." is no symbol.
    expect(tidyMoneyWords("Rs. ", "")).toEqual({ prefix: "INR ", suffix: "" });
  });

  it("resolves a ref to the number as the section wrote it", () => {
    const r = resolveNum({ ref: "n1" }, scope);
    expect(r.ok && r.value.text).toBe("USD 106.08 billion");
    expect(r.ok && r.value.key).toBe("market-size:n1");
    const missing = resolveNum({ ref: "n99" }, scope);
    expect(missing.ok).toBe(false);
  });

  it("works out a CAGR with derive.ts and refuses what does not compute", () => {
    const c = resolveNum({ calc: "cagr", of: ["n1", "n3"] }, scope);
    expect(c.ok && c.value.text).toBe("5.8%");
    expect(c.ok && c.value.calc?.formula).toContain("148.55");
    const g = resolveNum({ calc: "growth", of: ["n1", "n3"] }, scope);
    expect(g.ok).toBe(false);
    expect(!g.ok && g.reason).toContain("not one year apart");
    const mixed = resolveNum({ calc: "sum", of: ["n1", "n6"] }, scope);
    expect(mixed.ok).toBe(false);
  });

  it("adds parts written like their first input", () => {
    const s = resolveNum({ calc: "sum", of: ["n6", "n7", "n8"] }, scope);
    expect(s.ok && s.value.text).toBe("68.3%");
    const lv = resolveNum({ calc: "sum", of: ["n1", "n5"] }, scope);
    expect(lv.ok && lv.value.text).toBe("USD 246.60 billion");
  });

  it("parses tokens in text and names a malformed one", () => {
    const { segments, errors } = parseText("Grew {cagr n1 n3} to {n3}; {bogus}");
    expect(segments.filter((s) => s.kind === "num")).toHaveLength(2);
    expect(errors).toEqual(["{bogus} is not a number reference"]);
  });
});

describe("V3: figures typed as words", () => {
  it("allows years and period codes", () => {
    expect(strayFigures("Sales in FY25, Q3 2025, 2021–2027 and 2030F rose to {n4}")).toEqual([]);
    expect(strayFigures("Growth in the 2020s and H1 2026, FY 2024-25")).toEqual([]);
  });
  it("allows digits inside names", () => {
    expect(strayFigures("E2W makers, 5G roll-outs, B2B buyers and COVID-19 effects")).toEqual([]);
  });
  it("rejects any other figure", () => {
    expect(strayFigures("Revenue of 3.5bn and 40k staff")).toEqual(["3.5bn", "40k"]);
    expect(strayFigures("Sales rose 12% in 2024 to {n4}")).toEqual(["12%"]);
    expect(strayFigures("The leading 10 firms hold {n3}")).toEqual(["10"]);
    expect(strayFigures("About 3.5 million units")).toEqual(["3.5"]);
  });
  it("rejects a proportion written as a count, not a count that names a measure", () => {
    expect(strayFigures("Six of eleven firms saw demand outgrow hiring")).toEqual([
      "Six of eleven",
    ]);
    expect(strayFigures("One in five buyers switched")).toEqual(["One in five"]);
    expect(strayFigures("The top five firms hold {n3}; one of the largest leads")).toEqual([]);
  });
});

describe("the checks on a storyboard slide", () => {
  it("passes a well-formed panel slide and lays it out", () => {
    const res = run({ section: "market-size", slides: [panel()], unused: ["p2", "p3"] });
    const s = res.slides[0]!;
    expect(s.failures).toEqual([]);
    expect(s.ok).toBe(true);
    expect(s.layout!.keys).toEqual(expect.arrayContaining(["market-size:n1", "market-size:n3"]));
    expect(s.layout!.calcs.map((c) => c.text)).toContain("5.8%");
  });

  it("V1: a panel takes 2 to 4 takeaways", () => {
    const res = run({
      section: "market-size",
      slides: [panel({ takeaways: [{ lead: "One", text: "Only one." }] })],
    });
    expect(res.slides[0]!.failures[0]).toMatchObject({ check: "V1" });
  });

  it("V1: the storyboard's frame must match the schema", () => {
    const res = run({ section: "market-size" });
    expect(res.frameError).toContain("schema");
  });

  it("V2: a ref that is not in the section", () => {
    const res = run({
      section: "market-size",
      slides: [panel({ headline: "Europe reaches {n42} by 2031" })],
    });
    expect(res.slides[0]!.failures.map((f) => f.check)).toContain("V2");
  });

  it("V2: the words and the sign of a worked-out change must agree", () => {
    const res = run({
      section: "market-size",
      slides: [panel({ headline: "Europe's market fell {cagr n1 n3} a year to 2031" })],
    });
    expect(res.slides[0]!.failures.find((f) => f.check === "V2")?.reason).toContain("fell");
  });

  it("V3: a figure typed in a takeaway", () => {
    const res = run({
      section: "market-size",
      slides: [
        panel({
          takeaways: [
            { lead: "Scale", text: "About 300 firms compete." },
            { lead: "AI", text: "Adds work." },
          ],
        }),
      ],
    });
    expect(res.slides[0]!.failures.find((f) => f.check === "V3")?.reason).toContain('"300"');
  });

  it("V4: a number to check stays out of the headline", () => {
    const res = run({
      section: "market-size",
      slides: [panel({ headline: "Europe's market was {n10} in 2021" })],
    });
    expect(res.slides[0]!.failures.map((f) => f.check)).toContain("V4");
  });

  it("V5: shapes the drawings need", () => {
    const one = { ...column, series: [{ points: column.series[0]!.points.slice(0, 1) }] };
    const bars = {
      type: "bar_ranked",
      title: "By year",
      items: [
        { label: "2025", value: { ref: "n1" } },
        { label: "2026", value: { ref: "n2" } },
        { label: "2031", value: { ref: "n3" } },
      ],
    };
    const donut = {
      type: "donut",
      title: "Service lines",
      parts: [
        { label: "Technology", value: { ref: "n6" } },
        { label: "Strategy", value: { ref: "n7" } },
        { label: "Operations", value: { ref: "n8" } },
      ],
    };
    const donutWhole = {
      ...donut,
      parts: [...donut.parts, { label: "All other", value: { ref: "n9" } }],
    };
    const res = run({
      section: "market-size",
      slides: [
        panel({ blocks: [one] }),
        panel({ blocks: [bars] }),
        panel({ blocks: [donut] }),
        panel({ blocks: [donutWhole] }),
      ],
    });
    expect(res.slides[0]!.failures.find((f) => f.check === "V5")?.reason).toContain(
      "2 to 12 points, not 1"
    );
    expect(res.slides[0]!.failures.find((f) => f.check === "V5")?.reason).not.toContain(
      "kpi_tiles"
    );
    expect(res.slides[1]!.failures.find((f) => f.check === "V5")?.reason).toContain("time order");
    expect(res.slides[2]!.failures.find((f) => f.check === "V5")?.reason).toContain("add to 68.3%");
    expect(res.slides[3]!.failures.filter((f) => f.check === "V5")).toEqual([]);
  });

  it("V5: one measure per exhibit", () => {
    const mixed = {
      ...column,
      series: [
        {
          points: [
            ...column.series[0]!.points.slice(0, 2),
            { label: "2031", value: { ref: "n4" } },
          ],
        },
      ],
    };
    const res = run({ section: "market-size", slides: [panel({ blocks: [mixed] })] });
    expect(res.slides[0]!.failures.find((f) => f.check === "V5")?.reason).toContain(
      "mixes measures"
    );
  });

  it("V6: a headline that runs past two lines", () => {
    const long =
      "Europe's consulting market keeps growing every single year through the whole forecast period while North America grows much more slowly than it did before, and Asia's market grows fastest of all three regions";
    const res = run({ section: "market-size", slides: [panel({ headline: long })] });
    const reasons = res.slides[0]!.failures.filter((f) => f.check === "V6").map((f) => f.reason);
    // Held to its two lines, not to a word count (sprint B, 10 Nov): a 26-word headline that fits two lines passes.
    expect(reasons.join(" ")).toMatch(/Headline runs to 3 lines/);
    const fits = run({
      section: "market-size",
      slides: [
        panel({
          headline:
            "Europe's consulting market keeps growing every single year through the whole forecast period while North America grows much more slowly than it did before",
        }),
      ],
    });
    expect(fits.slides[0]!.failures.filter((f) => f.check === "V6")).toEqual([]);
  });

  it("V7: a table id that does not exist", () => {
    const res = run({
      section: "market-size",
      slides: [panel({ blocks: [{ type: "column", title: "Size", from_table: "t3" }] })],
    });
    expect(res.slides[0]!.failures.find((f) => f.check === "V7")?.reason).toContain("t3");
  });

  it("V8: a paragraph no slide covers goes to the nearest slide's notes", () => {
    const res = run({ section: "market-size", slides: [panel({ from: ["p1"] })], unused: ["t1"] }, [
      "p1",
      "p2",
      "t1",
    ]);
    expect(res.missing).toEqual(["p2"]);
    expect(res.slides[0]!.notesFrom).toEqual(["p1", "p2"]);
  });

  it("a failure about one block says which block, in data; one about the slide's words names none", () => {
    // What lets code ask whether a block it built passes where it would sit (apps/api slide-maker useTableChart).
    const res = run({
      section: "market-size",
      slides: [
        panel({
          takeaways: [
            { lead: "Scale", text: "About 300 firms compete." },
            { lead: "AI", text: "Adds work." },
          ],
          blocks: [
            {
              ...column,
              title: "1. Europe market size",
              series: [
                ...column.series,
                { name: "Rest", points: [{ label: "2025", value: { ref: "n42" } }] },
              ],
            },
          ],
        }),
      ],
    });
    const failures = res.slides[0]!.failures;
    const of = (check: string, block: number | undefined) =>
      failures.filter((f) => f.check === check && f.block === block).map((f) => f.reason);
    expect(of("V3", undefined)).toEqual(['Takeaway 1 types a figure: "300"']);
    expect(of("V3", 0)).toEqual(['Block 1 (column) types a figure: "1"']);
    expect(of("V2", 0)).toEqual([expect.stringContaining("n42")]);
    expect(of("V5", 0)).toContain("A column has no value for every point");
  });

  it("lays out the same slide the same way every time", () => {
    const res = run({ section: "market-size", slides: [panel()], unused: ["p2", "p3"] });
    const again = layoutSlide(res.slides[0]!.resolved!, ctx);
    expect(JSON.stringify(again.elements)).toBe(JSON.stringify(res.slides[0]!.layout!.elements));
  });
});

describe("the design stage's additions", () => {
  it("shows a slide marked plain as the plain slides of its content, with the reason", () => {
    const res = run({
      section: "market-size",
      slides: [panel(), { plain: { check: "V6", reason: "The headline runs long" }, from: ["p2"] }],
      unused: ["p3"],
    });
    expect(res.slides.map((s) => s.ok)).toEqual([true, false]);
    expect(res.slides[1]).toMatchObject({
      from: ["p2"],
      failures: [{ check: "V6", reason: "The headline runs long" }],
    });
    expect(res.missing).toEqual([]);
  });

  it("wraps four long KPI figures two to a row instead of overflowing", () => {
    const tiles = ["n1", "n2", "n3", "n5"].map((ref) => ({ value: { ref }, label: "Size" }));
    const res = run({
      section: "market-size",
      slides: [panel({ blocks: [{ type: "kpi_tiles", tiles }] })],
      unused: ["p2", "p3"],
    });
    expect(res.slides[0]!.failures).toEqual([]);
  });
});

describe("the design input, from a saved section", () => {
  const md = [
    "## Europe",
    "The market is USD 106.08 billion in 2025 ([Mordor](https://www.mordorintelligence.com/a)). It grows 5.72% a year.",
    "",
    "## By year",
    "| Year | Size |",
    "|---|---|",
    "| 2023 | USD 90.10 billion |",
    "| 2024 | USD 98.20 billion |",
    "| 2025 | USD 106.08 billion |",
  ].join("\n");
  let at = 0;
  const num = (id: string, written: string, value: number, extra: Partial<EngineNumberIn> = {}) => {
    const start = md.indexOf(written, at);
    at = start + written.length;
    return { ...n(id, value, written, extra), start, end: at };
  };
  const numbers = [
    num("n1", "USD 106.08 billion", 106.08e9, { currency: "USD", period: "2025" }),
    num("n2", "5.72%", 5.72, { unit: "%" }),
    num("n3", "USD 90.10 billion", 90.1e9, { currency: "USD", period: "2023" }),
    num("n4", "USD 98.20 billion", 98.2e9, { currency: "USD", period: "2024" }),
    num("n5", "USD 106.08 billion", 106.08e9, { currency: "USD", period: "2025" }),
  ];
  const input = { sectionId: "market-size", title: "Market size", markdown: md, numbers };

  it("numbers paragraphs and tables in document order, citations out", () => {
    const { book, sections } = designInputs([input]);
    const s = sections[0]!;
    expect(s.contentIds).toEqual(["p1", "t1"]);
    expect(s.paragraphs[0]!.text).toBe(
      "The market is USD 106.08 billion in 2025. It grows 5.72% a year."
    );
    expect(s.paragraphs[0]!.sources).toEqual([
      { title: "Mordor", url: "https://www.mordorintelligence.com/a" },
    ]);
    expect(s.tables).toEqual([{ id: "t1", heading: "By year" }]);
    expect(s.parsedTables[0]!.shape).toBe("time_rows");
    expect(book.get("market-size:n5")?.written).toBe("USD 106.08 billion");
  });

  it("offers the blocks the data can fill, and no framework the blueprint does not hint", () => {
    const { book, sections } = designInputs([input]);
    const e = eligibility({
      section: "market-size",
      sectionIds: ["market-size"],
      tables: sections[0]!.parsedTables,
      numbers: [...book.values()],
      sentences: [],
    });
    expect(e.tables).toEqual([
      expect.objectContaining({ id: "t1", intent: "time_series", points: 3 }),
    ]);
    expect(e.blocks).toEqual(expect.arrayContaining(["column", "table", "kpi_tiles", "points"]));
    expect(e.blocks).not.toContain("line");
    expect(e.blocks).not.toContain("flow");
    expect(e.hints).toEqual(expect.arrayContaining(["column", "kpi_tiles"]));
  });

  it("writes the source line from the publishers", () => {
    expect(publisherOf({ url: "https://www.mordorintelligence.com/x" })).toBe(
      "mordorintelligence.com"
    );
    expect(sourceLine(["a.com", "a.com", "b.org"], true)).toBe(
      "Sources: a.com; b.org. Growth rates and totals worked out by Simplesurface from these figures."
    );
  });
});

describe("one unit on a chart", () => {
  it.each([
    ["Latest-year revenue, PKR billion", "billion", "Latest-year revenue", "PKR billion"],
    [
      "Top producing countries, 2024, million tons",
      "million, 2024",
      "Top producing countries",
      "million tons, 2024",
    ],
    [
      "European corrugated production, tons",
      "million",
      "European corrugated production",
      "million tons",
    ],
    ["Real GDP growth, %", "%", "Real GDP growth", "%"],
    [
      "India EV charging market value, US$ million",
      "USD million",
      "India EV charging market value",
      "USD million",
    ],
    // A scale only the title carried goes to the line; the line's own scale stands.
    [
      "India EV charging market value, USD million",
      "USD, 2026–2030",
      "India EV charging market value",
      "USD million, 2026–2030",
    ],
    ["Revenue by company, USD billion", "USD million", "Revenue by company", "USD million"],
    ["GDP per capita (USD)", "USD", "GDP per capita", "USD"],
    [
      "2026 GDP growth forecasts by institution, per cent",
      "%",
      "2026 GDP growth forecasts by institution",
      "%",
    ],
    ["Production by country, 2024", "tons", "Production by country", "tons, 2024"],
  ])("%s over %s", (title, unit, wantTitle, wantUnit) => {
    expect(reconcileHeader(title, unit)).toEqual({ title: wantTitle, unit: wantUnit });
  });

  it.each([
    // No unit in the title.
    ["Electric scooter share by brand", "%, FY25"],
    // The title's period is not the line's.
    ["Real GDP growth by quarter, 2025", "%, 2021–2024"],
    // Another word in the last segment.
    ["Sales by channel, online and stores", "USD million"],
    // The title would be one word.
    ["Sales, 2024", "USD million"],
    // A currency the numbers contradict, and a unit on a per cent.
    ["Revenue by company, PKR billion", "USD billion"],
    ["Share of sales, USD million", "%"],
    // Money and a count of something: the numbers are one or the other.
    ["Sales by brand, units", "USD million"],
    ["Output by plant, USD", "tons"],
  ])("leaves %s over %s as written", (title, unit) => {
    expect(reconcileHeader(title, unit)).toEqual({ title, unit });
  });

  it("draws the unit once, with a currency only the title carried", () => {
    const pkr = (id: string, written: string, value: number) =>
      designNumber({ fieldId: `s:${id}`, value, written, verdict: "confirmed" });
    const bookOf = new Map(
      [
        pkr("n1", "119.20 billion", 119.2e9),
        pkr("n2", "27.14 billion", 27.14e9),
        pkr("n3", "9.80 billion", 9.8e9),
      ].map((x) => [x.key, x] as const)
    );
    const res = checkStoryboard({
      storyboard: {
        section: "s",
        slides: [
          {
            skeleton: "full",
            headline: "Interloop is the largest of the three by revenue",
            blocks: [
              {
                type: "bar_ranked",
                title: "Latest-year revenue, PKR billion",
                items: [
                  { label: "Interloop", value: { ref: "n1" } },
                  { label: "Kohinoor", value: { ref: "n2" } },
                  { label: "Sefam", value: { ref: "n3" } },
                ],
              },
            ],
            from: [],
          },
        ],
      },
      context: { section: "s", scope: scopeOf(bookOf, "s"), tables: [] },
      contentIds: [],
      layout: ctx,
    });
    expect(res.slides[0]!.failures).toEqual([]);
    const texts = res.slides[0]!.layout!.elements.flatMap((e) =>
      e.kind === "text" ? [e.runs.map((r) => r.text).join("")] : []
    );
    expect(texts).toContain("Latest-year revenue");
    expect(texts).toContain("PKR billion");
    expect(texts.filter((t) => /billion/.test(t))).toHaveLength(1);
  });

  it("reads a currency code written after the figure as the currency, once", () => {
    const usd = designNumber({
      fieldId: "s:n1",
      value: 5026,
      written: "5,026 USD",
      currency: "USD",
    });
    expect(usd.measure).toMatchObject({ currency: "USD", unit: null });
    expect(unitsOf([fromNumber(usd)]).unit).toBe("USD");
    const pkr = designNumber({ fieldId: "s:n2", value: 119.2e9, written: "PKR 119.20 billion" });
    expect(pkr.measure).toMatchObject({ currency: "PKR", scale: "billion" });
    expect(pkr.shown).toBe("PKR 119.20 billion");
  });
});

describe("what code asks for again, and what it mends", () => {
  it.each([
    [{}, "no blocks"],
    [{ headline: "A claim", skeleton: "panel" }, "no blocks"],
    [{ blocks: [] }, "no blocks"],
    [{ blocks: ["points"] }, "named but not filled"],
    [{ blocks: [{}] }, "named but not filled"],
    [{ blocks: [{ type: "column", title: "Size" }] }, "no data"],
    [{ headline: "...", blocks: [column] }, "…"],
    [{ headline: "…", blocks: [column] }, "…"],
    [{ headline: "A claim", takeaways: [{ lead: "…", text: "…" }], blocks: [column] }, "…"],
    ["{}", "not a slide"],
  ])("slideStub: %j is no slide", (raw, why) => {
    expect(slideStub(raw)).toContain(why);
  });

  it("slideStub: a real slide is a slide", () => {
    expect(slideStub(panel())).toBeNull();
    expect(slideStub(panel({ takeaways: [] }))).toBeNull();
  });

  const failuresOf = (slide: unknown) =>
    run({ section: "market-size", slides: [slide], unused: ["p2", "p3"] }).slides[0]!.failures;
  const SHORT = { check: "V1" as const, reason: "A panel slide takes 2 to 4 takeaways, not 0" };

  it("leaves out a so-what that does not pass, and the slide then passes", () => {
    const long = panel({
      sowhat:
        "Buyers should lock in multi-year advisory contracts now before the new rules raise every rate",
    });
    const failures = failuresOf(long);
    expect(failures.map((f) => f.reason).join(" ")).toMatch(/So-what/);
    const h = healSlide(long, failures)!;
    expect(h.did).toEqual(["so-what left out"]);
    expect(h.slide.sowhat).toBeUndefined();
    expect(failuresOf(h.slide)).toEqual([]);
    // The order the failures come in does not matter.
    expect(healSlide(long, [...failures].reverse())!.slide).toEqual(h.slide);
  });

  it("draws a panel without its takeaways full width", () => {
    for (const takeaways of [[], [{ lead: "One", text: "Only one." }]]) {
      const short = panel({ takeaways });
      const h = healSlide(short, failuresOf(short))!;
      expect(h.did).toEqual(["drawn full width, without takeaways"]);
      expect(h.slide).toMatchObject({ skeleton: "full" });
      expect(h.slide.takeaways).toBeUndefined();
      expect(failuresOf(h.slide)).toEqual([]);
    }
  });

  it("mends nothing when a failure is not one of the two", () => {
    // A typed figure in the headline, beside a short panel.
    const mixed = panel({ takeaways: [], headline: "Europe grows 6% a year" });
    expect(healSlide(mixed, failuresOf(mixed))).toBeNull();
    // A number to check in the headline is not the so-what's fault.
    const doubt = panel({ headline: "Europe's market was {n10} in 2021" });
    expect(healSlide(doubt, failuresOf(doubt))).toBeNull();
    // Too few points for columns, beside a short panel.
    const one = { ...column, series: [{ points: column.series[0]!.points.slice(0, 1) }] };
    const thin = panel({ takeaways: [], blocks: [one] });
    expect(healSlide(thin, failuresOf(thin))).toBeNull();
    // Nothing failed: nothing to mend.
    expect(healSlide(panel(), [])).toBeNull();
  });

  it("never takes the so-what out for the panel's word total (tester trace 10 Nov, job 1cd99503 slide 6)", () => {
    // 71 words against 70: a takeaway gives way first (the slide maker's mend.ts), never the so-what over a few words.
    const total = {
      check: "V6" as const,
      reason: "Takeaways and so-what have 71 words (at most 70)",
    };
    expect(
      healSlide(panel({ sowhat: "Global spending growth does not guarantee stronger earnings." }), [
        total,
      ])
    ).toBeNull();
    // A so-what that itself fails still goes, beside the total.
    const own = { check: "V6" as const, reason: "So-what has 16 words (at most 13)" };
    const h = healSlide(panel({ sowhat: "x" }), [own, total])!;
    expect(h.did).toEqual(["so-what left out"]);
    // Drawn full width, the takeaways and their total go together.
    const wide = healSlide(
      panel({ takeaways: [{ lead: "One", text: "Only one." }], sowhat: "x" }),
      [{ check: "V1" as const, reason: "A panel slide takes 2 to 4 takeaways, not 1" }, total]
    )!;
    expect(wide.did).toEqual(["drawn full width, without takeaways"]);
    expect(wide.slide.sowhat).toBe("x");
  });

  it("only the slide maker's fallback draws one point as one card; a model's one bare point still fails", () => {
    const pts = (items: { heading: string; text: string }[], fallback?: true) =>
      failuresOf({
        skeleton: "full",
        headline: "Cold chain capacity falls short",
        blocks: [{ type: "points", items, ...(fallback ? { fallback } : {}) }],
        from: ["p1"],
      })
        .map((f) => f.reason)
        .join(" ");
    const one = [{ heading: "", text: "The shortfall shows up in post-harvest losses." }];
    // A model fill of one bare point goes to a fix round, as before (PR 1075 review).
    expect(pts(one)).toMatch(/Points take 2 to 6 items, not 1/);
    expect(pts(one, true)).not.toMatch(/Points take/);
    expect(pts([], true)).toMatch(/Points take 2 to 6 items, not 0/);
  });

  it("never mends a slide whose headline or blocks are placeholders", () => {
    expect(healSlide(panel({ takeaways: [], headline: "..." }), [SHORT])).toBeNull();
    expect(healSlide(panel({ takeaways: [], headline: "…" }), [SHORT])).toBeNull();
    expect(healSlide(panel({ takeaways: [], blocks: [{}] }), [SHORT])).toBeNull();
    expect(healSlide(panel({ takeaways: [], blocks: [] }), [SHORT])).toBeNull();
  });

  it("a block title only has to fit one line", () => {
    const nine = { ...column, title: "Europe consulting market size by year in billion dollars" };
    expect(nine.title.split(" ")).toHaveLength(9);
    expect(failuresOf(panel({ blocks: [nine] }))).toEqual([]);
    const over = {
      ...column,
      title:
        "Europe consulting market size by year in billions of United States dollars at current prices and exchange rates across all service lines",
    };
    expect(failuresOf(panel({ blocks: [over] })).map((f) => f.reason)).toEqual([
      expect.stringMatching(/^Block title runs to \d lines/),
    ]);
  });

  it("V3: a rank and the base of a rate are words; a typed amount is still a figure", () => {
    expect(strayFigures("EUR per 1000 boxes")).toEqual([]);
    expect(strayFigures("Top 10 suppliers")).toEqual([]);
    expect(strayFigures("€100 per box")).toEqual(["€100"]);
    expect(strayFigures("Top 3 players hold 45%")).toEqual(["45%"]);
  });

  it("places full dates on a timeline", () => {
    expect(dateOrder("18 March 2026")).toBeCloseTo(2026.21, 2);
    expect(dateOrder("March 18, 2026")).toBeCloseTo(2026.21, 2);
    expect(dateOrder("2026-03-18")).toBeCloseTo(2026.21, 2);
    expect(dateOrder("Mar 2026")!).toBeLessThan(dateOrder("18 March 2026")!);
    expect(dateOrder("18 March 2026")!).toBeLessThan(dateOrder("Apr 2026")!);
    expect(dateOrder("sometime soon")).toBeNull();
    expect(dateOrder("32 March 2026")).toBeNull();
  });
});

describe("the executive summary's counts", () => {
  const summary = (findings: number, tiles: number) => ({
    section: "summary",
    slides: [
      {
        skeleton: "summary",
        headline: "Europe grows faster than North America through 2031",
        findings: ["Size", "Growth", "Service lines", "Players", "Outlook"]
          .slice(0, findings)
          .map((lead) => ({ lead, text: "Europe reaches {market-size:n3} by 2031." })),
        blocks: [
          {
            type: "kpi_tiles",
            tiles: ["n1", "n3", "n5", "n6"]
              .slice(0, tiles)
              .map((r) => ({ value: { ref: `market-size:${r}` }, label: "Market size" })),
          },
        ],
        from: [],
      },
    ],
  });
  const reasons = (sb: unknown) =>
    checkStoryboard({
      storyboard: sb,
      context: { section: "summary", scope: scopeOf(book, "summary"), tables: [] },
      contentIds: [],
      layout: ctx,
    }).slides[0]!.failures.map((f) => f.reason);

  it("takes 3 to 5 findings and 2 to 4 tiles", () => {
    expect(reasons(summary(3, 2))).toEqual([]);
    expect(reasons(summary(5, 4))).toEqual([]);
    expect(reasons(summary(2, 2))).toEqual(["The summary takes 3 to 5 findings, not 2"]);
    expect(reasons(summary(3, 1))).toContain("The summary takes 2 to 4 tiles, not 1");
  });
});

describe("the check marks: on the screen, off for the file", () => {
  const doubtful = panel({
    headline: "Europe's market was {n10} in 2021",
    blocks: [
      {
        type: "kpi_tiles",
        tiles: [
          { value: { ref: "n10" }, label: "2021" },
          { value: { ref: "n1" }, label: "2025" },
        ],
      },
    ],
  });
  const resolved = run({ section: "market-size", slides: [doubtful] }).slides[0]!.resolved!;
  type Laid = ReturnType<typeof layoutSlide>;
  // A figure's spaces are non-breaking in its run; read them as plain spaces here.
  const runs = (l: Laid) =>
    l.elements
      .flatMap((e) => (e.kind === "text" ? e.runs : []))
      .map((r) => ({ ...r, text: r.text.replace(/\u00a0/g, " ") }));
  const width = (l: Laid) =>
    l.elements.reduce(
      (a, e) => a + (e.kind === "text" ? Math.max(0, ...e.lines.map((x) => x.width)) : 0),
      0
    );

  it("marks a figure to check and says so under the slide, as today", () => {
    for (const c of [ctx, { ...ctx, marks: true }]) {
      const l = layoutSlide(resolved, c);
      expect(runs(l).some((r) => r.text === "USD 60.88 billion*")).toBe(true);
      expect(runs(l).some((r) => r.text.includes("* To check: marked figures."))).toBe(true);
    }
  });

  it("prints no mark and no footnote with marks off; the slide is otherwise the same", () => {
    const on = layoutSlide(resolved, ctx);
    const off = layoutSlide(resolved, { ...ctx, marks: false });
    expect(runs(off).some((r) => r.text.endsWith("*"))).toBe(false);
    expect(runs(off).some((r) => r.text.includes("To check"))).toBe(false);
    expect(runs(off).some((r) => r.text === "USD 60.88 billion")).toBe(true);
    // The figure still knows it is one to check (the screen's card), and nothing grew.
    expect(runs(off).some((r) => r.num?.check)).toBe(true);
    expect(off.elements.map((e) => e.kind)).toEqual(on.elements.map((e) => e.kind));
    expect(width(off)).toBeLessThanOrEqual(width(on));
  });
});

describe("a table: figures, or words from the sources (2026-10-01)", () => {
  const tableSlide = (rows: unknown[]) => ({
    section: "market-size",
    slides: [
      panel({
        headline: "Paper production is concentrated while converting stays fragmented",
        blocks: [{ type: "table", title: "Tiers", columns: ["Leaders", "Structure"], rows }],
        from: ["p1", "p2", "p3", "t1"],
      }),
    ],
  });
  const failures = (rows: unknown[]) =>
    run(tableSlide(rows))
      .slides[0]!.failures.filter((f) => f.check === "V5")
      .map((f) => f.reason);
  const MARKS =
    "A table with no figure holds words from the sources, not marks: 4 of its cells are only a rating, a yes/no or a tick (use points)";

  it("fails a grid of ratings with no figure (run ad43a0ae's regional slide)", () => {
    expect(
      failures([
        { label: "Punjab", cells: [{ rating: "High" }, { rating: "High" }] },
        { label: "Sindh", cells: [{ rating: "High" }, { rating: "High" }] },
      ])
    ).toEqual([MARKS]);
  });

  it("fails a 'Listed / —' grid (run cdd5b897's supplier slide)", () => {
    expect(
      failures([
        { label: "Mondi", cells: [{ text: "Listed" }, { text: "Listed" }] },
        { label: "DS Smith", cells: [{ text: "—" }, { text: "Listed" }] },
        { label: "Klingele", cells: [{ text: "Listed" }, { text: "—" }] },
      ])
    ).toEqual([MARKS]);
  });

  it("fails a table whose cells are mostly dashes, figures or not", () => {
    expect(
      failures([
        { label: "Punjab", cells: [{ ref: "n6" }, { text: "—" }] },
        { label: "Sindh", cells: [{ text: "—" }, { text: "—" }] },
      ])
    ).toContain("3 of the table's 4 cells are empty (use points or a chart)");
  });

  it("passes a table of words from the sources, and one that holds figures", () => {
    expect(
      failures([
        {
          label: "Paper production",
          cells: [{ text: "Smurfit Westrock, Mondi" }, { text: "Large integrated groups" }],
        },
        {
          label: "Converting",
          cells: [{ text: "Mid-sized national players" }, { text: "Small regional plants" }],
        },
      ])
    ).toEqual([]);
    expect(
      failures([
        { label: "Punjab", cells: [{ ref: "n6" }, { rating: "High" }] },
        { label: "Sindh", cells: [{ ref: "n7" }, { text: "—" }] },
      ])
    ).toEqual([]);
  });

  it("offers a table to any section the design sees (thin sections never reach it)", () => {
    const e = eligibility({
      section: "regional-split",
      sectionIds: ["regional-split"],
      tables: [],
      numbers: [],
      sentences: ["Punjab and Sindh drive most retail and institutional demand."],
    });
    expect(e.blocks).toEqual(expect.arrayContaining(["points", "two_sided", "table"]));
  });

  it("takes the report type the plan states, never one guessed from a section id (A4)", () => {
    const base = {
      section: "company-profiles",
      sectionIds: ["company-profiles"],
      tables: [],
      numbers: [],
      sentences: ["Unilever sells Dove, Sunsilk and Vaseline."],
    };
    // Guessed from the id (the design lab's fixtures): the market blueprint's profile hint.
    expect(eligibility(base).hints).toContain("profile");
    // A custom report whose section happens to share the id: no blueprint, no hint, no
    // hint-only block.
    const custom = eligibility({ ...base, type: null });
    expect(custom.hints).toEqual([]);
    expect(custom.blocks).not.toContain("profile");
    // A stated type is used as stated.
    expect(eligibility({ ...base, type: "market" }).hints).toContain("profile");
    expect(eligibility({ ...base, type: "country" }).hints).toEqual([]);
  });
});

describe("sentences are never cut inside (A4, walk finding 4)", () => {
  const sentences = (md: string) =>
    parseWritten(md, []).flatMap((b) =>
      b.kind === "paragraph" ? b.sentences.map((s) => s.text) : []
    );

  it("a period closing an initialism or a short title word ends no sentence", () => {
    // The walk's own: "…Kline's Beauty Nutrition: U.S. Market Brief" was cut at "U.S.".
    expect(
      sentences(
        "The US beauty nutrition market grew about 22%, according to Kline's Beauty Nutrition: U.S. Market Brief. Brands to watch include MaryRuth."
      )
    ).toEqual([
      "The US beauty nutrition market grew about 22%, according to Kline's Beauty Nutrition: U.S. Market Brief.",
      "Brands to watch include MaryRuth.",
    ]);
    expect(sentences("Liquid I.V. grew high single digits. Olly grew double digits.")).toHaveLength(
      2
    );
    expect(sentences("Sales rose, e.g. In Europe and Asia.")).toHaveLength(1);
    expect(sentences("Unilever vs. P&G is the comparison. It matters.")).toHaveLength(2);
    // An ordinary full stop still ends a sentence.
    expect(sentences("Growth slowed. Margins rose. Volume held.")).toHaveLength(3);
  });
});

describe("the cover's eyebrow", () => {
  it("a long reader wraps to two lines and ends in an ellipsis, clear of the dark right-hand panel", () => {
    const reader =
      "For Procurement and sourcing teams at a large, public company that wants to put in place a procurement rulebook for spending";
    const cover = layoutCover(
      { title: "Procurement rulebook", subtitle: "", kind: reader, date: "19 October 2026" },
      PALETTE
    );
    const texts = cover.elements.filter(
      (e): e is Extract<typeof e, { kind: "text" }> => e.kind === "text"
    );
    const eyebrow = texts.find((t) =>
      t.runs
        .map((r) => r.text)
        .join("")
        .startsWith("FOR PROCUREMENT")
    )!;
    expect(eyebrow.lines.length).toBeLessThanOrEqual(2);
    // Longer still: shortened at a word, with an ellipsis, never run on.
    const longer = layoutCover(
      { title: "T", subtitle: "", kind: `${reader} ${reader}`, date: "d" },
      PALETTE
    );
    const cut = longer.elements.find(
      (e): e is Extract<typeof e, { kind: "text" }> =>
        e.kind === "text" &&
        e.runs
          .map((r) => r.text)
          .join("")
          .startsWith("FOR PROCUREMENT")
    )!;
    expect(cut.lines.length).toBeLessThanOrEqual(2);
    expect(cut.runs.map((r) => r.text).join("")).toMatch(/…$/);
    // The box stays left of the panel (the slide's right 280 points).
    expect(eyebrow.box.x + eyebrow.box.w).toBeLessThan(960 - 280);
    // A short label stays on one line.
    const short = layoutCover(
      { title: "T", subtitle: "", kind: "For Procurement teams", date: "d" },
      PALETTE
    );
    const one = short.elements.find(
      (e): e is Extract<typeof e, { kind: "text" }> =>
        e.kind === "text" &&
        e.runs
          .map((r) => r.text)
          .join("")
          .startsWith("FOR PROC")
    )!;
    expect(one.lines).toHaveLength(1);
  });
});

describe("two values: the ratio and the gap on two bars", () => {
  const TWO_NUMBERS: EngineNumberIn[] = [
    n("n1", 9000, "USD 9,000", { currency: "USD", period: "2025" }),
    n("n2", 600000, "USD 600,000", { currency: "USD", period: "2025" }),
    n("n3", 12000, "USD 12,000", { currency: "USD", period: "2025" }),
    n("n4", 27.6, "27.6%", { unit: "%", period: "2025" }),
    n("n5", 0, "USD 0", { currency: "USD", period: "2025" }),
    n("n6", 240, "USD 240", { currency: "USD", period: "2025" }),
    n("n7", 5000, "USD 5,000", { currency: "USD", period: "2025" }),
  ];
  const twoScope = scopeOf(
    numberBook([{ sectionId: "market-size", numbers: TWO_NUMBERS }]),
    "market-size"
  );
  const runTwo = (blocks: unknown[], over: Record<string, unknown> = {}) =>
    checkStoryboard({
      storyboard: {
        section: "market-size",
        slides: [panel({ headline: "The small firm is dwarfed", blocks, ...over })],
        unused: ["p2", "p3"],
      },
      context: { section: "market-size", scope: twoScope, tables: [] },
      contentIds: ["p1", "p2", "p3", "t1"],
      layout: ctx,
    }).slides[0]!;
  const bars = (a: string, b: string) => ({
    type: "bar_ranked",
    title: "Revenue",
    items: [
      { label: "Small firm", value: { ref: a } },
      { label: "Large firm", value: { ref: b } },
    ],
  });
  const textsOf = (s: ReturnType<typeof runTwo>) =>
    s.layout!.elements.flatMap((e) =>
      e.kind === "text" ? [e.runs.map((r) => r.text).join("")] : []
    );

  it("{ratio a b} is how many times the first is the second, and refuses mixed measures", () => {
    const r = resolveNum({ calc: "ratio", of: ["n2", "n1"] }, twoScope);
    expect(r).toMatchObject({ ok: true, value: { text: "67×", kind: "calc" } });
    if (r.ok) expect(r.value.key).toBe("calc:ratio(market-size:n2,market-size:n1)");
    // One decimal under 10, whole from 10 up.
    expect(resolveNum({ calc: "ratio", of: ["n3", "n7"] }, twoScope)).toMatchObject({
      ok: true,
      value: { text: "2.4×" },
    });
    expect(resolveNum({ calc: "ratio", of: ["n3", "n6"] }, twoScope)).toMatchObject({
      ok: true,
      value: { text: "50×" },
    });
    expect(resolveNum({ calc: "ratio", of: ["n2", "n4"] }, twoScope)).toMatchObject({ ok: false });
    expect(resolveNum({ calc: "ratio", of: ["n2", "n5"] }, twoScope)).toMatchObject({ ok: false });
    expect(parseText("{ratio n2 n1} more").segments[0]).toMatchObject({
      kind: "num",
      num: { calc: "ratio", of: ["n2", "n1"] },
    });
    // In a headline it fails V2 on mixed measures, and passes on one measure.
    const bad = runTwo([bars("n1", "n2")], { headline: "Large is {ratio n2 n4} the small" });
    expect(bad.failures.map((f) => f.check)).toContain("V2");
    expect(
      runTwo([bars("n1", "n2")], { headline: "Large is {ratio n2 n1} the small" }).failures
    ).toEqual([]);
  });

  it("a two-item ranked bar passes V5, and a one-item one does not", () => {
    expect(runTwo([bars("n1", "n2")]).failures).toEqual([]);
    const one = {
      type: "bar_ranked",
      title: "Revenue",
      items: [{ label: "Small", value: { ref: "n1" } }],
    };
    expect(runTwo([one]).failures.find((f) => f.check === "V5")?.reason).toContain(
      "2 to 12 items, not 1"
    );
  });

  it("9,000 against 600,000: the gap reads 67×, the small bar is visible, nothing overflows", () => {
    const s = runTwo([bars("n1", "n2")]);
    expect(s.failures).toEqual([]);
    expect(s.layout!.overflow).toEqual([]);
    expect(textsOf(s)).toContain("67×");
    expect(s.layout!.calcs.map((c) => c.text)).toEqual(["67×"]);
    expect(s.layout!.keys).toEqual(expect.arrayContaining(["market-size:n1", "market-size:n2"]));
    // The small bar is a bar, not a hairline; its value label is drawn beside it.
    const chart = s.layout!.elements.find((e) => e.kind === "chart")!;
    const rects = (chart.kind === "chart" ? chart.marks : []).flatMap((m) =>
      m.kind === "rect" ? [m.box.w] : []
    );
    expect(Math.min(...rects)).toBeGreaterThanOrEqual(3);
    expect(
      (chart.kind === "chart" ? chart.marks : []).filter((m) => m.kind === "text").length
    ).toBeGreaterThanOrEqual(4);
    // The gap label is a text box of its own, after the native chart (the .pptx carries it as one).
    const at = s.layout!.elements.findIndex((e) => e.kind === "chart");
    const gap = s.layout!.elements.findIndex(
      (e) => e.kind === "text" && e.runs.map((r) => r.text).join("") === "67×"
    );
    expect(gap).toBeGreaterThan(at);
  });

  it("two ranked bars with no so-what keep the bar gap PowerPoint opens (0–500%), panel and full width", () => {
    const full = {
      skeleton: "full",
      headline: "The small firm is dwarfed",
      blocks: [bars("n1", "n2")],
      from: ["p1"],
    };
    for (const slide of [
      panel({ headline: "The small firm is dwarfed", blocks: [bars("n1", "n2")] }),
      full,
    ]) {
      expect((slide as { sowhat?: unknown }).sowhat).toBeUndefined();
      const s = checkStoryboard({
        storyboard: { section: "market-size", slides: [slide], unused: ["p2", "p3"] },
        context: { section: "market-size", scope: twoScope, tables: [] },
        contentIds: ["p1", "p2", "p3", "t1"],
        layout: ctx,
      }).slides[0]!;
      const charts = s.layout!.elements.filter((e) => e.kind === "chart");
      expect(charts.length).toBeGreaterThan(0);
      for (const c of charts) {
        const gap = (c.kind === "chart" ? c.spec.options : {}) as { barGapWidthPct?: number };
        expect(gap.barGapWidthPct).toBeGreaterThanOrEqual(0);
        expect(gap.barGapWidthPct).toBeLessThanOrEqual(500);
      }
    }
  });

  it("no gap label when the ratio is under 1.5, a value is not above zero, or the bars are not one measure", () => {
    const labelled = (a: string, b: string) => {
      const s = runTwo([bars(a, b)]);
      return s.layout ? textsOf(s).some((t) => /×$/.test(t)) : false;
    };
    expect(labelled("n3", "n6")).toBe(true);
    expect(labelled("n3", "n7")).toBe(true);
    expect(labelled("n1", "n3")).toBe(false); // 12,000 against 9,000: 1.3×
    expect(labelled("n1", "n5")).toBe(false); // a zero
    expect(labelled("n1", "n4")).toBe(false); // USD against per cent: V5 refuses the pair
    expect(runTwo([bars("n1", "n4")]).failures.map((f) => f.check)).toContain("V5");
    // Three bars never carry one.
    const three = {
      type: "bar_ranked",
      title: "Revenue",
      items: [
        { label: "A", value: { ref: "n1" } },
        { label: "B", value: { ref: "n2" } },
        { label: "C", value: { ref: "n3" } },
      ],
    };
    expect(textsOf(runTwo([three])).some((t) => /×$/.test(t))).toBe(false);
  });

  it("two columns are allowed, and a tiny one still shows", () => {
    const col = {
      type: "column",
      title: "Revenue",
      series: [
        {
          points: [
            { label: "2025", value: { ref: "n1" } },
            { label: "2026", value: { ref: "n2" } },
          ],
        },
      ],
    };
    const s = runTwo([col]);
    expect(s.failures.filter((f) => f.check === "V5")).toEqual([]);
    const chart = s.layout!.elements.find((e) => e.kind === "chart")!;
    const hs = (chart.kind === "chart" ? chart.marks : []).flatMap((m) =>
      m.kind === "rect" ? [m.box.h] : []
    );
    expect(Math.min(...hs.filter((h) => h > 0))).toBeGreaterThanOrEqual(3);
  });

  it("a two-row table becomes a two-bar chart through from_table, with the gap", () => {
    const md = [
      "Capacity by operator, 2025",
      "",
      "| Operator | Capacity |",
      "| --- | --- |",
      "| Large operator | USD 600,000 |",
      "| Small operator | USD 9,000 |",
    ].join("\n");
    let at = 0;
    const num = (id: string, written: string, value: number) => {
      const start = md.indexOf(written, at);
      at = start + written.length;
      return { ...n(id, value, written, { currency: "USD", period: "2025" }), start, end: at };
    };
    const numbers = [num("n1", "USD 600,000", 600000), num("n2", "USD 9,000", 9000)];
    const { book, sections } = designInputs([
      { sectionId: "market-size", title: "Capacity", markdown: md, numbers },
    ]);
    const tables = sections[0]!.parsedTables;
    const e = eligibility({
      section: "market-size",
      sectionIds: ["market-size"],
      tables,
      numbers: [...book.values()],
      sentences: [],
    });
    expect(e.tables[0]!.blocks).toContain("bar_ranked");
    const res = checkStoryboard({
      storyboard: {
        section: "market-size",
        slides: [
          panel({
            headline: "One operator dwarfs the other",
            blocks: [{ type: "bar_ranked", title: "Capacity", from_table: "t1" }],
            from: ["t1"],
          }),
        ],
        unused: [],
      },
      context: { section: "market-size", scope: scopeOf(book, "market-size"), tables },
      contentIds: ["p1", "t1"],
      layout: ctx,
    });
    const slide = res.slides[0]!;
    expect(slide.failures.filter((f) => f.check === "V5")).toEqual([]);
    const texts = slide.layout!.elements.flatMap((el) =>
      el.kind === "text" ? [el.runs.map((r) => r.text).join("")] : []
    );
    expect(texts).toContain("67×");
  });
});
