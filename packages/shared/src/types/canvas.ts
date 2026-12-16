/* ──────────────────────────────────────────────────
   Canvas Types — library-agnostic data structures
   for block-based spatial canvas persistence.
   ────────────────────────────────────────────────── */
import type { ChartFromTable } from "./canvas-chart.js";

/**
 * The one list of canvas block types (C2). Everything that needs to know which types exist reads it from here:
 *  - `saved`: the server accepts the type in a saved canvas (validation/canvas.ts). Retired types stay `saved` so old
 *    rows never fail validation.
 *  - `node`: the screen's renderer for it (apps/web canvas-area `nodeTypes`); null = no renderer, so the web drops
 *    blocks of that type when a canvas loads (a "ghost").
 *  - `moe`: Moe's canvas tools make and edit this type (place_on_canvas, change_on_canvas). A chart is made from a
 *    table block (C4), never typed in; images arrive through Moe's own picture tool, not these.
 *
 * History of the types themselves: `file` was retired in Sprint 12.6; `researchPrompt` and `skillRefusal` with the
 * skills system; `chart` is Sprint 37B; `code` Sprint 43; `image` Sprint 15. The legacy result-table types were
 * folded into `table` + `aiProvenance` in Sprint 26.2 (migrations/blocks.ts).
 */
export const CANVAS_BLOCK_TYPES = {
  text: { saved: true, node: "textBlock", moe: true },
  table: { saved: true, node: "tableBlock", moe: true },
  note: { saved: true, node: "noteBlock", moe: true },
  file: { saved: false, node: null, moe: false },
  group: { saved: true, node: "groupBlock", moe: false },
  researchPrompt: { saved: true, node: null, moe: false },
  skillRefusal: { saved: true, node: null, moe: false },
  image: { saved: true, node: "imageBlock", moe: false },
  chart: { saved: true, node: "chartBlock", moe: true },
  code: { saved: true, node: "codeBlock", moe: false },
} as const;

type BlockTypeInfo = typeof CANVAS_BLOCK_TYPES;
export type BlockType = keyof BlockTypeInfo;
/** A type the screen draws, and its renderer's name. */
export type DrawnBlockType = {
  [K in BlockType]: BlockTypeInfo[K]["node"] extends string ? K : never;
}[BlockType];
export type BlockNodeType = NonNullable<BlockTypeInfo[BlockType]["node"]>;
/** A type Moe's canvas tools make and edit. */
export type MoeBlockType = {
  [K in BlockType]: BlockTypeInfo[K]["moe"] extends true ? K : never;
}[BlockType];

const ALL_BLOCK_TYPES = Object.keys(CANVAS_BLOCK_TYPES) as BlockType[];
const nonEmpty = <T>(list: T[]): [T, ...T[]] => list as [T, ...T[]];

/** The types a saved canvas may hold (the server's validation). */
export const SAVED_BLOCK_TYPES = nonEmpty(
  ALL_BLOCK_TYPES.filter((t) => CANVAS_BLOCK_TYPES[t].saved)
);
/** The types the screen draws. */
export const DRAWN_BLOCK_TYPES = ALL_BLOCK_TYPES.filter(
  (t): t is DrawnBlockType => CANVAS_BLOCK_TYPES[t].node !== null
);
/** The renderer names the screen must register, one per drawn type. */
export const BLOCK_NODE_TYPES = DRAWN_BLOCK_TYPES.map(
  (t) => CANVAS_BLOCK_TYPES[t].node as BlockNodeType
);
/** The types Moe's canvas tools make and edit. */
export const MOE_BLOCK_TYPES = nonEmpty(
  ALL_BLOCK_TYPES.filter((t): t is MoeBlockType => CANVAS_BLOCK_TYPES[t].moe)
);
/** True when the screen has no renderer for the type (an old row of a retired type). */
export const isGhostBlockType = (type: string): boolean =>
  !(type in CANVAS_BLOCK_TYPES) || CANVAS_BLOCK_TYPES[type as BlockType].node === null;

/**
 * Sprint 37B — chart kinds for the MVP.
 *
 * Bar / line / pie ONLY. Scatter + area deferred until an analyst
 * actually asks (Q4 design lock). Adding a new kind here requires
 * mirroring the change in the Zod schema (validation/canvas.ts) and
 * the chart-block-node renderer.
 */
export type ChartKind = "bar" | "line" | "pie";

/**
 * Sprint 37B — one series of (x, y) points.
 *
 * Bar / line charts can carry multiple series (rendered as grouped
 * bars or overlaid lines). Pie charts use the FIRST series only;
 * each value becomes a slice (the renderer ignores subsequent series).
 *
 * The shape mirrors what `pptxgenjs.charts.add()` consumes (it takes
 * an array of `{ name, labels: string[], values: number[] }`-style
 * series), so a future OOXML chart-round-trip sprint can map
 * 1:1 without re-shaping the persisted data.
 */
export interface ChartSeries {
  /** Series label rendered in legends (e.g. "Revenue", "TAM"). */
  name: string;
  /**
   * Per-point values. `x` is a string (categorical, e.g. "Q1 FY24")
   * or number (continuous, e.g. fiscal year). `y` is the dependent
   * value; negative values are allowed.
   */
  values: Array<{ x: string | number; y: number }>;
}

export type BlockTag = "draft" | "verified" | "needs-review" | "client-ready" | "stale";

export type NoteCategory = "insight" | "question" | "todo" | "reference";

/**
 * Sprint 19.1 (B1) — `citation` is the column type used by AI skill
 * results. The text cell value is rendered as a CitationPill anchored
 * to a source via the parallel `TableRow.citations[colId]` map. Stored
 * separately from the cell string so a future "show as plaintext"
 * affordance can fall back to the cell value cleanly without losing
 * the source linkage.
 */
export type ColumnType =
  | "text"
  | "number"
  | "currency"
  | "date"
  | "percentage"
  | "url"
  | "citation";

export interface TableColumn {
  id: string;
  name: string;
  type: ColumnType;
  width?: number;
  /**
   * Sprint 19.1 (B1) — when true, the column is read-only on the
   * canvas: no rename, no delete, no cell edit, no sort toggle. Used
   * by AI-skill output columns (e.g. Brief, Justification, Sources)
   * where mutating the AI's projection in place would silently
   * corrupt the run record. Analyst-added columns leave this unset.
   */
  aiLocked?: boolean;
}

/**
 * Sprint 19.1 (B1) — citation cell metadata used by columns of type
 * `citation`. Present on rows that AI skills emit; rendered as a
 * CitationPill via the parallel `TableRow.citations[colId]` lookup.
 */
