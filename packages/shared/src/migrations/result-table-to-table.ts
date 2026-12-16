/**
 * Sprint 26.1 — Pure migration helpers: legacy result-table block-data
 * shapes → unified TableBlockData + aiProvenance.
 *
 * Pre-26.1, every skill shipped a bespoke result-table block type
 * (`researchResultTable`, `marketSizingResultTable`, `swotResultTable`)
 * with a copy-pasted title bar / cost chip / citation pill / feedback
 * row stack. Three node types, three drift surfaces.
 *
 * Post-26.1, the canvas only renders `type: "table"` for skill output;
 * the chrome (AIProvenanceShell) reads from `data.aiProvenance`.
 *
 * These helpers do the legacy-shape → unified-shape conversion. They're
 * pure (no I/O, no clock reads) so they can run:
 *
 *   - On the read path inside the v2 block migration (registered in
 *     `migrations/blocks.ts`) to upgrade persisted rows on-the-fly.
 *   - On the SSE bridge's emit path to produce already-migrated blocks
 *     for newly-completed skill runs (Sprint 26.2 / 26.3 / 26.4 PRs).
 *
 * Drift defense — these helpers don't import from `@simplesurface/shared`'s
 * legacy block-type module to avoid circular imports inside the
 * migrations folder; they accept structurally-typed input and produce
 * structurally-typed output. The Zod schema in `validation/canvas.ts`
 * re-validates on save, which is the structural integrity gate.
 */

import type { TableBlockData, TableColumn, TableRow, TableAIProvenance } from "../types/canvas.js";

/* ── Legacy input shapes ──────────────────────────────────────── */

interface LegacyResearchResultPlayer {
  entityId: string;
  sourceId: string;
  rankInSearch: number;
  companyName: string;
  brief: string;
  justification: string;
  sourceUrl: string;
  sourceTitle: string;
}

interface LegacyResearchResultTableData {
  type: "researchResultTable";
  skillRunId: string;
  marketScope: string;
  geography: { country: string; region?: string; cities?: string[] };
  players: LegacyResearchResultPlayer[];
  queriesIssued: string[];
  sourcesScraped: number;
  meta: {
    costUsd: number;
    durationMs: number;
    modelId?: string;
    completedAt: string;
  };
}

interface LegacyMarketSizingResultTier {
  factId: string;
  sourceId: string;
  valueNative: number;
  valueUsd: number | null;
  amountUnit?: "unit" | "thousand" | "million" | "billion" | "crore" | "lakh";
  confidence: "high" | "med" | "low" | "unknown";
  justification: string;
  sourceUrl: string;
  sourceTitle: string;
}

interface LegacyMarketSizingResultTableData {
  type: "marketSizingResultTable";
  skillRunId: string;
  marketScope: string;
  geography: { country: string; region?: string; cities?: string[] };
  period:
    | { kind: "instant"; at: string }
    | { kind: "range"; from: string; to: string }
    | { kind: "fiscal"; year: number; quarter?: 1 | 2 | 3 | 4; jurisdiction?: string };
  currency: string;
  estimates: {
    tam: LegacyMarketSizingResultTier;
    sam: LegacyMarketSizingResultTier;
    som: LegacyMarketSizingResultTier;
  };
  methodology: "top_down" | "bottom_up" | "reconciled";
  queriesIssued: string[];
  sourcesScraped: number;
  meta: {
    costUsd: number;
    durationMs: number;
    modelId?: string;
    completedAt: string;
  };
}

interface LegacySwotBullet {
  factId: string;
  bullet: string;
  evidence: string;
  magnitude: "high" | "med" | "low";
  confidence: "high" | "med" | "low" | "unknown";
  sourceId: string;
  sourceUrl: string;
  sourceTitle: string;
}

interface LegacySwotResultTableData {
  type: "swotResultTable";
  skillRunId: string;
  subject: string;
  geography?: { country: string; region?: string; cities?: string[] };
  period:
    | { kind: "instant"; at: string }
    | { kind: "range"; from: string; to: string }
    | { kind: "fiscal"; year: number; quarter?: 1 | 2 | 3 | 4; jurisdiction?: string };
  quadrants: {
    strengths: LegacySwotBullet[];
    weaknesses: LegacySwotBullet[];
    opportunities: LegacySwotBullet[];
    threats: LegacySwotBullet[];
  };
  queriesIssued: string[];
  sourcesScraped: number;
  meta: {
    costUsd: number;
    durationMs: number;
    modelId?: string;
    completedAt: string;
  };
}

