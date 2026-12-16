/**
 * What the analyst signs off is what gets built (sprint B, item 3; tester trace 10 Nov, claim 2: all nine titles the
 * tester edited on the card were changed at build, without a word). A title is built as written when it fits the slide
 * wrapped; a title that can't be (too long even wrapped, or a figure its row's material doesn't give) says so on the
 * card before Make, and the result names the slide. Fake model, no network.
 */
import { describe, expect, it } from "vitest";
import { SLIDE_THEME_KEY } from "@simplesurface/shared/design";
import { snapshotOf } from "../../moe-content/cache.js";
import { withContentScope } from "../../moe-content/store.js";
import { rowNote } from "../../document-agents/row-material.js";
import { readFacts, type FactsInput } from "../facts.js";
import { checkDesign } from "../checks.js";
import { headlineFor, makeSlides, titleNote } from "../make.js";
import { headlineFits, titleProblems } from "../repair.js";
import { fakeModel, outlineFor, sampleFacts } from "./fake-model.js";

/** The tester's nine signed-off titles (offer 1e5b385d, `kept` v4). */
const TESTER = [
  "Democrats took both chambers, with at least 54 Senate seats and 250 in the House, but not every policy lever.",
  "Tariffs are the direct line to Indian earnings: the rate that applies is an additional 10%, not the 18% headline.",
  "Cheaper global money is not guaranteed: the Fed holds at 3¾–4% and the RBI has raised its repo rate to 5.50%.",
  "Foreign money came back, with ₹14,767.73 crore of net equity buying reported in a day, but Brent near $98 keeps the relief fragile.",
  "Indian IT is squeezed: global IT spending heads to $7.35 trillion while a proposed H-1B fee stands at $103,265.",
  "History offers no midterm trade: Nifty returned 10.1% in the six months after 2018 and -0.8% after 2022.",
  "All 16 sectors rallied in election week, but banks, exporters and IT will not share the gains equally.",
  "Six months to May 2027: consolidation is the base case after an 8.6% rally.",
  "Twelve months to November 2027: earnings must validate the relief; Citi's 28,000 target for December 2027 implies 11.8% upside.",
];

const input = (sources: Record<string, string>): FactsInput => ({
  title: "Facts",
  sources: Object.entries(sources).map(([id, text]) => ({
    id,
    title: `Source ${id}`,
    url: `https://example.com/${id}`,
    text,
  })),
});

describe("a signed-off title is built as written when it fits the slide", () => {
  const facts = readFacts(input({ X1: "## X\n\nNothing with a figure." }));

  it("the tester's nine titles: every one that fits two lines is kept word for word (job 1cd99503 cut seven at 18 words)", () => {
    const kept = TESTER.filter((t) => headlineFits(t, facts));
    // Seven of the nine were over 18 words; most fit the slide's two lines as written.
    expect(kept.length).toBeGreaterThanOrEqual(7);
    for (const t of kept) expect(headlineFor(t, undefined, facts)).toBe(t);
  });

  it("only a title too long even wrapped is shortened, and what is left fits", () => {
    const long = `${TESTER[3]} ${TESTER[4]}`;
    expect(headlineFits(long, facts)).toBe(false);
    const built = headlineFor(long, undefined, facts);
    expect(built).not.toBe(long);
    expect(headlineFits(built, facts)).toBe(true);
    expect(long.startsWith(built.replace(/[.,;:]$/, ""))).toBe(true);
  });
});