/**
 * Redesign PR-10 — three-state provenance for a cell's value:
 *   found   — stated in a cited source (the default / legacy meaning).
 *   derived — computed from Found values via compute_metric; carries `formula`.
 *   assumed — a proxy / assumption with no source; carries `assumptionNote`.
 */
export type CellProvenance = "found" | "derived" | "assumed";

export interface CitationCellData {
  sourceId: string;
  sourceUrl: string;
  sourceTitle: string;
  /** 1-based rank shown in the pill (e.g. "[1]"). */
  rank: number;
  /**
   * C4 — the passage the cell stands on, in the source's own words: what the analyst sees when they click the
   * cell's source marker. Absent on older cells.
   */
  excerpt?: string;
  /**
   * Redesign PR-10 — provenance of the cell's VALUE. Absent = legacy 'found'.
   * The canvas renders a Found/Derived/Assumed badge from this; the pill still
   * links to `sourceId` (for a derived cell, its primary input source).
   */
  provenance?: CellProvenance;
  /** For a 'derived' cell — the compute_metric formula, shown so the analyst can audit it. */
  formula?: string;
  /** For an 'assumed' cell — the assumption note (e.g. "assuming 8% penetration"). */
  assumptionNote?: string;
}

export interface TableRow {
  id: string;
  cells: Record<string, string>;
  /**
   * Sprint 19.1 (B1) — per-cell citation metadata, keyed by column
   * id. For a column of type `"citation"` it is the pill the column
   * shows. C4: any other column may carry one too: its cell then
   * shows a small source marker beside the value. Optional + sparse
   * so user-edited tables keep their existing shape (the migration
   * in `migrations/blocks.ts` adds the field as undefined for legacy
   * rows).
   */
  citations?: Record<string, CitationCellData>;
}

/* ── Per-block data shapes ── */

/**
 * Sprint 27.2 — cached LLM-generated summary for an oversize-prone
 * block. Persisted on the block's data variant so the projection
 * path (Sprint 27.2.4) can substitute the summary for the truncation
 * tail when the analyst clicks Ask Moe on a long block.
 *
 * Staleness gate (per docs/SPRINT_27_2_DESIGN.md §2.4): a cached
 * summary is fresh if and only if all three of `model`,
 * `promptVersion`, and `sourceHash` match the current
 * `SUMMARIZE_MODEL`, `SUMMARIZE_PROMPT_VERSION`, and a freshly-
 * computed `computeSourceHash(block.data)`. Any mismatch invalidates
 * the cache and triggers re-summarization (lazily on read).
 *
 * - `model` mismatch: we bumped the summarization model (e.g.
 *   Haiku 4.5 → Sonnet 4.6 if Haiku quality fails the eval bar).
 * - `promptVersion` mismatch: we changed the summarization prompt
 *   template; the previous summary's framing may no longer apply.
 * - `sourceHash` mismatch: the block's source content changed
 *   since the summary was computed; the summary is stale.
 *
 * The triple is also the dedupe key for cross-block summary reuse
 * (out of scope for 27.2 but cheap to keep open).
 */
export interface BlockSummary {
  /** Condensed prose representation. ≤ summary target chars
   * (per-variant; see design doc §2.1). One paragraph; ≤500 chars
   * is the suggested target for note blocks, larger for text/table/
   * agentResult per their per-variant targets. */
  text: string;
  /** Anthropic model id used to generate the summary
   * (e.g. "claude-haiku-4-5"). Drives the staleness gate. */
  model: string;
  /** Semver of the summarize prompt template active at compute time.
   * Bumped whenever the prompt changes. Drives the staleness gate. */
  promptVersion: string;
  /** SHA-256 of the canonical hash inputs for the block-data variant
   * the summary was derived from (see `summary-source-hash.ts`).
   * Drives the staleness gate. */
  sourceHash: string;
  /** ISO 8601 timestamp of when the summary was computed. */
  computedAt: string;
}

export interface TextBlockData {
  type: "text";
  content: string; // Tiptap JSON or plain text
  /**
   * Sprint 38B — optional title rendered above the editor in the V2
   * block. Drives the BlockFrame moeLabel when set. Empty/undefined
   * → V2 block shows the italic-Newsreader Moe-suggested placeholder
   * (sub-second, free heuristic — see `useMoeTitleSuggestion`); V1
   * block ignores the field entirely.
   */
  title?: string;
  /**
   * Sprint 15.5 — provenance caption rendered below the block on
   * the canvas (e.g. "Page 3 · acme-10k.pdf"). Set when the text
   * came from a PDF mode-1 (cursor select) or mode-2 (box-text)
   * selection. Distinct from alt-text / accessibility — caption
   * is user-visible. Leave undefined for canvas-native text blocks.
   */
  caption?: string;
  /**
   * Sprint 27.2 — cached LLM summary used when content exceeds the
   * projection trigger (see design doc §2.1). Optional; absence
   * means the projection falls back to truncation. The field is
   * populated lazily on edit (server-side debounce) per §2.6.
   */
  summary?: BlockSummary;
  /**
   * Sprint 39A — AI provenance metadata when this text block was
   * spawned by a skill run. Shares shape with TableBlockData /
   * ChartBlockData so the same `<AIProvenanceShell>` chrome renders
   * unchanged. Q3 design lock: schema landed for text in 39A but the
   * emission path is NOT wired today (no skill currently emits a text
   * payload that warrants the shell chrome). The render path honors
   * `aiProvenance` when present so that when a future text-emitting
   * skill lands, it'll wrap automatically without a second
   * schema-change round trip.
   */
  aiProvenance?: TableAIProvenance;
  /**
   * Citation-Parity M4 (2026-05-22) — Moe-spawn provenance fields.
   * Stamped by `spawn_canvas_block` when the analyst asked Moe in
   * chat to drop a text block onto the canvas. Drives the
   * AIProvenanceShell `moe-spawn` chrome (eyebrow + Ask Moe button).
   * Absent for analyst-created text blocks. Absent when
   * `aiProvenance` is set — that variant gets the `skill-run`
   * chrome instead.
   */
  sourceMessageSequenceNum?: number;
  sessionId?: string;
}

