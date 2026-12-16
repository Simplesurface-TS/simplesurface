/**
 * Moe tool: `spawn_canvas_block` — write-back to the analyst's canvas.
 *
 * # Why this exists
 *
 * Moe was making promises it couldn't keep. Joshua's QA on
 * 2026-05-14 caught the model emitting:
 *
 *   "Now I'll place the essay as a text block and the key statistics
 *    as two table blocks on your canvas"
 *
 * and at end-of-turn:
 *
 *   "You can copy the essay into a text block and each table into a
 *    table block on your canvas."
 *
 * Both refer to a canvas write the orchestrator had no path to perform.
 * Sprint 12.5b retired `create_block` / `write_to_*` for safety
 * (uncontrolled mutations during prose answers), and Sprint 16 routed
 * structured artifacts through `run_skill`. But that left a gap: when
 * the analyst asks Moe to "draft an essay and put it on the canvas",
 * there's no skill — Moe wrote the essay in chat and waved at "you can
 * copy it". This tool closes that gap.
 *
 * # Design
 *
 * The block reaches the live canvas via SSE `canvas:block-spawned` →
 * the web client's `useCanvasStore.getState().addBlock(...)` path → the
 * existing debounce-save persists it through `PUT /workspaces/:id/canvas`
 * (the same path the floating-palette uses for analyst-spawned blocks).
 * This tool does NOT write `canvas_states` directly:
 *   - The canvas-store IS the source of truth client-side; spawning a
 *     block by direct `canvas_states` insert would race the in-memory
 *     store's version counter and surface as a 409 on the next save.
 *   - The floating-palette path already proves SSE → addBlock → save
 *     works correctly through the version-conflict retry logic.
 *
 * # Durable spawn record (Inc 8.7-web-2)
 *
 * The SSE→client→autosave path only works while a client is listening.
 * A spawn that fires AFTER a full page reload — the run still generating
 * under grace keep-alive (8.7b-1) with no client attached — would be
 * lost forever, because nothing materialized or autosaved it. So just
 * before emitting the SSE frame we ALSO persist the block into the
 * dedicated `moe_run_spawn_artifacts` table. A separate table (not
 * `canvas_states`) sidesteps the exact 409 race above. On reload the
 * client drains this table and re-materializes through the same
 * builders, deduped by `block_id`. The persist is best-effort: a
 * failure logs and continues so the live path is never broken (the
 * connected client still gets the block and autosaves it) — only the
 * rare reload-during-this-spawn recovery degrades.
 *
 * # Supported block types
 *
 * Phase 1 covers the three primitive types: `text`, `table`, `note`.
 * These map directly onto the existing CanvasBlock data shapes
 * (TextBlockData / TableBlockData / NoteBlockData from packages/shared).
 * Other types (`chart`, `image`, `skillRefusal`) are intentionally
 * NOT exposed — those are produced by skills or PDF extraction with
 * structured provenance Moe shouldn't be inventing.
 *
 * # Critical: the orchestrator's `send` callback is required
 *
 * The tool reads `context.services.send` (the SSE send callback the
 * orchestrator threads in via `ServicesFromOrchestrator`) to emit
 * `canvas:block-spawned`. When `send` is missing — i.e. someone called
 * this tool outside the orchestrator path — the tool returns an error
 * Moe can re-render as "the canvas isn't reachable; copy the content
 * yourself". Falling back silently would re-introduce the original bug.
 */

import { z } from "zod";
import { randomUUID } from "node:crypto";
import type { ToolExecutionContext } from "@simplesurface/registry";
import { addSpanAttributes } from "../lib/telemetry-helpers.js";
import { withRLS } from "../db/with-rls.js";
import { pinWorkspaceSourceIds, collectCitedSourceIds } from "../lib/pin-cited-sources.js";
import { isSoftDenyEnabled } from "../lib/soft-deny.js";
import { and, eq, inArray } from "drizzle-orm";
import { workspaceSources } from "../db/schema.js";
import type { Database } from "../db/index.js";
import { insertSpawnArtifact } from "../db/moe-spawn-artifacts.js";
import { chartSeriesSchema } from "@simplesurface/shared";

/**
 * Per-block-type content schemas. The discriminator lives on the
 * top-level `blockType` enum, not nested inside content, because
 * Anthropic's JSON Schema validator (draft 2020-12) handles top-level
 * `{ type: "object" }` cleanly and balks at oneOf at the root —
 * same lesson as `run_skill` Sprint 16.10-A2 hotfix.
 *
 * Citation-Parity M1 (2026-05-21): columns + rows now carry the same
 * citation-pill metadata skill output uses. A column with
 * `type: "citation"` declares "this column renders as [N] pills";
 * the matching `row.citations[colId]` carries the per-cell
 * CitationCellData that resolves to a workspace_sources row. Moe
 * gets source_ids via the `mint_source_for_url` tool, which is
 * idempotent on URL so the cost stays bounded even for tables that
 * cite the same source across many rows.
 */
