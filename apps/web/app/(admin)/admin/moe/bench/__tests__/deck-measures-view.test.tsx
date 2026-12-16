// @vitest-environment jsdom

/**
 * Phase 0 slice F: a deck's measures in the Bench. Fixture rows carry the two walk decks' numbers (plan section 1):
 * walkb (no chart, no figure in a title, one composition five times, coverage 0.31, 53 words) and recheck (tiles on
 * 40%, 4 of 5 titles with a figure, a run of 1, coverage 0.43, 122 words). An older row with no measures reads as before.
 */

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import {
  DeckMeasuresSchema,
  type BenchCheckResult,
  type BenchResultRow,
  type DeckMeasures,
} from "@simplesurface/shared";

import { ResultsTable } from "../results-table";
import type { ResultLine } from "../use-eval-runner";
import {
  BatchSummary,
  MeasuresChip,
  MeasuresTable,
  autoScoreOf,
  measuresForJob,
  measuresLine,
} from "@/lib/moe-bench/deck-measures-view";

afterEach(() => cleanup());

const slide = (page: number, over: Partial<DeckMeasures["perSlide"][number]> = {}) => ({
  page,
  composition: "full+points",
  exhibit: "words" as const,
  refs: 0,
  figuresInReach: 3,
  words: 53,
  coverage: 0.31,
  emptyBelowPt: 120,
  sourced: false,
  overflow: 0,
  ...over,
});

/** walkb: the first walk deck (`1793859505203`). */
const walkb: DeckMeasures = {
  version: 1,
  gradedAt: "2026-11-05T09:00:00.000Z",
  commit: "4ea8b9ce0000",
  slides: 5,
  chartShare: 0,
  tableShare: 0,
  tilesOnlyShare: 0,
  wordsOnlyShare: 1,
  figureBearing: 5,
  exhibitCredit: 0,
  figuresPerSlide: 0,
  titlesWithFigure: 0,
  wordsPerSlide: { mean: 53, max: 70 },
  coverage: { mean: 0.31, min: 0.2 },
  halfEmpty: 5,
  emptyBelowPt: 120,
  longestSameRun: 5,
  compositions: Array(5).fill("full+points"),
  overflowCount: 0,
  figureSlidesNoSource: 0,
  sections: 0,
  designCheck: { ran: true, found: 0, left: 0 },
  jobUsd: 0.05,
  makerMs: 80_000,
  jobSeconds: 90,
  stepUsd: { plan: 0.01, fill: 0.04 },
  perSlide: [2, 3, 4, 5, 6].map((p) => slide(p)),
  codeRows: { r3: 0, r7: 0, r8: 0, r9: 2 },
};

/** recheck: the second walk deck (`1793850725705`). */
const recheck: DeckMeasures = {
  ...walkb,
  tilesOnlyShare: 0.4,
  wordsOnlyShare: 0.6,
  exhibitCredit: 0.5,
  figuresPerSlide: 2.4,
  titlesWithFigure: 0.8,
  wordsPerSlide: { mean: 122, max: 150 },
  coverage: { mean: 0.43, min: 0.26 },
  halfEmpty: 2,
  longestSameRun: 1,
  jobUsd: 0.07,
  jobSeconds: 95,
  perSlide: [
    slide(2, {
      exhibit: "tiles",
      composition: "full+kpi_tiles",
      refs: 4,
      words: 120,
      coverage: 0.43,
      sourced: true,
    }),
    slide(3, { refs: 2, words: 140, coverage: 0.26, sourced: false }),
  ],
  codeRows: { r3: 1, r7: 1, r8: 1, r9: 2 },
};

const measuresCheck = (m: DeckMeasures): BenchCheckResult => ({
  type: "slides_measures",
  pass: true,
  detail: measuresLine(m),
  measures: m,
});
const judge = (type: string, rows: Array<[number, 0 | 1 | 2]>): BenchCheckResult => ({
  type,
  pass: true,
  detail: "judged",
  scores: rows.map(([row, score]) => ({ row, score, why: "w", quote: "q" })),
});
const plain: BenchCheckResult = { type: "answered", pass: true, detail: "98 words" };

const line = (caseId: string, checks: BenchCheckResult[]): ResultLine => ({
  caseId,
  turnIndex: 0,
  passed: true,
  checks,
  usd: 0.1,
  ms: 95_000,
});

describe("fixtures", () => {
  it("are valid DeckMeasures", () => {
    expect(() => DeckMeasuresSchema.parse(walkb)).not.toThrow();
    expect(() => DeckMeasuresSchema.parse(recheck)).not.toThrow();
  });
});

describe("measuresLine", () => {
  it("reads the walk deck in the plan's compact form", () => {
    expect(measuresLine(recheck)).toBe(
      "chart 0% · tiles 40% · fig titles 4/5 · coverage 0.43 (min 0.26) · run 1 · no-source 0 · job cost $0.070 · time 95 s · rows 3/7/8/9 = 1/1/1/2"
    );
  });
});