/* ── Period label helper ──────────────────────────────────────── */

function formatPeriodLabel(
  period:
    | { kind: "instant"; at: string }
    | { kind: "range"; from: string; to: string }
    | { kind: "fiscal"; year: number; quarter?: 1 | 2 | 3 | 4; jurisdiction?: string }
): string {
  if (period.kind === "fiscal") {
    return `FY${period.year}${period.jurisdiction ? ` (${period.jurisdiction})` : ""}`;
  }
  if (period.kind === "range") {
    return `${period.from} → ${period.to}`;
  }
  return `as of ${period.at}`;
}

/* ── Research → TableBlockData ───────────────────────────────── */

/**
 * Convert a legacy `researchResultTable` block-data into a unified
 * `TableBlockData` with `aiProvenance` metadata.
 *
 * Column shape: rank# | Player | Brief | Source. Citation lives on
 * each row's `citations[col_source]` as a `CitationCellData` so the
 * existing `CitationPill` render path applies. The `justification`
 * field travels through `extras.players[i].justification` — the
 * TableBlockNode's row-expand affordance (Sprint 26.2 follow-up)
 * reads it from there to keep the per-row "Show reasoning" panel
 * working without losing the AI's reasoning text.
 *
 * All AI columns are `aiLocked: true` — the analyst can't structurally
 * diverge from the run record (rename column, delete column, edit
 * cell). Mixed analyst-edits would silently desync the canvas from
 * skill_runs.output.
 */
export function migrateResearchResultToTable(
  legacy: LegacyResearchResultTableData
): TableBlockData {
  const columns: TableColumn[] = [
    { id: "col_rank", name: "#", type: "text", aiLocked: true, width: 60 },
    { id: "col_player", name: "Player", type: "text", aiLocked: true, width: 180 },
    { id: "col_brief", name: "Brief", type: "text", aiLocked: true, width: 280 },
    { id: "col_source", name: "Source", type: "citation", aiLocked: true, width: 80 },
  ];

  const rows: TableRow[] = legacy.players.map((p) => ({
    id: p.entityId,
    cells: {
      col_rank: String(p.rankInSearch),
      col_player: p.companyName,
      col_brief: p.brief,
      col_source: `[${p.rankInSearch}]`,
    },
    citations: {
      col_source: {
        sourceId: p.sourceId,
        sourceUrl: p.sourceUrl,
        sourceTitle: p.sourceTitle,
        rank: p.rankInSearch,
      },
    },
  }));

  const title = `Research results — ${legacy.marketScope}${
    legacy.geography.country ? ` (${legacy.geography.country})` : ""
  }`;

  const aiProvenance: TableAIProvenance = {
    skillRunId: legacy.skillRunId,
    skillName: "research",
    title,
    badgeLabel: "Research result",
    costUsd: legacy.meta.costUsd,
    durationMs: legacy.meta.durationMs,
    ...(legacy.meta.modelId !== undefined ? { modelId: legacy.meta.modelId } : {}),
    completedAt: legacy.meta.completedAt,
    sourcesScraped: legacy.sourcesScraped,
    queriesIssued: legacy.queriesIssued,
    extras: {
      marketScope: legacy.marketScope,
      geography: legacy.geography,
      // Per-row reasoning so the row-expand affordance (Sprint 26.2)
      // can recover justifications keyed by entityId without changing
      // the row.cells contract.
      perRowReasoning: legacy.players.reduce<
        Record<string, { justification: string; sourceUrl: string; sourceTitle: string }>
      >((acc, p) => {
        acc[p.entityId] = {
          justification: p.justification,
          sourceUrl: p.sourceUrl,
          sourceTitle: p.sourceTitle,
        };
        return acc;
      }, {}),
    },
  };

  return {
    type: "table",
    columns,
    rows,
    aiProvenance,
  };
}

/* ── Market Sizing → TableBlockData ──────────────────────────── */

