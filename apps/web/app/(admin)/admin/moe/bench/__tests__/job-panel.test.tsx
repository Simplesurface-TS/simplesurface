// @vitest-environment jsdom

/**
 * The job panel against the record as the API writes it (Major 1, stage-2 integration): the material row under its
 * shared label, the count as asked / offered / made, and the plan per slide next to the result, read whole because the
 * polled job read leaves the rows' bodies out.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import {
  JOB_RECORD_LABELS,
  type BenchJobResponse,
  type BenchResultRow,
  type DeckMeasures,
  type TraceStep,
} from "@simplesurface/shared";

const { apiFetchImpl } = vi.hoisted(() => ({ apiFetchImpl: vi.fn() }));
vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: unknown) => apiFetchImpl(path, init),
  apiDownloadDocument: vi.fn(),
  ApiUnreachableError: class extends Error {},
}));

import { JobPanel, countLine } from "../job-panel";
import { clearStepBodies } from "../step-bodies";

function step(seq: number, extra: Partial<TraceStep> = {}): TraceStep {
  return {
    seq,
    parentSeq: null,
    kind: "file",
    label: "x",
    startedAt: `2026-10-20T10:00:${String(seq).padStart(2, "0")}.000Z`,
    endedAt: null,
    ms: 0,
    model: null,
    host: null,
    tokens: null,
    usd: 0,
    input: null,
    output: null,
    ...extra,
  };
}

const row = (over: Record<string, unknown>) => ({
  offerId: null,
  threadId: "chat-1",
  workspaceId: "ws-1",
  format: "pptx",
  tier: "casual",
  createdAt: "2026-10-20T10:00:00.000Z",
  updatedAt: "2026-10-20T10:00:01.000Z",
  heartbeatAt: null,
  finishedAt: "2026-10-20T10:00:30.000Z",
  spentUsd: 0,
  chargedUsd: 0,
  detail: {},
  ...over,
});

const PLAN = {
  slides: [
    { page: 2, headline: "The shortlist" },
    { page: 3, headline: "NICU" },
  ],
};
const RESULT = {
  slides: [
    { page: 2, figures: 4 },
    { page: 3, figures: 2 },
  ],
};

const JOB: BenchJobResponse = {
  jobId: "j1",
  chatId: "chat-1",
  rows: [
    row({
      id: "o1",
      kind: "offer",
      status: "started",
      detail: {
        hints: { slides: 4 },
        questions: [{ id: "slides", label: "How many slides", options: ["5"], picked: "5" }],
      },
    }),
    row({
      id: "j1",
      kind: "job",
      offerId: "o1",
      status: "done",
      detail: { answers: { slides: "5" }, outcome: { asked: 5, made: 5 } },
    }),
  ] as BenchJobResponse["rows"],
  lineage: { parentJobId: "o1", parentInferred: false, children: [] },
  records: [
    {
      recordId: "j1",
      scope: "job",
      jobId: "j1",
      parentJobId: "o1",
      forRoundId: null,
      messageId: null,
      startedAt: "2026-10-20T10:00:00.000Z",
      steps: 5,
      usd: 0,
      trace: [
        step(1, { kind: "note", label: "record" }),
        step(2, { label: JOB_RECORD_LABELS.start }),
        step(3, { label: JOB_RECORD_LABELS.material, bodies: { toolResult: 300 } }),
        step(4, { label: JOB_RECORD_LABELS.plan, bodies: { toolResult: 200 } }),
        step(5, { label: JOB_RECORD_LABELS.result, bodies: { toolResult: 100 } }),
      ],
    },
  ],
};

afterEach(() => cleanup());

beforeEach(() => {
  apiFetchImpl.mockReset();
  clearStepBodies();
});

describe("the job panel", () => {
  it("shows the material row, asked / offered / made, and the plan next to the result read whole", async () => {
    apiFetchImpl.mockImplementation((path: string) => {
      if (path.startsWith("/admin/moe/bench/jobs/j1")) return Promise.resolve(JOB);
      const seq = /\/steps\/(\d+)\?roundId=j1$/.exec(path)?.[1];
      if (seq === "4")
        return Promise.resolve({
          step: step(4, { label: JOB_RECORD_LABELS.plan, toolResult: PLAN }),
        });
      if (seq === "5")
        return Promise.resolve({
          step: step(5, { label: JOB_RECORD_LABELS.result, toolResult: RESULT }),
        });
      return Promise.reject(Object.assign(new Error("HTTP 404"), { status: 404 }));
    });
    render(<JobPanel jobId="j1" onClose={() => undefined} />);
    await waitFor(() =>
      expect(screen.getByTestId("job-count").textContent).toBe(
        "Slides asked 4 · offered 5 · made 5"
      )
    );
    expect(screen.queryByText("No material row recorded.")).toBeNull();
    expect(screen.getByText(JOB_RECORD_LABELS.material)).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/The shortlist/)).toBeTruthy());
    expect(screen.getByText(/"figures":2/)).toBeTruthy();
  });
});

describe("the job panel's measures", () => {
  const measures: DeckMeasures = {
    version: 1,
    gradedAt: "2026-11-05T09:00:00.000Z",
    commit: "4ea8b9ce0000",
    slides: 1,
    chartShare: 0,
    tableShare: 0,
    tilesOnlyShare: 0,
    wordsOnlyShare: 1,
    figureBearing: 1,
    exhibitCredit: 0,
    figuresPerSlide: 0,
    titlesWithFigure: 0,
    wordsPerSlide: { mean: 53, max: 53 },
    coverage: { mean: 0.31, min: 0.31 },
    halfEmpty: 1,
    emptyBelowPt: 100,
    longestSameRun: 1,
    compositions: ["full+points"],
    overflowCount: 0,
    figureSlidesNoSource: 0,
    sections: 0,
    designCheck: { ran: true, found: 0, left: 0 },
    jobUsd: 0.05,
    makerMs: 1000,
    jobSeconds: 30,
    stepUsd: {},
    perSlide: [
      {
        page: 2,
        composition: "full+points",
        exhibit: "words",
        refs: 0,
        figuresInReach: 3,
        words: 53,
        coverage: 0.31,
        emptyBelowPt: 100,
        sourced: false,
        overflow: 0,
      },
    ],
    codeRows: { r3: 0, r7: 0, r8: 2, r9: 2 },
  };
  const resultRow = (over: Partial<BenchResultRow> = {}): BenchResultRow => ({
    id: "r1",
    batchId: "b1",
    setId: "decks",
    setVersion: 1,
    caseId: "walkb",
    turnIndex: 0,
    runId: "run-1",
    roundId: "round-1",
    workspaceId: "ws-1",
    passed: true,
    checks: [
      { type: "slides_measures", pass: true, detail: "d", measures },
      {
        type: "deck_titles_judge",
        pass: true,
        detail: "j",
        scores: [
          { row: 1, score: 1, why: "two titles are topic labels", quote: "Market overview" },
        ],
      },
    ],
    usd: 0.1,
    ms: 1000,
    tier: "casual",
    createdAt: "2026-10-20T10:01:00.000Z",
    ...over,
  });
  const open = (results: BenchResultRow[] | null) => {
    apiFetchImpl.mockImplementation((path: string) =>
      path.startsWith("/admin/moe/bench/jobs/j1")
        ? Promise.resolve(JOB)
        : Promise.reject(Object.assign(new Error("HTTP 404"), { status: 404 }))
    );
    render(<JobPanel jobId="j1" onClose={() => undefined} results={results} />);
  };

  it("shows the measures table, with the judge's rows, from the result row graded in the job's workspace", async () => {
    open([resultRow()]);
    await waitFor(() => expect(screen.getByTestId("measures-table")).toBeTruthy());
    expect(screen.getAllByTestId("measures-slide")).toHaveLength(1);
    expect(screen.getByTestId("measures-deck-line").textContent).toContain(
      "rows 3/7/8/9 = 0/0/2/2"
    );
    expect(screen.getByTestId("measures-scores").textContent).toContain(
      "Row 1 (judge) 1/2: two titles are topic labels"
    );
  });

  it("hides the table when the only result row is for another workspace", async () => {
    open([resultRow({ workspaceId: "ws-other" })]);
    await waitFor(() => expect(screen.getByText("Plan versus result")).toBeTruthy());
    expect(screen.queryByTestId("measures-table")).toBeNull();
  });

  it("hides the table when the panel opened with no result rows (from the dock, a chat or a file)", async () => {
    open(null);
    await waitFor(() => expect(screen.getByText("Plan versus result")).toBeTruthy());
    expect(screen.queryByTestId("measures-table")).toBeNull();
  });
});

describe("countLine", () => {
  it("names the pick only when it differs from the offer's", () => {
    const base = { askedWords: null, note: null };
    expect(countLine({ ...base, asked: 4, offered: 5, picked: 5, made: 5 })).toBe(
      "Slides asked 4 · offered 5 · made 5"
    );
    expect(countLine({ ...base, asked: null, offered: 5, picked: 10, made: 9 })).toBe(
      "Slides asked ? · offered 5 · picked 10 · made 9"
    );
  });
});
