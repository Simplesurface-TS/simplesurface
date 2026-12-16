// Phase 0 slice B: the deck measures, on the two 5 Nov walk decks (the plan part of each PowerPoint and the preview the
// job stored) and on built layouts. spikes/phase0-plan.md §2 and §7.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  pageMeasures,
  BODY_BOTTOM,
  BODY_TOP,
  type SlideLayout,
} from "@simplesurface/shared/design";
import { DeckMeasuresSchema } from "@simplesurface/shared";
import { readFacts } from "../facts.js";
import { pagesOf } from "../make.js";
import {
  codeRowsOf,
  deckMeasures,
  longestRun,
  measuresLine,
  type CodeRowInputs,
} from "../measures.js";
import { DEFAULT_SCORE_THRESHOLDS, ScoreThresholdsSchema } from "../score-thresholds.js";
import type { PlanFile } from "../types.js";

const fixture = <T>(name: string): T =>
  JSON.parse(readFileSync(new URL(`./fixtures/phase0-walk/${name}`, import.meta.url), "utf8")) as T;

type Preview = { page: number; layout: SlideLayout }[];
const WALK = ["walkb", "recheck"] as const;
const plans = Object.fromEntries(WALK.map((w) => [w, fixture<PlanFile>(`${w}-plan.json`)]));
const previews = Object.fromEntries(WALK.map((w) => [w, fixture<Preview>(`${w}-preview.json`)]));
const NOW = new Date("2026-11-05T12:00:00Z");
// Version 1 is pinned here on purpose: the numbers below were taken under the version 1 definition (the default is now 2).
const measured = (w: (typeof WALK)[number]) =>
  deckMeasures(plans[w]!, undefined, { now: NOW, commit: "test", version: 1 });

describe("the walk fixtures", () => {
  // The stop condition: the one function that drew the preview must still draw it, page for page.
  for (const w of WALK)
    it(`pagesOf over ${w}'s plan equals its stored preview.json`, () => {
      const pages = pagesOf(plans[w]!.plan, readFacts(plans[w]!.facts)).map(({ page, layout }) => ({
        page,
        layout,
      }));
      expect(JSON.parse(JSON.stringify(pages))).toEqual(previews[w]);
    });

  it("walkb: no chart, no tiles, five of one composition, no figures to source", () => {
    const m = measured("walkb");
    expect(m.slides).toBe(5);
    expect(m.chartShare).toBe(0);
    expect(m.tilesOnlyShare).toBe(0);
    expect(m.longestSameRun).toBe(5);
    expect(m.compositions).toEqual(Array(5).fill("full+points"));
    expect(m.figureSlidesNoSource).toBe(0);
    expect(m.titlesWithFigure).toBe(0);
    expect(m.wordsOnlyShare).toBe(1);
    expect(m.codeRows).toEqual({ r3: 0, r7: 0, r8: 0, r9: 0 });
  });

  it("recheck: tiles on two slides in five, every composition different from its neighbour", () => {
    const m = measured("recheck");
    expect(m.slides).toBe(5);
    expect(m.chartShare).toBe(0);
    expect(m.tilesOnlyShare).toBe(0.4);
    expect(m.longestSameRun).toBe(1);
    expect(m.figureSlidesNoSource).toBe(0);
    expect(m.titlesWithFigure).toBe(0.6);
    expect(m.sections).toBe(0);
    expect(m.figureBearing).toBe(4);
    expect(m.codeRows).toEqual({ r3: 0, r7: 1, r8: 1, r9: 2 });
  });

  it("version 2 is the default: no option stamps 2, and equals asking for 2", () => {
    const dflt = deckMeasures(plans.recheck!, undefined, { now: NOW, commit: "test" });
    expect(dflt.version).toBe(2);
    expect(dflt).toEqual(
      deckMeasures(plans.recheck!, undefined, { now: NOW, commit: "test", version: 2 })
    );
    expect(dflt).toHaveProperty("messageMismatch");
  });

  it("version 2 uses one body zone: stamped 2, parses, and only coverage-type numbers differ from v1 (v1 still opt-in)", () => {
    const v1 = measured("recheck");
    const v2 = deckMeasures(plans.recheck!, undefined, { now: NOW, commit: "test", version: 2 });
    expect(v1.version).toBe(1);
    expect(v2.version).toBe(2);
    expect(DeckMeasuresSchema.safeParse(v2).success).toBe(true);
    expect(v2.slides).toBe(v1.slides);
    expect(v2.chartShare).toBe(v1.chartShare);
    expect(v2.perSlide.map((p) => p.words)).toEqual(v1.perSlide.map((p) => p.words));
  });

  it("coverage per slide is pinned to the function's own definition (within 0.01)", () => {
    // Taken from the first run of `pageMeasures` over these fixtures; a change to the layout code or to the definition
    // of coverage moves them, and that is a new reading (measures version).
    const got = Object.fromEntries(
      WALK.map((w) => [w, measured(w).perSlide.map((p) => p.coverage)])
    );
    for (const w of WALK) expect(got[w]).toHaveLength(5);
    for (const [w, want] of Object.entries(PINNED_COVERAGE))
      want.forEach((c, i) => expect(Math.abs(got[w]![i]! - c)).toBeLessThanOrEqual(0.01));
  });

  it("the measures parse, and stay as they are frozen", () => {
    for (const w of WALK) {
      const m = measured(w);
      expect(DeckMeasuresSchema.safeParse(m).success).toBe(true);
      expect(m.gradedAt).toBe(NOW.toISOString());
      expect(m.commit).toBe("test");
      expect(measuresLine(m)).toContain("rows 3/7/8/9");
    }
  });
});

