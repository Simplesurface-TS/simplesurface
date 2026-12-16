import { z } from "zod";
import { SAVED_BLOCK_TYPES } from "../types/canvas.js";

const blockTagSchema = z.enum(["draft", "verified", "needs-review", "client-ready", "stale"]);

const noteCategorySchema = z.enum(["insight", "question", "todo", "reference"]);

// Sprint 19.1 (B1) — `citation` column type + per-cell citation
// metadata. AI skills emit citation columns wired to source ids;
// columns are aiLocked to keep the AI projection immutable in place.
const columnTypeSchema = z.enum([
  "text",
  "number",
  "currency",
  "date",
  "percentage",
  "url",
  "citation",
]);

const tableColumnSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: columnTypeSchema,
  width: z.number().optional(),
  aiLocked: z.boolean().optional(),
});

const citationCellDataSchema = z.object({
  sourceId: z.string(),
  sourceUrl: z.string(),
  sourceTitle: z.string(),
  rank: z.number(),
  // C4 — the passage the cell stands on (shown when its source marker is clicked).
  excerpt: z.string().max(4000).optional(),
});

const tableRowSchema = z.object({
  id: z.string(),
  cells: z.record(z.string(), z.string()),
  citations: z.record(z.string(), citationCellDataSchema).optional(),
});

// Sprint 27.2 — cached LLM summary for oversize-prone block variants.
// Staleness gate is the `model + promptVersion + sourceHash` triple
// (see types/canvas.ts BlockSummary JSDoc). Field is optional on every
// variant that supports it, so absence remains valid v3.
const blockSummarySchema = z.object({
  text: z.string().min(1).max(4000),
  model: z.string().min(1).max(160),
  promptVersion: z.string().min(1).max(64),
  sourceHash: z.string().min(1).max(128),
  computedAt: z.string(),
});

// Sprint 26.1 — AI provenance metadata block. Permits a `type: "table"`
// block to carry the chrome metadata that pre-26.1 lived on the bespoke
// result-table block types. The fields mirror AIProvenanceShellProps
// so the render path threads them through unchanged.
//
// Sprint 39A — moved above textBlockDataSchema so text/note/image
// schemas (which reference it via the new `aiProvenance` field) can
// resolve without z.lazy(). The shape itself is unchanged.
// Phase 8 / Inc 8.1 — calibrated confidence + evidence-density signal
// carried onto skill-result blocks. Optional + additive on the
// provenance schema below, so legacy v3 blocks without it stay valid
// (no block-schema-version bump). `confidence` mirrors the runtime
// verifier vocabulary; `'high'` is accepted for forward-compat but the
// runtime withholds it pre-calibration.
const blockVerificationSchema = z.object({
  confidence: z.enum(["high", "med", "low", "unknown"]),
  verifiedSourceCount: z.number().int().nonnegative(),
  itemsGrounded: z.number().int().nonnegative(),
  itemsTotal: z.number().int().nonnegative(),
});

const tableAIProvenanceSchema = z.object({
  skillRunId: z.string().uuid(),
  // Phase 8 / Inc 8.1 — fixed enum drift: the TableAIProvenance TS type
  // and the tolerant builder both carry "dataset-build", but this gate
  // omitted it, so a dataset-build block with aiProvenance failed
  // `saveCanvasSchema` on persist (silent 400 / data-loss). Added here.
  skillName: z.enum(["research", "market-sizing", "swot", "dataset-build"]),
  title: z.string().min(1).max(500),
  badgeLabel: z.string().max(120).optional(),
  costUsd: z.number().nonnegative(),
  durationMs: z.number().nonnegative(),
  modelId: z.string().max(160).optional(),
  completedAt: z.string().optional(),
  sourcesScraped: z.number().int().nonnegative().optional(),
  verification: blockVerificationSchema.optional(),
  queriesIssued: z.array(z.string()).optional(),
  // `extras` is a structurally-loose carrier for skill-specific shape
  // bits (methodology, subject, marketScope, etc.) that downstream
  // skill chaining + the LLMOps narration view consume. Loose so the
  // migration helpers can preserve everything the bespoke types used
  // to expose without inventing a per-skill metadata type here.
  extras: z.record(z.string(), z.unknown()).optional(),
});