describe("the measures chip", () => {
  it("shows the walk numbers with no deltas when there is no previous batch", () => {
    render(<MeasuresChip m={walkb} />);
    const chip = screen.getByTestId("measures-chip");
    expect(chip.textContent).toContain("fig titles 0/5");
    expect(chip.textContent).toContain("coverage 0.31");
    expect(chip.textContent).toContain("run 5");
    expect(chip.textContent).toContain("rows 3/7/8/9 = 0/0/0/2");
    expect(screen.queryAllByTestId("measure-delta")).toHaveLength(0);
  });

  it("shows each change against the previous batch, green when better and red when worse", () => {
    render(<MeasuresChip m={recheck} was={walkb} />);
    const cov = within(screen.getByTestId("measure-coverage")).getByTestId("measure-delta");
    expect(cov.textContent).toBe("(+0.12)");
    expect(cov.className).toContain("text-green-700");
    const tiles = within(screen.getByTestId("measure-tilesOnlyShare")).getByTestId("measure-delta");
    expect(tiles.textContent).toBe("(+40 pts)");
    expect(tiles.className).toContain("text-red-700");
    const run = within(screen.getByTestId("measure-longestSameRun")).getByTestId("measure-delta");
    expect(run.textContent).toBe("(−4)");
    expect(run.className).toContain("text-green-700");
    // No change in chart share, so no delta on it.
    expect(
      within(screen.getByTestId("measure-chartShare")).queryByTestId("measure-delta")
    ).toBeNull();
    expect(screen.getByTestId("measure-rows").textContent).toContain("(was 0/0/0/2)");
  });
});

describe("measures of different versions", () => {
  const v2 = (m: DeckMeasures): DeckMeasures => ({ ...m, version: 2 });
  it("the chip shows no change against a previous batch of another version, and says so", () => {
    render(<MeasuresChip m={v2(recheck)} was={walkb} />);
    expect(screen.queryAllByTestId("measure-delta")).toHaveLength(0);
    expect(screen.getByTestId("measure-version-note").textContent).toContain("v2");
    expect(screen.getByTestId("measure-version-note").textContent).toContain("v1");
    expect(screen.getByTestId("measure-rows").textContent).not.toContain("was");
  });
  it("the batch summary shows the previous batch's numbers but no change, and names the versions", () => {
    const titles = { walkb: "Walk B", recheck: "Recheck" };
    const now = [
      line("walkb", [measuresCheck(v2(recheck))]),
      line("recheck", [measuresCheck(v2(recheck))]),
    ];
    const prev = [line("walkb", [measuresCheck(walkb)]), line("recheck", [measuresCheck(recheck)])];
    render(<BatchSummary lines={now} previous={prev} titles={titles} />);
    const box = screen.getByTestId("batch-summary");
    expect(box.textContent).toContain("(v2)");
    expect(box.textContent).toContain("different version");
    expect(screen.queryAllByTestId("measure-delta")).toHaveLength(0);
  });
  it("a batch holding both versions is averaged over the newest only", () => {
    const now = [
      line("walkb", [measuresCheck(walkb)]),
      line("recheck", [measuresCheck(v2(recheck))]),
    ];
    render(<BatchSummary lines={now} previous={null} titles={{}} />);
    const cov = screen
      .getAllByTestId("summary-mean")
      .find((r) => r.textContent?.startsWith("coverage") && !r.textContent.includes("min"))!;
    expect(cov.textContent).toContain("0.43");
    expect(screen.getByTestId("batch-summary").textContent).toContain("v1 + v2, newest only");
    expect(screen.getByTestId("batch-summary").textContent).toContain("mean over 1 deck");
  });
});

describe("the job panel's measures table", () => {
  it("draws the deck line, the four row scores and a row per slide", () => {
    render(<MeasuresTable m={recheck} />);
    expect(screen.getByTestId("measures-deck-line").textContent).toBe(measuresLine(recheck));
    expect(screen.getByTestId("measures-table").textContent).toContain("Row 3 exhibits 1/2");
    const rows = screen.getAllByTestId("measures-slide");
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain("full+kpi_tiles");
    expect(rows[0]!.textContent).toContain("tiles");
    expect(rows[0]!.textContent).toContain("4/3");
    expect(rows[0]!.textContent).toContain("0.43");
    expect(rows[0]!.textContent).toContain("yes");
    expect(rows[1]!.textContent).toContain("0.26");
    expect(rows[1]!.textContent).toContain("no");
  });
});