// The first run of `pageMeasures` over the fixtures (the plan's probe read 0.31 and 0.43 as means; these give 0.311 and 0.430).
const PINNED_COVERAGE: Record<string, number[]> = {
  walkb: [0.2873, 0.2873, 0.36, 0.2873, 0.3333],
  recheck: [0.5745, 0.4448, 0.2572, 0.4077, 0.465],
};

describe("pageMeasures on built layouts", () => {
  const empty: SlideLayout = { elements: [], overflow: [], notes: [], keys: [], calcs: [] };

  it("an empty page covers nothing and is empty from the top of the body", () => {
    const m = pageMeasures(empty, false);
    expect(m.coverage).toBe(0);
    expect(m.emptyBelowPt).toBeCloseTo(BODY_BOTTOM.plain - BODY_TOP, 1);
    expect(m.words).toBe(0);
    expect(m.overflow).toBe(0);
  });

  it("the body bottom is the so-what strip's when the slide has one", () => {
    expect(pageMeasures(empty, true).emptyBelowPt).toBeCloseTo(
      BODY_BOTTOM.withSowhat - BODY_TOP,
      1
    );
  });

  it("a box over the whole body covers all of it, and nothing is empty below", () => {
    const full: SlideLayout = {
      ...empty,
      elements: [{ kind: "rect", box: { x: 0, y: 0, w: 960, h: 540 }, fill: "#fff" }],
    };
    const m = pageMeasures(full, false);
    expect(m.coverage).toBe(1);
    expect(m.emptyBelowPt).toBe(0);
  });

  it("half the body covered reads as about half", () => {
    const h = (BODY_BOTTOM.plain - BODY_TOP) / 2;
    const half: SlideLayout = {
      ...empty,
      elements: [{ kind: "rect", box: { x: 48, y: BODY_TOP, w: 864, h }, fill: "#fff" }],
    };
    const m = pageMeasures(half, false);
    expect(m.coverage).toBeGreaterThan(0.48);
    expect(m.coverage).toBeLessThan(0.52);
    expect(m.emptyBelowPt).toBeCloseTo(h, 1);
  });

  it("furniture outside the body zone does not count", () => {
    const furniture: SlideLayout = {
      ...empty,
      elements: [
        { kind: "rect", box: { x: 48, y: 30, w: 28, h: 3 }, fill: "#000" },
        { kind: "rect", box: { x: 48, y: 472, w: 864, h: 24 }, fill: "#000" },
      ],
    };
    expect(pageMeasures(furniture, false).coverage).toBe(0);
  });

  const built = (w: (typeof WALK)[number], page: number): SlideLayout =>
    previews[w]!.find((p) => p.page === page)!.layout;

  it("a built page: coverage, words and empty space come from its body, not its furniture", () => {
    const sowhat = !!(plans.recheck!.plan.slides[0]!.slide as { sowhat?: string }).sowhat;
    const m = pageMeasures(built("recheck", 2), sowhat);
    // Four dollar figures on the page, each one word shorter since 20 Nov ("$26.60 billion", was "USD 26.60 billion").
    expect(m.words).toBe(77);
    expect(m.coverage).toBeCloseTo(0.5745, 2);
    expect(m.emptyBelowPt).toBeGreaterThan(0);
    expect(m.emptyBelowPt).toBeLessThan(BODY_BOTTOM.plain - BODY_TOP);
    // Read with the other body zone, the same page covers a different share of it.
    expect(pageMeasures(built("recheck", 2), !sowhat).coverage).not.toBe(m.coverage);
  });

  it("reports the layout's overflow", () => {
    expect(pageMeasures({ ...empty, overflow: ["a", "b"] }, false).overflow).toBe(2);
  });
});