/**
 * Sprint 26.1 — AI provenance metadata attached to a `type: "table"`
 * block when the table was materialized by a skill run (research,
 * market-sizing, swot, …) rather than built by the analyst.
 *
 * Pre-26.1, every skill shipped its own bespoke result-table block
 * type (`researchResultTable`, `marketSizingResultTable`,
 * `swotResultTable`) with copy-pasted title bars, cost chips, citation
 * helpers, and feedback rows. Three node types, three drift surfaces,
 * and any cross-cutting affordance (Sprint 20 narration view, future
 * eval-harness hooks) meant three edits.
 *
 * The architectural directive (Joshua, 2026-05-04 / 2026-05-05): AI
 * canvas output composes the user-primitive `TableBlockData` shape +
 * this metadata. Going forward, every new skill ships TableBlock with
 * an `aiProvenance` payload — no new bespoke block types unless the
 * geometry genuinely can't express via flat or grid layout.
 *
 * Mirrors the props the existing AIProvenanceShell takes, so the
 * TableBlock render path can hand them through unchanged. Drift
 * defense: the Zod schema in `validation/canvas.ts` re-validates on
 * save; bumping the runtime SSE payload without bumping this fails
 * fast on first persist (same pattern as Sprint 16.5 §3.3).
 *
 * On read, blocks of legacy type (`researchResultTable`, etc.) are
 * rewritten to `type: "table"` + `aiProvenance` by the v2 block
 * migration registered in `migrations/blocks.ts` (Sprint 26.1).
 */
/**
 * Phase 8 / Inc 8.1 — evidence-derived confidence tier for the canvas
 * provenance badge. Mirrors the runtime verifier's vocabulary
 * (`mapVerdictToConfidence` in apps/api/.../claim-source-verifier.ts):
 * `'high'` is reserved for AFTER the Inc-3 F1 gold-set bar clears — the
 * runtime never emits it pre-calibration, so the badge can never
 * over-claim. `'unknown'` = no verifiable items in the result (e.g. a
 * tolerant/dataset-build output that the per-item verifier doesn't
 * score); the badge suppresses itself in that case rather than
 * rendering a misleading neutral chip.
 */
export type BlockConfidenceTier = "high" | "med" | "low" | "unknown";

/**
 * Phase 8 / Inc 8.1 — the trust-spine signal, plumbed onto the canvas
 * block so the AIProvenanceShell can render a CALIBRATED confidence /
 * evidence-density badge (the #1 redesign trust defect's front-end
 * half). Computed server-side at the `skill:completed` emit site
 * (`rollupBlockVerification`), so the client renders it without
 * re-deriving the per-item rollup.
 *
 * The two counts are measured differently (same as the chat-side
 * `summarizeVerificationForClaude`): `verifiedSourceCount` counts
 * distinct sources that backed ANY cited claim (incl. partially), while
 * `itemsGrounded` counts only items the cited source FULLY supported —
 * so `verifiedSourceCount >= itemsGrounded` is expected and the gap is
 * the honest "partial grounding" signal the density string surfaces.
 */
export interface BlockVerification {
  /** Roll-up evidence-derived confidence tier; never `'high'` pre-calibration. */
  confidence: BlockConfidenceTier;
  /** Distinct sources that backed at least one cited claim (the REAL verified count, not a proxy). */
  verifiedSourceCount: number;
  /** Items (players / TAM-SAM-SOM tiers / SWOT bullets) the cited source FULLY supported. */
  itemsGrounded: number;
  /** Total verifiable items in the result. */
  itemsTotal: number;
}

export interface TableAIProvenance {
  /** The skill_runs.id this block was spawned from (deterministic 1:1). */
  skillRunId: string;
  /** Skill name. Drives the rerun POST endpoint and the badge label. */
  skillName: "research" | "market-sizing" | "swot" | "dataset-build";
  /** Display title rendered in the title bar (e.g. "EV charging — India"). */
  title: string;
  /** Optional eyebrow override; falls back to skillName-derived label. */
  badgeLabel?: string;
  /** Cost in USD. Rendered in the footer. */
  costUsd: number;
  /** Wall-clock duration in milliseconds. Rendered in the footer. */
  durationMs: number;
  /** Model identifier (e.g. "claude-sonnet-4-6"). Optional in legacy rows. */
  modelId?: string;
  /** ISO timestamp of completion. Reserved for the narration timeline header. */
  completedAt?: string;
  /** Number of distinct sources scraped. Renders the "N sources" chip. */
  sourcesScraped?: number;
  /**
   * Phase 8 / Inc 8.1 — the trust-spine confidence + evidence-density
   * signal. Present only for runs the per-item verifier scored (typed
   * research / market-sizing / swot outputs with verifiable items);
   * absent for tolerant / dataset-build / legacy blocks, in which case
   * the shell renders no confidence badge (honest — no calibrated
   * signal to show). Optional + additive, so legacy v3 blocks without
   * it stay schema-valid (no block-schema-version bump needed).
   */
  verification?: BlockVerification;
  /** Queries the agent issued — surfaced in the reasoning expand. */
  queriesIssued?: string[];
  /**
   * Optional skill-specific extras that the bespoke result-table nodes
   * carried in their bespoke shapes (methodology for market-sizing,
   * subject for swot, marketScope/geography/period for downstream
   * skill chaining). Stored as a flexible Record so the migration
   * helpers can preserve everything pre-26.1 nodes used to expose
   * without inventing a separate per-skill metadata type.
   */
  extras?: Record<string, unknown>;
}

