/**
 * W3-A (w3a-2): two of the Atlas family's Styles the repo seeds, Cobalt and Ledger (the design boards in ops/notes
 * `inbox/style-boards/cobalt/` and `ledger/`, our own).
 *
 * Cobalt, a board paper in electric blue: Space Grotesk titles and figures over IBM Plex Sans, mono labels with a rule
 * over them. A key-figures page stands its lead figure in a full-height blue panel at the left, a hero page its figure
 * in the same panel at the right with the evidence (its chart) beside it (W2-A's `panel` form, the boards' slides 3 and
 * 4). Each of those types reads a Cobalt-only example that leads with the hero, so the panel is never empty and the
 * chart has the column to itself (the #1406 pattern). Every other page is in the house frame. The cover is W2-C's
 * `side` variant: the title on white, the hero and the contents in the blue panel.
 *
 * Ledger, a financial paper on cream: Archivo titles and figures over Source Serif 4, IBM Plex Mono capitals for the
 * labels, superscript sources with the numbered foot. Every page is in the house frame under a double-rule masthead,
 * a real element (kit.label_rule "double": two hairlines the PPTX draws as lines). The cover is W2-C's `masthead`
 * variant. Ledger's forms frame no page, so its charts stay in the house palette (F1 is a later PR).
 *
 * The CSS colours and sets type; it never moves a frame (frame.ts FORM_GEOMETRY), never puts a margin or a border on an
 * icon (fit reads only an icon's padding) and never balances a block other than the title (pptx textFrame keys on
 * `balanced`).
 */
import type { SlideExampleRecord, SlideLookRecord } from "@simplesurface/shared";

/** Cobalt's blue (its panel, its lead), the panel's deeper shade, its ink and its pale blue. */
const BLUE = "#1E3BFF";
const BLUE_DEEP = "#1631D9";
const NAVY = "#0A0F2C";
const PALE = "#DDE3FF";

const COBALT: SlideLookRecord = {
  name: "Cobalt",
  when: "Electric blue on white: a full-height blue panel holds the one figure a page rests on, bold grotesk titles over a plain sans, mono labels. For board papers and market reviews argued from a few numbers.",
  tags: ["bold", "sans", "panel", "board", "numbers"],
  palette: {
    slides: {
      ground: "#FFFFFF",
      panel: "#F3F5FB",
      tint: "#ECEFFF",
      title: NAVY,
      ink: NAVY,
      body: "#3B4160",
      muted: "#4C5272",
      faint: "#5A6080",
      accent: BLUE,
      accentInk: BLUE,
      highlight: PALE,
      bad: "#C2341B",
      rule: "#C9CEE0",
      grid: "#ECEEF5",
      seriesLead: BLUE,
      seriesContext: NAVY,
      seriesTrack: "#ECEEF5",
      // before-live-1 (F1): the series' third, at 3.45:1 on the white (#8C9BFF was 2.55).
      series2: "#6F80F5",
      series3: "#5A6080",
      darkGround: BLUE,
      darkGroundTo: BLUE,
      darkPanel: BLUE_DEEP,
      darkTitle: "#FFFFFF",
      darkBody: PALE,
      darkMuted: PALE,
      darkFaint: PALE,
      darkAccent: "#FFFFFF",
      darkRule: "#8C9BFF",
      darkSeriesLead: "#FFFFFF",
      // before-live-1 (F1): a chart's context marks on the blue at 3.58:1 (#8C9BFF was 2.64).
      darkSeriesContext: "#AEB9FF",
      darkSeriesTrack: BLUE_DEEP,
    },
    // Every series at least 3:1 on the white, the blue and the navy leading (review-1410 L2: the pale blues were 2.55
    // and 1.71).
    series: [BLUE, NAVY, "#6F80F5", "#5A6080", "#7C89C8", "#3B4160"],
    // colour-gaps: series 2 on, on the blue: only pale colours reach 3:1 there (the navy was 2.80, the rest 1.09 to
    // 2.01), so pale blues, greys and a cyan.
    darkSeries: ["#AEB9FF", "#E3E6F2", "#B5B9CC", "#D3DAFF", "#9FDDEE"],
  },
  kit: {
    font: "IBM Plex Sans",
    title_font: "Space Grotesk",
    mono: "IBM Plex Mono",
    // The board's mono labels are at 400 (Plex Mono ships it as an extra); the titles' 700 is embedded by its weight.
    weights: [400],
    caps: "sentence",
    label_row: { size: 13, tracking: 0 },
    title: { size: 44, weight: 700 },
    css: [
      // Titles and figures in the grotesk, tight; the key phrase in the blue.
      ".ss-title{letter-spacing:-.03em}",
      ".ss-title em{font-style:normal;color:var(--accent)}",
      ".ss-ground-dark .ss-title em,.ss-cover .ss-title em{color:var(--d-title)}",
      ".ss-hero-value,.ss-tile-value{font-family:var(--ss-font-title);font-weight:700;letter-spacing:-.05em}",
      ".ss-hero-value .ss-unit,.ss-hero-value .fig-u,.ss-tile-value .ss-unit,.ss-tile-value .fig-u{color:inherit}",
      // The label row: a rule over the mono words (the board), not under them.
      ".ss-labelrow{border-bottom-color:transparent;border-top:1px solid var(--title);font-weight:400}",
      ".ss-ground-dark .ss-labelrow{border-top-color:var(--d-title)}",
      ".ss-kicker{font-weight:400}",
      // The panel: the hero in white on the blue, its words in the pale blue; the sections in the pale blue, its own white.
      ".ss-lift .ss-hero-value{color:var(--d-title);font-size:88px;line-height:.86}",
      ".ss-lift .ss-hero-label,.ss-lift .ss-kicker{color:var(--d-body)}",
      ".ss-side .ss-nav{color:var(--d-body);font-weight:400}",
      ".ss-nav-i.ss-nav-on{color:var(--d-title);font-weight:500}",
      // Evidence: tiles ruled at the top, not filled; cards on the house panel (a writer's tint or dark kept) under a rule; the lead one in the blue.
      ".ss-tile{background:transparent;border-top:3px solid var(--title);padding:14px 0 0}",
      // A tile the writer tints or darkens keeps its fill, with the house padding.
      ".ss-tile.ss-tint{background:var(--tint);padding:18px 20px}",
      ".ss-tile.ss-dark{background:var(--band);padding:18px 20px}",
      ".ss-ground-dark .ss-tile.ss-dark{background:var(--d-panel)}",
      ".ss-tile.ss-accent{border-top-color:var(--accent)}",
      ".ss-tile.ss-accent .ss-tile-value{color:var(--accent)}",
      ".ss-card{border-top:3px solid var(--title)}",
      ".ss-card.ss-accent{border-top-color:var(--accent)}",
      ".ss-card.ss-dark{border-top:0;padding:20px 22px}",
      ".ss-panel{border-left-color:var(--accent)}",
      // Tables: a rule under the head, the focus row on the pale blue (its figures and marks keep their own ink).
      ".ss-table th{border-bottom:1px solid var(--title)}",
      ".ss-table tr.ss-focus td{background:var(--highlight);color:var(--ink)}",
      ".ss-chip{border-color:var(--accent);color:var(--accent)}",
      ".ss-chip.ss-good{background:var(--accent);border-color:var(--accent);color:var(--ground)}",
      // Icons: blue line icons, no container; white on the blue.
      ".ss-icon{color:var(--accent)}",
      ".ss-ground-dark .ss-icon,.ss-lift .ss-icon{color:var(--d-title)}",
    ].join("\n"),
  },
  forms: {
    // The boards' slide 3: the lead figure in the panel at the left, three measures beside it.
    key_figures: { frame: "panel", side: "left", example: "example-key-figures-panel" },
    // The boards' slide 4: the figure in the panel at the right, its chart at full width in the column beside it.
    hero: { frame: "panel", side: "right", example: "example-hero-exhibit-panel" },
    cover: { variant: "side" },
  },
  picture_style:
    "Crisp, bright documentary photography: clean daylight, cool whites and a single strong blue, nothing staged.",
  density: "airy",
};