/**
 * Convert a legacy `marketSizingResultTable` block-data into a unified
 * `TableBlockData`.
 *
 * Column shape: Tier | Native | USD | Confidence | Justification |
 * Source. The TAM/SAM/SOM rows are aiLocked + ordered by tier (TAM
 * first, SAM, SOM) so the analyst-defense projection ("here's the
 * funnel from total addressable to serviceable obtainable") survives
 * any sort attempt. `methodology` rides in `extras.methodology` so
 * the title-end-slot chip (top_down / reconciled / bottom_up) keeps
 * rendering after migration.
 */
export function migrateMarketSizingResultToTable(
  legacy: LegacyMarketSizingResultTableData
): TableBlockData {
  const columns: TableColumn[] = [
    { id: "col_tier", name: "Tier", type: "text", aiLocked: true, width: 60 },
    {
      id: "col_native",
      name: `Native (${legacy.currency})`,
      type: "currency",
      aiLocked: true,
      width: 140,
    },
    { id: "col_usd", name: "USD", type: "currency", aiLocked: true, width: 120 },
    { id: "col_confidence", name: "Confidence", type: "text", aiLocked: true, width: 110 },
    { id: "col_justification", name: "Justification", type: "text", aiLocked: true, width: 320 },
    { id: "col_source", name: "Source", type: "citation", aiLocked: true, width: 80 },
  ];

  const tierRow = (
    label: "TAM" | "SAM" | "SOM",
    rank: number,
    t: LegacyMarketSizingResultTier
  ): TableRow => ({
    id: `tier_${label.toLowerCase()}`,
    cells: {
      col_tier: label,
      col_native: String(t.valueNative),
      col_usd: t.valueUsd !== null ? String(t.valueUsd) : "—",
      col_confidence: t.confidence,
      col_justification: t.justification,
      col_source: `[${rank}]`,
    },
    citations: {
      col_source: {
        sourceId: t.sourceId,
        sourceUrl: t.sourceUrl,
        sourceTitle: t.sourceTitle,
        rank,
      },
    },
  });

  const rows: TableRow[] = [
    tierRow("TAM", 1, legacy.estimates.tam),
    tierRow("SAM", 2, legacy.estimates.sam),
    tierRow("SOM", 3, legacy.estimates.som),
  ];

  const periodLabel = formatPeriodLabel(legacy.period);
  const title = `Market sizing — ${legacy.marketScope} (${legacy.geography.country}, ${periodLabel})`;

  const aiProvenance: TableAIProvenance = {
    skillRunId: legacy.skillRunId,
    skillName: "market-sizing",
    title,
    badgeLabel: "Market sizing",
    costUsd: legacy.meta.costUsd,
    durationMs: legacy.meta.durationMs,
    ...(legacy.meta.modelId !== undefined ? { modelId: legacy.meta.modelId } : {}),
    completedAt: legacy.meta.completedAt,
    sourcesScraped: legacy.sourcesScraped,
    queriesIssued: legacy.queriesIssued,
    extras: {
      marketScope: legacy.marketScope,
      geography: legacy.geography,
      period: legacy.period,
      currency: legacy.currency,
      methodology: legacy.methodology,
      // Per-tier extras for downstream skill chaining (Forecast skill
      // in Phase 5 reads `factId` + `amountUnit` + raw native/USD).
      tierFactIds: {
        tam: legacy.estimates.tam.factId,
        sam: legacy.estimates.sam.factId,
        som: legacy.estimates.som.factId,
      },
      tierAmountUnits: {
        tam: legacy.estimates.tam.amountUnit,
        sam: legacy.estimates.sam.amountUnit,
        som: legacy.estimates.som.amountUnit,
      },
    },
  };

  return {
    type: "table",
    columns,
    rows,
    aiProvenance,
  };
}

/* ── SWOT → TableBlockData (grid layout) ─────────────────────── */

/**
 * Convert a legacy `swotResultTable` block-data into a unified
 * `TableBlockData` with `dataLayout: "grid"` + 2x2 quadrant grouping.
 *
 * Each bullet across the four quadrants becomes one row; the
 * `col_quadrant` column carries the quadrant key (strengths /
 * weaknesses / opportunities / threats) and is the `groupColId` the
 * grid renderer buckets on. Bullet text + evidence + magnitude +
 * confidence + source pill ride as additional columns rendered as
 * the bullet row's chip strip + tail citation pill.
 *
 * Per-quadrant `factId` + `bullet`-level `evidence` survive on
 * `row.cells` so downstream skill chaining (Forecast, Competitor
 * Matrix in Phase 6) can read them without a follow-up GET.
 */
