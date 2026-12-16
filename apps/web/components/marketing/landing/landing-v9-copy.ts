/**
 * Signed-out landing v9 — the words of the founder-approved design (24 Nov 2026), source
 * `docs/design/landing-v9.html` on branch `design/landing-v9`.
 *
 * Production changes from the design file (each is listed in the PR that built this page):
 * - the "Concept for review…" banner is gone; an honest EXAMPLE_LABEL sits by the example work instead;
 * - wording softened where the product cannot back the design's claim yet (see the comments by each line).
 *
 * v9 names Moe, the product's agent, on the signed-out page. That reverses brief J (26 Oct) for this page
 * only, by the founder's approval of v9; pricing-copy.ts, landing-copy.ts and the page metadata still
 * keep the word out (lib/__tests__/preauth-moe-copy.test.ts).
 *
 * File formats are named by extension only (PPTX, DOCX, XLSX, PDF), never by office product.
 */

import { STARTING_BALANCE_LABEL, marketingStartCta } from "@/components/marketing/pricing-copy";

/** Shown by every piece of example work: the storyboard, the slide wall and the board. */
export const EXAMPLE_LABEL = "Example workspace. Figures are illustrative.";

export const HERO = {
  /** Rendered as "AI Workspace for" + a bold second line; the text is LANDING_POSITIONING.title. */
  titleLead: "AI Workspace for",
  titleBold: "Forward Deployed Analysts",
  askLabel: "Your question",
  askSend: "Ask",
  placeholder: "Public EV charging in Europe, 2026–2030, for a board",
  /** A shorter example where the full one would be cut off (≤520px). */
  placeholderShort: "EV charging in Europe to 2030",
} as const;

export const NAV = {
  pricing: "Pricing",
  docs: "Docs",
  signIn: "Sign in",
} as const;

export interface StoryBeat {
  label: string;
  /** Beat length in ms. */
  dur: number;
  /** Stage start times, in ms from the beat's start. */
  stages: readonly number[];
  line: string;
  value: string;
  /** Per stage (or one for all): the element the pointer names. */
  target: string | readonly string[];
  /** Per stage: what the right-hand panel shows. */
  doc: "doc" | "canvas" | "deck" | "word" | readonly ("doc" | "canvas" | "deck" | "word")[];
  /** Per stage: which panel a phone shows. */
  focus: "moe" | "doc" | readonly ("moe" | "doc")[];
}

export const STORYBOARD_LABEL = "How Simplesurface works, in eight steps";

export const STORY_BEATS: readonly StoryBeat[] = [
  {
    label: "Ask",
    dur: 4800,
    stages: [0, 1900, 2800, 3700],
    line: "Ask a question in plain words.",
    value: "Your AI assistant finds and reads the sources for you.",
    target: ["#composer", "#work", "#work", "#work"],
    doc: "doc",
    focus: "moe",
  },
  {
    label: "Check",
    dur: 4800,
    stages: [0, 1400],
    line: "Every fact shows where it came from.",
    value: "You can check any claim in one click.",
    target: ["#answer", "#cite-card"],
    doc: "doc",
    focus: "moe",
  },
  {
    label: "Keep",
    dur: 5400,
    stages: [0, 1000, 2000],
    line: "Keep good answers in one living document.",
    // Design: "Your report grows as you work…". House rule: a simpledoc is never called the report.
    value: "It grows as you work, sources and all.",
    target: ["#add-link", "#part2", "#part2"],
    doc: "doc",
    focus: ["moe", "doc", "doc"],
  },
  {
    label: "Canvas",
    dur: 5600,
    stages: [0, 1300, 2600],
    // Design: "Moe puts charts and pictures on the canvas." Moe places only pictures it drew itself.
    line: "Charts and pictures land on a visual board.",
    value: "You see the whole story at a glance.",
    target: ["#composer", "#b-chart", "#b-pic"],
    doc: "canvas",
    focus: ["moe", "doc", "doc"],
  },
  {
    label: "Agree",
    dur: 5600,
    stages: [0, 1300, 3600],
    line: "Agree the storyline before any slides.",
    // Design: "Nothing is built or charged until you say go." The chat turn that writes the storyline is charged.
    value: "No slides are built until you say go.",
    target: ["#composer", "#rows", "#signoff"],
    doc: "doc",
    focus: "moe",
  },
  {
    label: "Build",
    dur: 6000,
    stages: [0, 1200, 2800],
    line: "The AI builds the deck from your document.",
    // Design: "Every number on a slide can be checked." A slide figure does not open its quote yet; it is locked.
    value: "Figures come from their sources and are locked.",
    target: ["#running", "#slide-title", "#trace"],
    doc: ["doc", "deck", "deck"],
    focus: ["moe", "doc", "doc"],
  },
  {
    label: "Team",
    dur: 6400,
    stages: [0, 2000, 4000],
    line: "Work on it together, in one place.",
    value: "Everyone sees who is editing. No copies by email.",
    target: ["#checkout", "#team-line", "#invite"],
    doc: "deck",
    focus: "doc",
  },
  {
    label: "Files",
    dur: 6000,
    stages: [0, 1300, 2500, 3600],
    line: "Get real DOCX, XLSX and PPTX files.",
    value: "Hand over a file anyone can open.",
    target: ["#composer", "#docx-offer", "#docx-run", "#word-page"],
    doc: ["deck", "deck", "deck", "word"],
    focus: ["moe", "moe", "moe", "doc"],
  },
];

