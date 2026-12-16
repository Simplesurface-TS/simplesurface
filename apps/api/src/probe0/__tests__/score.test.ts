// Step 9 tests (PROBE-0-BRIEF-2026-09-24.md §12 step 9, §10). computeScorecard() reads a run
// folder's own output files and never re-runs the pipeline -- this builds a small fake run
// folder by hand (not via runPipeline()) so each §10 line can be pinned to a known answer.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { computeScorecard } from "../score.js";
import type { CallLogEntry, FieldResult, LedgerEntry, Source } from "../types.js";
import type { EventEntry, Funnel } from "../outputs.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "probe0-score-"));
  mkdirSync(join(dir, "pages"), { recursive: true });
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function write(path: string, data: unknown): void {
  writeFileSync(join(dir, path), typeof data === "string" ? data : JSON.stringify(data, null, 2));
}
function writeJsonl(path: string, lines: unknown[]): void {
  writeFileSync(
    join(dir, path),
    lines.map((l) => JSON.stringify(l)).join("\n") + (lines.length ? "\n" : "")
  );
}

const fieldA: FieldResult = {
  // lap1, confirmed, a sentence passage whose text literally contains sourceValueText -- M2 hit.
  fieldId: "market.demand:demand:2021",
  final: "confirmed",
  filledAt: "lap1",
  acceptedOnRetry: false,
  attemptsUsed: 0,
  value: 42.1,
  unit: "Mt",
  sourceValueText: "42.1 million tonnes",
  passageId: "S1-p1",
  url: "https://example.gov/report",
};
const fieldB: FieldResult = {
  // repick, confirmed, a table-row passage from a PDF source -- exercises acceptedOnRetry,
  // tableRowHits and pdfHits together.
  fieldId: "market.cost_structure:energy:europe",
  final: "confirmed",
  filledAt: "repick",
  acceptedOnRetry: true,
  attemptsUsed: 1,
  value: 21.5,
  unit: "%",
  sourceValueText: "21.5",
  // pages/S2.txt (below): S2-p1 is the caption sentence, S2-p2 is the "Energy" table row --
  // cutPage() numbers passages in reading order, caption first (verified with cutPage() directly
  // before pinning this).
  passageId: "S2-p2",
  url: "https://tradepress.example/costs.pdf",
};
const fieldC: FieldResult = {
  // a gap, so it is excluded from acceptedSource entirely; exercises gapReasonCounts.
  fieldId: "market.trade:na_latam:volume",
  final: "gap",
  filledAt: null,
  acceptedOnRetry: false,
  attemptsUsed: 2,
  nearest: { candidateId: "S3-p1#n1", reason: "bound region 'EU-27' is not global" },
};
const fieldD: FieldResult = {
  // lap2a, amber, but its passageId points at text that does NOT contain sourceValueText --
  // pins the M2-miss path (§10: "a miss is a bug", so the scorecard must still surface it).
  fieldId: "market.energy:gas:Q1 2026",
  final: "amber",
  filledAt: "lap2a",
  acceptedOnRetry: false,
  attemptsUsed: 1,
  value: 999,
  unit: "kt",
  sourceValueText: "999 kt",
  passageId: "S1-p2",
  url: "https://example.gov/report",
};