describe("autoScoreOf", () => {
  it("adds the code rows alone, then the judges' rows when they ran", () => {
    expect(autoScoreOf([measuresCheck(walkb)])).toEqual({ points: 2, outOf: 8, from: ["code"] });
    expect(
      autoScoreOf([
        measuresCheck(recheck),
        judge("deck_titles_judge", [
          [1, 2],
          [2, 1],
        ]),
        judge("deck_look_judge", [
          [4, 1],
          [5, 0],
          [6, 0],
        ]),
      ])
    ).toEqual({ points: 5 + 3 + 1, outOf: 8 + 4 + 6, from: ["code", "titles", "look"] });
  });
  it("is null for a row with no measures", () => {
    expect(autoScoreOf([plain])).toBeNull();
  });
});

describe("the batch summary", () => {
  const titles = { walkb: "Walk B", recheck: "Recheck" };
  it("draws the means, the automatic score per case and the previous batch beside it", () => {
    const now = [
      line("walkb", [measuresCheck(recheck)]),
      line("recheck", [measuresCheck(recheck)]),
    ];
    const prev = [line("walkb", [measuresCheck(walkb)]), line("recheck", [measuresCheck(recheck)])];
    render(<BatchSummary lines={now} previous={prev} titles={titles} />);
    const cov = screen
      .getAllByTestId("summary-mean")
      .find((r) => r.textContent?.startsWith("coverage") && !r.textContent.includes("min"))!;
    expect(cov.textContent).toContain("0.43");
    expect(cov.textContent).toContain("(+0.06)");
    const cases = screen.getAllByTestId("summary-case");
    expect(cases).toHaveLength(2);
    expect(within(cases[0]!).getByTestId("summary-auto").textContent).toContain(
      "5 of 8 (code rows only)"
    );
    expect(within(cases[0]!).getByTestId("measure-delta").textContent).toBe("(+3)");
    expect(cases[0]!.textContent).toContain("2 of 8 (code rows only)");
  });
  it("draws nothing for a batch with no measures", () => {
    const { container } = render(
      <BatchSummary lines={[line("a", [plain])]} previous={null} titles={{}} />
    );
    expect(container.innerHTML).toBe("");
  });
});

describe("the results table with measures", () => {
  const titles = { walkb: "Walk B", old: "Older case" };
  it("renders an older row with no measures as it did (no chip, no summary)", () => {
    render(<ResultsTable lines={[line("old", [plain])]} previous={null} titles={titles} />);
    expect(screen.queryByTestId("measures-chip")).toBeNull();
    expect(screen.queryByTestId("batch-summary")).toBeNull();
    expect(screen.getAllByTestId("check-chip")).toHaveLength(1);
  });

  it("puts the chip under the row's checks and the summary above the table, with deltas", () => {
    const lines = [line("walkb", [measuresCheck(recheck)]), line("old", [plain])];
    const prev = [line("walkb", [measuresCheck(walkb)]), line("old", [plain])];
    render(<ResultsTable lines={lines} previous={prev} titles={titles} />);
    expect(screen.getByTestId("batch-summary")).toBeTruthy();
    const chips = screen.getAllByTestId("measures-chip");
    expect(chips).toHaveLength(1);
    expect(within(chips[0]!).getByTestId("measure-coverage").textContent).toContain("(+0.12)");
    const rows = screen.getAllByTestId("result-row");
    expect(within(rows[1]!).queryByTestId("measures-chip")).toBeNull();
  });
});

describe("measuresForJob", () => {
  const job = {
    workspaceId: "ws-1",
    createdAt: "2026-11-05T09:00:00.000Z",
    finishedAt: "2026-11-05T09:01:30.000Z",
  };
  const row = (id: string, workspaceId: string, createdAt: string, m?: DeckMeasures) =>
    ({
      id,
      caseId: id,
      turnIndex: 0,
      workspaceId,
      createdAt,
      checks: m ? [measuresCheck(m)] : [plain],
    }) as unknown as BenchResultRow;

  it("takes the first measured row in the job's workspace graded at or after it finished", () => {
    const rows = [
      row("early", "ws-1", "2026-11-05T09:00:10.000Z", walkb),
      row("later", "ws-1", "2026-11-05T09:02:00.000Z", recheck),
      row("latest", "ws-1", "2026-11-05T09:09:00.000Z", walkb),
      row("elsewhere", "ws-2", "2026-11-05T09:01:40.000Z", walkb),
    ];
    expect(measuresForJob(rows, job)?.caseId).toBe("later");
  });
  it("falls back to the nearest row when none was graded after, and ignores unmeasured rows", () => {
    const rows = [
      row("plain", "ws-1", "2026-11-05T09:01:35.000Z"),
      row("near", "ws-1", "2026-11-05T09:01:00.000Z", walkb),
      row("far", "ws-1", "2026-11-05T08:00:00.000Z", recheck),
    ];
    expect(measuresForJob(rows, job)?.caseId).toBe("near");
  });
  it("is null with no rows or no match", () => {
    expect(measuresForJob(null, job)).toBeNull();
    expect(measuresForJob([row("x", "ws-9", job.createdAt, walkb)], job)).toBeNull();
  });
});