const textBlockDataSchema = z.object({
  type: z.literal("text"),
  content: z.string(),
  // Sprint 38B — optional analyst-set title rendered above the editor
  // in the V2 block. Bounded length so `moeLabel` stays terse.
  title: z.string().max(200).optional(),
  // Sprint 15.5 — provenance caption ("Page 3 · file.pdf") rendered
  // below the block on canvas; set on PDF-derived selections.
  caption: z.string().optional(),
  // Sprint 27.2 — cached LLM summary used when content exceeds the
  // projection trigger; absence falls back to truncation.
  summary: blockSummarySchema.optional(),
  // Sprint 39A — AI provenance for skill-emitted text blocks. Schema
  // landed for symmetry with chart/table/note/image; the emission
  // path is NOT wired today (Q3 design lock) — TODO stub in
  // skill-event-canvas-handlers.ts.
  aiProvenance: tableAIProvenanceSchema.optional(),
  // The Moe answer the block came from (run + message number), as on the other block types. Missing here, every
  // canvas PUT stripped them from text blocks, so an answer put on the canvas was not found again after a reload.
  sourceMessageSequenceNum: z.number().int().nonnegative().optional(),
  sessionId: z.string().optional(),
});

// Sprint 19.1 (B1) — dataLayout + gridConfig for grid-mode rendering
// (SWOT 2x2). Both fields optional for backwards compat with all
// pre-19.1 table blocks (legacy rows treat undefined as "flat").
const tableBlockDataSchema = z.object({
  type: z.literal("table"),
  columns: z.array(tableColumnSchema),
  rows: z.array(tableRowSchema),
  // Sprint 38B — optional analyst-set title rendered above the column
  // header in the V2 block. Bounded length so `moeLabel` stays terse.
  title: z.string().max(200).optional(),
  sortColumn: z.string().optional(),
  sortDirection: z.enum(["asc", "desc"]).optional(),
  dataLayout: z.enum(["flat", "grid"]).optional(),
  gridConfig: z
    .object({
      rows: z.number(),
      cols: z.number(),
      groupColId: z.string(),
      groups: z.array(
        z.object({
          key: z.string(),
          title: z.string(),
          position: z.number(),
        })
      ),
    })
    .optional(),
  // Sprint 26.1 — AI provenance metadata when the table was spawned
  // by a skill run. Absent on analyst-built tables; preserves shape
  // parity with pre-26.1 analyst tables.
  aiProvenance: tableAIProvenanceSchema.optional(),
  // Sprint 27.2 — cached LLM summary used when row count exceeds the
  // projection trigger; absence falls back to truncation.
  summary: blockSummarySchema.optional(),
  // Sprint 35C — pointer back to the assistant message in moeMessages
  // that produced this block. Phase E (canvas→Moe navigation) reads
  // this to scroll Moe's chat thread to the originating message.
  // Optional for backward compat (legacy blocks + analyst-built
  // tables won't have it).
  sourceMessageSequenceNum: z.number().int().nonnegative().optional(),
  // Sprint 35E — moe run id paired with sourceMessageSequenceNum so
  // canvas → Moe-message navigation can switch sessions-store to the
  // right run before scrolling. Optional for the same reasons.
  sessionId: z.string().optional(),
  // FIXES-AUDIT-2026-07-10 PR 5 (#648 defect 8) — "reveal" auto-grows the
  // table's box past its stored width/height. Was added to TableBlockData
  // in types/canvas.ts but never to this schema, so every canvas PUT
  // stripped it (zod drops unknown keys by default) — reveal state was
  // lost on reload.
  revealed: z.boolean().optional(),
});

const noteBlockDataSchema = z.object({
  type: z.literal("note"),
  content: z.string(),
  category: noteCategorySchema,
  collapsed: z.boolean(),
  // FIXES-AUDIT-2026-07-10 PR 5 (#648 defect 8) — see the identical note
  // on tableBlockDataSchema above; same fix, same defect.
  revealed: z.boolean().optional(),
  title: z.string().optional(),
  // Sprint 27.2 — cached LLM summary used when content exceeds the
  // projection trigger; absence falls back to truncation.
  summary: blockSummarySchema.optional(),
  // Sprint 35C — pointer back to the assistant message in moeMessages
  // that produced this block (see tableBlockDataSchema for rationale).
  sourceMessageSequenceNum: z.number().int().nonnegative().optional(),
  // Sprint 35E — moe run id paired with sourceMessageSequenceNum
  // (see tableBlockDataSchema for rationale).
  sessionId: z.string().optional(),
  // Sprint 39A — AI provenance for skill-emitted note blocks. When
  // present, the note renderer suppresses the 5% category tint
  // background (the shell carries the chrome and the tint would
  // compete with it visually).
  aiProvenance: tableAIProvenanceSchema.optional(),
});

