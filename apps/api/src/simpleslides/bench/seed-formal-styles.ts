/**
 * W3-B: the formal Styles the repo seeds (the design boards in ops/notes `inbox/style-boards/`, our own). Charter only
 * for now; Counsel and Mandate join it here.
 *
 * Charter, an advisory report: every page stands beside a full-height burgundy rail (W2-A's `rail` form) that carries
 * the deck's name, the page's section (its numeral and name), the page's hero figure and takeaway line when the
 * writer leads with them, and the deck's sections, the page's own lit. The title and the evidence stand on white. EB
 * Garamond titles and figures over Geist text; the cover is W2-C's `centred` variant on the burgundy ground.
 *
 * Its CSS colours and sets type; it never moves the frame (frame.ts FORM_GEOMETRY), never puts a margin or a border on
 * an icon (fit reads only an icon's padding) and never balances a block other than the title (pptx textFrame keys on
 * `balanced`).
 */
import type { SlideLookRecord } from "@simplesurface/shared";

/** The burgundy every Charter rail, cover and lead bar is in; its darker shade; its rose. */
const BURGUNDY = "#7A1E36";
const BURGUNDY_DEEP = "#5A1528";
const ROSE = "#E9B9C4";

const CHARTER: SlideLookRecord = {
  name: "Charter",
  when: "A burgundy rail beside white pages, Garamond titles over a clean sans: an advisory report. For board papers, recommendations and reviews read as a document, section by section.",
  tags: ["formal", "serif", "report", "board", "rail"],
  palette: {
    slides: {
      ground: "#FFFFFF",
      panel: "#F7EEF0",
      tint: "#F7EEF0",
      title: "#1E1A1C",
      ink: "#1E1A1C",
      body: "#57505A",
      muted: "#615A63",
      faint: "#6B6470",
      accent: BURGUNDY,
      accentInk: BURGUNDY,
      highlight: ROSE,
      bad: "#B0412E",
      rule: "#DCD8DA",
      grid: "#ECE8EA",
      seriesLead: BURGUNDY,
      seriesContext: "#4A4247",
      seriesTrack: "#ECE8EA",
      series2: "#A8566B",
      series3: "#9A8F94",
      darkGround: BURGUNDY,
      darkGroundTo: BURGUNDY,
      darkPanel: BURGUNDY_DEEP,
      darkTitle: "#FBF3EA",
      darkBody: "#F6E2E7",
      darkMuted: ROSE,
      darkFaint: ROSE,
      darkAccent: ROSE,
      darkRule: "#A8566B",
      darkSeriesLead: ROSE,
      // before-live-1 (F1): a chart's context marks on the burgundy at 3.67:1 (#A8566B was 2.04).
      darkSeriesContext: "#C98A99",
      darkSeriesTrack: BURGUNDY_DEEP,
    },
    // before-live-1 (F1): every series at least 3:1 on the white (the fifth, #C98A99, was 2.77; now 3.82).
    series: [BURGUNDY, "#4A4247", "#A8566B", "#9A8F94", "#B07085", "#2F2A2D"],
    // colour-gaps: series 2 on, on the burgundy: only light colours reach 3:1 there (the light series were 1.05 to
    // 2.66), so a light grey, the rose context, a grey, a sand and white.
    darkSeries: ["#D8D0D4", "#C98A99", "#ABA0A5", "#F4D9C6", "#FFFFFF"],
  },
  kit: {
    font: "Geist",
    title_font: "EB Garamond",
    // The label row, rail labels, nav and foot in Geist's tracked capitals (the board), at the 500 it ships as an extra.
    mono: "Geist",
    weights: [500],
    caps: "upper",
    // The rail heads its column with the section in Roman figures; charts and tables carry "Figure n" / "Table n".
    rail_numeral: "roman",
    figure_labels: true,
    label_row: { size: 11, tracking: 0.16 },
    title: { size: 40, weight: 500 },
    css: [
      // Titles and figures in the Garamond; the key phrase in italic burgundy.
      ".ss-title em{font-style:italic;font-weight:500;color:var(--accent)}",
      ".ss-ground-dark .ss-title em,.ss-cover .ss-title em{color:var(--d-accent)}",
      ".ss-hero-value,.ss-tile-value{font-family:var(--ss-font-title);font-weight:500;letter-spacing:-.01em}",
      ".ss-hero-value .ss-unit,.ss-hero-value .fig-u,.ss-tile-value .ss-unit,.ss-tile-value .fig-u{color:inherit}",
      ".ss-lede{font-family:var(--ss-font-title);font-size:22px;line-height:1.36}",
      // The rail: the section's numeral large in the Garamond, its name in rose italic, the takeaway set as a line.
      ".ss-rail-n{font-family:var(--ss-font-title);font-size:36px;font-weight:400;color:var(--d-title)}",
      ".ss-rail-q{font-family:var(--ss-font-title);font-style:italic;font-size:20px;color:var(--d-accent)}",
      ".ss-lift>.ss-takeaway{font-family:var(--ss-font-title);font-size:22px;line-height:1.3;color:var(--d-title)}",
      ".ss-lift .ss-hero-value{color:var(--d-title)}",
      ".ss-lift .ss-hero-label{color:var(--d-accent)}",
      ".ss-rail .ss-nav{font-size:12px;letter-spacing:0;color:var(--d-accent);border-top-color:var(--d-rule)}",
      ".ss-rail .ss-nav-i{border-bottom-color:var(--d-rule)}",
      ".ss-nav-i.ss-nav-on{color:var(--d-title);font-weight:600}",
      // Evidence on white: cards and tiles as ruled columns, not filled boxes.
      ".ss-card{background:transparent;border-top:0;border-left:1px solid var(--rule);padding:20px 22px}",
      ".ss-card.ss-accent{border-left-color:var(--accent)}",
      ".ss-card.ss-dark{background:var(--band);border-left:0;padding:20px 22px}",
      ".ss-tile{background:transparent;border-top:1px solid var(--rule)}",
      ".ss-tile.ss-accent{border-top-color:var(--accent)}",
      ".ss-tile.ss-accent .ss-tile-value{color:var(--accent)}",
      ".ss-panel{background:var(--tint);border-left:0;padding:16px 22px}",
      ".ss-kicker{letter-spacing:.16em}",
      ".ss-points>li::before{font-family:var(--ss-font-title);font-size:20px;letter-spacing:0;top:0}",
      // The figure and table lines: the word and number in italic burgundy Garamond, as the board's "Figure 2".
      ".ss-figlabel{font-family:var(--ss-font-title);font-style:italic;font-size:16px;line-height:20px;letter-spacing:0;color:var(--accent)}",
      // Tables: a heavy rule over the body, the focus row on the rose tint.
      ".ss-table th{letter-spacing:.14em;border-bottom:2px solid var(--title)}",
      ".ss-table tr.ss-focus td{background:var(--tint);color:var(--ink)}",
      ".ss-chip{border-color:var(--accent);color:var(--accent)}",
      ".ss-chip.ss-good{background:var(--accent);border-color:var(--accent);color:var(--ground)}",
      // Icons: burgundy line icons, no container.
      ".ss-icon{color:var(--accent)}",
      ".ss-ground-dark .ss-icon,.ss-lift .ss-icon{color:var(--d-accent)}",
    ].join("\n"),
  },
  forms: {
    all: { frame: "rail" },
    cover: { variant: "centred" },
    // fix-charter-charts (B): a hero page reads a hero-and-chart example shaped for the rail: the house one sets its hero
    // in a third of the column beside the chart, which runs wide in the rail's 840px (the 6 Dec walk lost its chart).
    hero: { example: "example-hero-exhibit-rail" },
  },
  picture_style:
    "Quiet documentary photography: daylight, deep burgundy and warm grey tones, no saturated colour, nothing staged.",
  density: "airy",
};

/** The formal Styles, by id, in the order the Bench lists them. */
export const SEED_FORMAL_STYLES: [string, SlideLookRecord][] = [["charter", CHARTER]];
