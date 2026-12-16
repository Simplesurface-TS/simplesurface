/**
 * simpleslides pass 2, proved on the two decks made on staging on 16 Nov (fixtures/decks-2026-11-16.ts): half-empty
 * slides, the cover's source count, a chart's per-unit, labels and kickers that name nothing, and source names. No model,
 * no spend.
 */
import { describe, expect, it } from "vitest";
import { parseDocument } from "htmlparser2";
import { readFacts, type Facts, type FactsInput } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import {
  assemblePage,
  dropSetOf,
  sourceKeysOf,
  sourceName,
  sourceNamesOf,
  type Assembled,
  type Envelope,
} from "../assemble.js";
import { BODY_W, houseCss } from "../frame.js";
import { Measurer } from "../fit.js";
import { citedCount } from "../make.js";
import { checkLines, writePrompt } from "../words.js";
import { BOARD_WRITE } from "../bench/prompts.js";
import {
  A_CITATIONS,
  A_FOOTERS,
  A_PAGES,
  A_SOURCES,
  B_CITATIONS,
  B_FOOTERS,
  B_PAGES,
  B_SOURCES,
} from "./fixtures/decks-2026-11-16.js";

const factsOf = (sources: FactsInput["sources"], citations: FactsInput["citations"]): Facts =>
  readFacts({ title: "T", sources, citations });
const bFacts = () => factsOf(B_SOURCES, B_CITATIONS);
const aFacts = () => factsOf(A_SOURCES, A_CITATIONS);

type Page = { sources: readonly string[]; env: unknown };