describe("fit is measured as the layout draws the headline, in the deck's own font (review of #1076)", () => {
  const facts = readFacts(input({ X1: "## X\n\nNothing with a figure." }));
  const fence = "`".repeat(3);
  // One content version per font: the theme is read once per version.
  const VERSION: Record<string, number> = { Georgia: 71, Arial: 72 };
  const inFont = <T>(font: string, fn: () => T): T =>
    withContentScope(
      {
        snap: snapshotOf(VERSION[font]!, {
          [SLIDE_THEME_KEY]: {
            v: [
              "# Theme",
              "",
              "## Theme",
              "",
              `${fence}json`,
              `{ "font": "${font}" }`,
              fence,
              "",
            ].join("\n"),
            base: null,
          },
        }),
        drafts: null,
        draftOf: null,
      },
      fn
    );
  /** The layout's own verdict on a real slide with this headline: no V6 overflow on it. */
  const laidOut = (headline: string) => {
    const d = checkDesign(
      {
        skeleton: "panel",
        headline,
        takeaways: [
          { lead: "First", text: "The first reason holds." },
          { lead: "Second", text: "The second reason holds too." },
        ],
        blocks: [
          {
            type: "points",
            title: "Points",
            items: [
              { icon: "target", heading: "One", text: "One point." },
              { icon: "target", heading: "Two", text: "Two points." },
            ],
          },
        ],
        from: [],
      },
      facts,
      { section: "", page: null, summary: false }
    );
    return (
      "check" in d &&
      !!d.check &&
      !d.check.failures.some((f) => f.check === "V6" && /^Headline/.test(f.reason))
    );
  };
  const base =
    "Heat pump installations in the residential segment grew fastest where state rebates covered most of the upfront cost while installer capacity and grid upgrades lagged behind demand across northern regions in winter months";
  const growing = base.split(" ").map((_, i, w) => w.slice(0, i + 1).join(" "));

  it("in Georgia, headlineFits agrees with the slide's own layout on every length, and differs from Arial somewhere", () => {
    const georgia = inFont("Georgia", () =>
      growing.map((t) => [headlineFits(t, facts), laidOut(t)])
    );
    for (const [fits, layout] of georgia) expect(fits).toBe(layout);
    // The reviewer's case: 20 words that Arial sets in two lines and Georgia in three.
    const wide =
      "market toward upfront rebates in regions cost Maharashtra Maharashtra winter buyers mid-market Karnataka covered capacity in buyers share buyers northern";
    expect(inFont("Arial", () => headlineFits(wide, facts))).toBe(true);
    expect(inFont("Georgia", () => [headlineFits(wide, facts), laidOut(wide)])).toEqual([
      false,
      false,
    ]);
  });

  it("a word wider than the headline's box does not fit", () => {
    expect(headlineFits(`Revenue ${"x".repeat(120)} grew`, facts)).toBe(false);
  });

  it("a long signed title carrying a sourced figure builds with no headline overflow, in Georgia", async () => {
    const input0 = sampleFacts();
    const outline = outlineFor(input0, 4);
    outline[0] = {
      ...outline[0]!,
      title: `Industry GMV reaches ₹67,500 Cr as quick commerce keeps opening dark stores across every large and mid-sized Indian city while the platforms chase contribution margin per order and cut delivery times again`,
    };
    (outline[0] as { signed?: true }).signed = true;
    const fake = fakeModel();
    const r = await inFont("Georgia", () =>
      makeSlides(
        input0,
        { outline, date: "10 November 2026" },
        { model: fake.model, signal: new AbortController().signal }
      )
    );
    const headline = (r.plan.slides[0]!.slide as { headline: string }).headline;
    expect(headline).toMatch(/\{S\d:n\d+\}/);
    expect(inFont("Georgia", () => laidOut(headline))).toBe(true);
    expect(r.plan.dropped.filter((d) => d.slide === 2)).toEqual([]);
    expect(r.plan.countNote).toBe("Slide 2's title was too long for the slide, so I shortened it.");
  });
});

describe("the card says so before Make", () => {
  const facts = readFacts(
    input({
      P8: "## Outlook\n\nConsolidation is the base case for the next six months [1]. Nifty rallied in election week [1].",
    })
  );
  const own = new Set(facts.items.map((i) => i.id));
  const material = { figures: 0, tables: 0, series: 0 };

  it("a title figure the row's material doesn't give (tester row r8, 8.6%)", () => {
    expect(titleProblems(TESTER[7]!, facts, own)).toEqual({
      long: false,
      figures: ["8.6%"],
      unread: [],
    });
    expect(rowNote(TESTER[7]!, material, facts, own)).toBe(
      `This slide's sources don't state "8.6%", so Make will put the figure they state in its place, or take it out.`
    );
  });

  it("a title too long for a slide", () => {
    const long = `${TESTER[0]} ${TESTER[1]}`.replace(/\d[\d.,%]*/g, "many");
    expect(rowNote(long, material, facts, own)).toBe(
      "This title is too long for a slide, so it will be shortened."
    );
  });

  it("a title the build keeps as written has no note", () => {
    expect(
      rowNote("Consolidation is the base case after the election rally", material, facts, own)
    ).toBeNull();
  });
});