const COLUMN_TYPES = [
  "text",
  "number",
  "currency",
  "date",
  "percentage",
  "url",
  "citation",
] as const;

const tableColumnSchema = z.object({
  id: z.string().min(1).max(120),
  name: z.string().min(1).max(200),
  /**
   * Optional — defaults to "text" if omitted. The canvas renderer
   * picks rendering treatment by type (CitationPill for "citation",
   * money formatter for "currency", etc.). Mirrors
   * `packages/shared/src/types/canvas.ts` ColumnType.
   */
  type: z
    .enum(COLUMN_TYPES)
    .optional()
    .describe(
      "Rendering treatment for every cell in this column. 'text' (default): plain " +
        "string; inline **bold**, *italic*, and [label](url) markdown are rendered. " +
        "'number': plain numeric string. 'currency': parsed and grouped with thousands " +
        "separators — no symbol is added, so include the unit/symbol in the value or " +
        "column name. 'percentage': parsed and rendered as N.N%. 'date': plain string, " +
        "not reformatted. 'url': renders the cell as a clickable link ONLY when the cell " +
        "text is itself a bare http(s) URL — any other text in a 'url' column renders as " +
        "plain text, it is not forced into a link. 'citation': renders a [N] citation " +
        "pill sourced from this row's `citations[columnId]` entry, NOT from the cell's " +
        "own text — a citation column's cell text is not displayed."
    ),
  /**
   * Optional — when true the canvas marks the column read-only (no
   * rename, no in-place cell edit). Skills set this true on
   * AI-generated columns; Moe should set it true for citation
   * columns it owns the data of, so the analyst can't silently
   * corrupt the source linkage with a typo.
   */
  aiLocked: z.boolean().optional(),
});

const citationCellSchema = z
  .object({
    /** workspace_sources.id — get one via the mint_source_for_url tool. */
    sourceId: z.string().uuid(),
    /** Source URL — surfaces in the pill hover + "Open live URL" affordance. */
    sourceUrl: z.string().url(),
    /** Display title — pill hover + source-pane heading. */
    sourceTitle: z.string().min(1).max(500),
    /** 1-based rank shown in the pill (e.g. "[1]"). */
    rank: z.number().int().min(1).max(99),
    /** C4 — the passage the cell stands on, shown when its source marker is clicked. */
    excerpt: z.string().max(4000).optional(),
    /**
     * Redesign PR-10 — three-state provenance. Omit (or 'found') for a plain
     * cited value; 'derived' for a compute_metric result (attach `formula`);
     * 'assumed' for a proxy/assumption (attach `assumptionNote`).
     */
    provenance: z.enum(["found", "derived", "assumed"]).optional(),
    /** For a 'derived' cell — the compute_metric formula (audit trail). */
    formula: z.string().max(500).optional(),
    /** For an 'assumed' cell — the assumption note. */
    assumptionNote: z.string().max(500).optional(),
  })
  // Fix A4 — enforce the provenance contract the three-state labels promise,
  // rather than accepting a bare label. A 'derived' cell without its formula
  // renders "ƒ Derived value" with no audit trail (nothing proves the number
  // came from compute_metric); an 'assumed' cell without its note asserts a
  // proxy with no rationale. Both are trust-spine violations, so reject them
  // — the tool surfaces the message as a steer and the model re-emits.
  // (Making the source triple optional for assumed cells needs coordinated
  // pill-render work and rides with the phase-2 provenance UI.)
  .superRefine((cell, ctx) => {
    if (cell.provenance === "derived" && (!cell.formula || cell.formula.trim() === "")) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["formula"],
        message:
          "a 'derived' cell must include the compute_metric `formula` it was computed from " +
          "(the audit trail); omit `provenance` for a plain cited value",
      });
    }
    if (
      cell.provenance === "assumed" &&
      (!cell.assumptionNote || cell.assumptionNote.trim() === "")
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["assumptionNote"],
        message:
          "an 'assumed' cell must include an `assumptionNote` stating the assumption/rationale",
      });
    }
  });

const tableRowSchema = z.object({
  id: z.string().min(1).max(120),
  cells: z.record(z.string(), z.string()),
  /**
   * Optional, sparse map from column id → citation metadata. Only
   * populated for cells in columns of `type: "citation"`. The
   * cross-check in `validateContent` rejects citations for non-
   * citation columns (and vice versa: a citation column without
   * any citations renders as an empty cell, which is currently
   * allowed for partial fills).
   */
  citations: z.record(z.string(), citationCellSchema).optional(),
});

const tableContentSchema = z.object({
  columns: z.array(tableColumnSchema).min(1).max(20),
  rows: z.array(tableRowSchema).min(0).max(200),
});

const NOTE_CATEGORIES = ["insight", "question", "todo", "reference"] as const;