function setUpRunFolder(): void {
  write("results.json", { fields: [fieldA, fieldB, fieldC, fieldD] });

  writeJsonl("calls.jsonl", [
    {
      callId: "T1:search:1",
      seq: 1,
      mode: "dry",
      stage: "lap1",
      kind: "exa_search",
      host: "api.exa.ai",
      startedAt: new Date().toISOString(),
      ms: 300,
      usd: 0.007,
      usdSource: "exa_costDollars",
      attempts: 1,
      reservedUsd: 0.007,
    } satisfies CallLogEntry,
    {
      callId: "T1:lap1",
      seq: 2,
      mode: "dry",
      stage: "lap1",
      kind: "model",
      host: "together",
      model: "deepseek-v4-flash",
      startedAt: new Date().toISOString(),
      ms: 800,
      usd: 0.002,
      usdSource: "tokens_x_models.ts",
      finish: "stop",
      attempts: 1,
      reservedUsd: 0.01,
    } satisfies CallLogEntry,
    {
      // fireworks is deepseek-v4-pro's FALLBACK host (models.ts: together listed first since 2026-09-26) --
      // this call is the one that pins failoverCount to 1.
      callId: "T2:repick",
      seq: 3,
      mode: "dry",
      stage: "repick",
      kind: "model",
      host: "fireworks",
      model: "deepseek-v4-pro",
      startedAt: new Date().toISOString(),
      ms: 1200,
      usd: 0.02,
      usdSource: "tokens_x_models.ts",
      finish: "length",
      attempts: 1,
      reservedUsd: 0.05,
    } satisfies CallLogEntry,
    {
      callId: "T3:chase:1",
      seq: 4,
      mode: "dry",
      stage: "chase",
      kind: "model",
      host: "together",
      model: "deepseek-v4-pro",
      startedAt: new Date().toISOString(),
      ms: 500,
      usd: 0.01,
      usdSource: "tokens_x_models.ts",
      finish: "stop",
      attempts: 1,
      reservedUsd: 0.02,
    } satisfies CallLogEntry,
  ]);

  writeJsonl("ledger.jsonl", [
    {
      seq: 1,
      callId: "T1:search:1",
      kind: "exa_search",
      stage: "lap1",
      reservedUsd: 0.007,
      actualUsd: 0.007,
      status: "settled",
      capUsd: 1.5,
      committedAfterUsd: 0.007,
      at: new Date().toISOString(),
    } satisfies LedgerEntry,
    {
      seq: 2,
      callId: "T1:lap1",
      kind: "model",
      stage: "lap1",
      reservedUsd: 0.01,
      actualUsd: 0.002,
      status: "settled",
      capUsd: 1.5,
      committedAfterUsd: 0.009,
      at: new Date().toISOString(),
    } satisfies LedgerEntry,
    {
      seq: 3,
      callId: "T9:search:1",
      kind: "exa_search",
      stage: "chase",
      reservedUsd: 0.007,
      actualUsd: null,
      status: "refused",
      capUsd: 1.5,
      committedAfterUsd: 0.009,
      at: new Date().toISOString(),
    } satisfies LedgerEntry,
  ]);

  const t0 = Date.now();
  writeJsonl("events.jsonl", [
    { ms: 0, at: new Date(t0).toISOString(), kind: "go" },
    {
      ms: 1000,
      at: new Date(t0 + 1000).toISOString(),
      kind: "value_settled",
      detail: { fieldId: fieldA.fieldId, stage: "lap1", outcome: "confirmed" },
    },
    {
      ms: 4000,
      at: new Date(t0 + 4000).toISOString(),
      kind: "value_settled",
      detail: { fieldId: fieldD.fieldId, stage: "lap2a", outcome: "amber" },
    },
    {
      ms: 2000,
      at: new Date(t0 + 2000).toISOString(),
      kind: "stage_end",
      detail: { stage: "lap1" },
    },
    {
      ms: 9000,
      at: new Date(t0 + 9000).toISOString(),
      kind: "done",
      detail: { stoppedReason: null },
    },
  ] satisfies EventEntry[]);

  const funnel: Funnel = {
    searches: [],
    reads: [
      {
        url: "https://example.gov/report",
        sourceId: "S1",
        readInFull: true,
        format: "html",
        candidates: 3,
        ms: 400,
      },
      {
        url: "https://tradepress.example/costs.pdf",
        sourceId: "S2",
        readInFull: false,
        format: "pdf",
        candidates: 2,
        ms: 900,
      },
      {
        url: "https://dry.probe0.invalid/always-fails",
        sourceId: "",
        readInFull: false,
        format: "html",
        candidates: 0,
        ms: 150,
      },
    ],
    calls: [
      {
        kind: "pointer",
        callId: "T1:lap1",
        passageIds: ["S1-p1"],
        picks: [{ fieldId: fieldA.fieldId, candidateId: "S1-p1#n1" }],
      },
      {
        kind: "repick",
        callId: "T2:repick",
        passageIds: ["S2-p2"],
        picks: [{ fieldId: fieldB.fieldId, candidateId: "S2-p2#n1" }],
      },
    ],
    fields: [],
    stageCounts: { lap1Gaps: 2, twoAFills: 1, chaseFills: 0, gapsLeft: 1 },
    ledgerRefusalsByKind: { exa_search: 1 },
  };
  write("funnel.json", funnel);

  const sources: Source[] = [
    {
      id: "S1",
      url: "https://example.gov/report",
      title: "Report",
      host: "example.gov",
      tier: 1,
      format: "html",
      exaPublished: "2026-01-01",
      textDate: null,
      pageDate: "2026-01-01",
      pageDateFrom: "exa",
      chars: 200,
      readInFull: true,
      convention: "dot-decimal",
      contentSha256: "x",
      via: "lap1",
      readMs: 400,
      fetchedAt: new Date().toISOString(),
    },
    {
      id: "S2",
      url: "https://tradepress.example/costs.pdf",
      title: "Costs",
      host: "tradepress.example",
      tier: 3,
      format: "pdf",
      exaPublished: null,
      textDate: "2026-02-01",
      pageDate: "2026-02-01",
      pageDateFrom: "text",
      chars: 300,
      readInFull: false,
      convention: "dot-decimal",
      contentSha256: "y",
      via: "lap1",
      readMs: 900,
      fetchedAt: new Date().toISOString(),
    },
  ];
  write("pages/index.json", sources);

  // Global containerboard demand rose from <n1>42.1 million tonnes</n1> in 2021 -- a real
  // sentence passage; cutPage() will find "42.1 million tonnes" inside it (M2 hit for field A).
  write(
    "pages/S1.txt",
    "Global containerboard demand rose from 42.1 million tonnes in 2021 to 43.0 Mt in 2022.\n\nGas prices held near 40 EUR/MWh in the quarter."
  );
  // A markdown table so S2-p1 is a table_row passage (for field B's tableRowHits).
  write(
    "pages/S2.txt",
    "Cost structure, Europe 2025\n\n| Component | Share |\n| --- | --- |\n| Energy | 21.5 |\n| Labour | 14 |\n"
  );
}