/** What the composer types, keyed by beat·stage (beat 1 stage 0 = 10). [text, ms to type]. */
export const STORY_TYPING: Readonly<Record<number, readonly [string, number]>> = {
  10: ["Where will Europe's public EV charging fall short by 2030? It's for a board paper.", 1600],
  40: ["Chart the five biggest markets.", 1100],
  50: ["Make slides from this for Thursday's board.", 1100],
  80: ["Save this as a DOCX for the board pack.", 1100],
};

export const STORY_CONTROLS = {
  pause: "Pause",
  play: "Play",
  replay: "Replay",
  pauseLabel: "Pause the storyboard",
  playLabel: "Play the storyboard",
  replayLabel: "Replay from the start",
  hoverHint: "Paused while you look",
} as const;

export const PHONE_NOTE =
  "On a phone you see one panel at a time. On a laptop, the assistant and your documents sit side by side.";

export const WALL = {
  heading: "A board deck, written from your sources.",
  body: "Turn your research into slides: tables, charts, bridges, timelines and a page for the decision. Every figure carries its source. Change any slide by asking the AI, or by hand. Then open it as a PPTX to fine-tune it, right in the app.",
  label: "Examples of slides",
  actions: ["▶ Present", "⇄ Open as PPTX", "↗ Share link", "↓ PDF"],
} as const;

export const BOARD = {
  heading: "From one source line to the boardroom.",
  // Design: "Every figure stays tied to the sentence it came from: while your team edits, when you share the deck,
  // and when someone opens it with no account." A shared deck shows its pages, not each figure's source.
  body: "Every figure starts from a line in a source. Edit the deck together, then share it as a link anyone can read with no account.",
  swipe: "Swipe the board →",
  label: "A deck from its source to its reader. On a phone, scroll sideways.",
  notes: [
    // Design: "Each figure is pinned to its line." A slide figure is locked to its source, not to a line.
    "Each figure starts from a source.",
    "One deck, edited together.",
    "Share it as a link.",
    "No account to read. Theirs to keep.",
  ],
  // Design: "Every figure opens to its source here too. No sign-up to read."
  readerLine: "No sign-up to read. Open it in Simplesurface to take your own copy.",
} as const;

export const PRICE = {
  heading: `${STARTING_BALANCE_LABEL} to begin.`,
  body: "Then pay for what you use, in US dollars. Every answer shows what it cost. No plans, no subscription.",
  laptopLead: "Sign up here in a minute.",
  laptopBody:
    "For the real work, open Simplesurface on a laptop: the assistant, your document and your deck sit side by side there. Your account will be there.",
} as const;

export function landingStartCta(): string {
  return marketingStartCta();
}
