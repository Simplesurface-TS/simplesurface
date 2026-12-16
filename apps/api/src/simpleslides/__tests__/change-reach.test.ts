/**
 * chat-copy-1 (walk 8 Dec): what a slide change can do, said once; a writer's reason on its way to the card; a slide's
 * title read as it shows ("waits ." was code's space); new slides after one slide named once on the card.
 */
import { afterEach, describe, expect, it } from "vitest";
import { EMPTY_SNAPSHOT, setSnapshot, type Snapshot } from "../../moe-content/store.js";
import { CHANGE_REACH, forAnalyst } from "../change-reach.js";
import { titleText, wordsOf } from "../edit.js";
import { slidesSeen } from "../../document-agents/deck-edit.js";
import { jobText } from "../../routes/moe/artefact-read.js";

const withStore = (on: [string, unknown][]) => {
  const snap: Snapshot = {
    version: 7,
    values: new Map<string, unknown>(on),
    hashes: new Map(on.map(([k, v]) => [k, JSON.stringify(v)])),
  };
  setSnapshot(snap);
};
afterEach(() => setSnapshot(EMPTY_SNAPSHOT));

describe("forAnalyst: a writer's reason may go on the card only in the analyst's words", () => {
  it("the walk's reason (renderer, house kit, dark-ground) is kept off the card", () => {
    expect(
      forAnalyst(
        "The muted deep burgundy background for this slide must be set in the renderer, because the house kit exposes only a dark-ground class"
      )
    ).toBe(false);
  });

  it.each([
    ["a kit class name", "the ss-hero card has no red variant"],
    ["markup", 'it needs <div class="x"> on the page'],
    ["a figure token", "the figure {A1:n3} has no 2026 value"],
    ["a stylesheet word", "the CSS sets one background for every slide"],
    ["JSON", "the JSON has no field for a colour"],
    ["the dark ground", "only the dark ground is offered"],
    // As the Bench's own preview tests a word rule: a hyphen is a boundary.
    ["a hyphenated code word", "the background is CSS-only"],
    ["a word before a hyphen", "a renderer-side colour"],
  ])("%s is kept off the card", (_what, line) => {
    expect(forAnalyst(line)).toBe(false);
  });

  // review-1416 F1: other forms of the list's own words, and the writer's own envelope key.
  it.each([
    ["a plural (stylesheets)", "the stylesheets set one background for all slides"],
    ["a plural (renderers)", "renderers draw the background from the template"],
    ["a hyphen for a space (house-kit)", "the house-kit exposes one red"],
    ["a plural (dark grounds)", "the dark grounds of the Style are fixed"],
    ["the envelope's ground key", 'set "ground": "dark" to get a darker slide'],
    ["a hyphen for a space (class-name)", "the class-name ss_hero has no red"],
    ["rendering", "the rendering layer sets the colour"],
  ])("%s is kept off the card", (_what, line) => {
    expect(forAnalyst(line)).toBe(false);
  });

  it.each([
    "one slide can't have its own background colour, as colours come from the deck's Style",
    "the material has no 2026 figure for private label",
    "the sources give no price for diagnostic test kits",
    "the test kits are not priced in the material",
    "the classes of asset are not split in the sources",
    "code draws the footer from the sources the slide cites",
    "the asset class split is not in the material",
    "a dark background slide holds no table",
    "the material has no 2026 budget envelope",
    "no token price for 2025 in the sources",
    "the HTML email campaign figures are not in the material",
    "growth < 2% is not shown in any source",
  ])("in the analyst's words: %s", (line) => {
    expect(forAnalyst(line)).toBe(true);
  });

  it("the words are the Bench's (rule:slides.CODE_WORDS): a stored list replaces the default", () => {
    withStore([["rule:slides.CODE_WORDS", "burgundy"]]);
    expect(forAnalyst("a burgundy slide")).toBe(false);
    expect(forAnalyst("the renderer sets it")).toBe(true);
  });
});