/** Ledger's cream ground, its ink, its orange (a fill) and the orange's darker, text-safe shade. */
const CREAM = "#F3EFE6";
const INK = "#141414";
const ORANGE = "#FF5A1F";
const RUST = "#C2410C";

const LEDGER: SlideLookRecord = {
  name: "Ledger",
  when: "A financial paper on cream: a double-rule masthead, heavy grotesk titles and figures over a reading serif, mono capitals and numbered sources. For investment cases, results and reviews read closely.",
  tags: ["editorial", "serif", "paper", "finance", "masthead"],
  palette: {
    slides: {
      ground: CREAM,
      panel: "#EAE4D6",
      tint: "#FBD9C9",
      title: INK,
      ink: INK,
      body: "#3A3630",
      muted: "#4A453C",
      faint: "#5C574D",
      accent: RUST,
      accentInk: RUST,
      highlight: ORANGE,
      bad: "#B42318",
      rule: INK,
      grid: "#C9C2B3",
      seriesLead: RUST,
      seriesContext: INK,
      seriesTrack: "#E4DED2",
      // before-live-1 (F1): the series' darkened orange, not the board's (2.72:1 on the paper).
      series2: "#E0531A",
      series3: "#5C574D",
      darkGround: INK,
      darkGroundTo: INK,
      darkPanel: "#2A2723",
      darkTitle: CREAM,
      darkBody: "#E4DED2",
      darkMuted: "#C9C2B3",
      darkFaint: "#C9C2B3",
      darkAccent: ORANGE,
      darkRule: "#5C574D",
      darkSeriesLead: ORANGE,
      darkSeriesContext: "#C9C2B3",
      darkSeriesTrack: "#2A2723",
    },
    // Every series at least 3:1 on the paper, the rust and the ink leading: the board's orange (2.72) and the pale tan
    // (1.87) are darkened. Drawn in every chart (`charts: "own"`, below).
    series: [RUST, INK, "#E0531A", "#5C574D", "#A86A45", "#8A8274"],
    // colour-gaps: series 2 on, on the ink (the ink itself was 1.00, #5C574D 2.57). No orange beside the orange lead:
    // the third is a tan, not #E0531A.
    darkSeries: ["#C9C2B3", "#D9A77E", "#8A8274", "#A86A45", "#F3EFE6"],
    // before-live-1 (F1): every chart in these colours, not the house teal (Ledger frames no page, theme.ts drawnInLook).
    charts: "own",
  },
  kit: {
    font: "Source Serif 4",
    title_font: "Archivo",
    mono: "IBM Plex Mono",
    // The board's mono labels are at 400 (Plex Mono ships it as an extra); the titles' and figures' Archivo 800 is embedded by the title's weight.
    weights: [400],
    caps: "upper",
    label_row: { size: 12, tracking: 0.08 },
    title: { size: 44, weight: 800 },
    // The masthead: two hairlines under the label row, a real element (frame.ts MAST_RULE).
    label_rule: "double",
    css: [
      ".ss-title{letter-spacing:-.03em}",
      ".ss-title em{font-style:normal;color:var(--accent)}",
      ".ss-ground-dark .ss-title em,.ss-cover .ss-title em{color:var(--d-accent)}",
      ".ss-labelrow,.ss-foot{font-weight:400}",
      // Figures in the grotesk, heavy; the hero's unit in the rust (the board's bright orange is 2.7:1 on the paper).
      ".ss-hero-value{font-family:var(--ss-font-title);font-weight:800;letter-spacing:-.05em}",
      ".ss-tile-value{font-family:var(--ss-font-title);font-weight:800;letter-spacing:-.03em}",
      ".ss-hero-value .ss-unit,.ss-hero-value .fig-u{color:var(--accent)}",
      ".ss-tile-value .ss-unit,.ss-tile-value .fig-u{color:inherit}",
      ".ss-ground-dark .ss-hero-value .ss-unit,.ss-ground-dark .ss-hero-value .fig-u{color:var(--d-accent)}",
      // Kickers in the rust; notes in the serif's italic.
      ".ss-kicker{font-weight:400;color:var(--accent-ink)}",
      ".ss-note{font-style:italic}",
      // Evidence ruled: a heavy rule over each tile (unfilled) and each card (on the paper panel; a writer's tint or dark kept).
      ".ss-tile{background:transparent;border-top:3px solid var(--title);padding:12px 0 0}",
      // A tile the writer tints or darkens keeps its fill, with the house padding.
      ".ss-tile.ss-tint{background:var(--tint);padding:18px 20px}",
      ".ss-tile.ss-dark{background:var(--band);padding:18px 20px}",
      ".ss-ground-dark .ss-tile.ss-dark{background:var(--d-panel)}",
      ".ss-tile.ss-accent{border-top-color:var(--accent)}",
      ".ss-tile.ss-accent .ss-tile-value{color:var(--accent)}",
      ".ss-card{border-top:3px solid var(--title)}",
      ".ss-card.ss-accent{border-top-color:var(--accent)}",
      ".ss-card.ss-dark{border-top:0;padding:20px 22px}",
      ".ss-panel{border-left-color:var(--accent)}",
      // Tables: heavy rules over the head and under the last row, the focus row on the orange tint.
      ".ss-table th{border-top:3px solid var(--title);border-bottom:1px solid var(--title)}",
      ".ss-table tr:last-child td{border-bottom:3px solid var(--title)}",
      ".ss-table tr.ss-focus td{background:var(--tint);color:var(--ink)}",
      ".ss-chip{border-color:var(--title);color:var(--ink)}",
      ".ss-chip.ss-good{background:var(--highlight);border-color:var(--highlight);color:var(--ink)}",
      // Icons: ink line icons, no container; the orange on the dark.
      ".ss-icon{color:var(--accent)}",
      ".ss-ground-dark .ss-icon{color:var(--d-accent)}",
    ].join("\n"),
  },
  forms: { cover: { variant: "masthead" } },
  picture_style:
    "Sober editorial photography: warm paper-white light, ink-dark shadows and a single orange accent, nothing staged.",
  density: "dense",
};

/** Cobalt's and Ledger's Styles, by id, in the order the Bench lists them. */
export const SEED_COBALT_LEDGER_STYLES: [string, SlideLookRecord][] = [
  ["cobalt", COBALT],
  ["ledger", LEDGER],
];

/**
 * Cobalt's own examples (forms.<type>.example): each leads with the hero its panel stands, and names no deck type, so
 * no planner is offered it (examples.ts styleOnly). Their files are at their skill keys like every example's.
 */
const own = (
  name: string,
  type: "hero" | "key_figures",
  main: string,
  companions: string[]
): [string, SlideExampleRecord] => [
  `example-${name}`,
  {
    from: `skill:slides/example-${name}/SKILL.md`,
    pieces: { main, companions },
    sections: [],
    deck_types: [],
    type,
    subject: "uk-ev-forecourt",
  },
];
export const COBALT_HERO_EXAMPLE = own("hero-exhibit-panel", "hero", "hero", ["line", "notes"]);
export const COBALT_KEY_FIGURES_EXAMPLE = own("key-figures-panel", "key_figures", "tiles", [
  "notes",
]);
