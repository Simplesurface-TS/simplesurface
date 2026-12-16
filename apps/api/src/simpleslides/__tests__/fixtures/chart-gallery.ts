/**
 * A deck with one page per chart kind simpleslides draws (no model): made-up figures in four short sources, each page a
 * kicker, one chart slot and a note. For the tests that open each native chart's workbook, and the shots of every kind.
 */
import type { FactsInput } from "../../../slide-maker/facts.js";
import { readFacts } from "../../../slide-maker/facts.js";
import { envOf } from "../../bench/sample-decks.js";
import { kitBytes, rebuildDeck, writtenDeck, type SlideKit } from "../../deck.js";

const SOURCES: FactsInput["sources"] = [
  {
    id: "S1",
    title: "Northwind annual report 2024",
    url: "https://example.com/northwind-2024",
    text:
      "Revenue was USD 4.2 billion in 2021, USD 5.1 billion in 2022, USD 6.3 billion in 2023 and USD 7.0 billion in 2024. " +
      "Operating profit was USD 120 million in 2023. Price rises added USD 35 million, volume added USD 18 million, " +
      "input costs took USD 22 million and wages took USD 9 million, leaving USD 142 million in 2024.",
  },
  {
    id: "S2",
    title: "Regional sales review",
    url: "https://example.com/regions",
    text: "By region, Asia holds 46% of sales, Europe 27%, North America 19% and the rest of the world 8%.",
  },
  {
    id: "S3",
    title: "Capacity additions",
    url: "https://example.com/capacity",
    text:
      "Solar added 210 GW in 2023 and 280 GW in 2024. Wind added 150 GW in 2023 and 170 GW in 2024. " +
      "Storage added 120 GW in 2023 and 160 GW in 2024.",
  },
  {
    id: "S4",
    title: "Peer research spending",
    url: "https://example.com/peers",
    text:
      "Alpha spends USD 12 million on research and earns a 14% margin. Beta spends USD 20 million and earns 18%. " +
      "Gamma spends USD 8 million and earns 9%. Delta spends USD 30 million and earns 22%. " +
      "Epsilon spends USD 16 million and earns 11%.",
  },
  {
    id: "S5",
    title: "Northwind revenue by line",
    url: "https://example.com/northwind-lines",
    text:
      "Cloud revenue was USD 120 million in 2021, USD 150 million in 2022, USD 190 million in 2023 and USD 240 million in 2024. " +
      "Licence revenue was USD 210 million in 2021, USD 200 million in 2022, USD 175 million in 2023 and USD 160 million in 2024. " +
      "Services revenue was USD 80 million in 2021, USD 90 million in 2022, USD 95 million in 2023 and USD 105 million in 2024. " +
      "The operating margin was 9% in 2021, 11% in 2022, 12.5% in 2023 and 14% in 2024.",
  },
];

export const GALLERY_KIT: SlideKit = {
  v: 1,
  input: { title: "Northwind: nine charts", sources: SOURCES },
  look: "classic",
  reader: "the board",
};

const page = (kicker: string, note: string, h: number) =>
  `<div class="ss-kicker">${kicker}</div><div data-chart="c1" style="height:${h}px"></div><p class="ss-note">${note}</p>`;

const p = (r: string) => ({ ref: `{${r}}` });
const years = ["2021", "2022", "2023", "2024"];
const revenue = ["USD 4.2 billion", "USD 5.1 billion", "USD 6.3 billion", "USD 7.0 billion"];

