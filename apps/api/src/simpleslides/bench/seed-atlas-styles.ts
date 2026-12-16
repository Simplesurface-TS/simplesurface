/**
 * W3-A: the Atlas family the repo seeds (the design boards in ops/notes `inbox/style-boards/atlas`, `noir` and
 * `atlas-study`, our own). Atlas and Noir here; the family's other Styles have their own file.
 *
 * Atlas, a Swiss poster's report: white pages on a 12-column grid, heavy Archivo titles over IBM Plex Sans, labels and
 * the foot in IBM Plex Mono, one red. Every block is opened by a rule (a heavy rule over the lead, a hairline over the
 * rest), not filled; the label row's split rule (a heavy rule under the label, a hairline under the deck's name) heads
 * every page. The cover is W2-C's `poster` (a hairline grid, rule-topped labels, a red block holding the hero, the
 * title large and low). A page the writer sets on the dark ground stands on the red, as the board's section page does.
 *
 * Noir, Atlas at night: the same grid, faces and rules on a near-black ground in warm white, the red brighter; a dark
 * page stands on the red with black words, the poster's block. The same `poster` cover, on the black.
 *
 * Neither frames its pages (no rail, band or panel: the forms contract §8 gives both `default`), so `forms` holds only
 * the cover's variant: their pages are classed and laid out exactly as a Style with no forms (frame.ts pageForms), and
 * every house example draws in the house frame it is written for.
 *
 * Their CSS colours and sets type; it never moves the frame (frame.ts FORM_GEOMETRY), never puts a margin or a border
 * on an icon (fit reads only an icon's padding) and never balances a block other than the title (the placed PPTX keys
 * its text frames on `balanced`, pptx-placed.ts).
 */
import type { SlideLookRecord } from "@simplesurface/shared";

/** The width of the board's 4-of-12 column at the house body's 1152px (20px gaps): the label row's heavy rule. */
const LEAD_COL = 370;

/**
 * The CSS Atlas and Noir share (the board's type and rules), read through the frame's colour tokens: Noir differs only
 * in its colours, and in what its own lines add.
 */
const POSTER_CSS = [
  // The label row's split rule: a heavy rule over the label (the board's 4 of 12 columns), a hairline over the deck's
  // name, each word under its rule; no rule under the row. Paint only: the row keeps its height. A long deck name
  // ends in an ellipsis, as the house label does, never past the row.
  ".ss-labelrow{align-items:flex-start;border-bottom:0}",
  `.ss-lab{min-width:${LEAD_COL}px;border-top:3px solid var(--lead-rule);padding-top:5px;color:var(--title)}`,
  ".ss-marker{flex:1 1 0;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right;border-top:1px solid var(--title);padding-top:7px;color:var(--muted)}",
  ".ss-n{color:var(--title);margin-right:.8em}",
  // Titles heavy and tight in Archivo (44px, not the board's 46: a three-line title at 46 leaves the battery sample's
  // page 5 a body box too short, a fit round Classic does not have); the key phrase in the red.
  ".ss-title{letter-spacing:-.03em}",
  ".ss-title em{font-style:normal;font-weight:inherit;color:var(--accent-ink)}",
  // Figures in the title's Archivo 800, tight as the board's, the unit in the red. (At 900, or at -.05em, a house
  // example's 64px figure in a quarter of the row runs wide with its source mark: example-dark-turn's "GBP 6.40".)
  ".ss-hero-value{font-family:var(--ss-font-title);font-weight:800;letter-spacing:-.06em}",
  ".ss-tile-value{font-family:var(--ss-font-title);font-weight:800;letter-spacing:-.03em}",
  ".ss-points.ss-points-lg>li::before{font-family:var(--ss-font-title);font-weight:800;color:var(--accent-ink)}",
  ".ss-lede{color:var(--title)}",
  // Small labels in the mono's capitals, tracked (the label row stays in sentence case, as the board sets it).
  ".ss-kicker{text-transform:uppercase;letter-spacing:.1em}",
  ".ss-table th{text-transform:uppercase}",
  ".ss-chip{text-transform:uppercase;border-radius:0}",
  // In a dark card or on a dark page the good chip's fill is the dark accent, which these Styles set to the page's own
  // ground: its words take the red they stand on, not the ground (the house rule would draw them in the fill's colour).
  ".ss-dark .ss-chip.ss-good,.ss-ground-dark .ss-chip.ss-good{color:var(--band)}",
  // Blocks opened by a rule, not filled: a heavy rule in the ink, the lead's in the red.
  // The house padding kept: a card filled less reads as an unfinished page (example-cards-accent).
  ".ss-card{background:transparent;border-top:3px solid var(--title)}",
  ".ss-card.ss-accent{border-top-color:var(--accent)}",
  ".ss-card.ss-dark{background:var(--band);border-top:0;padding:18px 20px}",
  // On a page already on the red, a dark card takes the dark panel, not the red it stands on.
  ".ss-ground-dark .ss-card.ss-dark{background:var(--d-panel)}",
  ".ss-tile{background:transparent;border-top:3px solid var(--title);padding:14px 0 16px}",
  ".ss-tile.ss-accent{border-top-color:var(--accent)}",
  ".ss-tile.ss-accent .ss-tile-value{color:var(--accent-ink)}",
  ".ss-panel{border-left-color:var(--accent)}",
  ".ss-strip{border-top:1px solid var(--title)}",
  ".ss-rule{background:var(--title)}",
  // Tables: a heavy rule under the head, a hairline in the ink under each row, the focus row in the red.
  ".ss-table th{color:var(--title);border-bottom:3px solid var(--title)}",
  ".ss-table td{border-bottom-color:var(--rule)}",
  ".ss-table tr.ss-focus td{background:transparent;color:var(--accent-ink);font-weight:600}",
  // The foot: the mono's line under a hairline in the ink.
  ".ss-foot{border-top-color:var(--title)}",
  // Icons: line icons in the ink, no container; on the red, in the red's words.
  ".ss-icon{color:var(--title)}",
  ".ss-dark .ss-icon,.ss-ground-dark .ss-icon{color:var(--d-title)}",
];