describe("probe0 score: computeScorecard", () => {
  it("computes q overall and by exhibit from results.json alone", () => {
    setUpRunFolder();
    const sc = computeScorecard(dir);
    expect(sc.q.overall).toBeCloseTo(1 / 4, 6); // 1 gap of 4
    expect(sc.gapsAfterLap2).toBe(1);
    expect(sc.q.byExhibit["market.demand"]).toBeCloseTo(0, 6);
    expect(sc.q.byExhibit["market.trade"]).toBeCloseTo(1, 6);
  });

  it("M1/M1r: confirmed and accepted-on-retry shares over researched fields (4 researched)", () => {
    setUpRunFolder();
    const sc = computeScorecard(dir);
    expect(sc.quality.m1).toBeCloseTo(2 / 4, 6); // A and B confirmed
    expect(sc.quality.m1r).toBeCloseTo(1 / 4, 6); // B only
  });

  it("M2: 3 accepted values checked (A, B, D), 2 hits (A, B), D is the pinned miss", () => {
    setUpRunFolder();
    const sc = computeScorecard(dir);
    const ac = sc.quality.acceptedSource;
    expect(ac.checked).toBe(3);
    expect(ac.m2Hits).toBe(2);
    expect(ac.m2MissFieldIds).toEqual([fieldD.fieldId]);
  });

  it("table-row and PDF shares of accepted values: only B is a table row, and only B is a PDF", () => {
    setUpRunFolder();
    const sc = computeScorecard(dir);
    const ac = sc.quality.acceptedSource;
    expect(ac.tableRowHits).toBe(1);
    expect(ac.pdfHits).toBe(1);
  });

  it("gapReasonCounts normalizes quoted tokens so the region-mismatch reason still groups", () => {
    setUpRunFolder();
    const sc = computeScorecard(dir);
    expect(sc.quality.gapReasonCounts["bound region '…' is not global"]).toBe(1);
  });

  it("read shares come from funnel.json's reads[] (lap-1 only): 1 of 3 reads failed, 1 of 2 ok reads is a PDF", () => {
    setUpRunFolder();
    const sc = computeScorecard(dir);
    expect(sc.quality.reads.total).toBe(3);
    expect(sc.quality.reads.failedShare).toBeCloseTo(1 / 3, 6);
    expect(sc.quality.reads.pdfShare).toBeCloseTo(1 / 2, 6);
    expect(sc.quality.reads.readInFullShare).toBeCloseTo(1 / 2, 6);
  });

  it("repickFlagRate: funnel.json's own repick call names exactly field B, over 4 researched fields", () => {
    setUpRunFolder();
    const sc = computeScorecard(dir);
    expect(sc.quality.repickFlagRate).toBeCloseTo(1 / 4, 6);
  });

  it("failoverCount: the repick call answered from fireworks, deepseek-v4-pro's fallback host", () => {
    setUpRunFolder();
    const sc = computeScorecard(dir);
    expect(sc.quality.failoverCount).toBe(1);
  });

  it("hostCounts and finishLengthCount come straight from calls.jsonl", () => {
    setUpRunFolder();
    const sc = computeScorecard(dir);
    expect(sc.quality.hostCounts).toEqual({ "api.exa.ai": 1, together: 2, fireworks: 1 });
    expect(sc.quality.finishLengthCount).toBe(1); // T2:repick only
  });

  it("cost: total comes from the ledger's own settled amounts (F5b), not calls.jsonl", () => {
    setUpRunFolder();
    const sc = computeScorecard(dir);
    // This fixture's ledger.jsonl only has 3 lines (T1:search:1 and T1:lap1 settled, T9:search:1
    // refused) -- T2:repick and T3:chase:1 are in calls.jsonl but were never reserved on the
    // ledger in this fixture, deliberately, to exercise the mismatch warning below.
    expect(sc.cost.totalUsd).toBeCloseTo(0.007 + 0.002, 6);
    expect(sc.cost.perResearchedValueUsd).toBeCloseTo(sc.cost.totalUsd / 4, 6);
    expect(sc.cost.byKind).toEqual({ exa_search: 0.007, model: 0.002 });
    expect(sc.cost.reservedVsActual.exa_search).toEqual({
      reservedUsd: 0.007 + 0.007,
      actualUsd: 0.007,
    });
    expect(sc.cost.ledgerRefusalsByKind).toEqual({ exa_search: 1 });
  });

  it("cost: warns when calls.jsonl and the ledger disagree by more than 0.1 cent (F5b)", () => {
    setUpRunFolder();
    const sc = computeScorecard(dir);
    expect(sc.cost.callsJsonlTotalUsd).toBeCloseTo(0.007 + 0.002 + 0.02 + 0.01, 6);
    expect(sc.cost.mismatchWarning).toBeTruthy();
    expect(sc.cost.mismatchWarning).toContain("calls.jsonl totals");
  });

  it("latency: go->first value, go->lap1 done, go->section filled, and the longest inter-value gap", () => {
    setUpRunFolder();
    const sc = computeScorecard(dir);
    expect(sc.latency.goToFirstValueMs).toBe(1000);
    expect(sc.latency.goToLap1DoneMs).toBe(2000);
    expect(sc.latency.goToSectionFilledMs).toBe(9000);
    expect(sc.latency.longestGapBetweenValueEventsMs).toBe(3000); // 4000 - 1000
  });

  it("F5h: goToFirstValueMs skips null/rejected settlements, landing on the first real number", () => {
    write("results.json", { fields: [] });
    const t0 = Date.now();
    writeJsonl("events.jsonl", [
      { ms: 0, at: new Date(t0).toISOString(), kind: "go" },
      {
        ms: 500,
        at: new Date(t0 + 500).toISOString(),
        kind: "value_settled",
        detail: { fieldId: "x", stage: "lap1", outcome: "null" },
      },
      {
        ms: 800,
        at: new Date(t0 + 800).toISOString(),
        kind: "value_settled",
        detail: { fieldId: "y", stage: "lap1", outcome: "rejected" },
      },
      {
        ms: 1500,
        at: new Date(t0 + 1500).toISOString(),
        kind: "value_settled",
        detail: { fieldId: "z", stage: "lap1", outcome: "confirmed" },
      },
    ] satisfies EventEntry[]);
    const sc = computeScorecard(dir);
    expect(sc.latency.goToFirstValueMs).toBe(1500);
  });

  it("longest silence counts only numbers and final gaps, never intermediate null/rejected picks", () => {
    write("results.json", { fields: [] });
    const t0 = Date.now();
    const settled = (ms: number, outcome: string): EventEntry => ({
      ms,
      at: new Date(t0 + ms).toISOString(),
      kind: "value_settled",
      detail: { fieldId: `f${ms}`, stage: "lap1", outcome },
    });
    writeJsonl("events.jsonl", [
      { ms: 0, at: new Date(t0).toISOString(), kind: "go" },
      settled(500, "null"),
      settled(800, "rejected"),
      settled(1000, "confirmed"),
      settled(3000, "null"),
      settled(5000, "rejected"),
      settled(9000, "amber"),
      settled(12000, "gap"),
    ] satisfies EventEntry[]);
    const sc = computeScorecard(dir);
    // Numbers and final gaps at 1000, 9000, 12000: the silence the analyst sat through is 8000 ms.
    // Counting every settlement split it into 2000 + 2000 + 4000 and reported 4000.
    expect(sc.latency.longestGapBetweenValueEventsMs).toBe(8000);
  });

  it("F5h: chaseFillRate is filled-by-chase / entered-chase (funnel's own chase call fieldIds)", () => {
    write("results.json", {
      fields: [
        {
          fieldId: "a",
          final: "confirmed",
          filledAt: "chase",
          acceptedOnRetry: false,
          attemptsUsed: 1,
        },
        { fieldId: "b", final: "gap", filledAt: null, acceptedOnRetry: false, attemptsUsed: 0 },
        { fieldId: "c", final: "gap", filledAt: null, acceptedOnRetry: false, attemptsUsed: 0 },
      ] satisfies FieldResult[],
    });
    const funnel: Funnel = {
      searches: [],
      reads: [],
      calls: [
        {
          kind: "chase",
          callId: "x:chase:1",
          passageIds: [],
          picks: [],
          fieldIds: ["a", "b", "c"],
        },
      ],
      fields: [],
      stageCounts: { lap1Gaps: 0, twoAFills: 0, chaseFills: 1, gapsLeft: 2 },
      ledgerRefusalsByKind: {},
    };
    write("funnel.json", funnel);
    const sc = computeScorecard(dir);
    // 1 filled (a) of 3 the chase batch actually saw (a, b, c) -- not the old proxy, which read
    // 100% here (chaseFills=1 / gapsGivenToChase, where the proxy's own count also came out 1).
    expect(sc.chaseFillRate).toBeCloseTo(1 / 3, 6);
  });

  it("returns zeroed, non-throwing values when the run folder is missing every optional file", () => {
    mkdirSync(join(dir, "pages"), { recursive: true });
    write("results.json", { fields: [] });
    const sc = computeScorecard(dir);
    expect(sc.q.overall).toBe(0);
    expect(sc.quality.reads.total).toBe(0);
    expect(sc.quality.acceptedSource.checked).toBe(0);
    expect(sc.cost.totalUsd).toBe(0);
    expect(sc.cost.mismatchWarning).toBeNull(); // nothing in either file -- no mismatch to warn about
  });
});