export interface TableBlockData {
  type: "table";
  columns: TableColumn[];
  rows: TableRow[];
  /**
   * Sprint 38B — optional analyst-set title rendered in the V2
   * BlockHeader above the column-header row. Drives the BlockFrame
   * moeLabel when set. Ignored when `aiProvenance` is set (the shell
   * already supplies a title and a redundant analyst title would be
   * visual stutter). V1 block ignores the field entirely.
   */
  title?: string;
  sortColumn?: string;
  sortDirection?: "asc" | "desc";
  /**
   * Sprint 26.1 — when set, this table was materialized by a skill run.
   * The TableBlockNode wraps its render in <AIProvenanceShell> using
   * these fields; absence keeps the render path identical to a regular
   * analyst-built table.
   */
  aiProvenance?: TableAIProvenance;
  /**
   * Sprint 35C — pointer back to the assistant message in moeMessages
   * that produced this block. Used by Phase E (canvas→Moe navigation)
   * to scroll Moe's chat thread to the originating message. Optional
   * because (a) blocks can be created via non-Moe paths (manual add
   * from floating palette) and (b) legacy data won't have this set.
   */
  sourceMessageSequenceNum?: number;
  /**
   * Sprint 35E — moe run id (sessions-store currentRunId target) the
   * block was spawned from. Paired with `sourceMessageSequenceNum` to
   * power the canvas → Moe-message navigation: Ask Moe on a
   * Moe-generated block switches the chat to this run before scrolling
   * to the originating message. Optional for the same reasons as
   * `sourceMessageSequenceNum` (manual blocks + legacy data).
   */
  sessionId?: string;
  /**
   * Sprint 19.1 (B1) — render mode.
   *
   * - `"flat"` (default, undefined): traditional row-x-column grid.
   *   The row order is the analyst's order (or `sortColumn` order
   *   when set). This is the user-primitive shape and how all
   *   research / market-sizing skill output renders.
   *
   * - `"grid"`: 2-D quadrant grid keyed on `gridConfig.rows` x
   *   `gridConfig.cols`. Each row in `rows[]` represents one quadrant
   *   cell; row.id MUST be one of `gridConfig.cellLabels[i]`. The
   *   columns array carries the within-cell column shape (e.g. for
   *   SWOT bullets: `bullet`, `evidence`, `magnitude`, `confidence`,
   *   `source`). Used by the SWOT skill's 2x2 layout.
   */
  dataLayout?: "flat" | "grid";
  /**
   * Sprint 19.1 (B1) — only consulted when `dataLayout === "grid"`.
   *
   * Grid mode renders the rows as cards inside an N×M grid, grouped
   * by the value of one column. For SWOT:
   *
   *   { rows: 2, cols: 2,
   *     groupColId: "quadrant",
   *     groups: [
   *       { key: "strengths",     title: "Strengths",     position: 0 },
   *       { key: "weaknesses",    title: "Weaknesses",    position: 1 },
   *       { key: "opportunities", title: "Opportunities", position: 2 },
   *       { key: "threats",       title: "Threats",       position: 3 },
   *     ],
   *   }
   *
   * Each row carries the quadrant key in `row.cells[groupColId]`; the
   * renderer groups rows by that value, places each group at its
   * `position` (row-major), and stacks the row's other columns inside
   * the quadrant card.
   *
   * Rows whose `groupColId` value doesn't match any `groups[].key`
   * are rendered in an "Uncategorized" overflow at the bottom — this
   * keeps the renderer fail-open if the AI produces an unexpected
   * grouping value.
   */
  gridConfig?: {
    rows: number;
    cols: number;
    /** Column id used to bucket rows into grid cells. */
    groupColId: string;
    groups: Array<{
      /** Value matching `row.cells[groupColId]`. */
      key: string;
      /** Display label rendered in the cell header. */
      title: string;
      /** Row-major position, 0-indexed. */
      position: number;
    }>;
  };
  /**
   * Sprint 27.2 — cached LLM summary used when row count exceeds the
   * projection trigger (see design doc §2.1). Prose digest of the
   * rows' meaning, not a row sample; aiProvenance.title + skillName
   * are preserved verbatim in the summary preamble per §2.1.
   * Original row data is unchanged — the summary is additive.
   */
  summary?: BlockSummary;
  /**
   * "Reveal" — the table's box normally clips to its stored
   * width/height (scrollable, not cut off) so several blocks fit
   * comfortably on the canvas. Toggling this auto-grows the box
   * (capped) to show every row/column at once without scrolling.
   * Independent of the stored width/height — a later manual resize
   * doesn't need to "win" over this, and un-revealing returns to the
   * stored size unchanged. Undefined/false = today's fixed/scrollable
   * behavior.
   */
  revealed?: boolean;
}

export interface NoteBlockData {
  type: "note";
  content: string;
  category: NoteCategory;
  collapsed: boolean;
  /** See `TableBlockData.revealed` — same "auto-grow past the stored
   * height, capped" affordance, for the fixed-height/overflow:hidden
   * plain-note render (AI-provenance notes already auto-grow). */
  revealed?: boolean;
  /** User-editable note title. Empty/undefined → the category label
   * (Insight / Question / To-do / Reference) is shown instead. */
  title?: string;
  /**
   * Sprint 27.2 — cached LLM summary used when content exceeds the
   * projection trigger (800 chars per design doc §2.1). Optional;
   * absence falls back to passing the full note content (notes are
   * typically short).
   */
  summary?: BlockSummary;
  /**
   * Sprint 35C — pointer back to the assistant message in moeMessages
   * that produced this block. Used by Phase E (canvas→Moe navigation)
   * to scroll Moe's chat thread to the originating message. Optional
   * because (a) blocks can be created via non-Moe paths (manual add
   * from floating palette) and (b) legacy data won't have this set.
   */
  sourceMessageSequenceNum?: number;
  /**
   * Sprint 35E — moe run id (sessions-store currentRunId target) the
   * block was spawned from. Paired with `sourceMessageSequenceNum` to
   * power the canvas → Moe-message navigation: Ask Moe on a
   * Moe-generated block switches the chat to this run before scrolling
   * to the originating message. Optional for the same reasons as
   * `sourceMessageSequenceNum` (manual blocks + legacy data).
   */
  sessionId?: string;
  /**
   * Sprint 39A — AI provenance metadata when this note was spawned
   * by a skill run. Shares shape with TableBlockData / ChartBlockData
   * so the same `<AIProvenanceShell>` chrome renders unchanged. When
   * present, the note renderer suppresses the 5% category tint
   * background (the shell carries the chrome and the tint would
   * compete with it visually).
   */
  aiProvenance?: TableAIProvenance;
}

/**
 * A canvas-native research trigger. Instead of typing into a floating
 * popover, the analyst drops this block on the canvas, types a prompt,
 * wires it to upstream context blocks (if any), and runs it. The
 * orchestrator then materializes result blocks wired back to this
 * prompt via provenance edges. Status reflects the live run state so
 * multiple prompts can run in parallel without losing track.
 *
 * @deprecated Sprint 35C — new Moe runs no longer create
 * researchPromptBlocks. The skill's prompt + status + progress UI
 * moved into the Moe chat thread (see SkillRunState in
 * apps/web/components/workspace/moe-prompt.tsx). Existing canvases
 * with legacy researchPromptBlocks continue rendering via the
 * ResearchPromptBlockNode component (kept for backward compat). The
 * shape itself is unchanged so persisted v1/v2/v3 rows still
 * round-trip cleanly; only the spawn path was retired.
 */
export interface ResearchPromptBlockData {
  type: "researchPrompt";
  prompt: string;
  /**
   * Sprint 17.1 Fix 2 (audit A4: "Every block emitted by skills serializes
   * as researchPromptBlock regardless of skill"). The block `type` stays
   * unified across skills (one render path, one DB column value) — but
   * the `skillName` discriminator carries the originating skill so
   * analytics can filter by skill via `data->>'skillName'` without a
   * JOIN against `skill_runs`.
   *
   * Optional for backwards compat — pre-17.1 prompt blocks have it
   * undefined; consumers fall back to "research" for legacy blocks (the
   * only skill that existed when the type was created). New blocks
   * always carry it from `skill_event_canvas_handlers.ts:onSkillStarted`.
   *
   * A future sprint may rename `type: "researchPrompt"` → `"skillPrompt"`
   * with a migration; until then `skillName` unblocks the audit's
   * concrete concern (analytics by skill type) without a destructive
   * rename.
   */
  skillName?: "research" | "market-sizing" | "swot" | "dataset-build";
  /** Sprint 17.1 Fix 1 — `cancelled` distinguishes user-cancel from runtime-failure. */
  status: "idle" | "running" | "completed" | "failed" | "cancelled";
  /** Populated when a run finishes — IDs of the blocks this run produced. */
  resultBlockIds: string[];
  /** ID of the latest Moe session this prompt is attached to, if any. */
  sessionId?: string;
  lastRunAt?: string;
  lastError?: string;
}

