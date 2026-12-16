import { describe, expect, it } from "vitest";
import { BenchCheckResultSchema, BenchExpectationSchema, BenchSetSchema } from "./bench.js";
import { DeckMeasuresSchema, type DeckMeasures } from "./deck-measures.js";

const measures: DeckMeasures = {
  version: 1,
  gradedAt: "2026-11-05T10:00:00.000Z",
  commit: "4ea8b9ce",
  slides: 1,
  chartShare: 0,
  tableShare: 0,
  tilesOnlyShare: 1,
  wordsOnlyShare: 0,
  figureBearing: 1,
  exhibitCredit: 0.5,
  figuresPerSlide: 3,
  titlesWithFigure: 1,
  wordsPerSlide: { mean: 40, max: 40 },
  coverage: { mean: 0.4, min: 0.4 },
  halfEmpty: 0,
  emptyBelowPt: 12,
  longestSameRun: 1,
  compositions: ["full+kpi_tiles"],
  overflowCount: 0,
  figureSlidesNoSource: 0,
  sections: 0,
  designCheck: { ran: true, found: 0, left: 0 },
  jobUsd: 0.07,
  makerMs: 1200,
  jobSeconds: 30,
  stepUsd: { plan: 0.02, fill: 0.05 },
  perSlide: [
    {
      page: 2,
      composition: "full+kpi_tiles",
      exhibit: "tiles",
      refs: 3,
      figuresInReach: 3,
      words: 40,
      coverage: 0.4,
      emptyBelowPt: 12,
      sourced: true,
      overflow: 0,
    },
  ],
  codeRows: { r3: 1, r7: 2, r8: 2, r9: 2 },
};

describe("DeckMeasures version 2 (Phase 1 S1)", () => {
  it("a v1 row parses unchanged, with no message fields", () => {
    const r = DeckMeasuresSchema.parse(measures);
    expect(r.messageMismatch).toBeUndefined();
    expect(r.perSlide[0]!.message).toBeUndefined();
  });
  it("a v2 row carries messageMismatch and perSlide.message", () => {
    const v2 = {
      ...measures,
      version: 2 as const,
      messageMismatch: 1,
      perSlide: [{ ...measures.perSlide[0]!, message: "ranking" as const }],
    };
    expect(DeckMeasuresSchema.parse(v2)).toEqual(v2);
  });
  it("rejects version 3 and an unknown message", () => {
    expect(DeckMeasuresSchema.safeParse({ ...measures, version: 3 }).success).toBe(false);
    expect(
      DeckMeasuresSchema.safeParse({
        ...measures,
        perSlide: [{ ...measures.perSlide[0]!, message: "poetry" }],
      }).success
    ).toBe(false);
  });
});

describe("deck expectation rows", () => {
  const ok = [
    { type: "slides_measures" },
    { type: "slides_measures", min: { r3: 1, r9: 2 } },
    { type: "deck_titles_judge" },
    { type: "deck_titles_judge", min: { r1: 1 } },
    { type: "deck_look_judge" },
    { type: "deck_look_judge", min: { r4: 1, r5: 0, r6: 2, r7: 2 } },
  ];
  const bad = [
    { type: "slides_measures", min: { r3: 3 } },
    { type: "slides_measures", min: { r3: -1 } },
    { type: "slides_measures", min: { r3: 1.5 } },
    { type: "slides_measures", min: { r1: 1 } },
    { type: "deck_titles_judge", min: { r4: 1 } },
    { type: "deck_look_judge", min: { r1: 1 } },
    { type: "deck_look_judge", min: { r4: 5 } },
  ];
  it.each(ok)("parses %j", (e) => expect(BenchExpectationSchema.safeParse(e).success).toBe(true));
  it.each(bad)("rejects %j", (e) =>
    expect(BenchExpectationSchema.safeParse(e).success).toBe(false)
  );

  it("validates all three rows in a set", () => {
    const set = {
      schema: 1,
      id: "s",
      version: 1,
      title: "T",
      cases: [
        {
          id: "c1",
          title: "C",
          turns: [
            {
              ask: "Make me a deck",
              startFile: true,
              expect: [
                { type: "slides_measures" },
                { type: "deck_titles_judge" },
                { type: "deck_look_judge" },
              ],
            },
          ],
        },
      ],
    };
    const r = BenchSetSchema.safeParse(set);
    expect(r.error?.issues ?? []).toEqual([]);
  });
});

describe("DeckMeasures", () => {
  it("parses a full record", () => {
    expect(DeckMeasuresSchema.safeParse(measures).success).toBe(true);
  });
  it("rejects a share above 1, a bad row score and a wrong version", () => {
    expect(DeckMeasuresSchema.safeParse({ ...measures, chartShare: 1.2 }).success).toBe(false);
    expect(
      DeckMeasuresSchema.safeParse({ ...measures, codeRows: { ...measures.codeRows, r3: 3 } })
        .success
    ).toBe(false);
    expect(DeckMeasuresSchema.safeParse({ ...measures, version: 3 }).success).toBe(false);
  });
});

describe("BenchCheckResult with measures and scores", () => {
  const old = { type: "file_done", pass: true, detail: "ok" };
  it("parses an old stored row unchanged", () => {
    const r = BenchCheckResultSchema.safeParse(old);
    expect(r.success && r.data).toEqual(old);
  });
  it("parses measures and scores", () => {
    expect(
      BenchCheckResultSchema.safeParse({ ...old, type: "slides_measures", measures }).success
    ).toBe(true);
    const scores = [{ row: 1, score: 2, why: "claims", quote: "Cold chain grows 14%" }];
    expect(
      BenchCheckResultSchema.safeParse({ ...old, type: "deck_titles_judge", scores }).success
    ).toBe(true);
  });
  it("rejects a score outside 0 to 2 and a bad row", () => {
    const s = { row: 1, score: 3, why: "x", quote: "y" };
    expect(BenchCheckResultSchema.safeParse({ ...old, scores: [s] }).success).toBe(false);
    expect(
      BenchCheckResultSchema.safeParse({ ...old, scores: [{ ...s, score: 1, row: 11 }] }).success
    ).toBe(false);
  });
});
