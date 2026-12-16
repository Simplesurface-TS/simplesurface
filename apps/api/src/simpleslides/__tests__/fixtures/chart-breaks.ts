/**
 * Chart pages that break a drawer if it gets them wrong (review-1383): a line below zero over quarters, a years line
 * with a gap on the dark ground, two bars in a tall slot, bars below zero on the dark ground, scatters whose measures
 * differ in scale or unit, a bubble sized by counts and one with a negative size. Made-up figures, no model.
 */
import type { FactsInput } from "../../../slide-maker/facts.js";
import type { SlideKit } from "../../deck.js";
import { chartDeck, type ChartPage } from "./chart-gallery.js";

const SOURCES: FactsInput["sources"] = [
  {
    id: "S1",
    title: "Quarterly index",
    url: "https://example.com/q",
    text:
      "Net income was USD 12 million in Q1 2024, USD -4 million in Q2 2024, USD 9 million in Q3 2024 and USD 15 million in Q4 2024. " +
      "Peers earned USD 10 million in Q1 2024, USD 6 million in Q2 2024, USD 3 million in Q3 2024 and USD 8 million in Q4 2024.",
  },
  {
    id: "S2",
    title: "Two plants",
    url: "https://example.com/p",
    text: "Plant A made 420 tonnes and Plant B made 210 tonnes.",
  },
  {
    id: "S3",
    title: "Margins",
    url: "https://example.com/m",
    text:
      "North made a margin of 12%, South a margin of -6%, East 4% and West -2%. " +
      "Sales were USD 4.2 billion in 2020, USD 5.0 billion in 2022, USD 5.5 billion in 2023 and USD 7.1 billion in 2030.",
  },
  {
    id: "S4",
    title: "Peers",
    url: "https://example.com/pe",
    text:
      "Alpha spends USD 12 million on research, earns a 14% margin and has 300 staff. " +
      "Beta spends USD 20 million, earns -3% and has 450 staff. " +
      "Gamma spends USD 8 million, earns 9% and has 120 staff. " +
      "Delta spends USD 30 million, earns 22% and has 900 staff. " +
      "Epsilon spends USD 16 million and earns 11%. Its cash flow was USD -2 million, Alpha's USD 5 million, Gamma's USD 3 million and Delta's USD 9 million.",
  },
  {
    id: "S5",
    title: "Peer plants",
    url: "https://example.com/pp",
    text:
      "Alpha spends USD 12 million and runs 3.1 GW of plants. Beta spends USD 20 million and runs 4.5 GW. " +
      "Gamma spends USD 8 million and runs 1.2 GW. Delta spends USD 30 million and runs 6.8 GW.",
  },
];

export const BREAK_KIT: SlideKit = {
  v: 1,
  input: { title: "Break deck", sources: SOURCES },
  look: "classic",
  reader: "the board",
};

const p = (r: string) => ({ ref: `{${r}}` });
const q = ["Q1 2024", "Q2 2024", "Q3 2024", "Q4 2024"];
const margins = (focus?: string) => ({
  type: "bar_ranked",
  title: "Margin",
  items: [
    { label: "North", value: p("12%") },
    { label: "East", value: p("4%") },
    { label: "West", value: p("-2%") },
    { label: "South", value: p("-6%") },
  ],
  ...(focus ? { focus } : {}),
});
const sales = [
  { label: "2020", value: p("USD 4.2 billion") },
  { label: "2022", value: p("USD 5.0 billion") },
  { label: "2023", value: p("USD 5.5 billion") },
  { label: "2030", value: p("USD 7.1 billion") },
];
const peers = (y: (i: number) => unknown, size?: (i: number) => unknown) =>
  ["Alpha", "Beta", "Gamma", "Delta"].map((label, i) => ({
    label,
    x: p(["USD 12 million", "USD 20 million", "USD 8 million", "USD 30 million"][i]!),
    y: y(i),
    ...(size ? { size: size(i) } : {}),
  }));
const staff = (i: number) => p(["300", "450", "120", "900"][i]!);
const margin = (i: number) => p(["14%", "-3%", "9%", "22%"][i]!);

