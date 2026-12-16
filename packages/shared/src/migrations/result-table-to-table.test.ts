/**
 * Sprint 26.1 — Tests for the legacy-result-table → unified TableBlockData
 * migration helpers.
 *
 * Locks down the shape contract that the v2 block migration (and the
 * Sprint 26.2/26.3/26.4 SSE-bridge rewrites) will rely on:
 *
 *   - All AI columns are `aiLocked: true` (analyst can't structurally
 *     diverge from the run record on the canvas).
 *   - Citation cells live on `row.citations[colId]` keyed by the
 *     `citation`-typed column.
 *   - aiProvenance metadata mirrors AIProvenanceShellProps so the
 *     TableBlockNode render path threads through unchanged.
 *   - Per-row reasoning (research) + per-tier extras (market-sizing) +
 *     per-quadrant grouping (swot) survive the conversion so downstream
 *     skill chaining + the row-expand affordance keep working.
 */

import { describe, expect, it } from "vitest";
import {
  migrateResearchResultToTable,
  migrateMarketSizingResultToTable,
  migrateSwotResultToTable,
  isLegacyResearchResultTableData,
  isLegacyMarketSizingResultTableData,
  isLegacySwotResultTableData,
} from "./result-table-to-table";

/* ── Fixture builders ────────────────────────────────────────── */

const RESEARCH_FIXTURE = {
  type: "researchResultTable" as const,
  skillRunId: "11111111-1111-1111-1111-111111111111",
  marketScope: "EV charging",
  geography: { country: "India" },
  players: [
    {
      entityId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      sourceId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
      rankInSearch: 1,
      companyName: "Tata Power EZ Charge",
      brief: "Mumbai-based EV charging operator",
      justification: "Largest deployed network as of FY2025",
      sourceUrl: "https://example.com/tata-power",
      sourceTitle: "Tata Power EZ FY25",
    },
    {
      entityId: "cccccccc-cccc-cccc-cccc-cccccccccccc",
      sourceId: "dddddddd-dddd-dddd-dddd-dddddddddddd",
      rankInSearch: 2,
      companyName: "Statiq",
      brief: "Gurugram-based AC + DC fast-charging network",
      justification: "Strong tier-2 city expansion 2024-25",
      sourceUrl: "https://example.com/statiq",
      sourceTitle: "Statiq company brief",
    },
  ],
  queriesIssued: ["Top EV charging companies India 2025"],
  sourcesScraped: 12,
  meta: {
    costUsd: 0.12,
    durationMs: 18432,
    modelId: "claude-sonnet-4-6",
    completedAt: "2026-05-05T11:00:00Z",
  },
};

const MARKET_SIZING_FIXTURE = {
  type: "marketSizingResultTable" as const,
  skillRunId: "22222222-2222-2222-2222-222222222222",
  marketScope: "EV charging infrastructure",
  geography: { country: "India" },
  period: { kind: "fiscal" as const, year: 2025, jurisdiction: "IN" },
  currency: "INR",
  estimates: {
    tam: {
      factId: "ffffffff-ffff-ffff-ffff-ffffffff0001",
      sourceId: "ffffffff-ffff-ffff-ffff-ffffffff0002",
      valueNative: 12000000000,
      valueUsd: 144000000,
      amountUnit: "crore" as const,
      confidence: "high" as const,
      justification: "Sized via FY25 power sector additions",
      sourceUrl: "https://example.com/tam",
      sourceTitle: "MNRE FY25 Plan",
    },
    sam: {
      factId: "ffffffff-ffff-ffff-ffff-ffffffff0003",
      sourceId: "ffffffff-ffff-ffff-ffff-ffffffff0004",
      valueNative: 4000000000,
      valueUsd: 48000000,
      confidence: "med" as const,
      justification: "Subset addressable by tier-1 + tier-2",
      sourceUrl: "https://example.com/sam",
      sourceTitle: "Industry analyst SAM brief",
    },
    som: {
      factId: "ffffffff-ffff-ffff-ffff-ffffffff0005",
      sourceId: "ffffffff-ffff-ffff-ffff-ffffffff0006",
      valueNative: 800000000,
      valueUsd: null,
      confidence: "low" as const,
      justification: "5-year obtainable share given current capex",
      sourceUrl: "https://example.com/som",
      sourceTitle: "Top-down SOM estimate",
    },
  },
  methodology: "reconciled" as const,
  queriesIssued: ["Indian EV charging FY2025 market size"],
  sourcesScraped: 8,
  meta: {
    costUsd: 0.18,
    durationMs: 22112,
    modelId: "claude-sonnet-4-6",
    completedAt: "2026-05-05T11:30:00Z",
  },
};