/** A chart drawn from a table (C4): its points, the line under it, the sources it stands on, the table it came from. */
const chartContentSchema = z.object({
  kind: z.enum(["bar", "line", "pie"]),
  series: z.array(chartSeriesSchema).min(1).max(50),
  yAxisLabel: z.string().max(160).optional(),
  sourceCitation: z.string().max(500).optional(),
  sources: z.array(citationCellSchema).max(100).optional(),
  fromTable: z
    .object({
      blockId: z.string().min(1).max(200),
      x: z.string().max(120).optional(),
      y: z.array(z.string().max(120)).max(20).optional(),
    })
    .optional(),
});

/**
 * Top-level input. `content` is an open record because Anthropic's
 * 2020-12 validator rejects discriminated unions at this level (the
 * `run_skill` hotfix on 2026-05-04 documented this constraint in detail).
 * We re-validate `content` against the per-type schema inside `execute`
 * so the model still gets meaningful per-shape errors.
 */
const spawnCanvasBlockInputSchema = z.object({
  blockType: z
    .enum(["text", "table", "note", "code"])
    .describe(
      "The kind of canvas block to spawn. 'text' is PROSE ONLY — essays, explanations, narrative paragraphs; it is NEVER for entity lists, rankings, comparisons, or anything with one item/row per line (a set of companies, countries, segments, metrics-per-entity). Any list-shaped or per-entity output MUST be 'table', not 'text'. 'table' for tabular data (columns + rows). 'note' for short annotations / TODOs / questions; 'code' for source code / config / commands the analyst will keep verbatim."
    ),
  title: z
    .string()
    .max(200)
    .optional()
    .describe("Optional title rendered above the block. Keep under 80 chars for visual fit."),
  /**
   * C2 — the id of the canvas block this one relates to: the web places the new block beside it, on top of nothing
   * (shared placeNear). Absent: beside the most recent block. Set by Moe's place_on_canvas `near`.
   */
  nearBlockId: z.string().min(1).max(200).optional(),
  /**
   * C3 — the block answers an ask made from the canvas ("Ask Moe" beside the selection): it lands as a draft the
   * analyst keeps or discards, and records who asked. Set by the chat shell, never by the model.
   */
  ask: z.object({ askedBy: z.string().min(1).max(200) }).optional(),
  content: z
    .record(z.string(), z.unknown())
    .describe(
      "Block content payload. Shape depends on blockType: " +
        "for 'text' → { text: string (the prose body, plain text or markdown) }; " +
        "for 'table' → { columns: [{ id, name }], rows: [{ id, cells: { <colId>: <cellValue> } }] } — every row.cells key MUST match a column.id; " +
        "for 'note' → { text: string, category?: 'insight' | 'question' | 'todo' | 'reference' (default 'insight') }; " +
        "for 'code' → { code: string (the source body, verbatim), language?: string (e.g. 'python', 'typescript', 'sql'; default 'plaintext'), filename?: string }."
    ),
});

/**
 * C4 — a chart is not a block the model types in (the input schema above does not offer it): Moe's place_on_canvas
 * draws one from a table and hands it over here, so the checks, the durable record and the SSE event are the same.
 */
export type SpawnBlockType =
  | z.infer<typeof spawnCanvasBlockInputSchema>["blockType"]
  | "chart"
  /** H5: a picture drawn in the chat, put on the canvas by place_on_canvas (the shell reads the stored picture). */
  | "image";
type SpawnCanvasBlockInput = Omit<z.infer<typeof spawnCanvasBlockInputSchema>, "blockType"> & {
  blockType: SpawnBlockType;
};

/**
 * Subset of the orchestrator's `services` slot we read here. Kept narrow
 * so we don't depend on the orchestrator's full ServicesFromOrchestrator
 * (which lives in run_skill.ts) — the registry package would otherwise
 * tug on apps/api internals.
 */
interface OrchestratorSendService {
  send?: (event: Record<string, unknown>) => void;
  getAssistantSequenceNum?: () => number | undefined;
}

/**
 * Redesign PR-9 — of the given workspace_sources ids, which are soft-denied
 * (market-research aggregators)? Fail-open: no db/identity or any error → []
 * (never block a legitimate block on a tier-lookup miss).
 */