// Sprint 12.6 (D2.9) — `fileBlockDataSchema` retired. The
// FileBlockNode component is gone; the canvas validation no
// longer accepts `type: "file"` blocks (migration 0020 strips
// any that survived in canvas_states.blocks). Schema kept as a
// type-only commented reference for the migration hand-back.
//
// const fileBlockDataSchema = z.object({
//   type: z.literal("file"),
//   fileId: z.string(),
//   fileName: z.string(),
//   mimeType: z.string(),
//   sizeBytes: z.number(),
//   thumbnailUrl: z.string().optional(),
// });

const researchPromptBlockDataSchema = z.object({
  type: z.literal("researchPrompt"),
  prompt: z.string(),
  // Sprint 17.1 Fix 2 — discriminator carrying the originating skill.
  // Optional for backwards compat with pre-17.1 prompt blocks (which
  // were always research). New blocks always carry it.
  // Phase 8 / Inc 8.1 — widened to include "dataset-build" to match the
  // ResearchPromptBlockData TS type (types/canvas.ts), closing the same
  // enum-drift class as the tableAIProvenance fix: a researchPrompt
  // block stamped "dataset-build" would otherwise 400 the whole canvas
  // PUT. Inert today (that spawn path is retired) but a latent data-loss.
  skillName: z.enum(["research", "market-sizing", "swot", "dataset-build"]).optional(),
  // Sprint 17.1 Fix 1 — "cancelled" status for user-initiated aborts.
  status: z.enum(["idle", "running", "completed", "failed", "cancelled"]),
  resultBlockIds: z.array(z.string()),
  sessionId: z.string().optional(),
  lastRunAt: z.string().optional(),
  lastError: z.string().optional(),
});

// Sprint 26.2 — `marketSizingResultTableBlockDataSchema`,
// `swotResultTableBlockDataSchema`, and `researchResultTableBlockDataSchema`
// (along with the per-skill row helpers) deleted. AI skill output now
// persists via the unified `tableBlockDataSchema` + the
// `tableAIProvenanceSchema` block above. Persisted v1 rows carrying
// the legacy types are converted on read by the v2 block migration
// registered in `migrations/blocks.ts`.

// Sprint 16.5 §3.5 Day 4 — refusal canvas block. Mirrors the
// `Refusal` envelope from @simplesurface/knowledge (kept structural here to
// avoid pulling that package into the web bundle's import graph) and
// adds canvas-shell metadata (skillRunId, costUsd, durationMs,
// refusedAt) for the LLMOps surface.
const skillRefusalBlockDataSchema = z.object({
  type: z.literal("skillRefusal"),
  skillRunId: z.string().uuid(),
  skillName: z.string().min(1).max(120),
  refusal: z.object({
    kind: z.literal("refusal"),
    reason: z.enum([
      "ambiguous_input",
      "insufficient_data",
      "insufficient_public_data",
      "out_of_scope",
      "tool_failure",
      "user_overridable_block",
    ]),
    clarification: z.string().max(2000).optional(),
    suggestions: z.array(z.string().min(1).max(500)).max(8).optional(),
    partialOutput: z.unknown().optional(),
  }),
  meta: z.object({
    costUsd: z.number().nonnegative(),
    durationMs: z.number().nonnegative(),
    refusedAt: z.string(),
  }),
});

const groupBlockDataSchema = z.object({
  type: z.literal("group"),
  label: z.string(),
  collapsed: z.boolean(),
  childIds: z.array(z.string()),
});