export const BREAKS: Record<string, ChartPage> = {
  line_multi_neg: {
    sources: ["S1"],
    title: "The index fell below zero in the second quarter",
    h: 340,
    chart: {
      type: "line",
      title: "Net income",
      series: [
        {
          name: "Index",
          points: q.map((l, i) => ({
            label: l,
            value: p(["USD 12 million", "USD -4 million", "USD 9 million", "USD 15 million"][i]!),
          })),
        },
        {
          name: "Peers",
          points: q.map((l, i) => ({
            label: l,
            value: p(["USD 10 million", "USD 6 million", "USD 3 million", "USD 8 million"][i]!),
          })),
        },
      ],
      focus: "Index",
    },
  },
  line_years_gap_dark: {
    sources: ["S3"],
    title: "Sales rise to 2030",
    h: 340,
    dark: true,
    chart: { type: "line", title: "Sales", series: [{ name: "Sales", points: sales }] },
  },
  bars_two_tall: {
    sources: ["S2"],
    title: "Plant A made twice what Plant B made",
    h: 560,
    chart: {
      type: "bar_ranked",
      title: "Output",
      items: [
        { label: "Plant A", value: p("420") },
        { label: "Plant B", value: p("210") },
      ],
      focus: "Plant A",
    },
  },
  bars_neg_dark: {
    sources: ["S3"],
    title: "Two regions lost money",
    h: 300,
    dark: true,
    chart: margins("South"),
  },
  scatter_bubble: {
    sources: ["S4"],
    title: "Bigger peers spend more",
    h: 360,
    chart: {
      type: "scatter",
      title: "Research and margin",
      x_title: "Research spending",
      y_title: "Operating margin",
      items: peers(margin, staff),
      focus: "Beta",
    },
  },
  scatter_neg_bubble: {
    sources: ["S4"],
    title: "A negative size",
    h: 360,
    chart: {
      type: "scatter",
      title: "Research and margin",
      x_title: "Research spending",
      y_title: "Operating margin",
      items: [
        { label: "Alpha", x: p("USD 12 million"), y: p("14%"), size: p("USD 5 million") },
        { label: "Gamma", x: p("USD 8 million"), y: p("9%"), size: p("USD 3 million") },
        { label: "Delta", x: p("USD 30 million"), y: p("22%"), size: p("USD 9 million") },
        { label: "Epsilon", x: p("USD 16 million"), y: p("11%"), size: p("USD -2 million") },
      ],
    },
  },
  scatter_staff_y: {
    sources: ["S4"],
    title: "Bigger research budgets, bigger teams",
    h: 360,
    chart: {
      type: "scatter",
      title: "Research and staff",
      x_title: "Research spending",
      y_title: "Staff",
      items: peers(staff),
      focus: "Delta",
    },
  },
  scatter_mixed_x: {
    sources: ["S4"],
    title: "Mixed x measure",
    h: 360,
    chart: {
      type: "scatter",
      title: "Mixed",
      x_title: "Spending",
      y_title: "Margin",
      items: [
        { label: "Alpha", x: p("USD 12 million"), y: p("14%") },
        { label: "Gamma", x: p("300"), y: p("9%") },
        { label: "Delta", x: p("USD 30 million"), y: p("22%") },
        { label: "Beta", x: p("USD 20 million"), y: p("-3%") },
      ],
    },
  },
  scatter_gw_y: {
    sources: ["S5"],
    title: "Bigger research budgets, more plants",
    h: 360,
    chart: {
      type: "scatter",
      title: "Research and plants",
      x_title: "Research spending",
      y_title: "Plants run",
      items: peers((i) => p(["3.1", "4.5", "1.2", "6.8"][i]!)),
    },
  },
  scatter_titled: {
    sources: ["S5"],
    title: "An axis title that already says its unit",
    h: 360,
    chart: {
      type: "scatter",
      title: "Research and plants",
      x_title: "Research spending (USD million)",
      y_title: "Plants run (GW)",
      items: peers((i) => p(["3.1", "4.5", "1.2", "6.8"][i]!)),
    },
  },
};

/** The break deck as rebuildDeck draws it: a cover, a page per break in BREAKS' order, a Sources page. */
export const breakDeck = (kit: SlideKit = BREAK_KIT) => chartDeck(kit, BREAKS);