const ATLAS_RED = "#E3221B";
const ATLAS_RED_INK = "#C81E17";
const ATLAS_INK = "#111111";

const ATLAS: SlideLookRecord = {
  name: "Atlas",
  when: "Heavy black titles on white with one red, every block opened by a rule, labels in a mono: a Swiss poster's report. For strategy papers, market reviews and board decks that make one point a page, boldly.",
  tags: ["bold", "grid", "sans", "red", "report"],
  palette: {
    slides: {
      ground: "#FFFFFF",
      panel: "#F4F4F2",
      tint: "#FBE4E2",
      title: ATLAS_INK,
      ink: ATLAS_INK,
      body: "#333333",
      muted: "#555555",
      faint: "#666666",
      accent: ATLAS_RED,
      accentInk: ATLAS_RED_INK,
      highlight: "#F2B300",
      bad: "#8E1712",
      rule: ATLAS_INK,
      grid: "#E2E2E2",
      seriesLead: ATLAS_RED,
      seriesContext: ATLAS_INK,
      seriesTrack: "#EDEDED",
      series2: "#8A8A8A",
      // before-live-1 (F1): #C9C9C9 was 1.66:1 on the white; the series' own grey, 6.90:1.
      series3: "#5A5A5A",
      // A page on the dark ground stands on the red, as the board's section page does; its words in white.
      darkGround: ATLAS_RED,
      darkGroundTo: ATLAS_RED,
      darkPanel: "#B81A14",
      darkTitle: "#FFFFFF",
      darkBody: "#FFFFFF",
      darkMuted: "#FFFFFF",
      darkFaint: "#FFFFFF",
      darkAccent: "#FFFFFF",
      darkRule: "#FFFFFF",
      darkSeriesLead: "#FFFFFF",
      darkSeriesContext: ATLAS_INK,
      darkSeriesTrack: "#B81A14",
    },
    // Every series at least 3:1 on the white, the ink and the red leading: the dark red is the Style's own "bad".
    series: [ATLAS_INK, ATLAS_RED, "#8A8A8A", "#8E1712", "#5A5A5A", "#E8605A"],
    // colour-gaps: series 2 on, on the red (light, then dark, so neighbours differ), each at least 3:1 there; the light
    // series were 1.35 to 1.98.
    darkSeries: [ATLAS_INK, "#FFC4BF", "#4A0906", "#E0E0E0", "#262626"],
    // before-live-1 (F1): every chart in these colours, not the house teal (Atlas frames no page, theme.ts drawnInLook).
    charts: "own",
  },
  kit: {
    font: "IBM Plex Sans",
    title_font: "Archivo",
    mono: "IBM Plex Mono",
    caps: "sentence",
    label_row: { size: 13, tracking: 0 },
    title: { size: 44, weight: 800 },
    css: [":root{--lead-rule:var(--title)}", ...POSTER_CSS].join("\n"),
  },
  forms: { cover: { variant: "poster" } },
  picture_style:
    "Crisp documentary photography: hard daylight, neutral greys with a single red accent, uncluttered city and industrial subjects.",
  density: "airy",
};