/** Each chart kind's page: its sources, its title and its chart. */
export const GALLERY: Record<string, ChartPage> = {
  column: {
    sources: ["S1"],
    title: "Revenue rose every year from 2021 to 2024",
    chart: {
      type: "column",
      title: "Revenue",
      series: [{ points: years.map((y, i) => ({ label: y, value: p(revenue[i]!) })) }],
      focus: "2024",
    },
  },
  bar_ranked: {
    sources: ["S2"],
    title: "Asia holds almost half of sales",
    chart: {
      type: "bar_ranked",
      title: "Share of sales by region",
      items: [
        { label: "Asia", value: p("46%") },
        { label: "Europe", value: p("27%") },
        { label: "North America", value: p("19%") },
        { label: "Rest of world", value: p("8%") },
      ],
      focus: "Asia",
    },
  },
  stacked: {
    sources: ["S3"],
    title: "Solar led the capacity added in both years",
    chart: {
      type: "stacked",
      title: "Capacity added",
      labels: ["2023", "2024"],
      series: [
        { name: "Solar", values: [p("210"), p("280")] },
        { name: "Wind", values: [p("150"), p("170")] },
        { name: "Storage", values: [p("120"), p("160")] },
      ],
    },
  },
  line: {
    sources: ["S1"],
    title: "Revenue grew by two thirds in three years",
    chart: {
      type: "line",
      title: "Revenue",
      series: [
        { name: "Revenue", points: years.map((y, i) => ({ label: y, value: p(revenue[i]!) })) },
      ],
    },
  },
  donut: {
    sources: ["S2"],
    title: "Asia and Europe make up most of sales",
    chart: {
      type: "donut",
      title: "Share of sales by region",
      parts: [
        { label: "Asia", value: p("46%") },
        { label: "Europe", value: p("27%") },
        { label: "North America", value: p("19%") },
        { label: "Rest of world", value: p("8%") },
      ],
      focus: "Asia",
    },
  },
  waterfall: {
    sources: ["S1"],
    title: "Price rises carried operating profit up",
    chart: {
      type: "waterfall",
      title: "Operating profit, 2023 to 2024",
      start: { label: "2023", value: p("USD 120 million") },
      steps: [
        { label: "Price", value: p("USD 35 million"), direction: "up" },
        { label: "Volume", value: p("USD 18 million"), direction: "up" },
        { label: "Input costs", value: p("USD 22 million"), direction: "down" },
        { label: "Wages", value: p("USD 9 million"), direction: "down" },
      ],
      end: { label: "2024", value: p("USD 142 million") },
    },
  },
  scatter: {
    sources: ["S4"],
    title: "Peers that spend more on research earn more",
    chart: {
      type: "scatter",
      title: "Research spending and margin",
      x_title: "Research spending",
      y_title: "Operating margin",
      items: [
        { label: "Alpha", x: p("USD 12 million"), y: p("14%") },
        { label: "Beta", x: p("USD 20 million"), y: p("18%") },
        { label: "Gamma", x: p("USD 8 million"), y: p("9%") },
        { label: "Delta", x: p("USD 30 million"), y: p("22%") },
        { label: "Epsilon", x: p("USD 16 million"), y: p("11%") },
      ],
      focus: "Delta",
    },
  },
  area: {
    sources: ["S5"],
    title: "Cloud grew to the largest line of revenue",
    chart: {
      type: "area",
      title: "Revenue by line",
      labels: years,
      series: [
        {
          name: "Licences",
          values: ["USD 210 million", "USD 200 million", "USD 175 million", "USD 160 million"].map(
            p
          ),
        },
        {
          name: "Services",
          values: ["USD 80 million", "USD 90 million", "USD 95 million", "USD 105 million"].map(p),
        },
        {
          name: "Cloud",
          values: ["USD 120 million", "USD 150 million", "USD 190 million", "USD 240 million"].map(
            p
          ),
        },
      ],
      focus: "Cloud",
    },
  },
  combo: {
    sources: ["S1", "S5"],
    title: "Revenue and margin rose together",
    chart: {
      type: "combo",
      title: "Revenue and operating margin",
      labels: years,
      bars: [{ name: "Revenue", values: revenue.map(p) }],
      line: { name: "Operating margin", values: ["9%", "11%", "12.5%", "14%"].map(p) },
    },
  },
};

/** A chart page: its sources, its title and its chart; its slot's height and width (px), and its ground. */
export type ChartPage = {
  sources: string[];
  title: string;
  chart: Record<string, unknown>;
  h?: number;
  w?: number;
  dark?: boolean;
};

/** A deck as rebuildDeck draws it from a kit: a cover, a page per chart in the pages' order, a Sources page. */
export function chartDeck(kit: SlideKit, pages: Record<string, ChartPage>) {
  const facts = readFacts(kit.input, kit.look);
  const written = writtenDeck({
    title: kit.input.title,
    theme: "classic",
    kitSha: kitBytes(kit).sha,
    cover: { id: "s_cover000", form: { sentence: null, date: "4 December 2026" } },
    pages: Object.entries(pages).map(([kind, g], i) => {
      const h = g.h ?? 340;
      const env = envOf(facts, {
        sources: g.sources,
        env: {
          title: g.title,
          ...(g.dark ? { ground: "dark" as const } : {}),
          html: page(
            g.title,
            `${/^[aeiou]/.test(kind) ? "An" : "A"} ${kind.replace("_", " ")} chart.`,
            h
          ),
          charts: [{ id: "c1", w: g.w ?? 1100, h, ...g.chart }],
        },
      });
      return {
        id: `s_${String(i + 10).padStart(8, "0")}`,
        env,
        row: { title: g.title, settled: g.title, sources: g.sources },
      };
    }),
    sourcesId: "s_sources0",
  });
  return rebuildDeck(written, kit);
}

/** The gallery deck as rebuildDeck draws it: a cover, a page per chart kind in GALLERY's order, a Sources page. */
export const galleryDeck = () => chartDeck(GALLERY_KIT, GALLERY);
