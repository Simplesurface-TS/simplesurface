// @vitest-environment jsdom

/**
 * The eval results table: per-check pass/fail chips with detail, and the
 * compare marker where a result flipped against an earlier batch.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { BenchResultRow } from "@simplesurface/shared";

import { ResultsTable, batchDraftsWords, linesFromRows } from "../results-table";
import type { ResultLine } from "../use-eval-runner";

afterEach(() => cleanup());

const titles = { atlas: "Atlas Copco 2025 revenue", vague: "Ambiguous ask" };

const now: ResultLine[] = [
  {
    caseId: "atlas",
    turnIndex: 0,
    passed: false,
    usd: 0.2,
    ms: 61_000,
    checks: [
      { type: "answered", pass: true, detail: "112 words" },
      { type: "usd_max", pass: false, detail: "$0.2000 is over $0.1500" },
    ],
  },
  {
    caseId: "vague",
    turnIndex: 0,
    passed: true,
    usd: 0.01,
    ms: 4000,
    checks: [{ type: "no_refusal", pass: true, detail: "no refusal opener" }],
  },
];

const before: ResultLine[] = [
  {
    caseId: "atlas",
    turnIndex: 0,
    passed: true,
    usd: 0.1,
    ms: 50_000,
    checks: [
      { type: "answered", pass: true, detail: "98 words" },
      { type: "usd_max", pass: true, detail: "$0.1000 is within $0.1500" },
    ],
  },
  {
    caseId: "vague",
    turnIndex: 0,
    passed: true,
    usd: 0.01,
    ms: 4200,
    checks: [{ type: "no_refusal", pass: true, detail: "no refusal opener" }],
  },
];

describe("ResultsTable", () => {
  it("shows one row per case and turn with a pass or fail chip per check and its detail", () => {
    render(<ResultsTable lines={now} previous={null} titles={titles} />);
    const rows = screen.getAllByTestId("result-row");
    expect(rows).toHaveLength(2);

    const atlas = within(rows[0]!);
    expect(atlas.getByText("Atlas Copco 2025 revenue")).toBeTruthy();
    const chips = atlas.getAllByTestId("check-chip").map((c) => c.textContent);
    expect(chips).toEqual(["pass answered", "fail usd_max"]);
    expect(atlas.getAllByTestId("check-chip")[1]!.getAttribute("title")).toBe(
      "$0.2000 is over $0.1500"
    );
    expect(atlas.getByText(/\$0\.2000 is over/)).toBeTruthy();
    expect(screen.getByText(/1 of 2/)).toBeTruthy();
    expect(screen.queryByTestId("flip-marker")).toBeNull();
  });

  it("marks the row and the check that flipped against the previous batch", () => {
    render(<ResultsTable lines={now} previous={before} titles={titles} />);
    const rows = screen.getAllByTestId("result-row");

    const flipped = within(rows[0]!);
    expect(flipped.getByTestId("flip-marker").textContent).toBe("Flipped: was pass, now fail");
    expect(flipped.getAllByTestId("check-chip")[1]!.textContent).toContain("(was pass)");
    expect(flipped.getAllByTestId("check-chip")[0]!.textContent).not.toContain("was");

    const same = within(rows[1]!);
    expect(same.queryByTestId("flip-marker")).toBeNull();
    expect(same.getByText("Same (pass)")).toBeTruthy();
  });

  it("shows a turn the grader gave no verdict on as not graded, apart from the fails", () => {
    const lines: ResultLine[] = [
      ...now,
      {
        caseId: "grader",
        turnIndex: 0,
        passed: false,
        usd: 0.05,
        ms: 9000,
        checks: [
          { type: "answered", pass: true, detail: "7 words" },
          {
            type: "judge",
            pass: false,
            ungraded: true,
            detail: "grader error, not graded: the grader gave no verdict",
          },
        ],
      },
    ];
    render(<ResultsTable lines={lines} previous={null} titles={titles} />);
    const rows = screen.getAllByTestId("result-row");
    expect(screen.getByText(/1 of 3/)).toBeTruthy();
    expect(screen.getByTestId("not-graded-count").textContent).toBe(" · 1 not graded");
    expect(within(rows[0]!).getByText("Fail")).toBeTruthy();
    expect(within(rows[2]!).getByText("Not graded")).toBeTruthy();
    expect(within(rows[2]!).getAllByTestId("check-chip")[1]!.textContent).toBe("not graded judge");
  });

  it("no count of not graded turns when every turn was graded", () => {
    render(<ResultsTable lines={now} previous={null} titles={titles} />);
    expect(screen.queryByTestId("not-graded-count")).toBeNull();
  });

  it("says when a turn is not in the previous batch", () => {
    render(<ResultsTable lines={now} previous={[before[1]!]} titles={titles} />);
    expect(screen.getByText("Not in the previous batch")).toBeTruthy();
  });
});

describe("tiers read side by side", () => {
  const casual: ResultLine[] = now.map((l) => ({ ...l, tier: "casual" as const }));
  const serious: ResultLine[] = before.map((l) => ({ ...l, tier: "serious" as const }));

  it("names the tier of the batch and of the one compared with, and keeps each turn's cost beside its grade", () => {
    render(<ResultsTable lines={casual} previous={serious} titles={titles} />);
    expect(screen.getByTestId("batch-tier").textContent).toBe(" · Tier casual");
    expect(screen.getByTestId("previous-batch-tier").textContent).toBe(
      " · compared with tier serious"
    );
    const rows = screen.getAllByTestId("result-row");
    // The grade and the turn's spend sit in one cell.
    expect(within(rows[0]!).getAllByTestId("turn-usd")[0]!.textContent).toBe("$0.200");
    expect(rows[0]!.querySelector("td:nth-child(2)")!.textContent).toBe("Fail$0.200");
    // The other tier's spend for the same turn is in the compare cell.
    expect(within(rows[0]!).getByTestId("previous-usd").textContent).toBe(" · was $0.100");
  });

  it("takes the tier from the props when the lines carry none, and says nothing when nothing does", () => {
    const { unmount } = render(
      <ResultsTable lines={now} previous={null} titles={titles} tier="serious" />
    );
    expect(screen.getByTestId("batch-tier").textContent).toBe(" · Tier serious");
    expect(screen.queryByTestId("previous-batch-tier")).toBeNull();
    unmount();
    render(<ResultsTable lines={now} previous={null} titles={titles} />);
    expect(screen.queryByTestId("batch-tier")).toBeNull();
  });

  it("linesFromRows carries each row's tier", () => {
    const row = (tier: "casual" | "serious"): BenchResultRow => ({
      id: "r",
      batchId: "b",
      setId: "core",
      setVersion: 1,
      caseId: "a",
      turnIndex: 0,
      runId: "r",
      roundId: "x",
      workspaceId: "w",
      passed: true,
      checks: [],
      usd: 0,
      ms: 0,
      createdAt: "2026-10-15T10:01:00Z",
      tier,
    });
    expect(linesFromRows([row("serious")])[0]!.tier).toBe("serious");
    expect(linesFromRows([row("casual")])[0]!.tier).toBe("casual");
  });

  it("shows the usd_within_tier check like any other", () => {
    const line: ResultLine = {
      caseId: "atlas",
      turnIndex: 0,
      passed: false,
      usd: 0.2,
      ms: 1,
      tier: "casual",
      checks: [
        { type: "usd_within_tier", pass: false, detail: "$0.2000 is over casual's $0.1250" },
      ],
    };
    render(<ResultsTable lines={[line]} previous={null} titles={titles} />);
    const chip = screen.getByTestId("check-chip");
    expect(chip.textContent).toBe("fail usd_within_tier");
    expect(chip.getAttribute("title")).toBe("$0.2000 is over casual's $0.1250");
  });
});

describe("linesFromRows", () => {
  it("keeps case order by time and turn order within a case", () => {
    const row = (caseId: string, turnIndex: number, createdAt: string): BenchResultRow => ({
      id: `${caseId}${turnIndex}`,
      batchId: "b",
      setId: "core",
      setVersion: 1,
      caseId,
      turnIndex,
      runId: "r",
      roundId: "x",
      workspaceId: "w",
      passed: true,
      checks: [],
      usd: 0,
      ms: 0,
      tier: "casual",
      createdAt,
    });
    const lines = linesFromRows([
      row("b", 1, "2026-10-15T10:03:00Z"),
      row("a", 0, "2026-10-15T10:01:00Z"),
      row("b", 0, "2026-10-15T10:03:00Z"),
    ]);
    expect(lines.map((l) => `${l.caseId}${l.turnIndex}`)).toEqual(["a0", "b0", "b1"]);
  });

  describe("what a batch ran on, and the run behind each row", () => {
    const stored = (over: Partial<BenchResultRow>): BenchResultRow => ({
      id: "r1",
      batchId: "b",
      setId: "decks",
      setVersion: 1,
      caseId: "atlas",
      turnIndex: 0,
      runId: "run-1",
      roundId: "round-1",
      workspaceId: "ws-1",
      passed: true,
      checks: [{ type: "answered", pass: true, detail: "ok" }],
      usd: 0.01,
      ms: 1000,
      tier: "casual",
      createdAt: "2026-11-06T10:00:00Z",
      ...over,
    });

    it("says the batch and each row ran on your drafts, with the version and keys", () => {
      const drafts = { version: 12, draft: true, keys: ["prompt:agent.MOE_ROLE"] };
      const lines = linesFromRows([
        stored({ content: drafts }),
        stored({ id: "r2", caseId: "vague", content: drafts }),
      ]);
      render(<ResultsTable lines={lines} previous={null} titles={titles} />);
      expect(screen.getByTestId("batch-drafts").textContent).toBe(
        " · on your drafts · v12 · 1 key: prompt:agent.MOE_ROLE"
      );
      expect(screen.getAllByTestId("row-drafts")).toHaveLength(2);
    });

    it("says nothing of drafts for a batch on the published content, and 'partly' for a mix", () => {
      const live = linesFromRows([stored({ content: { version: 12, draft: false } })]);
      render(<ResultsTable lines={live} previous={null} titles={titles} />);
      expect(screen.queryByTestId("batch-drafts")).toBeNull();
      expect(screen.queryByTestId("row-drafts")).toBeNull();
      expect(
        batchDraftsWords([...live, { ...live[0]!, caseId: "x", content: { draft: true } }])
      ).toBe("partly on your drafts (1 of 2 turns)");
    });

    it("reads drafts or published from each stored record: 'on published v11' when it says draft false", () => {
      const lines = linesFromRows([
        stored({ content: { version: 11, draft: false } }),
        stored({ id: "r2", caseId: "vague", content: { version: 11, draft: false } }),
      ]);
      render(<ResultsTable lines={lines} previous={null} titles={titles} />);
      expect(screen.getByTestId("batch-published").textContent).toBe(" · on published v11");
      expect(screen.getAllByTestId("row-published").map((e) => e.textContent)).toEqual([
        "on published v11",
        "on published v11",
      ]);
      expect(screen.queryByTestId("batch-drafts")).toBeNull();
      expect(screen.queryByTestId("row-drafts")).toBeNull();
    });

    it("a drafts batch says so and never 'published'; a row with no record says neither", () => {
      const drafted = linesFromRows([
        stored({ content: { version: 11, draft: true, keys: ["a"] } }),
      ]);
      const { unmount } = render(<ResultsTable lines={drafted} previous={null} titles={titles} />);
      expect(screen.getByTestId("batch-drafts")).toBeTruthy();
      expect(screen.queryByTestId("batch-published")).toBeNull();
      expect(screen.queryByTestId("row-published")).toBeNull();
      unmount();
      render(<ResultsTable lines={linesFromRows([stored({})])} previous={null} titles={titles} />);
      expect(screen.queryByTestId("batch-published")).toBeNull();
      expect(screen.queryByTestId("row-published")).toBeNull();
    });

    it("a row's Detail opens its run in Steps and the file job it started", () => {
      const onOpenRun = vi.fn();
      const onOpenJob = vi.fn();
      render(
        <ResultsTable
          lines={linesFromRows([stored({ jobId: "job-9" })])}
          previous={null}
          titles={titles}
          onOpenRun={onOpenRun}
          onOpenJob={onOpenJob}
        />
      );
      const run = screen.getByTestId("result-run");
      expect(run.textContent).toContain("run run-1 · round round-1 · job job-9");
      fireEvent.click(within(run).getByRole("button", { name: "Open the run in Steps" }));
      expect(onOpenRun).toHaveBeenCalledWith({
        runId: "run-1",
        roundId: "round-1",
        workspaceId: "ws-1",
        tier: "casual",
      });
      fireEvent.click(within(run).getByRole("button", { name: "Open the file job" }));
      expect(onOpenJob).toHaveBeenCalledWith("job-9");
    });
  });
});

describe("one case played more than once in a batch", () => {
  const row = (n: number): BenchResultRow => ({
    id: `r${n}`,
    batchId: "b",
    setId: "core",
    setVersion: 1,
    caseId: "vague",
    turnIndex: 0,
    runId: `run-${n}`,
    roundId: `round-${n}`,
    workspaceId: "ws",
    passed: n !== 2,
    checks: [{ type: "answered", pass: n !== 2, detail: `try ${n}` }],
    usd: 0.1,
    ms: 1000,
    tier: "casual",
    createdAt: `2026-11-08T10:0${n}:00.000Z`,
  });

  it("shows three labelled rows, each with its own checks and spend, and counts turns across them", () => {
    const lines = linesFromRows([row(3), row(1), row(2)]);
    expect(lines.map((l) => l.repeat)).toEqual([1, 2, 3]);
    render(<ResultsTable lines={lines} previous={null} titles={titles} />);
    const rows = screen.getAllByTestId("result-row");
    expect(rows).toHaveLength(3);
    expect(screen.getAllByTestId("row-repeat").map((e) => e.textContent?.trim())).toEqual([
      "· run 1 of 3",
      "· run 2 of 3",
      "· run 3 of 3",
    ]);
    expect(within(rows[1]!).getByText(/fail answered/)).toBeTruthy();
    expect(screen.getAllByTestId("turn-usd")).toHaveLength(3);
    expect(screen.getByText("2 of 3", { selector: "strong" })).toBeTruthy();
  });

  it("labels nothing when a case was played once", () => {
    render(<ResultsTable lines={linesFromRows([row(1)])} previous={null} titles={titles} />);
    expect(screen.queryByTestId("row-repeat")).toBeNull();
  });
});
