/**
 * Two provable rules (G1 moved them here from the 17 Nov r3 defect tests): code prints the scale and currency a bare
 * table cell's column gives (deck B "2.88 heat pumps" for 2.88 million; deck A "207/kWh" for USD 207/kWh), and a source
 * line names a document or its publisher, never boilerplate or a bare domain ("osti.gov", "DISCLAIMER This report was
 * prepared…", "ehpa.org"). The material is the 17 Nov fixture deck's (fixtures/spread-decks.ts). No model, no spend.
 */
import { describe, expect, it } from "vitest";
import { readHeaderPeriod } from "@simplesurface/shared/report-numbers";
import type { Resolved } from "@simplesurface/shared/design";
import { readFacts, type Facts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import {
  assemblePage,
  domainAsName,
  isJunkName,
  printedText,
  sourceName,
  sourceNamesOf,
  unitsTwice,
  type Envelope,
} from "../assemble.js";
import { ENERGY_17NOV } from "./fixtures/spread-decks.js";

/** The heat pump sales table (P3) and the system costs (P2), as the 17 Nov job's kits held them. */
const facts = (): Facts => readFacts(ENERGY_17NOV.input);

/** The table cell a figure is (its row's label in its context), so a prose figure with the same numeral is not it. */
const cellOf = (f: Facts, written: string, row: string): string => {
  const hit = [...f.figures.values()].find(
    (x) => x.written === written && x.context.startsWith(`${row} · `)
  );
  if (!hit) throw new Error(`no cell ${written} in row ${row}`);
  return hit.key;
};

const page = (f: Facts, env: Partial<Envelope>, sources: string[]) =>
  assemblePage(
    { title: "A title", label: "Label", html: "", ...env },
    { facts: f, palette: paletteOf("classic"), rowTitle: "A title", sources }
  );

const seen = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
/** As a reader sees it: a unit set in its own span sits right after the numeral. */
const read = (html: string) => seen(html).replace(/ (\/|%)/g, "$1");

describe("a bare table cell prints its column's scale and currency", () => {
  it("a tile written {ref} + 'heat pumps' under 'Sales (million units)' reads 2.88 million heat pumps", () => {
    const f = facts();
    const n22 = cellOf(f, "2.88", "2025");
    const p = page(
      f,
      {
        html: `<div class="ss-col"><p class="ss-kicker">Latest recovery indicator</p><div class="ss-tile-value">{${n22}}<span class="ss-unit">heat pumps</span></div><p class="ss-tile-label">annual sales in 2025</p></div>`,
      },
      ["P3"]
    );
    expect(read(p.body)).toContain("2.88 million heat pumps");
    expect(unitsTwice(p.body)).toEqual([]);
  });

  it("'million' typed beside the cell is taken out and printed once", () => {
    const f = facts();
    const n22 = cellOf(f, "2.88", "2025");
    const p = page(f, { html: `<p>Sales reached {${n22}} million heat pumps in 2025.</p>` }, [
      "P3",
    ]);
    expect(read(p.body)).toContain("2.88 million heat pumps in 2025");
    expect(read(p.body)).not.toMatch(/million\s+million/);
  });

  it("a cell under '(2024$/kWh)' prints USD 207/kWh in the title and the sentences; a typed currency is not doubled", () => {
    const f = facts();
    const low = cellOf(f, "207", "2030 (low)");
    const base = cellOf(f, "334", "2024");
    const p = page(
      f,
      {
        title: `Lithium-ion system costs could fall <em>to {${low}}</em> by 2030 in the low case.`,
        html: `<p><b>The low case falls from {${base}} to {${low}}.</b></p><p>It reaches USD {${low}} in the low case.</p>`,
      },
      ["P2"]
    );
    expect(read(p.titleHtml)).toContain("USD 207/kWh");
    expect(read(p.body)).toContain("from USD 334/kWh to USD 207/kWh");
    expect(read(p.body)).toContain("reaches USD 207/kWh in the low case");
    expect(read(p.body)).not.toMatch(/USD\s+USD/);
  });

  it("the column chart's unit line names the currency and per-unit, not the price base as a period", () => {
    const f = facts();
    const refs = ["2024", "2030 (low)", "2030 (mid)", "2030 (high)"].map((row, i) =>
      cellOf(f, ["334", "207", "279", "354"][i]!, row)
    );
    const p = page(
      f,
      {
        html: `<div data-chart="c1" style="height:440px"></div>`,
        charts: [
          {
            id: "c1",
            type: "column",
            title: "Complete four-hour lithium-ion system cost",
            series: [
              {
                points: refs.map((ref, i) => ({
                  label: ["2024", "2030 low", "2030 mid", "2030 high"][i]!,
                  value: { ref },
                })),
              },
            ],
          },
        ],
      },
      ["P2"]
    );
    expect(seen(p.body)).toMatch(/USD per kWh/);
    expect(seen(p.body)).not.toMatch(/USD per kWh, 2024/);
  });

  it("the price base in a header is not the period; a year that is the figure's still is", () => {
    expect(readHeaderPeriod("4-hour system cost (2024$/kWh)")).toBeNull();
    expect(readHeaderPeriod("Cost (real 2023 prices)")).toBeNull();
    expect(readHeaderPeriod("Capex (2022 dollars)")).toBeNull();
    expect(readHeaderPeriod("Revenue 2024 (USD m)")).toMatchObject({ year: 2024 });
    expect(readHeaderPeriod("2024 USD bn")).toMatchObject({ year: 2024 });
    expect(readHeaderPeriod("FY2025 share (%)")).toMatchObject({ year: 2025 });
  });

  it("whatever code takes out as the figure's own words, it prints: a typed '%' and a typed 'EUR … bn' around cells", () => {
    const g = readFacts({
      title: "t",
      sources: [
        {
          id: "P1",
          title: "x",
          publisher: "EHPA",
          text: "| Country | Share (%) | Turnover (EUR bn) |\n| --- | --- | --- |\n| France | 28 | 4.1 |\n",
        },
      ],
    });
    const share = cellOf(g, "28%", "France");
    const eur = cellOf(g, "4.1", "France");
    const p = page(g, { html: `<p>France held {${share}}% of sales, worth EUR {${eur}} bn.</p>` }, [
      "P1",
    ]);
    expect(read(p.body)).toMatch(/France held 28% of sales, worth EUR 4\.1 billion ?\./);
    expect(unitsTwice(p.body)).toEqual([]);
  });

  it("a sum of bare cells prints its scale once; a growth or a ratio never takes its parts' words", () => {
    const g = readFacts({
      title: "t",
      sources: [
        {
          id: "P1",
          title: "x",
          publisher: "EHPA",
          text:
            "| Year | France sales (million units) | Italy sales (million units) |\n| --- | --- | --- |\n" +
            "| 2024 | 1.2 | 0.8 |\n| 2025 | 1.5 | 0.9 |\n",
        },
      ],
    });
    const fr24 = cellOf(g, "1.2", "2024");
    const fr25 = cellOf(g, "1.5", "2025");
    const it25 = cellOf(g, "0.9", "2025");
    const p = page(
      g,
      {
        html: `<p>Together {sum ${fr25} ${it25}} were sold in 2025.</p><p>French sales grew {growth ${fr24} ${fr25}} in 2025.</p><p>France sold {ratio ${fr25} ${it25}} as many as Italy.</p>`,
      },
      ["P1"]
    );
    const text = read(p.body);
    expect(text).toMatch(/Together 2\.4 million were sold/);
    expect(text).not.toMatch(/million\s+million/);
    expect(text).toMatch(/grew 25(?:\.0)?% in 2025/);
    expect(text).toMatch(/France sold 1\.7× as many/);
  });

  it("printedText leaves a figure that prints its own words as written", () => {
    const r = (text: string, measure: Resolved["measure"]): Resolved => ({
      kind: "ref",
      text,
      value: 1,
      measure,
      period: null,
      check: false,
      rate: false,
      decimals: 0,
      key: "P1:n1",
      refs: ["P1:n1"],
      prefix: "",
      suffix: "",
    });
    const m = { unit: null, currency: null, percent: false, scale: null };
    expect(printedText(r("2.9 million", { ...m, scale: "million" }))).toBe("2.9 million");
    expect(printedText(r("USD 279", { ...m, currency: "USD" }))).toBe("USD 279");
    expect(printedText(r("$4.2bn", { ...m, currency: "USD", scale: "billion" }))).toBe("$4.2bn");
    expect(printedText(r("150 GW", { ...m, unit: "GW" }))).toBe("150 GW");
    expect(printedText(r("1.2", "pp"))).toBe("1.2");
    expect(printedText(r("2.88", { ...m, scale: "million", unit: "units" }))).toBe("2.88 million");
    expect(printedText(r("207", { ...m, currency: "USD" }))).toBe("USD 207");
    expect(printedText(r("28", { ...m, percent: true }))).toBe("28%");
  });
});

describe("a source line names documents or publishers, never boilerplate or a bare domain", () => {
  /** The r3 citations on osti.gov and ehpa.org, as the job's kits hold them (title, address). */
  function cited(): Facts {
    return readFacts({
      title: "r3 sources",
      sources: [
        {
          id: "P1",
          title: "x",
          publisher: "",
          text: "Deployment reached 126.1 GW [9]. Integrators: Tesla held 15% [11]. Investment reached EUR 460 million [21]. Sales rose 9% [13].",
        },
      ],
      citations: [
        { n: 9, title: "osti.gov", url: "http://www.osti.gov/pages/servlets/purl/3011918" },
        {
          n: 11,
          title:
            "DISCLAIMER This report was prepared as an account of work sponsored by an agency of the United States Government. Neither the United States",
          url: "https://www.osti.gov/servlets/purl/3023305",
        },
        {
          n: 15,
          title:
            "Community Energy Storage Financing: Resources and structures under the Inflation Reduction Act (Technical Report) | OSTI.GOV",
          url: "https://www.osti.gov/biblio/2429427",
        },
        {
          n: 21,
          title: "Heatpumpmanufacturerinvestments",
          url: "https://www.ehpa.org/wp-content/uploads/2023/09/Planned-heat-pump-investments-in-Europe_up-to-2025_European-Heat-Pump-Association.pdf",
        },
        {
          n: 13,
          title:
            "Training for tomorrow: building Europe’s clean heating workforce  - European Heat Pump Association",
          url: "https://ehpa.org/news-and-resources/news/training-for-tomorrow-building-europes-clean-heating-workforce/",
        },
      ],
    });
  }

  const namesFor = (f: Facts, written: string) => {
    const ref = [...f.figures.values()].find((x) => x.written === written)!.key;
    return sourceNamesOf([ref], f);
  };

  it("a bare 'osti.gov' title is named by the site's own name", () => {
    expect(namesFor(cited(), "126.1")).toEqual(["OSTI"]);
  });

  it("a DISCLAIMER read as the title gives way to the publisher", () => {
    const names = namesFor(cited(), "15%");
    expect(names).toEqual(["OSTI"]);
    expect(names.join(" ")).not.toMatch(/DISCLAIMER|prepared as an account/i);
  });

  it("a slug title on ehpa.org reads as the cited file's own name, not 'ehpa.org'", () => {
    expect(namesFor(cited(), "EUR 460 million")).toEqual([
      "Planned heat pump investments in Europe up to 2025 (European Heat Pump Association)",
    ]);
  });

  it("a slug with no file name is named by the site name its sibling citations share", () => {
    const f = readFacts({
      title: "t",
      sources: [
        {
          id: "P1",
          title: "x",
          publisher: "",
          text: "Sales rose 9% [1]. Prices 12% [2]. Jobs 7% [3].",
        },
      ],
      citations: [
        { n: 1, title: "Heatpumpmarketdatafiles", url: "https://ehpa.org/market-data/" },
        {
          n: 2,
          title: "Heat pump sales up 9% in 2025 so far - European Heat Pump Association",
          url: "https://ehpa.org/news/heat-pump-sales-up/",
        },
        {
          n: 3,
          title: "Training for tomorrow - European Heat Pump Association",
          url: "https://ehpa.org/news/training/",
        },
      ],
    });
    expect(namesFor(f, "9%")).toEqual(["European Heat Pump Association"]);
  });

  it("a suffix only one title carries is not taken for the site's name (it may be a subtitle)", () => {
    const f = readFacts({
      title: "t",
      sources: [
        { id: "P1", title: "x", publisher: "", text: "Sales rose 9% [1]. Prices 12% [2]." },
      ],
      citations: [
        { n: 1, title: "Heatpumpmarketdatafiles", url: "https://ehpa.org/market-data/" },
        { n: 2, title: "Heat pumps in cold climates - A Review", url: "https://ehpa.org/review/" },
      ],
    });
    expect(namesFor(f, "9%")).toEqual(["EHPA"]);
  });

  it("a junk title with no address names nothing, so the source's publisher stands in (no empty line)", () => {
    const f = readFacts({
      title: "t",
      sources: [
        {
          id: "P1",
          title: "x",
          publisher: "Lawrence Berkeley National Laboratory",
          text: "Queues held 2,600 GW [1].",
        },
      ],
      citations: [
        {
          n: 1,
          title: "DISCLAIMER This report was prepared as an account of work sponsored by an agency",
        },
      ],
    });
    expect(namesFor(f, "2,600")).toEqual(["Lawrence Berkeley National Laboratory"]);
  });

  it("the rules, on their own", () => {
    expect(isJunkName("osti.gov")).toBe(true);
    expect(isJunkName("DISCLAIMER This report was prepared as an account of work")).toBe(true);
    expect(isJunkName("This website uses cookies to improve your experience")).toBe(true);
    expect(isJunkName("Copyright 2025 Example Ltd. All rights reserved")).toBe(true);
    expect(isJunkName(Array.from({ length: 31 }, () => "word").join(" "))).toBe(true);
    expect(isJunkName("Cost Projections for Utility-Scale Battery Storage: 2025 Update")).toBe(
      false
    );
    expect(isJunkName("Notices of proposed rulemaking in 2025")).toBe(false);
    // Real titles that start with a boilerplate word stay titles.
    expect(isJunkName("Cookie market in Europe 2025")).toBe(false);
    expect(isJunkName("Copyright reform in the EU")).toBe(false);
    expect(isJunkName("Privacy policy enforcement trends")).toBe(false);
    expect(isJunkName("Neither boom nor bust: storage in 2025")).toBe(false);
    expect(isJunkName("Privacy Policy")).toBe(true);
    expect(isJunkName("Cookie settings")).toBe(true);
    expect(domainAsName("osti.gov")).toBe("OSTI");
    expect(domainAsName("www.ehpa.org")).toBe("EHPA");
    expect(domainAsName("OSTI.GOV")).toBe("OSTI");
    expect(domainAsName("ons.gov.uk")).toBe("ONS");
    expect(domainAsName("modoenergy.com")).toBe("modoenergy.com");
    // Five letters or more is a word, not an acronym; a domain is kept as written.
    expect(domainAsName("apple.com")).toBe("apple.com");
    expect(domainAsName("Amazon.com")).toBe("Amazon.com");
    // Boilerplate with no host to fall back to names nothing (the line drops it), never the boilerplate.
    expect(sourceName("DISCLAIMER This report was prepared as an account of work")).toBe("");
    expect(sourceName("osti.gov")).toBe("OSTI");
    // A real title is untouched.
    expect(sourceName("Cost Projections for Utility-Scale Battery Storage: 2025 Update")).toBe(
      "Cost Projections for Utility-Scale Battery Storage: 2025 Update"
    );
  });
});

describe("a bare cell is a full number when the line above the table names a figure's scale (18 Nov deck B slide 8)", () => {
  // Moe's answer part, as the deck's peer table drew on it: the funding line above the table states "million" as each
  // figure's own word; the targets under "Target heat pumps per year" are full numbers. The slide read "500,000 million".
  const peers = (): Facts =>
    readFacts({
      title: "European residential heat pump market 2025–2030",
      sources: [
        {
          id: "P8",
          title: "Capacity options",
          publisher: "",
          text:
            "Panasonic is investing EUR 320 million, Aira EUR 300 million and Qvantum raised EUR 108 million [13][14][15].\n" +
            "| Peer | Funding | Target heat pumps per year |\n| --- | --- | --- |\n" +
            "| Panasonic | EUR 320 million | up to 1,400,000 |\n" +
            "| Aira | EUR 300 million | 500,000 |\n" +
            "| Qvantum | EUR 108 million | 50,000 |",
        },
      ],
      citations: [
        { n: 13, title: "Panasonic invests €320m into European Heat Pump Production" },
        { n: 14, title: "Aira Poland Factory Inauguration" },
        { n: 15, title: "Qvantum raises EUR 108 million" },
      ],
    });

  it("prints 500,000 and 50,000, never with a million", () => {
    const f = peers();
    const aira = cellOf(f, "500,000", "Aira");
    const qv = cellOf(f, "50,000", "Qvantum");
    const fund = cellOf(f, "EUR 300 million", "Aira");
    const p = page(
      f,
      {
        html: `<table class="ss-table"><tr><th>Peer</th><th>Funding</th><th class="ss-num">Target heat pumps per year</th></tr><tr><td>Aira</td><td>{${fund}}</td><td class="ss-num">{${aira}}</td></tr><tr><td>Qvantum</td><td>plant</td><td class="ss-num">{${qv}}</td></tr></table>`,
      },
      ["P8"]
    );
    const text = read(p.body);
    expect(text).toContain("500,000");
    expect(text).toContain("50,000");
    expect(text).toContain("EUR 300 million");
    expect(text).not.toMatch(/0,000 million/);
    expect(f.book.get(aira)?.measure.scale ?? null).toBeNull();
  });
});