const SWOT_FIXTURE = {
  type: "swotResultTable" as const,
  skillRunId: "33333333-3333-3333-3333-333333333333",
  subject: "Tata Power EZ Charge",
  geography: { country: "India" },
  period: { kind: "fiscal" as const, year: 2025 },
  quadrants: {
    strengths: [
      {
        factId: "00000000-0000-0000-0000-000000000001",
        bullet: "Largest charging network",
        evidence: "Public statements + MNRE filings",
        magnitude: "high" as const,
        confidence: "high" as const,
        sourceId: "00000000-0000-0000-0000-000000000s01",
        sourceUrl: "https://example.com/swot-s1",
        sourceTitle: "Tata Power Q4FY25",
      },
      {
        factId: "00000000-0000-0000-0000-000000000002",
        bullet: "Backed by Tata Power's grid relationships",
        evidence: "Parent integration",
        magnitude: "med" as const,
        confidence: "high" as const,
        sourceId: "00000000-0000-0000-0000-000000000s02",
        sourceUrl: "https://example.com/swot-s2",
        sourceTitle: "Tata annual report",
      },
      {
        factId: "00000000-0000-0000-0000-000000000003",
        bullet: "Scaled service organization",
        evidence: "Field force in 250+ cities",
        magnitude: "med" as const,
        confidence: "med" as const,
        sourceId: "00000000-0000-0000-0000-000000000s03",
        sourceUrl: "https://example.com/swot-s3",
        sourceTitle: "Tata operations brief",
      },
    ],
    weaknesses: [
      {
        factId: "00000000-0000-0000-0000-000000000004",
        bullet: "Margin pressure from low utilization",
        evidence: "Industry utilization figures",
        magnitude: "high" as const,
        confidence: "med" as const,
        sourceId: "00000000-0000-0000-0000-000000000w01",
        sourceUrl: "https://example.com/swot-w1",
        sourceTitle: "Sector utilization data",
      },
      {
        factId: "00000000-0000-0000-0000-000000000005",
        bullet: "Capex-heavy expansion model",
        evidence: "FY25 capex disclosures",
        magnitude: "med" as const,
        confidence: "high" as const,
        sourceId: "00000000-0000-0000-0000-000000000w02",
        sourceUrl: "https://example.com/swot-w2",
        sourceTitle: "Tata FY25 capex deck",
      },
      {
        factId: "00000000-0000-0000-0000-000000000006",
        bullet: "Software stack lags pure-plays",
        evidence: "App store reviews",
        magnitude: "low" as const,
        confidence: "med" as const,
        sourceId: "00000000-0000-0000-0000-000000000w03",
        sourceUrl: "https://example.com/swot-w3",
        sourceTitle: "App-store reviews brief",
      },
    ],
    opportunities: [
      {
        factId: "00000000-0000-0000-0000-000000000007",
        bullet: "Highway corridor build-out",
        evidence: "MNRE policy",
        magnitude: "high" as const,
        confidence: "high" as const,
        sourceId: "00000000-0000-0000-0000-000000000o01",
        sourceUrl: "https://example.com/swot-o1",
        sourceTitle: "MNRE corridor policy",
      },
      {
        factId: "00000000-0000-0000-0000-000000000008",
        bullet: "Fleet electrification partnerships",
        evidence: "OEM signed MOUs",
        magnitude: "med" as const,
        confidence: "med" as const,
        sourceId: "00000000-0000-0000-0000-000000000o02",
        sourceUrl: "https://example.com/swot-o2",
        sourceTitle: "OEM MOUs press release",
      },
      {
        factId: "00000000-0000-0000-0000-000000000009",
        bullet: "Grid balancing service revenue",
        evidence: "DERMS pilots",
        magnitude: "low" as const,
        confidence: "low" as const,
        sourceId: "00000000-0000-0000-0000-000000000o03",
        sourceUrl: "https://example.com/swot-o3",
        sourceTitle: "DERMS pilot summary",
      },
    ],
    threats: [
      {
        factId: "00000000-0000-0000-0000-00000000000a",
        bullet: "Pure-play DC fast-charge entrants",
        evidence: "VC funding rounds",
        magnitude: "high" as const,
        confidence: "high" as const,
        sourceId: "00000000-0000-0000-0000-000000000t01",
        sourceUrl: "https://example.com/swot-t1",
        sourceTitle: "Pure-play funding tracker",
      },
      {
        factId: "00000000-0000-0000-0000-00000000000b",
        bullet: "Battery-swap stations cannibalizing 2W",
        evidence: "2W swap networks",
        magnitude: "med" as const,
        confidence: "med" as const,
        sourceId: "00000000-0000-0000-0000-000000000t02",
        sourceUrl: "https://example.com/swot-t2",
        sourceTitle: "2W swap report",
      },
      {
        factId: "00000000-0000-0000-0000-00000000000c",
        bullet: "Tariff revisions hurt unit economics",
        evidence: "State-level tariff changes",
        magnitude: "med" as const,
        confidence: "low" as const,
        sourceId: "00000000-0000-0000-0000-000000000t03",
        sourceUrl: "https://example.com/swot-t3",
        sourceTitle: "Tariff change brief",
      },
    ],
  },
  queriesIssued: ["Tata Power EZ SWOT FY25"],
  sourcesScraped: 14,
  meta: {
    costUsd: 0.21,
    durationMs: 32444,
    modelId: "claude-sonnet-4-6",
    completedAt: "2026-05-05T12:00:00Z",
  },
};