describe("the other measures", () => {
  it("longestRun finds the longest run of one value", () => {
    expect(longestRun([])).toBe(0);
    expect(longestRun(["a", "b", "a"])).toBe(1);
    expect(longestRun(["a", "b", "b", "b", "a", "a"])).toBe(3);
  });

  const base: CodeRowInputs = {
    slides: 5,
    figureBearing: 4,
    exhibitCredit: 1,
    halfEmpty: 0,
    longestSameRun: 1,
    tilesOnlyShare: 0,
    figureSlidesNoSource: 0,
    sourcedFigureSlides: 3,
  };
  const rows = (o: Partial<CodeRowInputs>) =>
    codeRowsOf({ ...base, ...o }, DEFAULT_SCORE_THRESHOLDS);

  it("row 3 maps the exhibit credit at 80% and 40%", () => {
    expect(rows({ exhibitCredit: 0.8 }).r3).toBe(2);
    expect(rows({ exhibitCredit: 0.79 }).r3).toBe(1);
    expect(rows({ exhibitCredit: 0.4 }).r3).toBe(1);
    expect(rows({ exhibitCredit: 0.39 }).r3).toBe(0);
    expect(rows({ figureBearing: 0, exhibitCredit: 0 }).r3).toBe(0);
  });

  it("row 7 maps half-empty slides: none, at most one in five, more", () => {
    expect(rows({ halfEmpty: 0 }).r7).toBe(2);
    expect(rows({ halfEmpty: 1 }).r7).toBe(1);
    expect(rows({ halfEmpty: 2 }).r7).toBe(0);
  });

  it("row 8 maps the run and the tiles-only share", () => {
    expect(rows({ longestSameRun: 2, tilesOnlyShare: 1 / 3 }).r8).toBe(2);
    expect(rows({ longestSameRun: 3 }).r8).toBe(1);
    expect(rows({ tilesOnlyShare: 0.4 }).r8).toBe(1);
    expect(rows({ tilesOnlyShare: 0.5 }).r8).toBe(1);
    expect(rows({ tilesOnlyShare: 0.6 }).r8).toBe(0);
    expect(rows({ longestSameRun: 4 }).r8).toBe(0);
  });

  it("row 9 maps the figure slides with no source", () => {
    expect(rows({ figureSlidesNoSource: 0 }).r9).toBe(2);
    expect(rows({ figureSlidesNoSource: 1 }).r9).toBe(1);
    expect(rows({ figureSlidesNoSource: 2 }).r9).toBe(0);
    expect(rows({ figureSlidesNoSource: 0, sourcedFigureSlides: 0 }).r9).toBe(0);
  });

  it("the thresholds seed parses", () => {
    expect(ScoreThresholdsSchema.safeParse(DEFAULT_SCORE_THRESHOLDS).success).toBe(true);
  });

  it("the job's cost and time come from its record", () => {
    const m = deckMeasures(
      plans.walkb!,
      {
        spentUsd: 0.07,
        createdAt: "2026-11-05T10:00:00.000Z",
        finishedAt: "2026-11-05T10:01:35.000Z",
        detail: {
          trace: [
            { step: "plan", usd: 0.01, ms: 1000 },
            { step: "fill", usd: 0.03, ms: 4000 },
            { step: "fill", usd: 0.02, ms: 1000 },
          ],
          outcome: { designCheck: { ran: true, found: 3, left: 1 } },
        },
      },
      { now: NOW, commit: "test" }
    );
    expect(m.jobUsd).toBe(0.07);
    expect(m.jobSeconds).toBe(95);
    expect(m.makerMs).toBe(6000);
    expect(m.stepUsd).toEqual({ plan: 0.01, fill: 0.05 });
    expect(m.designCheck).toEqual({ ran: true, found: 3, left: 1 });
  });
});