/**
 * Sprint 16.5 §3.5 Day 4 — canvas-side refusal transparency block.
 *
 * Spawned by the skill-event SSE bridge on `skill:refused` (in place
 * of the result-table block that would've materialized on `:completed`).
 * Carries the full Refusal envelope so the analyst sees WHY the skill
 * couldn't complete, plus the cost incurred up to the refusal point —
 * critical for trust ("you charged me $0.04 for a refusal? what did
 * the model actually do?") and for the eval-harness signal in 16.5
 * §3.5 ("refused" cases are first-class eval seed alongside
 * thumbs-down ratings).
 *
 * The runtime-side `Refusal` shape lives in `@simplesurface/knowledge`; we
 * declare a structurally compatible shape here to avoid pulling
 * @simplesurface/knowledge into the shared package's import graph (it would
 * pull pgvector + drizzle types into the web bundle).
 */
export interface SkillRefusalBlockData {
  type: "skillRefusal";
  skillRunId: string;
  skillName: string;
  refusal: {
    kind: "refusal";
    reason:
      | "ambiguous_input"
      | "insufficient_data"
      | "insufficient_public_data"
      | "out_of_scope"
      | "tool_failure"
      | "user_overridable_block";
    clarification?: string;
    suggestions?: string[];
    partialOutput?: unknown;
  };
  meta: {
    costUsd: number;
    durationMs: number;
    refusedAt: string;
  };
}

/**
 * Sprint 26.2 — `MarketSizingResultTableBlockData`,
 * `SwotResultTableBlockData`, `ResearchResultTableBlockData`,
 * plus the supporting `MarketSizingResultTier`, `SwotBullet`, and
 * `ResearchResultPlayer` types are deleted.
 *
 * Pre-26.2 each skill carried a bespoke result-table block-data shape
 * mirroring the orchestrator's projection. Post-26.2 the canvas reads
 * the same projection through the unified TableBlockData + aiProvenance
 * shape; the migration helpers in `migrations/result-table-to-table.ts`
 * convert the legacy shapes server-side on read (v2 block migration
 * registered in `migrations/blocks.ts`).
 *
 * The orchestrator-side `ResearchOutput`, `MarketSizingOutput`, and
 * `SwotOutput` shapes (apps/api/src/skills/*) still exist — they're
 * the wire-side projection the SSE bridge consumes via the Sprint 26.1
 * helpers. That's where the tier/player/bullet semantics live now.
 */

export interface GroupBlockData {
  type: "group";
  label: string;
  collapsed: boolean;
  childIds: string[];
}

/**
 * Sprint 15 — an extracted region of a source PDF, rendered as a
 * raster image. Bytes live in GCS at the path stored on this block;
 * the canvas node fetches a signed URL on render via the documents
 * download endpoint pattern.
 *
 * Provenance is encoded the standard way: `block.sourceIds` carries
 * the synthesized `p\d+` id of the matching `pdf_extractions` row,
 * which the existing `<BlockSourcesBadge>` resolves through
 * `moe_citations` (the citations table reuses session_id =
 * pdf_extraction.id; see migration 0023's header comment).
 *
 * Why a new block type instead of reusing agentResult: agentResult
 * is for Moe-generated narrative + sources, not raster artifacts.
 * Reusing it would couple the AI-attribution chip ("AI-generated
 * — verify") to user-confirmed PDF extractions, which is the wrong
 * semantic.
 */
export interface ImageBlockData {
  type: "image";
  /** GCS object path. The frontend fetches a signed URL on render. */
  gcsPath: string;
  /** Rendered width in pixels at extraction time. Drives initial sizing. */
  widthPx: number;
  /** Rendered height in pixels at extraction time. */
  heightPx: number;
  /** Optional alt text. Defaults to filename or "Extracted from <pdf>". */
  alt?: string;
  /**
   * Sprint 15.5 — provenance caption rendered below the block on
   * the canvas (e.g. "Page 3 · acme-10k.pdf"). Set on snapshot-mode
   * extractions; distinct from alt-text. Snapshots from outside a
   * PDF context (future) can leave this undefined.
   */
  caption?: string;
  /**
   * Sprint 37A — image-source discriminator.
   *
   *  - `"pdf-extract"` (default for legacy rows): created via the
   *    Sprint-15 PDF box-select flow. Renders via the transient
   *    `signedUrl` on the React Flow node data; subject to the 1h
   *    GCS V4 signed-URL expiry until 15.X.N rewires the refresh.
   *  - `"user-upload"`: dropped on the canvas or picked via the
   *    floating-palette Image button. Bytes live in the `images`
   *    table + GCS at `images/{workspaceId}/{uuid}.{ext}`; the
   *    block renders through the new `/api/images/{imageId}` proxy
   *    route, sidestepping signed-URL expiry entirely.
   *  - `"moe-generated"`: Moe-skill image output (reserved; first
   *    consumer lands in 37B / a future skill).
   *
   * Optional with default `"pdf-extract"` so persisted Sprint-15
   * rows round-trip unchanged.
   */
  source?: "pdf-extract" | "user-upload" | "moe-generated";
  /**
   * Sprint 37A — primary key in the `images` DB table for blocks
   * with `source !== "pdf-extract"`. The image-block-node uses this
   * to construct the `/api/images/{imageId}` proxy URL. PDF-extract
   * blocks leave it undefined and continue to render via signed URL.
   */
  imageId?: string;
  /**
   * Sprint 39A — AI provenance metadata when this image was spawned
   * by a Moe skill (e.g. a future image-generating skill). Shares
   * shape with TableBlockData / ChartBlockData so the same
   * `<AIProvenanceShell>` chrome renders unchanged. The shell wraps
   * the inline image preview only — the fullscreen lightbox overlay
   * stays unwrapped (Esc-dismiss surface; shell chrome would be
   * visually broken there).
   */
  aiProvenance?: TableAIProvenance;
  /**
   * Citation-Parity M4 (2026-05-22) — Moe-spawn provenance fields.
   * Stamped by `generate_image` when the analyst asked Moe in chat
   * to generate an image. Drives the AIProvenanceShell `moe-spawn`
   * chrome (eyebrow + Ask Moe button) when set on a `source:
   * "moe-generated"` block. PDF-extract / analyst-uploaded blocks
   * leave them undefined.
   */
  sourceMessageSequenceNum?: number;
  sessionId?: string;
  /**
   * The chat message this picture came from, when the ANALYST put it on the canvas ("Put picture on canvas"). Apart
   * from `sessionId` on purpose: `sessionId` says Moe made the block (`blockMadeByMoe`), so a picture the analyst
   * placed stays theirs and carries only this link, which gives the block "Find in chat" and no Moe eyebrow.
   */
  chatLink?: { runId: string; sequenceNum: number };
}