const NOIR_RED = "#FF3B2F";
const NOIR_RED_INK = "#FF5147";
const NOIR_BLACK = "#0E0E0E";
const NOIR_WHITE = "#F2F0EA";

const NOIR: SlideLookRecord = {
  name: "Noir",
  when: "Atlas at night: warm white Archivo titles on near-black, one bright red, rules and mono labels. For launches, keynotes and decks shown on a screen in a dark room, where one figure must land.",
  tags: ["dark", "bold", "grid", "sans", "red"],
  palette: {
    slides: {
      ground: NOIR_BLACK,
      panel: "#1A1A1A",
      tint: "#2B1311",
      title: NOIR_WHITE,
      ink: NOIR_WHITE,
      body: "#D6D3CB",
      muted: "#BDBAB2",
      faint: "#A3A099",
      accent: NOIR_RED,
      accentInk: NOIR_RED_INK,
      highlight: "#F2B300",
      bad: "#FF8A80",
      rule: "#3A3A3A",
      grid: "#2A2A2A",
      seriesLead: NOIR_RED,
      seriesContext: NOIR_WHITE,
      seriesTrack: "#262626",
      series2: "#8C8A84",
      series3: "#6E6C67",
      // A page on the dark ground stands on the red, the poster's block, with black words.
      darkGround: NOIR_RED,
      darkGroundTo: NOIR_RED,
      darkPanel: "#FF6A60",
      darkTitle: NOIR_BLACK,
      darkBody: NOIR_BLACK,
      darkMuted: NOIR_BLACK,
      darkFaint: NOIR_BLACK,
      darkAccent: NOIR_BLACK,
      darkRule: NOIR_BLACK,
      darkSeriesLead: NOIR_BLACK,
      darkSeriesContext: NOIR_WHITE,
      darkSeriesTrack: "#FF6A60",
    },
    // Every series at least 3:1 on the black (Noir draws its charts in its own colours).
    series: [NOIR_RED, NOIR_WHITE, "#8C8A84", "#BDBAB2", "#6E6C67", "#FF8A80"],
    // colour-gaps: series 2 on, on the red page (light, then dark), each at least 3:1 there; the greys and the pink
    // were 1.03 to 1.83.
    darkSeries: [NOIR_WHITE, "#5C0F0A", "#FFFFFF", "#3A3A3A", "#2B0806"],
  },
  kit: {
    font: "IBM Plex Sans",
    title_font: "Archivo",
    mono: "IBM Plex Mono",
    caps: "sentence",
    label_row: { size: 13, tracking: 0 },
    title: { size: 44, weight: 800 },
    css: [
      // The label's heavy rule in the red, as the board's.
      ":root{--lead-rule:var(--accent)}",
      ...POSTER_CSS,
      // The hero figure in the red, as the board's 41%.
      ".ss-hero-value{color:var(--accent)}",
    ].join("\n"),
  },
  forms: { cover: { variant: "poster" } },
  picture_style:
    "Night photography: deep blacks, street light and a single red, hard contrast, no pastel colour, nothing staged.",
  density: "airy",
};

/** The Atlas family's Styles this file seeds, by id, in the order the Bench lists them. */
export const SEED_ATLAS_STYLES: [string, SlideLookRecord][] = [
  ["atlas", ATLAS],
  ["noir", NOIR],
];