// Sprint 15 — image block data. Raster artifact extracted from a
// PDF region. `gcsPath` is the canonical GCS object path; the
// frontend fetches a signed URL on render. width/heightPx are
// recorded at extraction time so the block can size itself before
// the image bytes load.
const imageBlockDataSchema = z.object({
  type: z.literal("image"),
  gcsPath: z.string().min(1).max(1000),
  widthPx: z.number().int().positive(),
  heightPx: z.number().int().positive(),
  alt: z.string().optional(),
  // Sprint 15.5 — provenance caption rendered below image blocks.
  caption: z.string().optional(),
  // Sprint 37A — image-source discriminator + proxy-route key.
  // `source` defaults to "pdf-extract" on persisted Sprint-15 rows
  // (the field is optional); new user-upload / moe-generated blocks
  // carry `imageId` so the renderer can hit /api/images/{id}.
  source: z.enum(["pdf-extract", "user-upload", "moe-generated"]).optional(),
  imageId: z.string().uuid().optional(),
  // Sprint 39A — AI provenance for skill-emitted image blocks (e.g.
  // future image-generating Moe skills). The shell wraps the inline
  // preview only; the lightbox overlay stays unwrapped.
  aiProvenance: tableAIProvenanceSchema.optional(),
  // Moe-generated images use the same canvas -> chat provenance
  // convention as text / table / note / code blocks.
  sourceMessageSequenceNum: z.number().int().nonnegative().optional(),
  sessionId: z.string().optional(),
  // The chat message a picture the analyst put on the canvas came from ("Find in chat"); not Moe's sessionId.
  chatLink: z.object({ runId: z.string(), sequenceNum: z.number().int().nonnegative() }).optional(),
});

// Sprint 37B — chart block data. Bar / line / pie. Spawned by Moe
// skills (e.g. market-sizing emitting a bar chart of segments). The
// shape mirrors `pptxgenjs.charts.add()` consumption so a future
// OOXML round-trip sprint can map 1:1.
//
// `series` is required and must be non-empty (an empty chart is a
// data error, not a render-it-empty case — refuse rather than emit
// a useless block). `values[].y` allows negatives (e.g. % YoY change
// charts can include declines). The kind enum mirrors ChartKind in
// types/canvas.ts; widening it requires mirroring there + in the
// chart-block-node renderer.
export const chartSeriesSchema = z.object({
  name: z.string().min(1).max(160),
  values: z
    .array(
      z.object({
        // string OR number — categorical axes use strings, continuous
        // axes use numbers. Recharts handles both via its Cartesian
        // layout when the dataKey resolves to either.
        x: z.union([z.string(), z.number()]),
        y: z.number(),
      })
    )
    .min(1),
});

const chartBlockDataSchema = z.object({
  type: z.literal("chart"),
  kind: z.enum(["bar", "line", "pie"]),
  title: z.string().max(500).optional(),
  xAxisLabel: z.string().max(160).optional(),
  yAxisLabel: z.string().max(160).optional(),
  series: z.array(chartSeriesSchema).min(1),
  // Gate 5 — rendered always-visible on the block so it rides the existing
  // SVG→PNG export snapshot; see the field's doc comment in types/canvas.ts.
  sourceCitation: z.string().max(500).optional(),
  // C4 — a chart Moe drew from a table: its sources, and the table it can be drawn from again.
  sources: z.array(citationCellDataSchema).max(100).optional(),
  fromTable: z
    .object({
      blockId: z.string().min(1).max(200),
      x: z.string().max(120).optional(),
      y: z.array(z.string().max(120)).max(20).optional(),
    })
    .optional(),
  aiProvenance: tableAIProvenanceSchema.optional(),
  sourceMessageSequenceNum: z.number().int().nonnegative().optional(),
  sessionId: z.string().optional(),
});

// Sprint 43 — first-class code primitive. `language` is free-form
// (shiki's bundle accepts arbitrary grammar ids; the renderer falls
// back to plaintext on unknown values). `content` is bounded at 200KB
// to keep a runaway paste from blowing up the JSONB column — same
// pragmatic ceiling text blocks rely on via their summary path.
// `filename` is optional cosmetic chrome bounded at 240 chars.
const codeBlockDataSchema = z.object({
  type: z.literal("code"),
  content: z.string().max(200_000),
  language: z.string().min(1).max(64),
  filename: z.string().max(240).optional(),
  // Moe-spawn provenance (canvas → chat nav), mirroring the text /
  // note / image block schemas so a spawned code block survives the
  // reload-reconcile validation round-trip with its strip intact.
  title: z.string().max(200).optional(),
  sourceMessageSequenceNum: z.number().int().nonnegative().optional(),
  sessionId: z.string().optional(),
});