/* ── Type guards ─────────────────────────────────────────────── */

describe("legacy result-table type guards", () => {
  it("identifies each legacy type", () => {
    expect(isLegacyResearchResultTableData(RESEARCH_FIXTURE)).toBe(true);
    expect(isLegacyMarketSizingResultTableData(MARKET_SIZING_FIXTURE)).toBe(true);
    expect(isLegacySwotResultTableData(SWOT_FIXTURE)).toBe(true);
  });

  it("rejects mismatched shapes", () => {
    expect(isLegacyResearchResultTableData({ type: "table" })).toBe(false);
    expect(isLegacyMarketSizingResultTableData({ type: "researchResultTable" })).toBe(false);
    expect(isLegacySwotResultTableData({ type: "marketSizingResultTable" })).toBe(false);
  });
});

/* ── Research migration ──────────────────────────────────────── */

describe("migrateResearchResultToTable", () => {
  const out = migrateResearchResultToTable(RESEARCH_FIXTURE);

  it('emits a `type: "table"` block-data', () => {
    expect(out.type).toBe("table");
  });

  it("creates 4 aiLocked columns: rank, player, brief, source", () => {
    expect(out.columns).toHaveLength(4);
    expect(out.columns.every((c) => c.aiLocked === true)).toBe(true);
    expect(out.columns.map((c) => c.id)).toEqual([
      "col_rank",
      "col_player",
      "col_brief",
      "col_source",
    ]);
    expect(out.columns.find((c) => c.id === "col_source")?.type).toBe("citation");
  });

  it("preserves player order via row order (not via sort affordances)", () => {
    expect(out.sortColumn).toBeUndefined();
    expect(out.rows.map((r) => r.cells.col_rank)).toEqual(["1", "2"]);
    expect(out.rows.map((r) => r.cells.col_player)).toEqual(["Tata Power EZ Charge", "Statiq"]);
  });

  it("attaches per-row citation metadata to col_source", () => {
    const row0 = out.rows[0];
    expect(row0.citations).toBeDefined();
    expect(row0.citations?.col_source.sourceUrl).toBe("https://example.com/tata-power");
    expect(row0.citations?.col_source.rank).toBe(1);
  });

  it("populates aiProvenance with skill metadata", () => {
    expect(out.aiProvenance).toBeDefined();
    expect(out.aiProvenance?.skillName).toBe("research");
    expect(out.aiProvenance?.skillRunId).toBe(RESEARCH_FIXTURE.skillRunId);
    expect(out.aiProvenance?.title).toContain("EV charging");
    expect(out.aiProvenance?.title).toContain("India");
    expect(out.aiProvenance?.badgeLabel).toBe("Research result");
    expect(out.aiProvenance?.costUsd).toBe(0.12);
    expect(out.aiProvenance?.modelId).toBe("claude-sonnet-4-6");
    expect(out.aiProvenance?.sourcesScraped).toBe(12);
  });

  it("preserves per-row reasoning via extras.perRowReasoning", () => {
    const reasoning = out.aiProvenance?.extras?.perRowReasoning as Record<
      string,
      { justification: string; sourceUrl: string; sourceTitle: string }
    >;
    expect(reasoning).toBeDefined();
    expect(reasoning[RESEARCH_FIXTURE.players[0].entityId].justification).toBe(
      "Largest deployed network as of FY2025"
    );
    expect(reasoning[RESEARCH_FIXTURE.players[1].entityId].justification).toBe(
      "Strong tier-2 city expansion 2024-25"
    );
  });

  it("preserves marketScope + geography in extras for downstream skill chaining", () => {
    expect(out.aiProvenance?.extras?.marketScope).toBe("EV charging");
    expect(out.aiProvenance?.extras?.geography).toEqual({ country: "India" });
  });
});

/* ── Market Sizing migration ─────────────────────────────────── */