/**
 * Sprint 37B — first-class chart canvas block.
 *
 * Spawned by Moe skills that emit a chart payload (validated server-
 * side via `apps/api/src/skills/_runtime/chart-payload.ts`). Read-only
 * on the canvas in MVP — no in-place edit / sort / range-zoom; if the
 * analyst wants different data they ask Moe again.
 *
 * Insert-into-doc snapshots the rendered SVG to PNG and uses the
 * existing render-as-picture path (insertHtml with an <img>); a real
 * OOXML chart round-trip is deferred to Sprint 38+.
 *
 * Field shape rationale:
 *  - `kind`: bar / line / pie selects the Recharts component branch.
 *  - `series`: one or more series of (x, y) points. Pie ignores all
 *    but the first series; each value becomes a slice.
 *  - `xAxisLabel` / `yAxisLabel`: optional axis annotations. Pie
 *    ignores both (kept on the type for symmetry so the same
 *    serialization works across kinds).
 *  - `aiProvenance`: same shape as TableBlockData carries — when
 *    set, the chart is a skill output and renders the AI-provenance
 *    pill (cost / duration / sources / rerun) via the same shell.
 *  - `sessionId` / `sourceMessageSequenceNum`: the canvas-to-Moe
 *    nav handles for "Ask Moe on this block" (Sprint 35E pattern).
 */
export interface ChartBlockData {
  type: "chart";
  /** Bar / line / pie. Adding a kind requires mirroring in
   * validation/canvas.ts and chart-block-node.tsx. */
  kind: ChartKind;
  /** Optional title rendered above the chart. */
  title?: string;
  /** Optional x-axis label. Bar + line render this; pie ignores. */
  xAxisLabel?: string;
  /** Optional y-axis label. Bar + line render this; pie ignores. */
  yAxisLabel?: string;
  /** One or more data series. Must be non-empty (Zod enforces). */
  series: ChartSeries[];
  /**
   * Gate 5 (simple.data provenance, 2026-08-24) — the source citation a
   * chart built from an admitted external series (currently: simple.data /
   * FRED+World Bank) is obliged to carry. Rendered always-visible (not
   * gated on selection, unlike the image block's `caption`) directly on
   * the chart node, so it rides along with the existing SVG→PNG snapshot
   * export path (`chart-snapshot.ts`) with zero export-pipeline changes —
   * whatever's visibly on the block when it's rasterized is what lands in
   * a Word/PowerPoint export. That's the mechanism, not a convention to
   * maintain separately: strip the text from the DOM and it's gone from
   * every export, so don't gate this behind selection state the way
   * `caption` is.
   */
  sourceCitation?: string;
  /**
   * C4 — the sources the chart stands on (the table's, for the points drawn), kept so the source line can open
   * them. `sourceCitation` is these in words.
   */
  sources?: CitationCellData[];
  /**
   * C4 — the table block this chart was drawn from. Regenerate draws it again from that table as it is now; a
   * chart without it (a skill's chart) has nothing to re-draw from.
   */
  fromTable?: ChartFromTable;
  /**
   * Sprint 26.1 — AI provenance metadata when the chart was spawned
   * by a skill run. Shares shape with TableBlockData.aiProvenance so
   * the same `<AIProvenanceShell>` chrome renders unchanged.
   */
  aiProvenance?: TableAIProvenance;
  /**
   * Sprint 35C — pointer back to the assistant message in moeMessages
   * that produced this chart. Used by canvas → Moe-message navigation
   * to scroll Moe's chat thread to the originating message.
   */
  sourceMessageSequenceNum?: number;
  /**
   * Sprint 35E — moe run id paired with sourceMessageSequenceNum
   * (see TableBlockData for full rationale).
   */
  sessionId?: string;
}

/**
 * Sprint 43 — code canvas block.
 *
 * Renders a source-code snippet with syntax highlighting. Today the
 * spawn paths are (a) the floating palette's "Code" item, (b) the
 * pane context-menu's "Add code" item, and (c) hand-conversion from a
 * text block carrying fenced markdown (future automation). Highlighting
 * happens client-side via shiki's web bundle, rendered into static
 * HTML so the canvas keeps its server-render-then-hydrate shape.
 *
 * `language` is a free-form string — shiki's bundle accepts any of
 * its supported grammars; unknown values fall back to plaintext.
 * Default for new blocks is `"plaintext"` so the empty state never
 * crashes the highlighter.
 *
 * `filename` is optional cosmetic chrome rendered next to the language
 * label (e.g. "useCanvasStore.ts"). The block does NOT track edit /
 * dirty state against a file — that's an editor concern, not a canvas
 * one. Filename is just an analyst hint.
 *
 * Why a new block type rather than reusing text + fenced-markdown:
 *  - Markdown-rendered code inherits ReactMarkdown's `<code>` styling,
 *    which is sized for inline emphasis (12px monospace, sand-tint
 *    background) — wrong scale for a multi-line block.
 *  - No copy-to-clipboard affordance.
 *  - No language attribute, so highlighter selection is impossible.
 *  - The text block's tiptap content allows analyst edits to drift
 *    the fence syntax; a typed shape pins `content` + `language`
 *    independently.
 */
export interface CodeBlockData {
  type: "code";
  /** Source code text. Empty string is valid (placeholder rendered). */
  content: string;
  /**
   * Highlighter grammar id. Free-form so we don't hard-code a subset
   * here that drifts from shiki's actual bundle; the renderer falls
   * back to plaintext for unknown values. Default for new blocks:
   * `"plaintext"`.
   */
  language: string;
  /**
   * Optional analyst hint rendered as a chip next to the language
   * label (e.g. "useCanvasStore.ts"). Cosmetic only — does NOT bind
   * the block to a real file on disk.
   */
  filename?: string;
  /** Optional title rendered above the block (Moe-spawned code). */
  title?: string;
  /**
   * Moe-run provenance for the canvas → chat "Ask Moe" navigation,
   * mirroring TextBlockData / NoteBlockData / ImageBlockData. Set by
   * the spawn handler when the block originates from a Moe turn.
   */
  sourceMessageSequenceNum?: number;
  sessionId?: string;
}