const blockDataSchema = z.discriminatedUnion("type", [
  textBlockDataSchema,
  tableBlockDataSchema,
  noteBlockDataSchema,
  // Sprint 12.6 (D2.9): fileBlockDataSchema retired.
  groupBlockDataSchema,
  researchPromptBlockDataSchema,
  // Sprint 26.2 — researchResultTable/marketSizingResultTable/swot
  // ResultTable schemas retired; their data now flows through the
  // unified `tableBlockDataSchema` with `aiProvenance` set.
  skillRefusalBlockDataSchema,
  imageBlockDataSchema,
  // Sprint 37B — first-class chart primitive (Moe-skill output).
  chartBlockDataSchema,
  // Sprint 43 — first-class code primitive (analyst-spawned or
  // converted from a text block carrying fenced markdown).
  codeBlockDataSchema,
]);

const canvasBlockSchema = z.object({
  id: z.string(),
  // Present on every block saved at or after schema-versioning
  // landed; older blocks are implicitly v1 (see migrateBlock).
  schemaVersion: z.number().int().min(1).optional(),
  // The one list of block types (types/canvas.ts CANVAS_BLOCK_TYPES): every type a saved canvas may hold.
  type: z.enum(SAVED_BLOCK_TYPES),
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
  data: blockDataSchema,
  tags: z.array(blockTagSchema),
  locked: z.boolean(),
  parentId: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  todoDone: z.boolean().optional(),
  sourceIds: z.array(z.string()).optional(),
  // C3 — who asked for the block from the canvas, and whether it is still a draft.
  ask: z.object({ by: z.string().min(1).max(200), draft: z.boolean().optional() }).optional(),
  // K4 — the maker's user id, and (a note on a shared block) the block it is about.
  author: z.string().min(1).max(200).optional(),
  noteOn: z.string().min(1).max(200).optional(),
});

const viewportSchema = z.object({
  zoom: z.number().min(0.1).max(5),
  panX: z.number(),
  panY: z.number(),
});

const connectionSchema = z.object({
  id: z.string(),
  fromBlockId: z.string(),
  toBlockId: z.string(),
  label: z.string().optional(),
});

/**
 * Issue #2 / #10 — outside this window a run's canvas artifacts are
 * long-since autosaved (reload-reconcile has nothing left to replay), so a
 * tombstone has no more work to do past this age either. Single source of
 * truth for both the client's reconcile-eligibility check
 * (apps/web/lib/reload-reconcile.ts) and the server's tombstone prune
 * (apps/api/src/routes/canvas/index.ts) — they must never drift apart, or a
 * tombstone could get pruned before reconcile stops trying to replay past it.
 */
export const RECONCILE_WINDOW_MS = 60 * 60 * 1000;

export const saveCanvasSchema = z.object({
  blocks: z.array(canvasBlockSchema),
  connections: z.array(connectionSchema).default([]),
  viewport: viewportSchema,
  version: z.number().int().min(1),
  /**
   * Issue #2 — LEGACY snapshot shape, kept only for mixed-version rollout
   * (issue #10). A pre-#10 client still sends this: the full list it
   * believes is currently tombstoned. The server treats it ADDITIVE-ONLY
   * (union in, never remove on its account) — see issue #10's design note
   * for why a legacy client can't be trusted to remove a tombstone safely.
   *
   * OPTIONAL WITH NO DEFAULT, deliberately (unchanged from the original
   * issue #2 fix). A `.default([])` would mean any client that doesn't send
   * the field silently WIPES the stored tombstones on its next autosave.
   * Omitted ⇒ the server leaves the existing column untouched.
   *
   * Retire this field's write path once no pre-#10 client bundle can still
   * be running (a rolling-deploy + browser-tab-lifetime margin past #10's
   * ship date — a fixed calendar cutoff is safer than "assume everyone
   * refreshed").
   */
  deletedBlockIds: z.array(z.string()).optional(),
  /**
   * Issue #10 — explicit delta ids the client newly tombstoned since its
   * last successful save. Sent by every #10+ client on every save (not just
   * on conflict-retry) — the server always merges deltas rather than ever
   * accepting a raw replacement list. See run-grace.ts's per-round-key
   * precedent (issue #9) for why an explicit, narrowly-scoped operation
   * beats a broad snapshot: same "scope the write to exactly what it's
   * meant to change" principle.
   */
  deletedBlockIdsAdded: z.array(z.string()).optional(),
  /**
   * Issue #10 — explicit delta ids the client un-tombstoned (undo) since
   * its last successful save. This is the field a pure snapshot/union model
   * structurally cannot express — "absent from a snapshot" is ambiguous
   * between "never knew about it" and "changed my mind", which is exactly
   * the union-vs-undo bug this field exists to resolve.
   */
  deletedBlockIdsRemoved: z.array(z.string()).optional(),
});