async function findSoftDeniedSourceIds(
  context: ToolExecutionContext,
  sourceIds: string[]
): Promise<string[]> {
  const db = context.db as Database | undefined;
  const { userId, workspaceId, orgId } = context;
  if (!db || !userId || !workspaceId || sourceIds.length === 0) return [];
  try {
    return await withRLS(db, { userId, orgId: orgId ?? null }, async (tx) => {
      const rows = (await tx
        .select({ id: workspaceSources.id, tier: workspaceSources.qualityTier })
        .from(workspaceSources)
        .where(
          and(
            eq(workspaceSources.workspaceId, workspaceId),
            inArray(workspaceSources.id, sourceIds)
          )
        )) as Array<{ id: string; tier: string }>;
      return rows.filter((r) => r.tier === "soft_deny").map((r) => r.id);
    });
  } catch (err) {
    context.logger.warn("spawn_canvas_block soft-deny tier lookup failed", {
      workspaceId,
      error: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

/**
 * Fix A4 — of the given citation-cell sourceIds, which do NOT exist in this
 * workspace's `workspace_sources`? A fabricated UUID otherwise passes the zod
 * `.uuid()` check, no-ops the soft-deny + auto-pin lookups, and renders a
 * live-looking pill that 404s when the analyst clicks it. We reject the block
 * and steer the model to mint the source first. Fail-OPEN ([]) on any db /
 * identity / query error — a transient lookup failure must never block a
 * legitimate block (mirrors findSoftDeniedSourceIds).
 */
async function findUnknownSourceIds(
  context: ToolExecutionContext,
  sourceIds: string[]
): Promise<string[]> {
  const db = context.db as Database | undefined;
  const { userId, workspaceId, orgId } = context;
  if (!db || !userId || !workspaceId || sourceIds.length === 0) return [];
  try {
    return await withRLS(db, { userId, orgId: orgId ?? null }, async (tx) => {
      const rows = (await tx
        .select({ id: workspaceSources.id })
        .from(workspaceSources)
        .where(
          and(
            eq(workspaceSources.workspaceId, workspaceId),
            inArray(workspaceSources.id, sourceIds)
          )
        )) as Array<{ id: string }>;
      const found = new Set(rows.map((r) => r.id));
      return [...new Set(sourceIds)].filter((id) => !found.has(id));
    });
  } catch (err) {
    context.logger.warn("spawn_canvas_block source-existence lookup failed", {
      workspaceId,
      error: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

/**
 * Why a block's citation cells cannot go on the canvas, or null when they can: a source id that is not in this
 * workspace (Fix A4: a fabricated UUID renders a pill that 404s), or, with soft-deny on, a market-research aggregator
 * (Redesign PR-9). Shared by a new block and by Moe's edit of one (C2, change_on_canvas).
 */
export async function refuseCitedSources(
  context: ToolExecutionContext,
  content: Record<string, unknown>
): Promise<{
  code: "unknown_source" | "soft_denied_citation";
  reason: string;
  message: string;
} | null> {
  const citedIds = collectCitedSourceIds(content);
  if (citedIds.length === 0) return null;
  // Unconditional (not gated on soft-deny): source integrity always matters.
  const unknown = await findUnknownSourceIds(context, citedIds);
  if (unknown.length > 0)
    return {
      code: "unknown_source",
      reason: "cites a source id that doesn't exist in this workspace",
      message:
        `This block cites source id(s) that aren't in this workspace: ${unknown.join(", ")}. ` +
        `Mint the source first with mint_source_for_url (which returns the real workspace_sources ` +
        `id), then re-emit the block with that id — never invent a sourceId.`,
    };
  if (isSoftDenyEnabled()) {
    const softDenied = await findSoftDeniedSourceIds(context, citedIds);
    if (softDenied.length > 0)
      return {
        code: "soft_denied_citation",
        reason: "cites a market-research aggregator",
        message:
          `This block cites market-research-aggregator sources, which can't be presented as ` +
          `citations. Replace them with a PRIMARY source (a company filing, official ` +
          `statistic, or trade body); if none exists, state the figure as an assumption or ` +
          `derivation instead of citing the aggregator, then re-emit the block.`,
      };
  }
  return null;
}

async function execute(
  input: SpawnCanvasBlockInput,
  context: ToolExecutionContext
): Promise<{
  output: Record<string, unknown>;
  resultForClaude: Record<string, unknown>;
}> {
  const services = (context.services ?? {}) as OrchestratorSendService;
  const send = services.send;
  if (typeof send !== "function") {
    // Defensive: outside the orchestrator (e.g. eval harness, smoke
    // endpoint) the SSE bridge isn't wired. Surface a structured error
    // Moe can re-render as "I couldn't reach the canvas — copy this
    // into chat instead". Never silently no-op (that's the original bug).
    return {
      output: { ok: false, code: "sse_not_wired" },
      resultForClaude: {
        ok: false,
        code: "sse_not_wired",
        message:
          "Canvas write-back is unavailable in this context. Tell the analyst the content is in chat for them to copy.",
      },
    };
  }

  // Per-type content validation. Top-level schema only checks the
  // envelope shape so it stays a valid 2020-12 object schema; the
  // per-type drill-down lives here.
  const validated = validateContent(input.blockType, input.content);
  if (!validated.ok) {
    return {
      output: { ok: false, code: "invalid_content", reason: validated.reason },
      resultForClaude: {
        ok: false,
        code: "invalid_content",
        reason: validated.reason,
        message: `The content for blockType='${input.blockType}' didn't match the expected shape: ${validated.reason}. Re-emit with the documented shape.`,
      },
    };
  }

  // Redesign PR-9 — a canvas artifact must not present a market-research-firm
  // figure as citable. When MOE_SOFT_DENY is on, reject a block whose cells
  // cite a soft-denied source and steer the model to a primary source. Best-
  // effort: a tier-lookup miss never blocks a legitimate block.
  // Each exit spells its code out: the eval matrix's exit-code scanner reads them as literals.
  const refused = await refuseCitedSources(context, validated.content);
  if (refused?.code === "unknown_source")
    return {
      output: { ok: false, code: "unknown_source" },
      resultForClaude: {
        ok: false,
        code: "unknown_source",
        reason: refused.reason,
        message: refused.message,
      },
    };
  if (refused)
    return {
      output: { ok: false, code: "soft_denied_citation" },
      resultForClaude: {
        ok: false,
        code: "soft_denied_citation",
        reason: refused.reason,
        message: refused.message,
      },
    };

  const now = new Date().toISOString();
  const blockId = randomUUID();

  // Default size/position — the canvas store's existing spawn-collision
  // logic in the FE handler will offset if it overlaps. We pick
  // type-appropriate defaults so the analyst sees something usable
  // immediately.
  const geometry = {
    ...defaultGeometryFor(input.blockType, validated.content),
    // C2 — kept with the durable record so a reload places the block beside the same block.
    ...(input.nearBlockId ? { nearBlockId: input.nearBlockId } : {}),
    // C3 — kept with the durable record too, so a reload brings the block back as the same draft.
    ...(input.ask ? { ask: input.ask } : {}),
  };

  addSpanAttributes({
    "moe.spawn_canvas_block.type": input.blockType,
    "moe.spawn_canvas_block.block_id": blockId,
  });

  // Optional provenance — same convention the skill runtime uses on
  // skill:* events. The FE stamps these onto the block so the
  // canvas → Moe-message "Ask Moe" navigation can find the originating
  // chat message. Falls through to undefined when the orchestrator
  // didn't predict a sequence num (legacy paths, eval harness, etc.).
  const sourceMessageSequenceNum = services.getAssistantSequenceNum?.();
  const sessionId = context.sessionId;

  // Inc 8.7-web-2 — durably record the spawn BEFORE emitting the SSE
  // frame so a reload-resume can recover it (see the "Durable spawn
  // record" header section). Awaited (NOT fire-and-forget) so the row
  // lands before the run can finalize/exit — that's exactly the
  // after-reload case we're covering; a backgrounded insert could lose
  // the row in the tail-of-shutdown window we exist to protect. The
  // latency cost is one small INSERT on the tool-execution boundary —
  // the same magnitude as the orchestrator's per-round appendMessage
  // writes, and negligible beside the multi-second LLM rounds that
  // bracket every tool call — so we accept it for the durability
  // guarantee. Best-effort: a persist failure must not break the live
  // path, so we log + continue and still emit. Skipped (like the `send`
  // guard) outside the orchestrator, where the DB-scoped context isn't
  // wired (eval harness, smoke endpoint); the UUID check on sessionId
  // (= the moeRunId) skips those paths cleanly instead of letting a
  // non-UUID hit the moe_run_id FK at the DB and surface as a noisy
  // "persist failed" warning.
  const db = context.db as Database | undefined;
  const { userId, workspaceId, orgId } = context;
  if (
    db &&
    userId &&
    workspaceId &&
    typeof sessionId === "string" &&
    z.string().uuid().safeParse(sessionId).success
  ) {
    try {
      await withRLS(db, { userId, orgId: orgId ?? null }, (tx) =>
        insertSpawnArtifact(tx, {
          workspaceId,
          userId,
          moeRunId: sessionId,
          blockId,
          blockType: input.blockType,
          title: input.title ?? null,
          content: validated.content,
          geometry,
          sourceMessageSequenceNum:
            typeof sourceMessageSequenceNum === "number" ? sourceMessageSequenceNum : null,
        })
      );
    } catch (err) {
      context.logger.warn("spawn_canvas_block persist failed (live path unaffected)", {
        blockId,
        workspaceId,
        moeRunId: sessionId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Redesign PR-8 — auto-pin any workspace_sources this block cites (a table's
  // CitationCellData.sourceId is a workspace_sources uuid) so cited evidence
  // never falls to the ephemeral-source GC. Best-effort + fail-soft; a
  // non-table block or a block with no citations is a no-op.
  if (db && userId && workspaceId) {
    const citedSourceIds = collectCitedSourceIds(validated.content);
    if (citedSourceIds.length > 0) {
      await pinWorkspaceSourceIds(
        db,
        { userId, orgId: orgId ?? null },
        { workspaceId, sourceIds: citedSourceIds, logger: context.logger }
      );
    }
  }

  send({
    type: "canvas:block-spawned",
    blockId,
    blockType: input.blockType,
    title: input.title,
    content: validated.content,
    geometry,
    createdAt: now,
    ...(typeof sourceMessageSequenceNum === "number" ? { sourceMessageSequenceNum } : {}),
    ...(typeof sessionId === "string" && sessionId.length > 0 ? { sessionId } : {}),
  });

  return {
    output: {
      ok: true,
      blockId,
      blockType: input.blockType,
    },
    resultForClaude: {
      ok: true,
      blockId,
      message: `Added a ${input.blockType} block to the canvas (id=${blockId}). The analyst will see it appear in real time; don't re-state the content in chat.`,
    },
  };
}

/* ── Per-type content validation ───────────────────────────────── */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** H5: a picture's block, as generate_image places it: the stored picture by id, its path, size and description. */
function validateImage(content: Record<string, unknown>): ValidatedContent | InvalidContent {
  const { imageId, gcsPath, widthPx, heightPx, mimeType, alt } = content;
  if (typeof imageId !== "string" || !UUID.test(imageId))
    return {
      ok: false,
      code: "invalid_content",
      reason: "image blockType requires { imageId: uuid }",
    };
  if (typeof gcsPath !== "string" || !gcsPath)
    return {
      ok: false,
      code: "invalid_content",
      reason: "image blockType requires { gcsPath: string }",
    };
  const px = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v > 0;
  if (!px(widthPx) || !px(heightPx))
    return {
      ok: false,
      code: "invalid_content",
      reason: "image blockType requires { widthPx, heightPx } (positive whole numbers)",
    };
  return {
    ok: true,
    content: {
      imageId,
      gcsPath,
      widthPx,
      heightPx,
      mimeType: typeof mimeType === "string" && mimeType ? mimeType : "image/png",
      ...(typeof alt === "string" && alt.trim() ? { alt: alt.trim().slice(0, 1000) } : {}),
      source: "moe-generated",
    },
  };
}

interface ValidatedContent {
  ok: true;
  content: Record<string, unknown>;
}
interface InvalidContent {
  ok: false;
  reason: string;
  /** The exit it is on the wire (H5's image validator says it; `execute` maps every reason to it). */
  code?: "invalid_content";
}

/**
 * Detects a Markdown TABLE emitted as a `text` block — the recurring
 * table-vs-text failure where a ranking / per-entity list is pasted into a
 * text block instead of a proper `table` block (CEO-questions 2026-07-09).
 *
 * High precision by design: it keys on a Markdown table DELIMITER row
 * (`|---|---|`), which ordinary prose — and a lone `---` horizontal rule —
 * never produce, AND only fires when that table DOMINATES the block. An
 * essay that embeds one small illustrative table is deliberately left alone.
 */
function looksLikeTableAsText(text: string): boolean {
  const lines = text.split("\n");
  const nonEmpty = lines.filter((l) => l.trim().length > 0).length;
  if (nonEmpty < 3) return false; // header + delimiter + ≥1 row is the floor
  let tableLines = 0;
  for (let i = 1; i < lines.length; i++) {
    const sep = lines[i]!.trim();
    // A Markdown delimiter row is ONLY pipes / dashes / colons / spaces …
    if (!/^\|?[\s:|-]+\|?$/.test(sep)) continue;
    // … with ≥2 dash-groups, i.e. ≥2 columns (excludes a `---` rule, 1 group).
    const dashGroups = sep.split("|").filter((c) => /-{2,}/.test(c.trim()));
    if (dashGroups.length < 2) continue;
    // The line directly above must be pipe-delimited header cells.
    if (!/\S\s*\|\s*\S/.test(lines[i - 1]!.trim())) continue;
    // Count the contiguous pipe-rows of this table (header + delimiter + body).
    let body = i + 1;
    while (body < lines.length && lines[body]!.includes("|") && lines[body]!.trim().length > 0) {
      body++;
    }
    tableLines += body - (i - 1);
    i = body;
  }
  // Fire only when the table is the bulk of the block (≥4 lines ⇒ ≥2 data rows).
  return tableLines >= 4 && tableLines / nonEmpty >= 0.6;
}

export function validateContent(
  blockType: SpawnBlockType,
  content: Record<string, unknown>
): ValidatedContent | InvalidContent {
  if (blockType === "chart") {
    const parsed = chartContentSchema.safeParse(content);
    if (!parsed.success)
      return {
        ok: false,
        reason: `chart content failed validation: ${parsed.error.issues
          .slice(0, 3)
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join("; ")}`,
      };
    return { ok: true, content: parsed.data };
  }
  if (blockType === "image") return validateImage(content);
  if (blockType === "text") {
    const text = content.text;
    if (typeof text !== "string" || text.length === 0) {
      return { ok: false, reason: "text blockType requires { text: string } (non-empty)" };
    }
    if (text.length > 200_000) {
      return { ok: false, reason: "text content exceeds 200000 chars" };
    }
    if (looksLikeTableAsText(text)) {
      return {
        ok: false,
        reason:
          "this content is a Markdown table rendered as prose. Tabular / per-entity data must NOT be a 'text' block — re-spawn it as blockType:'table' with { columns:[{ id, name }], rows:[{ id, cells:{ <colId>: <value> } }] } so the analyst gets sortable, citable cells",
      };
    }
    return { ok: true, content: { text } };
  }
  if (blockType === "note") {
    const text = content.text;
    if (typeof text !== "string" || text.length === 0) {
      return { ok: false, reason: "note blockType requires { text: string } (non-empty)" };
    }
    if (text.length > 10_000) {
      return { ok: false, reason: "note content exceeds 10000 chars" };
    }
    const rawCategory = content.category;
    const category =
      typeof rawCategory === "string" &&
      (NOTE_CATEGORIES as readonly string[]).includes(rawCategory)
        ? (rawCategory as (typeof NOTE_CATEGORIES)[number])
        : "insight";
    return { ok: true, content: { text, category } };
  }
  if (blockType === "code") {
    const code = content.code;
    if (typeof code !== "string" || code.length === 0) {
      return { ok: false, reason: "code blockType requires { code: string } (non-empty)" };
    }
    if (code.length > 200_000) {
      return { ok: false, reason: "code content exceeds 200000 chars" };
    }
    const rawLanguage = content.language;
    const language =
      typeof rawLanguage === "string" && rawLanguage.trim().length > 0
        ? rawLanguage.trim().slice(0, 64)
        : "plaintext";
    const rawFilename = content.filename;
    const filename =
      typeof rawFilename === "string" && rawFilename.trim().length > 0
        ? rawFilename.trim().slice(0, 240)
        : undefined;
    return {
      ok: true,
      content: { code, language, ...(filename ? { filename } : {}) },
    };
  }
  // table
  // Auto-generate a row id when the model omitted it (a trivial, extremely
  // common miss) — but ONLY that. A row that's malformed in any OTHER way, or
  // whose id is present-but-wrong-typed, is left untouched so it still hits
  // the schema's reject-and-steer. Columns are unaffected (the model rarely
  // drops a column id, and cells key off them).
  const normalized =
    Array.isArray((content as { rows?: unknown }).rows) &&
    (content as { rows: unknown[] }).rows.some(
      (r) =>
        r != null &&
        typeof r === "object" &&
        !Array.isArray(r) &&
        ((r as { id?: unknown }).id == null ||
          (typeof (r as { id?: unknown }).id === "string" &&
            (r as { id: string }).id.trim().length === 0))
    )
      ? {
          ...content,
          rows: (content as { rows: unknown[] }).rows.map((r) => {
            if (r == null || typeof r !== "object" || Array.isArray(r)) return r;
            const rid = (r as { id?: unknown }).id;
            const needsId = rid == null || (typeof rid === "string" && rid.trim().length === 0);
            return needsId ? { ...(r as object), id: randomUUID() } : r;
          }),
        }
      : content;
  const parsed = tableContentSchema.safeParse(normalized);
  if (!parsed.success) {
    return {
      ok: false,
      reason: `table content failed validation: ${parsed.error.issues
        .slice(0, 3)
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ")}`,
    };
  }
  // Cross-check: every row.cells key references a column.id.
  const colIds = new Set(parsed.data.columns.map((c) => c.id));
  for (const row of parsed.data.rows) {
    for (const key of Object.keys(row.cells)) {
      if (!colIds.has(key)) {
        return {
          ok: false,
          reason: `row.cells key '${key}' has no matching column.id (columns: ${[...colIds].join(", ")})`,
        };
      }
    }
  }
  // Citation-Parity M1: row.citations[colId] must name a column. A citation column shows it as its pill; C4: any
  // other column shows it as a small source marker beside the figure. Reverse direction not enforced (a citation
  // column with no citations is allowed — supports partial fills as the analyst iterates a draft table).
  for (const row of parsed.data.rows) {
    if (!row.citations) continue;
    for (const colId of Object.keys(row.citations)) {
      if (!colIds.has(colId)) {
        return {
          ok: false,
          reason: `row.citations key '${colId}' has no matching column.id (columns: ${[...colIds].join(", ")})`,
        };
      }
    }
  }
  return { ok: true, content: parsed.data };
}

/* ── Default geometry per block type ───────────────────────────── */

// Sprint 3 (E-2) — text blocks used to spawn at a fixed 240px height
// regardless of content length, so a long Moe essay landed cramped
// (compounded pre-E-2 by text blocks being globally unresizable — see
// DEFAULT_RESIZE in block-shell.tsx). This is a rough line-wrap
// estimate, not a pixel-perfect measurement: assume ~70 chars/line at
// the block's default 480px width and ~22px per rendered line
// (14px body font * 1.6 line-height, per the Tiptap editor's inline
// style in text-block-node.tsx), plus padding/title chrome. Clamped to
// a sane range so a one-line note doesn't spawn tiny and a 200k-char
// essay (the tool's own content-length cap) doesn't spawn off-screen —
// the analyst can always grow it further now that text is resizable.
const TEXT_BLOCK_CHARS_PER_LINE = 70;
const TEXT_BLOCK_LINE_HEIGHT_PX = 22;
const TEXT_BLOCK_CHROME_PX = 96; // title row + padding + caption slack
const TEXT_BLOCK_MIN_HEIGHT = 160;
const TEXT_BLOCK_MAX_HEIGHT = 900;

function estimateTextBlockHeight(text: string): number {
  // Count explicit newlines as forced line breaks (markdown paragraphs/
  // headings/list items) in addition to the soft-wrap estimate per
  // paragraph, so a short-lines-many-paragraphs essay isn't
  // under-estimated by treating the whole string as one wrap run.
  const paragraphs = text.split("\n").filter((p) => p.length > 0);
  const wrappedLines = paragraphs.reduce(
    (sum, p) => sum + Math.max(1, Math.ceil(p.length / TEXT_BLOCK_CHARS_PER_LINE)),
    0
  );
  const lines = Math.max(1, wrappedLines);
  const estimated = TEXT_BLOCK_CHROME_PX + lines * TEXT_BLOCK_LINE_HEIGHT_PX;
  return Math.min(TEXT_BLOCK_MAX_HEIGHT, Math.max(TEXT_BLOCK_MIN_HEIGHT, Math.round(estimated)));
}

function defaultGeometryFor(
  blockType: SpawnBlockType,
  content?: Record<string, unknown>
): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  // Coarse starting positions. The FE's spawn-collision helper
  // (canvas-area / skill-event-canvas-handlers) will offset if these
  // overlap existing blocks. Numbers picked to match the spawn defaults
  // used elsewhere in the canvas surface.
  if (blockType === "text") {
    const text = typeof content?.text === "string" ? content.text : "";
    return { x: 220, y: 220, width: 480, height: estimateTextBlockHeight(text) };
  }
  if (blockType === "table") return { x: 240, y: 260, width: 640, height: 280 };
  if (blockType === "image") {
    // Sized to the picture, as generate_image sizes the one it places: a wide picture gets more width.
    const w = typeof content?.widthPx === "number" ? content.widthPx : 1;
    const h = typeof content?.heightPx === "number" ? content.heightPx : 1;
    const width = w > h ? 480 : 360;
    return { x: 240, y: 240, width, height: Math.round((width * h) / w) };
  }
  if (blockType === "chart") return { x: 260, y: 260, width: 480, height: 320 };
  if (blockType === "code") return { x: 240, y: 240, width: 560, height: 320 };
  return { x: 260, y: 220, width: 320, height: 160 }; // note
}

const description =
  "Add a new block to the analyst's canvas. " +
  "Call this whenever you (a) draft content the analyst will keep as a persistent artifact (an essay, a comparison table, a TODO list) " +
  "rather than just chat output, or (b) the analyst asks you to put / place / save / drop / add something on their canvas. " +
  "Returns the new block's id; the canvas updates in real time without a reload. " +
  "\n\n" +
  "Block types:\n" +
  "  - 'text' — PROSE ONLY: paragraphs, essays, narrative explanations. NEVER for entity lists, rankings, " +
  "comparisons, or anything with one item/row per line (a set of companies, countries, segments, " +
  "metrics-per-entity) — any list-shaped or per-entity output MUST be 'table', not 'text'. " +
  "content = { text: string (plain text or markdown body) }.\n" +
  "  - 'table' — tabular data. content = { columns: [{ id, name, type?, aiLocked? }], rows: [{ id, cells, citations? }] }. " +
  "Every row.cells key MUST match a column.id. Keep ids short and stable (e.g. 'metric', 'q1', 'q2'). " +
  "Column.type defaults to 'text'; set 'citation' for source columns, 'currency'/'number'/'percentage'/'date'/'url' for formatted columns.\n" +
  "  - 'note' — short annotations / TODOs / questions. content = { text: string, category?: 'insight' | 'question' | 'todo' | 'reference' (default 'insight') }.\n" +
  "  - 'code' — source code, config, or commands the analyst will keep verbatim. content = { code: string, language?: string (e.g. 'python', 'typescript', 'sql'; default 'plaintext'), filename? }. Use this instead of a 'text' block whenever the body is code — it renders monospaced with a copy button, not prose.\n" +
  "\n" +
  "Citation columns (renders [1]/[2]/... pills that open the source pane):\n" +
  "  1. Call `mint_source_for_url` once per unique URL to get a source_id.\n" +
  "  2. Declare a column with `type: 'citation'` and `aiLocked: true` (e.g. { id: 'src', name: 'Sources', type: 'citation', aiLocked: true }).\n" +
  "  3. On each row, set `citations[<colId>] = { sourceId, sourceUrl, sourceTitle, rank }` where `rank` is the 1-based pill number.\n" +
  "  4. The cell's `cells[<colId>]` value is what shows next to the pill (often the short source name or a publish date). Leave it empty if the pill alone is enough.\n" +
  "Use citation columns instead of markdown-link 'Source' columns — analysts get the same clickable source pane every other skill table uses.\n" +
  "\n" +
  "CRITICAL: never say 'I'll put X on the canvas' or 'I've added X to the canvas' without actually calling this tool. " +
  "If you mention the canvas in chat, the tool call MUST happen in the same turn. If the canvas is unreachable (the tool returns ok:false), " +
  "tell the analyst the content is in chat and they can copy it — don't pretend the write succeeded. " +
  "Do not use this for structured-skill output (research / market-sizing / SWOT) — those route through run_skill and produce their own canvas blocks.";

export default {
  name: "spawn_canvas_block",
  description,
  schema: spawnCanvasBlockInputSchema,
  execute,
  metadata: {
    requires_network: false,
    idempotent: false,
  },
};