describe("the one statement of what a slide change can do", () => {
  it("names what a change reaches, what it never does, and what the analyst can do instead", () => {
    expect(CHANGE_REACH.reach).toMatch(/words.*figures.*charts and tables/);
    expect(CHANGE_REACH.reach).toContain(
      "can't give one slide its own colours, fonts or background colour"
    );
    expect(CHANGE_REACH.reach).toContain("Style in the deck's header");
    expect(CHANGE_REACH.reach).toContain("dark background");
    // The analyst's words, never ours, in the statement both readers share.
    expect(forAnalyst(CHANGE_REACH.reach)).toBe(true);
    expect(forAnalyst(CHANGE_REACH.moe)).toBe(true);
  });
});

describe("titleText: a slide's title as it shows", () => {
  it("no space is put between two pieces that touch (walk 8 Dec, “waits .”)", () => {
    const title = "Outpatient demand <em>waits</em>.";
    expect(wordsOf({ title, html: "" }).join(" ")).toBe("Outpatient demand waits .");
    expect(titleText(title)).toBe("Outpatient demand waits.");
  });

  it("the writer's own spaces stay, a line break is a space, entities read, tokens kept", () => {
    expect(titleText("Prices <b>fell</b> {A1:n1}<br>in 2025 &amp; 2026 ")).toBe(
      "Prices fell {A1:n1} in 2025 & 2026"
    );
  });
});

describe("slidesSeen: new slides after one slide are named once, with their count", () => {
  const slides = [
    { paragraphs: ["NUH"] },
    { paragraphs: ["Demand rose"] },
    { paragraphs: ["Outpatient demand waits."] },
  ];
  it("two new slides after 3 read “Add 2 slides after 3”; one after 2 reads as before", () => {
    const seen = slidesSeen(
      {
        fileId: "f",
        changes: [
          { kind: "add", slide: 3, change: "A" },
          { kind: "add", slide: 2, change: "B" },
          { kind: "add", slide: 3, change: "C" },
          { slide: 2, change: "Shorter" },
        ],
      },
      slides,
      "NUH"
    );
    expect([...seen.entries()]).toEqual([
      [0, "Add 2 slides after 3 · “Outpatient demand waits.”"],
      [1, "Add a slide after 2 · “Demand rose”"],
      [2, "Add 2 slides after 3 · “Outpatient demand waits.”"],
      [3, "Slide 2 · “Demand rose”"],
    ]);
  });
});

describe("Moe's read of a change job keeps the writer's own reason, for Moe to say in the analyst's words", () => {
  const job = (outcome: unknown) =>
    jobText({
      id: "00000000-0000-4000-8000-0000000000aa",
      kind: "job",
      format: "pptx",
      status: "done",
      offerId: null,
      resultDocumentId: "00000000-0000-4000-8000-0000000000bb",
      detail: {
        title: "NUH",
        edited: {
          fileId: "00000000-0000-4000-8000-0000000000bb",
          line: "Slide 6 wasn't changed: that change can't be made on this slide, so it is as it was.",
          earlier: null,
          unchanged: true,
        },
        outcome,
      },
    } as never);

  it("the card's plain line, and the writer's words beside it for Moe", () => {
    const text = job({ notDone: [{ page: 6, why: "must be set in the renderer" }] });
    expect(text).toContain("that change can't be made on this slide");
    expect(text).toContain(
      "What the slide writer said it could not do, in its own words: slide 6: must be set in the renderer. Say it to the analyst in their words, never these"
    );
  });

  it.each([
    [undefined],
    [{}],
    [{ notDone: "x" }],
    [
      {
        notDone: [
          { page: "6", why: "x" },
          { page: 2, why: " " },
        ],
      },
    ],
  ])("nothing usable stored (%j): no line", (outcome) => {
    expect(job(outcome)).not.toContain("slide writer said");
  });
});