/* ── K4: shared blocks and placements (routes/canvas/shared.ts) ── */

/** Share: these blocks of yours (the connected set is added by the server). */
export const shareBlocksSchema = z.object({
  blockIds: z.array(z.string().min(1).max(200)).min(1).max(200),
});

/** Edit a shared block's content: the author's block as it is now. */
export const editSharedBlockSchema = z.object({ block: canvasBlockSchema });

const placementGeometry = {
  x: z.number().finite(),
  y: z.number().finite(),
  w: z.number().finite().positive().optional(),
  h: z.number().finite().positive().optional(),
};

/** Put a shared block on my canvas, where it was dropped. */
export const pullSharedBlockSchema = z.object(placementGeometry);

/** Move, resize, hide or show shared blocks on my canvas. */
export const patchPlacementsSchema = z.object({
  placements: z
    .array(
      z.object({
        id: z.string().min(1).max(200),
        x: z.number().finite().optional(),
        y: z.number().finite().optional(),
        w: z.number().finite().positive().optional(),
        h: z.number().finite().positive().optional(),
        hidden: z.boolean().optional(),
      })
    )
    .min(1)
    .max(500),
});

/** Take shared blocks off my canvas (back to the Shared list). */
export const removePlacementsSchema = z.object({
  ids: z.array(z.string().min(1).max(200)).min(1).max(500),
});

/** A note on a shared block. */
export const sharedNoteSchema = z.object({ text: z.string().trim().min(1).max(4000) });

export const createTemplateSchema = z.object({
  name: z.string().min(1).max(255),
  description: z.string().max(2000).nullable().optional(),
  category: z.string().max(100).nullable().optional(),
  blocks: z.array(canvasBlockSchema),
});

/**
 * Pass 28 — documents are DOCX files stored via the `files` table.
 * The `documents` row holds only metadata now. Legacy `content`
 * (Slate) and `contentBcm` (BCM) fields were dropped in migration
 * 0008 and are no longer part of any API payload.
 */

export const saveDocumentSchema = z.object({
  title: z.string().min(1).max(500).default("Untitled Document"),
  /** GCS object identifier holding this document's bytes (post-12.5h
   * unification — was a FK to `files.id`, now an opaque UUID). */
  fileId: z.string().uuid().nullable().optional(),
  version: z.number().int().min(1),
});

/** Payload for creating a new document inside a workspace. */
export const createDocumentSchema = z.object({
  title: z.string().min(1).max(500).default("Untitled"),
  /**
   * simple.docs — which native document type to create. Only these
   * two are creatable through this route; every other format
   * (pdf/pptx/xlsx/image) arrives via /upload or /from-url. Omitted
   * or unknown ⇒ 'docx' (the pre-simpledoc behaviour).
   */
  format: z.enum(["docx", "simpledoc"]).optional().default("docx"),
});

/**
 * Sprint 3 (Work Item A) — payload for POST
 * /workspaces/:workspaceId/documents/from-url. The server fetches the
 * URL itself (through the SSRF-safe egress guard), validates it's
 * actually a PDF, and stores it as a new `documents` row — see
 * apps/api/src/routes/documents/index.ts.
 */
export const createDocumentFromUrlSchema = z.object({
  url: z.string().trim().min(1).max(2048),
});

/**
 * Sprint 12.5h — the allowed document formats. Mirrors the CHECK
 * constraint on `documents.format` (added in migration 0017,
 * extended with 'simpledoc' in 0110). Frontends use this
 * discriminator to pick a viewer (OnlyOffice for docx/pptx/xlsx,
 * PdfViewer for pdf, the Tiptap editor for simpledoc, preview-only
 * for image and other) without re-deriving from MIME type at every
 * render.
 */