export type BlockData =
  | TextBlockData
  | TableBlockData
  | NoteBlockData
  | GroupBlockData
  | ResearchPromptBlockData
  | SkillRefusalBlockData
  | ImageBlockData
  | ChartBlockData
  | CodeBlockData;

/* ── Canvas block (positioned on canvas) ── */

/**
 * Schema version of a persisted block. Bumped whenever a block's
 * data shape changes in a way that existing rows can't express.
 *
 * On read, every block flows through `migrateBlock()` from
 * `migrations/blocks.ts` which upgrades it step-by-step to
 * CURRENT_BLOCK_SCHEMA_VERSION. The migration is idempotent, so
 * reading an already-up-to-date block is a no-op.
 *
 * Starting baseline is 1. When you need to evolve a block shape:
 *  1. Increment CURRENT_BLOCK_SCHEMA_VERSION.
 *  2. Add a step to BLOCK_MIGRATIONS that takes vN → vN+1.
 *  3. Update the Zod schema in validation/canvas.ts so new data
 *     matches the new shape.
 *
 * History:
 *  - v1: baseline.
 *  - v2 (Sprint 26.2): collapse bespoke skill-result-table block
 *    types into the unified `type: "table"` shape with
 *    `aiProvenance` metadata.
 *  - v3 (Sprint 27.2): add optional `summary?: BlockSummary` field
 *    to oversize-prone block-data variants (text, table, note).
 *    Structural no-op for existing v2 blocks; the summary backfill
 *    is lazy (see design doc §5).
 */
export const CURRENT_BLOCK_SCHEMA_VERSION = 3;

export interface CanvasBlock {
  id: string;
  /**
   * Data-shape version this block was saved at. Missing on legacy
   * blocks — migrateBlock() treats missing as 1.
   */
  schemaVersion?: number;
  type: BlockType;
  x: number;
  y: number;
  width: number;
  height: number;
  data: BlockData;
  tags: BlockTag[];
  locked: boolean;
  parentId?: string; // for group membership
  createdAt: string;
  updatedAt: string;
  /**
   * Present on note blocks with category "todo". Tracks checkbox state
   * at the block level so it survives note-data schema evolution.
   */
  todoDone?: boolean;
  /**
   * Session-scoped source ids (e.g. `["s1","s4"]`) that Moe attached
   * to this block when it was created or updated. Lifted to the top
   * level — orthogonal to block type — so the "N sources" badge renders
   * uniformly on agentResult, note, and table blocks alike. Empty /
   * missing → no badge. IDs are resolved against the session source
   * registry in the sources panel; the badge itself only needs the
   * count + ids to drive the panel's artifact filter.
   */
  sourceIds?: string[];
  /**
   * C3 — the block answers an ask made from the canvas ("Ask Moe" beside the selection): who asked (`by`, a user id;
   * the board will be shared), and `draft` until the analyst keeps it. A draft shows Keep / Edit / Discard.
   */
  ask?: CanvasBlockAsk;
  /**
   * Collaboration (K1): the user id of the block's maker. Only the author changes a shared block's content. Optional
   * and unwritten until the canvas is wired (K4): a block without it is the canvas owner's own.
   */
  author?: string;
  /** K4 — a note on a shared block: the id of the block it is about. It travels with that block. */
  noteOn?: string;
}

/** K4 — a shared block on one person's canvas: where it sits for them. `sharedAt` ties it to one sharing. */
export interface CanvasPlacement {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  hidden?: boolean;
  sharedAt: string;
}

/** K4 — one entry of the workspace's Shared list (GET /workspaces/:id/canvas/shared). */
export interface SharedBlockEntry {
  blockId: string;
  authorId: string;
  /** The author's display name, as the workspace's members read it. */
  authorName: string;
  /** False once the author has left the workspace: "(no longer here)". */
  authorHere: boolean;
  block: CanvasBlock;
  /** Drawn connections whose both ends were shared together with this block. */
  links: CanvasConnection[];
  version: number;
  sharedAt: string;
  updatedAt: string;
}

/** K4 — GET /workspaces/:id/canvas/shared. */
export interface SharedListResponse {
  /** Every block shared in the workspace, newest first (notes excluded: see `notes`). */
  blocks: SharedBlockEntry[];
  /** Notes on shared blocks (note-kind entries with `block.noteOn`), oldest first. */
  notes: SharedBlockEntry[];
  /** The caller's own blocks the owner took off the workspace: who took them. */
  takenBack: { blockId: string; byName: string }[];
  /** Where the shared blocks the caller pulled sit on their canvas (re-read with the list). */
  placements: CanvasPlacement[];
  /** The caller, and their role here ("owner" | "editor" | "viewer"). */
  me: { id: string; name: string; role: "owner" | "editor" | "viewer" };
}

export interface CanvasBlockAsk {
  by: string;
  draft?: boolean;
}

/* ── Viewport state ── */

export interface ViewportState {
  zoom: number;
  panX: number;
  panY: number;
}

/* ── Connection between blocks ── */

export interface CanvasConnection {
  id: string;
  fromBlockId: string;
  toBlockId: string;
  label?: string;
}

/* ── Full canvas state (persisted) ── */

export interface CanvasState {
  workspaceId: string;
  blocks: CanvasBlock[];
  connections: CanvasConnection[];
  viewport: ViewportState;
  version: number;
  updatedAt: string;
}

/* ── nodeContext — intelligence layer for Moe ── */

export interface NodeContext {
  blockId: string;
  blockType: BlockType;
  content: string; // serialized block content for LLM consumption
  connections: string[]; // IDs of connected blocks
  parentGroup: string | null;
  createdAt: string;
  modifiedAt: string;
  tags: BlockTag[];
}

/**
 * Build a nodeContext from a canvas block and its connections.
 * This is the structured metadata Moe receives when triggered from a block.
 */