export function migrateSwotResultToTable(legacy: LegacySwotResultTableData): TableBlockData {
  const columns: TableColumn[] = [
    { id: "col_quadrant", name: "Quadrant", type: "text", aiLocked: true, width: 0 }, // hidden in grid mode
    { id: "col_bullet", name: "Bullet", type: "text", aiLocked: true, width: 320 },
    { id: "col_evidence", name: "Evidence", type: "text", aiLocked: true, width: 280 },
    { id: "col_magnitude", name: "Magnitude", type: "text", aiLocked: true, width: 90 },
    { id: "col_confidence", name: "Confidence", type: "text", aiLocked: true, width: 100 },
    { id: "col_source", name: "Source", type: "citation", aiLocked: true, width: 70 },
  ];

  const buildRows = (
    quadrantKey: "strengths" | "weaknesses" | "opportunities" | "threats",
    bullets: LegacySwotBullet[],
    rankOffset: number
  ): TableRow[] =>
    bullets.map((b, i) => {
      const rank = rankOffset + i + 1;
      return {
        id: b.factId,
        cells: {
          col_quadrant: quadrantKey,
          col_bullet: b.bullet,
          col_evidence: b.evidence,
          col_magnitude: b.magnitude,
          col_confidence: b.confidence,
          col_source: `[${rank}]`,
        },
        citations: {
          col_source: {
            sourceId: b.sourceId,
            sourceUrl: b.sourceUrl,
            sourceTitle: b.sourceTitle,
            rank,
          },
        },
      };
    });

  const rows: TableRow[] = [
    ...buildRows("strengths", legacy.quadrants.strengths, 0),
    ...buildRows("weaknesses", legacy.quadrants.weaknesses, legacy.quadrants.strengths.length),
    ...buildRows(
      "opportunities",
      legacy.quadrants.opportunities,
      legacy.quadrants.strengths.length + legacy.quadrants.weaknesses.length
    ),
    ...buildRows(
      "threats",
      legacy.quadrants.threats,
      legacy.quadrants.strengths.length +
        legacy.quadrants.weaknesses.length +
        legacy.quadrants.opportunities.length
    ),
  ];

  const periodLabel = formatPeriodLabel(legacy.period);
  const geographyLabel = legacy.geography
    ? `${legacy.geography.country}${legacy.geography.region ? `/${legacy.geography.region}` : ""}`
    : "global";
  const title = `SWOT — ${legacy.subject} (${geographyLabel}, ${periodLabel})`;

  const aiProvenance: TableAIProvenance = {
    skillRunId: legacy.skillRunId,
    skillName: "swot",
    title,
    badgeLabel: "SWOT",
    costUsd: legacy.meta.costUsd,
    durationMs: legacy.meta.durationMs,
    ...(legacy.meta.modelId !== undefined ? { modelId: legacy.meta.modelId } : {}),
    completedAt: legacy.meta.completedAt,
    sourcesScraped: legacy.sourcesScraped,
    queriesIssued: legacy.queriesIssued,
    extras: {
      subject: legacy.subject,
      ...(legacy.geography ? { geography: legacy.geography } : {}),
      period: legacy.period,
    },
  };

  return {
    type: "table",
    columns,
    rows,
    dataLayout: "grid",
    gridConfig: {
      rows: 2,
      cols: 2,
      groupColId: "col_quadrant",
      groups: [
        { key: "strengths", title: "Strengths", position: 0 },
        { key: "weaknesses", title: "Weaknesses", position: 1 },
        { key: "opportunities", title: "Opportunities", position: 2 },
        { key: "threats", title: "Threats", position: 3 },
      ],
    },
    aiProvenance,
  };
}

/* ── Type guards (consumed by the v2 block migration step) ──── */

export function isLegacyResearchResultTableData(data: {
  type: string;
}): data is LegacyResearchResultTableData {
  return data.type === "researchResultTable";
}

export function isLegacyMarketSizingResultTableData(data: {
  type: string;
}): data is LegacyMarketSizingResultTableData {
  return data.type === "marketSizingResultTable";
}

export function isLegacySwotResultTableData(data: {
  type: string;
}): data is LegacySwotResultTableData {
  return data.type === "swotResultTable";
}