export const documentFormatSchema = z.enum([
  "docx",
  "pptx",
  "xlsx",
  "pdf",
  "image",
  "other",
  "simpledoc",
  // simpleslides (slice 1, migration 0140): a deck Moe made as HTML pages, stored as one JSON file.
  "simpleslides",
]);
export type DocumentFormat = z.infer<typeof documentFormatSchema>;

/**
 * Map a MIME type to one of the six allowed format values. Single
 * source of truth: every place that needs a MIME-to-format
 * decision (upload handler, sidebar icon picker, viewer router)
 * imports this rather than re-implementing the substring chain.
 *
 * Falls back to 'other' for anything we don't have a viewer for —
 * the upload handler still records the MIME type, the sidebar
 * shows a generic icon, but no inline viewer mounts.
 */
export function mimeToDocumentFormat(mimeType: string): DocumentFormat {
  const m = mimeType.toLowerCase();
  if (m.startsWith("application/pdf")) return "pdf";
  if (m.includes("spreadsheetml") || m.includes("excel")) return "xlsx";
  if (m.includes("presentationml") || m.includes("powerpoint")) return "pptx";
  if (m.includes("wordprocessingml") || m.includes("msword")) return "docx";
  if (m.startsWith("image/")) return "image";
  return "other";
}

/**
 * Payload for updating an existing document. Any combination of
 * fields may be sent; server applies partials.
 *
 * Sprint 12.5h: `version` is now OPTIONAL. Pre-12.5h it was
 * required for optimistic-concurrency, but the rename / position
 * rebalance call sites never sent one (a long-standing client
 * bug — every rename PATCH was 400'ing under the strict schema).
 * When omitted the server auto-increments. The OnlyOffice save
 * pipeline still passes an explicit version because it has a
 * meaningful "I read row vN" baseline; metadata-only PATCHes
 * skip it.
 */
export const updateDocumentSchema = z.object({
  title: z.string().min(1).max(500).optional(),
  /** Rebind the document to a different GCS object. */
  fileId: z.string().uuid().nullable().optional(),
  version: z.number().int().min(1).optional(),
  /** New sidebar ordering. Positions are rebalanced server-side if needed. */
  position: z.number().int().optional(),
});

/**
 * Sprint 38c — bulk reorder payload for the workspace documents
 * sidebar. `documentIds` is the new sidebar order; the server
 * rewrites `position` for each id to its array index (0-based).
 *
 * Validates that every id is a UUID and the list is non-empty so
 * a malformed client payload doesn't write a no-op transaction
 * that masks a real bug.
 */
export const reorderDocumentsSchema = z.object({
  documentIds: z.array(z.string().uuid()).min(1).max(500),
});

/**
 * Move a document to another workspace. The API appends to the
 * destination workspace by default, or uses the supplied zero-based
 * position when a caller needs precise placement.
 */
export const moveDocumentSchema = z.object({
  targetWorkspaceId: z.string().uuid(),
  position: z.number().int().min(0).optional(),
});

/** Wire shape for a document returned to the client. */
export const documentSummarySchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  title: z.string(),
  format: documentFormatSchema,
  mimeType: z.string(),
  sizeBytes: z.number().int(),
  fileId: z.string().uuid().nullable(),
  storagePath: z.string().nullable(),
  position: z.number().int(),
  version: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** ISO timestamp when soft-deleted; null for live rows. */
  deletedAt: z.string().nullable().optional(),
});

export type SaveCanvasInput = z.infer<typeof saveCanvasSchema>;
export type CreateTemplateInput = z.infer<typeof createTemplateSchema>;
export type SaveDocumentInput = z.infer<typeof saveDocumentSchema>;
export type CreateDocumentInput = z.infer<typeof createDocumentSchema>;
export type UpdateDocumentInput = z.infer<typeof updateDocumentSchema>;
export type ReorderDocumentsInput = z.infer<typeof reorderDocumentsSchema>;
export type MoveDocumentInput = z.infer<typeof moveDocumentSchema>;
export type DocumentSummary = z.infer<typeof documentSummarySchema>;