describe("migrateMarketSizingResultToTable", () => {
  const out = migrateMarketSizingResultToTable(MARKET_SIZING_FIXTURE);

  it('emits `type: "table"` with 6 aiLocked columns', () => {
    expect(out.type).toBe("table");
    expect(out.columns).toHaveLength(6);
    expect(out.columns.every((c) => c.aiLocked === true)).toBe(true);
    expect(out.columns.map((c) => c.id)).toEqual([
      "col_tier",
      "col_native",
      "col_usd",
      "col_confidence",
      "col_justification",
      "col_source",
    ]);
  });

  it("native column header reflects display currency", () => {
    expect(out.columns.find((c) => c.id === "col_native")?.name).toBe("Native (INR)");
  });

  it("emits TAM, SAM, SOM rows in funnel order", () => {
    expect(out.rows.map((r) => r.cells.col_tier)).toEqual(["TAM", "SAM", "SOM"]);
    expect(out.rows.map((r) => r.cells.col_native)).toEqual([
      "12000000000",
      "4000000000",
      "800000000",
    ]);
  });

  it("renders USD as em-dash when valueUsd is null (FX-decline path)", () => {
    expect(out.rows[2].cells.col_usd).toBe("—");
  });

  it("attaches per-tier citations with rank 1/2/3", () => {
    expect(out.rows[0].citations?.col_source.rank).toBe(1);
    expect(out.rows[1].citations?.col_source.rank).toBe(2);
    expect(out.rows[2].citations?.col_source.rank).toBe(3);
  });

  it("populates aiProvenance with market-sizing metadata + extras", () => {
    expect(out.aiProvenance?.skillName).toBe("market-sizing");
    expect(out.aiProvenance?.title).toContain("Market sizing");
    expect(out.aiProvenance?.title).toContain("FY2025");
    expect(out.aiProvenance?.extras?.methodology).toBe("reconciled");
    expect(out.aiProvenance?.extras?.currency).toBe("INR");
    const tierIds = out.aiProvenance?.extras?.tierFactIds as Record<string, string>;
    expect(tierIds.tam).toBe(MARKET_SIZING_FIXTURE.estimates.tam.factId);
  });
});

/* ── SWOT migration ──────────────────────────────────────────── */

describe("migrateSwotResultToTable", () => {
  const out = migrateSwotResultToTable(SWOT_FIXTURE);

  it('emits `type: "table"` with `dataLayout: "grid"`', () => {
    expect(out.type).toBe("table");
    expect(out.dataLayout).toBe("grid");
  });

  it("populates a 2x2 gridConfig with quadrant grouping", () => {
    expect(out.gridConfig).toBeDefined();
    expect(out.gridConfig?.rows).toBe(2);
    expect(out.gridConfig?.cols).toBe(2);
    expect(out.gridConfig?.groupColId).toBe("col_quadrant");
    expect(out.gridConfig?.groups.map((g) => g.key)).toEqual([
      "strengths",
      "weaknesses",
      "opportunities",
      "threats",
    ]);
    expect(out.gridConfig?.groups.map((g) => g.position)).toEqual([0, 1, 2, 3]);
  });

  it("emits one row per bullet across all four quadrants", () => {
    expect(out.rows).toHaveLength(12); // 3 per quadrant × 4 quadrants
  });

  it("tags each row with its quadrant key in cells.col_quadrant", () => {
    const byQuadrant = out.rows.reduce<Record<string, number>>((acc, r) => {
      const q = r.cells.col_quadrant;
      acc[q] = (acc[q] ?? 0) + 1;
      return acc;
    }, {});
    expect(byQuadrant).toEqual({
      strengths: 3,
      weaknesses: 3,
      opportunities: 3,
      threats: 3,
    });
  });

  it("preserves bullet text + evidence + magnitude + confidence per row", () => {
    const firstStrength = out.rows.find((r) => r.cells.col_quadrant === "strengths");
    expect(firstStrength?.cells.col_bullet).toBe("Largest charging network");
    expect(firstStrength?.cells.col_evidence).toBe("Public statements + MNRE filings");
    expect(firstStrength?.cells.col_magnitude).toBe("high");
    expect(firstStrength?.cells.col_confidence).toBe("high");
  });

  it("attaches a citation pill per bullet with monotonically increasing rank", () => {
    const ranks = out.rows.map((r) => r.citations?.col_source.rank ?? 0);
    expect(ranks).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it("populates aiProvenance with SWOT metadata + subject in extras", () => {
    expect(out.aiProvenance?.skillName).toBe("swot");
    expect(out.aiProvenance?.title).toContain("Tata Power EZ Charge");
    expect(out.aiProvenance?.title).toContain("FY2025");
    expect(out.aiProvenance?.extras?.subject).toBe("Tata Power EZ Charge");
  });

  it("handles missing geography (global SWOT) gracefully", () => {
    const fixtureNoGeo = { ...SWOT_FIXTURE };
    delete (fixtureNoGeo as { geography?: unknown }).geography;
    const noGeoOut = migrateSwotResultToTable(fixtureNoGeo);
    expect(noGeoOut.aiProvenance?.title).toContain("global");
    expect(noGeoOut.aiProvenance?.extras?.geography).toBeUndefined();
  });
});