describe("the result names each slide whose title changed, one short line each", () => {
  const facts = readFacts(input({ X1: "## X\n\nNothing with a figure." }));
  const BANNED = /typed|facts|support|check|dropped|worked out|verified|report/i;

  it("a figure left out, a title shortened, a title not kept; nothing for a title built as written", () => {
    const note = titleNote(
      [
        {
          page: 9,
          signed: TESTER[7]!,
          built: "Six months to May 2027: consolidation is the base case after a rally.",
        },
        {
          page: 4,
          signed: "Foreign money came back in a day, but Brent keeps the relief fragile",
          built: "Foreign money came back in a day",
        },
        {
          page: 5,
          signed: "Indian IT is squeezed",
          built: "IT budgets are under review",
        },
        {
          page: 6,
          signed: "History offers no midterm trade",
          built: "History offers no midterm trade",
        },
      ],
      facts
    );
    expect(note).toBe(
      [
        `Slide 9's title leaves out "8.6%": its part of the sources doesn't give it.`,
        "Slide 4's title was too long for the slide, so I shortened it.",
        "Slide 5's title couldn't be kept as written, so it shows a line from its part.",
      ].join(" ")
    );
    expect(note).not.toMatch(BANNED);
  });

  it("in a build: the title's figure no source gives is the only change, and the card's line says which slide and figure", async () => {
    const facts = sampleFacts();
    const outline = outlineFor(facts, 8);
    outline[1] = {
      ...outline[1]!,
      title: `${outline[1]!.title}, now USD 9.9 billion`,
    };
    (outline[1] as { signed?: true }).signed = true;
    // The rewrite does as asked: takes the figure out with the words that hang on it, keeps every other word.
    const fake = fakeModel({ rewriteWith: (line) => line.replace(", now USD 9.9 billion", "") });
    const r = await makeSlides(
      facts,
      { outline, date: "10 November 2026" },
      { model: fake.model, signal: new AbortController().signal }
    );
    expect((r.plan.slides[1]!.slide as { headline: string }).headline).toBe(
      "Point b shows where the money moved"
    );
    expect(r.plan.countNote).toBe(
      `Slide 3's title leaves out "USD 9.9 billion": its part of the sources doesn't give it.`
    );
    // Every other slide's title is built as the outline gave it.
    r.plan.slides.forEach((s, i) => {
      if (i !== 1) expect((s.slide as { headline: string }).headline).toBe(s.planned.headline);
    });
  });

  it("a figure written differently in the built title is the same figure: no line ('$98' bound to 'USD 98')", () => {
    const usd = readFacts(input({ B1: "## Oil\n\nBrent traded near USD 98 a barrel [1]." }));
    const ref = [...usd.figures.values()].find((f) => /98/.test(f.written))!.key;
    expect(
      titleNote(
        [
          {
            page: 5,
            signed: "Brent near $98 keeps the relief fragile",
            built: `Brent near {${ref}} keeps the relief fragile`,
          },
        ],
        usd
      )
    ).toBeNull();
  });

  it("a figure the salvage cut with its clause is named as the figure, not as a shortened title", () => {
    expect(
      titleNote(
        [
          {
            page: 6,
            signed: "Indian IT is squeezed: global IT spending heads to $7.35 trillion",
            built: "Indian IT is squeezed",
          },
        ],
        facts
      )
    ).toBe(`Slide 6's title leaves out "$7.35 trillion": its part of the sources doesn't give it.`);
  });
});