/** A fixture page's envelope with its `{written}` placeholders as tokens and chart refs. */
function envOf(f: Facts, p: Page): Envelope {
  const ref = (w: string) => {
    const hit = [...f.figures.values()].find(
      (x) => p.sources.includes(x.sourceId) && x.written === w
    );
    if (!hit) throw new Error(`no figure "${w}"`);
    return hit.key;
  };
  let json = JSON.stringify(p.env);
  json = json.replace(/"\{([^{}"]+)\}"/g, (_, w: string) => `"${ref(w)}"`);
  json = json.replace(/\{([^{}"]+)\}/g, (_, w: string) => `{${ref(w)}}`);
  return JSON.parse(json) as Envelope;
}

const assemble = (f: Facts, p: Page, drop?: ReturnType<typeof dropSetOf>): Assembled => {
  const env = envOf(f, p);
  return assemblePage(
    env,
    { facts: f, palette: paletteOf("classic"), rowTitle: env.title, sources: p.sources },
    drop ? { drop } : {}
  );
};

const texts = (a: Assembled) => a.failures.map((x) => x.text);
const EMPTY = /with nothing to read in it/;

/** The stylesheet as staging had it on 16 Nov: no exhibit row grew into the box. */
const GROW_RULES =
  /\.ss-body>\.ss-row,\.ss-body>\.ss-grid-2,[^\n]*\n\.ss-col>\.ss-card,\.ss-col>\.ss-tile\{flex:1 0 auto\}\n/;
const stagingCss = () => houseCss(paletteOf("classic")).replace(GROW_RULES, "");

/** The band and the old fill of a fixture page's body under a stylesheet. */
function measured(css: string, f: Facts, p: Page, box: number) {
  const a = assemble(f, p);
  const doc = parseDocument(a.body, { decodeEntities: true });
  const m = new Measurer(css, "Geist");
  return { band: m.emptyBand(doc, BODY_W, box), height: m.bodyHeight(doc, BODY_W) };
}

describe("pass 2, item 1: half-empty slides", () => {
  it("the cause: the old measure was the words' height over the box, so B2 passed at 68% with a third of its box empty", () => {
    const f = bFacts();
    const b2 = assemble(f, B_PAGES.b2);
    expect(b2.fit.fill).toBe(0.68); // the old MIN_FILL was 0.65: B2 passed it
    // On the 16 Nov stylesheet the strip was pushed to the bottom and nothing grew: the band a reader saw was 168px.
    const before = measured(stagingCss(), f, B_PAGES.b2, b2.fit.box);
    expect(before.band).toBeGreaterThan(160);
    // B7 did fall under 65% (59%), but its fix round asked the model to "let the exhibit grow", which the kit could not
    // do: the sanitiser strips heights from painted boxes, and no class stretched.
    const b7 = assemble(f, B_PAGES.b7);
    expect(b7.fit.fill).toBe(0.59);
    expect(measured(stagingCss(), f, B_PAGES.b7, b7.fit.box).band).toBeGreaterThan(200);
  });

  it("the kit: the exhibit row grows to the strip, so its cards stretch and a hero stands as tall as the body", () => {
    const css = houseCss(paletteOf("classic"));
    expect(css).toContain(
      ".ss-body>.ss-row,.ss-body>.ss-grid-2,.ss-body>.ss-grid-3,.ss-body>.ss-grid-4,.ss-body>.ss-card,.ss-body>.ss-tile{flex:1 0 auto}"
    );
    expect(css).toContain(".ss-col>.ss-card,.ss-col>.ss-tile{flex:1 0 auto}");
    // The strip stays at the bottom; the hero centres what it holds in its full height.
    expect(css).toMatch(/\.ss-strip\{margin-top:auto/);
    expect(css).toMatch(/\.ss-hero\{display:flex;flex-direction:column;justify-content:center/);
  });

  it("the measure: the tallest band with nothing to read, as the browser lays the body out; B7 and B2 fire, the full pages pass", () => {
    const fb = bFacts();
    const b7 = assemble(fb, B_PAGES.b7);
    const b2 = assemble(fb, B_PAGES.b2);
    // Stretched cards close the white hole but not the band under their two lines: a fill is not content.
    expect(b7.fit.band).toBeGreaterThan(230);
    expect(texts(b7).filter((t) => EMPTY.test(t))).toHaveLength(1);
    // A hint for the reviewer (G1): never on its own a paid rewrite.
    expect(b7.failures.find((x) => EMPTY.test(x.text))!.soft).toBe("hint");
    expect(b2.fit.band).toBeGreaterThan(0.2 * b2.fit.box);
    expect(texts(b2).some((t) => EMPTY.test(t))).toBe(true);
    // B10 and B6 (a hero beside a chart) and A7 (a chart, then the strip) read full.
    for (const p of [
      assemble(fb, B_PAGES.b10),
      assemble(fb, B_PAGES.b6),
      assemble(aFacts(), A_PAGES.a7),
    ]) {
      expect(p.fit.band).toBeLessThanOrEqual(0.2 * p.fit.box);
      expect(texts(p).some((t) => EMPTY.test(t))).toBe(false);
    }
  });

  it("the fix round's sentence says what the kit does and what only content can do", () => {
    const b7 = assemble(bFacts(), B_PAGES.b7);
    const t = b7.failures.find((x) => EMPTY.test(x.text))!.text;
    expect(t).toMatch(/^The body leaves a band about \d+ px tall \(\d+% of its box\)/);
    expect(t).toContain("stretches the cards to the strip but only content fills them");
    expect(checkLines().too_empty).toContain("{{h}}");
  });

  it("WRITE: the model composes to fill, knowing the kit stretches and a fill is not content", () => {
    const w = writePrompt();
    expect(w).toContain("The house kit does the stretching");
    expect(w).toContain("never size a box yourself");
    expect(w).toContain("three cards of two lines each become three tall, mostly empty panels");
  });

  it("an empty band is soft: the last resort removes nothing for it", () => {
    const b7 = assemble(bFacts(), B_PAGES.b7);
    expect(b7.failures.every((x) => x.soft)).toBe(true);
    expect(dropSetOf(b7.failures).size).toBe(0);
    expect(assemble(bFacts(), B_PAGES.b7, dropSetOf(b7.failures)).body).toBe(b7.body);
  });
});

describe("pass 2, item 3: the cover counts the sources the pages show", () => {
  const names = (
    cites: readonly { n: number; title: string; url?: string }[],
    footers: readonly (readonly number[])[]
  ) =>
    footers.map((line) =>
      line.map((n) => {
        const c = cites.find((x) => x.n === n)!;
        return sourceName(c.title, c.url ? new URL(c.url).host.replace(/^www\./, "") : null);
      })
    );

  it("B: the footers name 9 distinct sources (the cover said 10: the outline's answer parts)", () => {
    expect(citedCount(names(B_CITATIONS, B_FOOTERS))).toBe(9);
  });

  it("A: 14, once slide 3's two-language name and slide 13's English one read as one source (the cover said 10)", () => {
    expect(citedCount(names(A_CITATIONS, A_FOOTERS))).toBe(14);
  });

  it("each page hands the names its source line shows, as the line shows them", () => {
    const b2 = assemble(bFacts(), B_PAGES.b2);
    expect(b2.sourceNames).toEqual([
      "Heat pump sales drop 21% in 2024, leading to thousands of European job losses - European Heat Pump Association",
      "Meeting 2030 Targets: Heat Pump Installation Scenarios in Italy",
      "Pump it down: why heat pump sales dropped in 2024 (EHPA 2025)",
    ]);
    expect(b2.source).toBe(`Sources: ${b2.sourceNames.join("; ")}.`);
  });
});

describe("pass 2, item 4: chart and label defects", () => {
  it("A7: the chart's unit line reads USD per kWh, not USD (two of its four figures were written with no /kWh)", () => {
    const a7 = assemble(aFacts(), A_PAGES.a7);
    expect(texts(a7)).toEqual([]);
    expect(a7.body).toContain("USD per kWh");
    expect(a7.body).not.toMatch(/>USD<\/text>/);
    // The strip's figures keep the unit the model wrote after them, as before.
    expect(a7.body).toMatch(/USD 334<\/span>\/kWh to <span[^>]*>USD 279<\/span>\/kWh/);
  });

  it("A7: a chart whose figures disagree on their unit gets none (never a wrong one)", () => {
    const f = factsOf(
      [
        {
          id: "P6",
          title: "x",
          publisher: "",
          text: "Costs were USD 334/kWh in 2024 [9]. Capacity reached USD 207/MWh in 2030 [9].",
        },
      ],
      A_CITATIONS
    );
    const env = {
      title: "T",
      html: '<div data-chart="c1" style="height:300px"></div>',
      charts: [
        {
          id: "c1",
          h: 300,
          type: "column",
          title: "Mixed",
          series: [
            {
              points: [
                { label: "2024", value: { ref: "P6:n1" } },
                { label: "2030", value: { ref: "P6:n2" } },
              ],
            },
          ],
        },
      ],
    };
    const a = assemblePage(env, {
      facts: f,
      palette: paletteOf("classic"),
      rowTitle: "T",
      sources: ["P6"],
    });
    expect(a.body).not.toContain("per kWh");
    expect(a.body).not.toContain("per MWh");
  });

  it("B6: a label that names nothing or ends in a qualifier, and plain counts with no unit, are hints for the reviewer; the chart is drawn", () => {
    const b6 = assemble(bFacts(), B_PAGES.b6);
    const t = texts(b6);
    expect(t).toContain(
      'chart c1: the label "Comparison baseline" names no period, place or case: say what the bar is ("H1 2024", "2030 mid case")'
    );
    expect(
      t.some((x) =>
        x.startsWith('chart c1: the label "H1 2025 · up to" ends with "up to", a qualifier')
      )
    ).toBe(true);
    expect(t.some((x) => x.startsWith("chart c1: its figures are plain counts"))).toBe(true);
    // All hints (G1): the chart's words, and (review M2) its one card stretched beside the chart with words in a fifth.
    // 28 Nov (3.5.8): its two bars name no gap, which the writer hears of (a check, not a hint).
    expect(
      b6.failures
        .filter((x) => !/no gap|names no gap|nothing on the slide names the gap/.test(x.text))
        .every((x) => x.soft === "hint")
    ).toBe(true);
    expect(
      b6.failures
        .filter((x) => /nothing on the slide names the gap/.test(x.text))
        .map((x) => x.soft)
    ).toEqual(["check"]);
    expect(b6.failures.filter((x) => /card stretched/.test(x.text)).map((x) => x.text)).toEqual([
      expect.stringMatching(/^A card stretched to the strip has words in only about \d+%/),
    ]);
    expect(b6.charts).toEqual(["c1"]);
    // A label that names its period passes, and so does a title that says what it counts.
    const fixed = assemble(bFacts(), {
      ...B_PAGES.b6,
      env: {
        ...B_PAGES.b6.env,
        charts: [
          {
            ...B_PAGES.b6.env.charts[0],
            title: "Heat pump sales, units sold",
            series: [
              {
                points: [
                  { label: "H1 2024", value: { ref: "{898,000}" } },
                  { label: "H1 2025", value: { ref: "{980,000}" } },
                ],
              },
            ],
            focus: "H1 2025",
          },
        ],
      },
    });
    // Its words pass; what is left is the card beside the chart, still mostly empty (review M2), and (28 Nov, 3.5.8) the
    // gap its two bars leave unnamed; and (fix-chart-density-2, item 4) a hint that its two bars make a thin chart.
    expect(fixed.failures.map((x) => x.text)).toEqual([
      expect.stringMatching(/^A card stretched to the strip/),
      expect.stringMatching(/^chart c1: its two bars compare .* names the gap between them/),
      expect.stringMatching(/^chart c1: a thin chart: it draws 2 values/),
    ]);
  });

  it("B10: a kicker that is only a qualifier is a hint for the reviewer; the last resort leaves it as written", () => {
    const f = bFacts();
    const b10 = assemble(f, B_PAGES.b10);
    expect(texts(b10)).toEqual([
      'A kicker reads "Nearly", a qualifier: a kicker names what the figure is ("Announced investment"); put "Nearly" with the figure, in its label or sentence',
    ]);
    expect(b10.body).toContain('<p class="ss-kicker">Nearly</p>');
    const kept = assemble(f, B_PAGES.b10, dropSetOf(b10.failures));
    expect(kept.body).toContain('<p class="ss-kicker">Nearly</p>');
    expect(kept.body).toContain("Announced manufacturing investment tallied by EHPA");
    expect(kept.charts).toEqual(["c1"]);
  });

  it("B2: a plain count alone at display size is a hint for the reviewer; a currency or a scale word is a unit", () => {
    const b2 = assemble(bFacts(), B_PAGES.b2);
    const bare = b2.failures.filter((x) => /plain count standing alone/.test(x.text));
    expect(bare.map((x) => x.text)).toEqual([
      'The value {P1:n3} (170,000) is a plain count standing alone at display size: write what it counts right after it, <span class="ss-unit">jobs</span>',
    ]);
    expect(bare[0]!.soft).toBe("hint");
    // Written with its noun, it passes.
    const fixed = assemble(bFacts(), {
      ...B_PAGES.b2,
      env: {
        ...B_PAGES.b2.env,
        html: B_PAGES.b2.env.html.replace(
          '<div class="ss-tile-value">{170,000}</div>',
          '<div class="ss-tile-value">{170,000}<span class="ss-unit">jobs</span></div>'
        ),
      },
    });
    expect(texts(fixed).some((t) => /plain count/.test(t))).toBe(false);
  });

  it("WRITE says why: kickers name the thing, labels name the bar, counts say what they count", () => {
    const w = writePrompt();
    expect(w).toContain('a kicker that says "Nearly" tells the reader nothing');
    expect(w).toContain('never "Comparison baseline"');
    expect(w).toContain('("Heat pump sales, units sold")');
  });
});

describe("pass 2, item 5: source names", () => {
  it("a file's name: its underscore separates the document from its publisher and year", () => {
    expect(sourceName("Pump it down: why heat pump sales dropped in 2024_EHPA 2025")).toBe(
      "Pump it down: why heat pump sales dropped in 2024 (EHPA 2025)"
    );
    expect(sourceName("heat_pump_market_report.pdf")).toBe("heat pump market report");
  });

  it("a run-together slug names its page's host when it is known, else stays as it is", () => {
    expect(sourceName("Heatpumpmanufacturerinvestments", "ehpa.org")).toBe("ehpa.org");
    expect(sourceName("Heatpumpmanufacturerinvestments")).toBe("Heatpumpmanufacturerinvestments");
    // The fixture's citation carries its URL, a file: the page's source line names the file (17 Nov r3), not the host.
    expect(assemble(bFacts(), B_PAGES.b10).source).toBe(
      "Source: Heat pump manufacturer investments."
    );
  });

  it("a title in two languages keeps the first; a name with an accent stays whole", () => {
    expect(
      sourceName(
        "Energy Transition and Expansion of Renewable Energies Transición energética y expansión de energías renovables"
      )
    ).toBe("Energy Transition and Expansion of Renewable Energies");
    expect(sourceName("Annual review of Nestlé and Danone results")).toBe(
      "Annual review of Nestlé and Danone results"
    );
    expect(sourceName("Rapport annuel 2024 Société Générale")).toBe(
      "Rapport annuel 2024 Société Générale"
    );
  });

  it("pass 1's names are untouched", () => {
    expect(
      sourceName(
        "Status and prospects of lithium iron phosphate manufacturing in the lithium battery industry | MRS Communications | Springer Nature Link"
      )
    ).toBe(
      "Status and prospects of lithium iron phosphate manufacturing in the lithium battery industry"
    );
    expect(sourceName("Search for All Records | OSTI.GOV")).toBe("OSTI");
    expect(
      sourceName("Heat pump sales up 9% in 2025 so far - European Heat Pump Association")
    ).toBe("Heat pump sales up 9% in 2025 so far - European Heat Pump Association");
  });
});

/** One chart of two figures from one source text: the review's probes. */
function oneChart(text: string, title = "Mixed", labels = ["2024", "2030"]) {
  const f = factsOf([{ id: "P6", title: "x", publisher: "", text }], [{ n: 1, title: "Report" }]);
  const env = {
    title: "T",
    html: '<div data-chart="c1" style="height:300px"></div>',
    charts: [
      {
        id: "c1",
        h: 300,
        type: "column",
        title,
        series: [
          {
            points: [
              { label: labels[0], value: { ref: "P6:n1" } },
              { label: labels[1], value: { ref: "P6:n2" } },
            ],
          },
        ],
      },
    ],
  };
  return assemblePage(env as unknown as Envelope, {
    facts: f,
    palette: paletteOf("classic"),
    rowTitle: "T",
    sources: ["P6"],
  });
}

describe("review of #1140", () => {
  it("H2: a count beside a GW figure from another sentence takes no unit; the chart's title must say what it counts", () => {
    const a = oneChart(
      "Installed capacity reached 45.2 GW in 2024 [1]. The pipeline holds 1,240 projects in 2030 [1]."
    );
    expect(a.body).not.toMatch(/>[^<]*GW[^<]*<\/text>/);
    expect(texts(a).some((t) => t.startsWith("chart c1: its figures are plain counts"))).toBe(true);
    expect(a.charts).toEqual(["c1"]);
  });

  it("H2: a unit code reads beside a per-unit it cannot is two measures: a finding for the fixer, and no 'USD per kWh'", () => {
    const a = oneChart(
      "Pack costs were USD 334/kWh in 2024 [1]. The subsidy was USD 207 per vehicle in 2030 [1]."
    );
    expect(a.body).not.toContain("per kWh");
    const mixed = a.failures.filter((x) => /count different things/.test(x.text));
    expect(mixed.map((x) => x.text)).toEqual([
      "chart c1: its figures count different things (per kWh, per vehicle): a chart shows one measure, so chart the figures that share a unit and say the others in words",
    ]);
    // 17 Nov r2: one measure per chart sends the page to every fix round, and never takes the chart out ("check").
    expect(mixed[0]!.soft).toBe("check");
  });

  it("H2: a unit-less figure stated in the same sentence as its unit still takes it (A7 stays USD per kWh)", () => {
    const a = oneChart("Costs fall from USD 334/kWh in 2024 to USD 279 in 2030 [1].");
    expect(a.body).toContain("USD per kWh");
  });

  it("M2: a chart beside two short cards stretched to its height is a soft finding; the look study's p9 is not", () => {
    const f = factsOf(
      [
        {
          id: "P6",
          title: "x",
          publisher: "",
          text: "Pack costs were USD 334/kWh in 2024 [1]. They fall to USD 279/kWh in 2030 [1].",
        },
      ],
      [{ n: 1, title: "Report" }]
    );
    const env = {
      title: "T",
      html:
        '<div class="ss-row"><div data-chart="c1"></div><div class="ss-col">' +
        '<div class="ss-card"><p class="ss-kicker">Cost</p><p><b>Costs fall.</b></p></div>' +
        '<div class="ss-card"><p class="ss-kicker">Why</p><p><b>Scale.</b></p></div></div></div>' +
        '<div class="ss-strip"><p class="ss-kicker">So what</p><p class="ss-lede"><b>Costs fall.</b></p></div>',
      charts: [
        {
          id: "c1",
          h: 330,
          type: "column",
          title: "Pack cost",
          series: [
            {
              points: [
                { label: "2024", value: { ref: "P6:n1" } },
                { label: "2030", value: { ref: "P6:n2" } },
              ],
            },
          ],
        },
      ],
    };
    const a = assemblePage(env as unknown as Envelope, {
      facts: f,
      palette: paletteOf("classic"),
      rowTitle: "T",
      sources: ["P6"],
    });
    // No band across the page is empty enough to fire (the review's 85px), but each card is mostly empty.
    expect(a.fit.band).toBeLessThan(0.2 * a.fit.box);
    expect(a.fit.hollow).toBeLessThan(0.5);
    const hollow = a.failures.filter((x) => /card stretched to the strip/.test(x.text));
    expect(hollow).toHaveLength(1);
    expect(hollow[0]!.soft).toBe("hint");
  });

  it("M3: 'Base case', 'Before', 'After' and 'Current' name their bars", () => {
    for (const [x, y] of [
      ["Base case", "High case"],
      ["Before", "After"],
      ["Current", "2030 target"],
    ]) {
      const a = oneChart("Capacity reached 45.2 GW in 2024 and 70.1 GW in 2030 [1].", "Capacity", [
        x!,
        y!,
      ]);
      expect(texts(a).filter((t) => /names no period/.test(t))).toEqual([]);
    }
  });

  it("M3: a count chart whose title names what it counts ('EV registrations by state') passes; 'Heat pump sales' does not", () => {
    const text = "Registrations reached 1,240 in 2024 and 2,310 in 2030 [1].";
    const counted = oneChart(text, "EV registrations by state");
    expect(texts(counted).filter((t) => /plain counts/.test(t))).toEqual([]);
    const sales = oneChart(text, "Heat pump sales");
    expect(texts(sales).some((t) => /plain counts/.test(t))).toBe(true);
  });

  it("cover: sources are counted by URL or title, not by the name shown; two slugs on one host stay two", () => {
    const f = factsOf(
      [
        {
          id: "P1",
          title: "x",
          publisher: "",
          text: "Investment reached EUR 7 billion in 2024 [1]. Jobs reached 170,000 in 2024 [2]. Sales fell 21% in 2024 [3].",
        },
      ],
      [
        { n: 1, title: "Heatpumpmanufacturerinvestments", url: "https://www.ehpa.org/a/" },
        { n: 2, title: "Heatpumpjobsandemployment", url: "https://www.ehpa.org/b/" },
        // The same page as [1], cited again under another title: one source.
        { n: 3, title: "Heat pump investment tracker", url: "https://www.ehpa.org/a" },
      ]
    );
    const refs = [...f.figures.keys()];
    expect(sourceKeysOf(refs, f)).toHaveLength(2);
    expect(citedCount([sourceKeysOf(refs, f)])).toBe(2);
    // On the line, the two slugs on ehpa.org say which is which.
    expect(sourceNamesOf(refs, f)).toEqual([
      "EHPA (Heatpumpmanufacturerinvestments)",
      "EHPA (Heatpumpjobsandemployment)",
    ]);
  });

  it("source names: a late Romance word does not cut an English title", () => {
    expect(
      sourceName(
        "Grid-scale storage deployment in Latin American markets including São Paulo de la Sierra"
      )
    ).toBe(
      "Grid-scale storage deployment in Latin American markets including São Paulo de la Sierra"
    );
  });
});

describe("pass 2, item 6: the decision slide (Bench content)", () => {
  it("WRITE: a recommendation for a decision-maker is the decision, with what to approve, what to hold and the gates", () => {
    // G2: these lines are the Board paper deck type's now, and its writer reads them in the WRITE prompt's slot.
    const w = BOARD_WRITE;
    expect(writePrompt()).toContain("{{deck_write}}");
    expect(w).toContain(
      "what to approve now, what to hold, and the gate or condition that releases each held step"
    );
    expect(w).toContain("A board reads the deck to decide");
  });
});