export function buildNodeContext(block: CanvasBlock, connections: CanvasConnection[]): NodeContext {
  const connectedIds = connections
    .filter((c) => c.fromBlockId === block.id || c.toBlockId === block.id)
    .map((c) => (c.fromBlockId === block.id ? c.toBlockId : c.fromBlockId));

  const d = block.data;
  let content = "";
  if (d.type === "text") {
    content = d.content;
  } else if (d.type === "table") {
    // Sprint 26.2 — when the table carries `aiProvenance`, prefix the
    // serialization with the skill's title + skill name so Moe reads
    // skill output as a coherent narrative (mirrors the pre-26.2
    // bespoke-result-block serializations). Also handle dataLayout
    // "grid" (SWOT 2x2) by grouping rows under their quadrant key
    // before the row dump — keeps the qualitative geometry legible
    // when chained into a downstream skill.
    const provHeader = d.aiProvenance
      ? `${d.aiProvenance.title} (${d.aiProvenance.skillName})\n`
      : "";
    if (d.dataLayout === "grid" && d.gridConfig) {
      const groupCol = d.gridConfig.groupColId;
      const sections = d.gridConfig.groups.map((g) => {
        const groupRows = d.rows.filter((r) => r.cells[groupCol] === g.key);
        const bullets = groupRows
          .map((r) => {
            const parts = d.columns
              .filter((c: TableColumn) => c.id !== groupCol)
              .map((c: TableColumn) => r.cells[c.id] || "")
              .filter(Boolean)
              .join(" · ");
            return `  - ${parts}`;
          })
          .join("\n");
        return `${g.title}:\n${bullets}`;
      });
      content = `${provHeader}${sections.join("\n\n")}`;
    } else {
      // Citation columns hold only the rank pill text ("[1]", "[2]")
      // — the source metadata lives on row.citations[colId] and is
      // surfaced to Moe via separate citation-resolving helpers. Skip
      // the citation column from the context dump to avoid noise.
      const visibleCols = d.columns.filter((c: TableColumn) => c.type !== "citation");
      const headers = visibleCols.map((c: TableColumn) => c.name).join(" | ");
      const rows = d.rows
        .map((r: TableRow) => visibleCols.map((c: TableColumn) => r.cells[c.id] || "").join(" | "))
        .join("\n");
      content = `${provHeader}${headers}\n${rows}`;
    }
  } else if (d.type === "note") {
    content = `[${d.category}] ${d.content}`;
  } else if (d.type === "group") {
    content = `Group: ${d.label} (${d.childIds.length} children)`;
  } else if (d.type === "researchPrompt") {
    content = `Research prompt (${d.status}): ${d.prompt}`;
  } else if (d.type === "skillRefusal") {
    // Sprint 16.5 §3.5 Day 4 — Moe reads refusals so a follow-up turn
    // can incorporate the analyst's response to a refusal (e.g.
    // "broaden the scope to all of India" picks up the refusal
    // suggestion as next-turn input).
    const sugg = d.refusal.suggestions?.length
      ? ` · suggestions: ${d.refusal.suggestions.join(" / ")}`
      : "";
    content = `${d.skillName} refused (${d.refusal.reason}): ${d.refusal.clarification ?? ""}${sugg}`;
  } else if (d.type === "image") {
    // Sprint 15 — Moe reads the alt text + a marker; the raw bytes
    // aren't useful in the context window. Provenance (source PDF +
    // page + bbox) is still present via block.sourceIds → the
    // `pdf_extractions` row, which Moe can resolve via read_pdf
    // when it needs the underlying text.
    content = d.alt ? `[Image: ${d.alt}]` : "[Image extracted from PDF]";
  } else if (d.type === "chart") {
    // Sprint 37B — Moe reads a textual digest of the chart so a
    // follow-up turn can reason about the data without needing the
    // SVG. We dump the title + kind + per-series (x → y) tuples so
    // the model sees both the categorical axis and the values.
    // Kept compact (top 12 points per series) to keep the context
    // window small; analysts who need the full series can chain via
    // the canvas link rather than dump every point.
    const titleLine = d.title ? `${d.title} (${d.kind} chart)` : `${d.kind} chart`;
    const seriesLines = d.series.map((s) => {
      const head = s.values
        .slice(0, 12)
        .map((p) => `${p.x}=${p.y}`)
        .join(", ");
      const tail = s.values.length > 12 ? ` …(+${s.values.length - 12} more)` : "";
      return `  ${s.name}: ${head}${tail}`;
    });
    const provHeader = d.aiProvenance
      ? `${d.aiProvenance.title} (${d.aiProvenance.skillName})\n`
      : "";
    content = `${provHeader}${titleLine}\n${seriesLines.join("\n")}`;
  } else if (d.type === "code") {
    // Sprint 43 — Moe reads the code with a fenced-language tag so the
    // model interprets it as code (not prose) on follow-up turns.
    // Filename chip is appended so `Ask Moe` on a code block carrying
    // a recognizable filename surfaces that context.
    const fileLine = d.filename ? `// ${d.filename}\n` : "";
    content = `\`\`\`${d.language || "plaintext"}\n${fileLine}${d.content || ""}\n\`\`\``;
  }

  return {
    blockId: block.id,
    blockType: block.type,
    content,
    connections: connectedIds,
    parentGroup: block.parentId || null,
    createdAt: block.createdAt,
    modifiedAt: block.updatedAt,
    tags: block.tags,
  };
}

/**
 * Build a workspace summary for Moe's context window.
 * Lightweight overview of all canvas content.
 */
export function buildWorkspaceSummary(
  blocks: CanvasBlock[],
  connections: CanvasConnection[]
): string {
  const blockCounts: Record<string, number> = {};
  for (const b of blocks) {
    blockCounts[b.type] = (blockCounts[b.type] || 0) + 1;
  }

  const summary = [
    `Canvas: ${blocks.length} blocks (${Object.entries(blockCounts)
      .map(([t, c]) => `${c} ${t}`)
      .join(", ")}), ${connections.length} connections.`,
  ];

  for (const block of blocks.slice(0, 20)) {
    const ctx = buildNodeContext(block, connections);
    const preview = ctx.content.slice(0, 120).replace(/\n/g, " ");
    // 2026-06-04 fix — include the block id. Moe's persona + the
    // `read_block` tool tell it to pull a block's full content for
    // upstream context, but this summary previously emitted only the
    // type + a 120-char preview and DROPPED the id. With no id to pass,
    // any `read_block` Moe attempted from free-form chat had to invent
    // one → it failed `block_not_found`, which Moe paraphrased to the
    // user as "the block wasn't accessible." Surfacing the id makes
    // `read_block` actually usable (the analyst can ask Moe to expand a
    // truncated block) and removes the spurious error.
    summary.push(
      `- [${block.type}] (id: ${block.id}) ${preview}${ctx.content.length > 120 ? "..." : ""}`
    );
  }

  if (blocks.length > 20) {
    summary.push(`... and ${blocks.length - 20} more blocks.`);
  }

  return summary.join("\n");
}

/* ── Document state (persisted) ── */

export interface DocumentState {
  workspaceId: string;
  title: string;
  content: unknown[]; // Slate/Plate JSON nodes
  version: number;
  updatedAt: string | null;
}

/* ── Canvas template ── */

export interface CanvasTemplate {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  blocks: CanvasBlock[];
  isBuiltin: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}
