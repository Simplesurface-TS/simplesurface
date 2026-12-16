"use client";

/**
 * Canvas block-spawn handler — the plain-chat `spawn_canvas_block` →
 * canvas bridge.
 *
 * Moe's `spawn_canvas_block` registry tool (and `generate_image`) emit a
 * `canvas:block-spawned` SSE event; this module maps that payload into a
 * `CanvasBlock` and pushes it through the canvas store. It is the lean
 * survivor extracted from the (now-deleted) skill-event canvas bridge when the
 * skills system was removed (PR-DEL) — it carries ONLY the block-spawn path
 * (text / table / note / image), with no skill-lifecycle coupling.
 *
 * Pure handler: dispatched against the live Zustand store via
 * `useCanvasStore.getState()` so it never triggers a React re-render itself.
 * `reload-reconcile.ts` reuses `buildCanvasBlockFromSpawnEvent` directly.
 */

import { useMemo } from "react";
import type { CanvasBlockSpawnedPayload, MoeRunEvents } from "./moe-run";
import { useCanvasStore } from "./canvas-store";
import { useWorkspaceStore } from "./workspace-store";
import { defaultCanvasBlockSize } from "./canvas-block-defaults";
import { reportMoeCanvasOutcome, type MoeCanvasWord } from "./moe-canvas-outcome";
import { blockMadeByMoe, placeNear } from "@simplesurface/shared";
import type {
  CanvasBlock,
  ChartBlockData,
  ChartFromTable,
  ChartKind,
  ChartSeries,
  CitationCellData,
  CodeBlockData,
  ColumnType,
  ImageBlockData,
  NoteBlockData,
  NoteCategory,
  TableColumn,
  TableRow,
} from "@simplesurface/shared";

const COLUMN_TYPES: readonly ColumnType[] = [
  "text",
  "number",
  "currency",
  "date",
  "percentage",
  "url",
  "citation",
];

function isColumnType(v: unknown): v is ColumnType {
  return typeof v === "string" && (COLUMN_TYPES as readonly string[]).includes(v);
}

/**
 * Defensively coerce an SSE-delivered citation payload into
 * `CitationCellData`. The API-side schema (spawn_canvas_block.ts) validates the
 * shape with Zod before the event ships, so this is a belt-and-braces guard:
 * any field that fails the type check drops the whole cell rather than
 * rendering garbage.
 */
function normalizeCitationCell(raw: unknown): CitationCellData | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as {
    sourceId?: unknown;
    sourceUrl?: unknown;
    sourceTitle?: unknown;
    rank?: unknown;
    excerpt?: unknown;
  };
  if (
    typeof r.sourceId !== "string" ||
    typeof r.sourceUrl !== "string" ||
    typeof r.sourceTitle !== "string" ||
    typeof r.rank !== "number"
  )
    return null;
  return {
    sourceId: r.sourceId,
    sourceUrl: r.sourceUrl,
    sourceTitle: r.sourceTitle,
    rank: r.rank,
    ...(typeof r.excerpt === "string" && r.excerpt ? { excerpt: r.excerpt } : {}),
  };
}

const CHART_KINDS: readonly ChartKind[] = ["bar", "line", "pie"];

/** A chart's series as the server drew them: only well-formed points and series with at least one point. */
function normalizeSeries(raw: unknown): ChartSeries[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((s) => {
    const name = (s as { name?: unknown } | null)?.name;
    const values = (s as { values?: unknown } | null)?.values;
    if (typeof name !== "string" || !Array.isArray(values)) return [];
    const points = values.flatMap((v) => {
      const x = (v as { x?: unknown } | null)?.x;
      const y = (v as { y?: unknown } | null)?.y;
      return (typeof x === "string" || typeof x === "number") && typeof y === "number"
        ? [{ x, y }]
        : [];
    });
    return points.length ? [{ name, values: points }] : [];
  });
}

function normalizeFromTable(raw: unknown): ChartFromTable | undefined {
  const r = raw as { blockId?: unknown; x?: unknown; y?: unknown } | null;
  if (!r || typeof r.blockId !== "string" || !r.blockId) return undefined;
  const y = Array.isArray(r.y) ? r.y.filter((v): v is string => typeof v === "string") : [];
  return {
    blockId: r.blockId,
    ...(typeof r.x === "string" && r.x ? { x: r.x } : {}),
    ...(y.length ? { y } : {}),
  };
}

/**
 * Resolve geometry for a freshly-spawned block (C2: smart placement).
 *
 * The API emits type-aware default geometry, but it cannot know the live canvas layout. Its size stands; the place
 * is the shared placeNear: beside the block this one relates to (`nearBlockId`, Moe's `near`), else beside Moe's most
 * recent block, else beside the last block; never on top of any block.
 */
function spawnGeometry(
  blockType: string,
  geometry: unknown,
  nearBlockId?: string
): { x: number; y: number; width: number; height: number } {
  const { width: W, height: H } =
    blockType === "image" ? { width: 360, height: 180 } : defaultCanvasBlockSize(blockType);

  const safeGeometry =
    typeof geometry === "object" && geometry !== null
      ? (geometry as Partial<{
          x: number;
          y: number;
          width: number;
          height: number;
          nearBlockId: string;
        }>)
      : {};
  const size = {
    width: typeof safeGeometry.width === "number" ? safeGeometry.width : W,
    height: typeof safeGeometry.height === "number" ? safeGeometry.height : H,
  };
  const blocks = useCanvasStore.getState().blocks;
  if (blocks.length === 0)
    return {
      x: typeof safeGeometry.x === "number" ? safeGeometry.x : 200,
      y: typeof safeGeometry.y === "number" ? safeGeometry.y : 200,
      ...size,
    };
  const nearId =
    nearBlockId ??
    (typeof safeGeometry.nearBlockId === "string" ? safeGeometry.nearBlockId : undefined);
  const anchor = (nearId && blocks.find((b) => b.id === nearId)) || latestMoeBlock(blocks);
  return { ...placeNear(size, blocks, anchor), ...size };
}

/** The block Moe made most recently, else the last block on the canvas. */
function latestMoeBlock(blocks: readonly CanvasBlock[]): CanvasBlock | null {
  let best: CanvasBlock | null = null;
  for (const b of blocks)
    if (blockMadeByMoe(b) && (!best || b.createdAt >= best.createdAt)) best = b;
  return best ?? blocks[blocks.length - 1] ?? null;
}

function textToTiptapHtml(text: string): string {
  const normalized = looksLikeHtml(text) ? htmlishToPlainText(text) : text;
  return markdownishToHtml(normalized);
}

function looksLikeHtml(value: string): boolean {
  return /<\/?[a-z][\s\S]*>/i.test(value);
}

function htmlishToPlainText(value: string): string {
  return value
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|section|article|h[1-6])>/gi, "\n\n")
    .replace(/<li[^>]*>/gi, "- ")
    .replace(/<\/li>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function markdownishToHtml(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (line.trim().length === 0) {
      i++;
      continue;
    }

    const heading = /^(#{1,3})\s+(.+)$/.exec(line.trim());
    if (heading) {
      const level = heading[1]!.length;
      out.push(`<h${level}>${formatInlineMarkdown(heading[2]!.trim())}</h${level}>`);
      i++;
      continue;
    }

    if (/^[-*]\s+/.test(line.trim())) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test((lines[i] ?? "").trim())) {
        items.push(
          `<li>${formatInlineMarkdown((lines[i] ?? "").trim().replace(/^[-*]\s+/, ""))}</li>`
        );
        i++;
      }
      out.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    if (/^\d+\.\s+/.test(line.trim())) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test((lines[i] ?? "").trim())) {
        items.push(
          `<li>${formatInlineMarkdown((lines[i] ?? "").trim().replace(/^\d+\.\s+/, ""))}</li>`
        );
        i++;
      }
      out.push(`<ol>${items.join("")}</ol>`);
      continue;
    }

    const paragraph: string[] = [];
    while (
      i < lines.length &&
      (lines[i] ?? "").trim().length > 0 &&
      !/^(#{1,3})\s+/.test((lines[i] ?? "").trim()) &&
      !/^[-*]\s+/.test((lines[i] ?? "").trim()) &&
      !/^\d+\.\s+/.test((lines[i] ?? "").trim())
    ) {
      paragraph.push((lines[i] ?? "").trim());
      i++;
    }
    out.push(`<p>${paragraph.map(formatInlineMarkdown).join("<br>")}</p>`);
  }

  return out.join("") || "<p></p>";
}

// Sprint M3-B (B1) — `[label](url)` markdown links from Moe-authored
// text (citations, "See https://…" prose) previously survived
// `escapeHtml` untouched and rendered as literal bracket text. Only
// http(s) URLs are converted — anything else (mailto:, javascript:,
// relative paths) is left as inert text, which is also the defense
// against a scheme-based injection via the href attribute. Runs AFTER
// the code/bold/italic passes so a bolded link label (`[**x**](url)`)
// still nests correctly inside the anchor. The label may itself hold one
// level of brackets (`[[1]](url)` — a numbered source marker).
const MARKDOWN_LINK_RE = /\[((?:[^[\]]|\[[^[\]]*\])+)\]\((https?:\/\/[^\s)]+)\)/gi;

function formatInlineMarkdown(value: string): string {
  return escapeHtml(value)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>")
    .replace(MARKDOWN_LINK_RE, (_match, label: string, url: string) => {
      // `escapeHtml` doesn't touch quotes; neutralize them in the href
      // specifically so a crafted URL can't break out of the attribute.
      const safeHref = url.replace(/"/g, "&quot;");
      return `<a href="${safeHref}" target="_blank" rel="noopener noreferrer" class="underline text-accent-amber-dark">${label}</a>`;
    });
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Map a `canvas:block-spawned` SSE payload into a `CanvasBlock`. Returns `null`
 * when the content shape can't be narrowed to the declared block type — the
 * caller skips the spawn (defense-in-depth on the chat boundary; the
 * orchestrator's per-type validator should have rejected first).
 */
export function buildCanvasBlockFromSpawnEvent(
  event: CanvasBlockSpawnedPayload
): CanvasBlock | null {
  const block = buildBlock(event);
  // C3 — an answer to an ask from the canvas lands as a draft, carrying who asked.
  return block && event.ask ? { ...block, ask: { by: event.ask.askedBy, draft: true } } : block;
}

function buildBlock(event: CanvasBlockSpawnedPayload): CanvasBlock | null {
  const { blockType, content, geometry, createdAt, title } = event;

  const pos = spawnGeometry(blockType, geometry, event.nearBlockId);

  if (blockType === "text") {
    const text = content.text;
    if (typeof text !== "string" || text.length === 0) return null;
    return {
      id: event.blockId,
      type: "text",
      x: pos.x,
      y: pos.y,
      width: pos.width,
      height: pos.height,
      data: {
        type: "text",
        content: textToTiptapHtml(text),
        ...(title ? { title } : {}),
        ...(event.sessionId ? { sessionId: event.sessionId } : {}),
        ...(typeof event.sourceMessageSequenceNum === "number"
          ? { sourceMessageSequenceNum: event.sourceMessageSequenceNum }
          : {}),
      },
      tags: [],
      locked: false,
      createdAt,
      updatedAt: createdAt,
    };
  }

  if (blockType === "note") {
    const text = content.text;
    if (typeof text !== "string" || text.length === 0) return null;
    const rawCategory = content.category;
    const category: NoteCategory =
      rawCategory === "insight" ||
      rawCategory === "question" ||
      rawCategory === "todo" ||
      rawCategory === "reference"
        ? rawCategory
        : "insight";
    return {
      id: event.blockId,
      type: "note",
      x: pos.x,
      y: pos.y,
      width: pos.width,
      height: pos.height,
      data: {
        type: "note",
        content: text,
        category,
        collapsed: false,
        // Sprint M3-B (B3) — Moe-spawned notes (insight/research-report
        // prose) default to "revealed" so they grow to fit their content
        // and scroll instead of clipping at the stored height with no
        // way to see the rest. See note-block-node.tsx's `revealed` prop
        // for the grow+scroll layout this flips on.
        revealed: true,
        ...(title ? { title } : {}),
        ...(event.sessionId ? { sessionId: event.sessionId } : {}),
        ...(typeof event.sourceMessageSequenceNum === "number"
          ? { sourceMessageSequenceNum: event.sourceMessageSequenceNum }
          : {}),
      } as NoteBlockData,
      tags: [],
      locked: false,
      createdAt,
      updatedAt: createdAt,
    };
  }

  if (blockType === "image") {
    const imageId = content.imageId;
    const gcsPath = content.gcsPath;
    const widthPx = content.widthPx;
    const heightPx = content.heightPx;
    if (
      typeof imageId !== "string" ||
      typeof gcsPath !== "string" ||
      typeof widthPx !== "number" ||
      typeof heightPx !== "number"
    ) {
      return null;
    }
    const altRaw = content.alt;
    const data: ImageBlockData = {
      type: "image",
      gcsPath,
      widthPx,
      heightPx,
      imageId,
      source: "moe-generated",
      ...(typeof altRaw === "string" && altRaw.length > 0 ? { alt: altRaw } : {}),
      ...(event.sessionId ? { sessionId: event.sessionId } : {}),
      ...(typeof event.sourceMessageSequenceNum === "number"
        ? { sourceMessageSequenceNum: event.sourceMessageSequenceNum }
        : {}),
    };
    return {
      id: event.blockId,
      type: "image",
      x: pos.x,
      y: pos.y,
      width: pos.width,
      height: pos.height,
      data,
      tags: [],
      locked: false,
      createdAt,
      updatedAt: createdAt,
    };
  }

  if (blockType === "chart") {
    const kind = content.kind as ChartKind;
    const series = normalizeSeries(content.series);
    if (!CHART_KINDS.includes(kind) || series.length === 0) return null;
    const sources = (Array.isArray(content.sources) ? content.sources : [])
      .map(normalizeCitationCell)
      .filter((c): c is CitationCellData => c !== null);
    const fromTable = normalizeFromTable(content.fromTable);
    const data: ChartBlockData = {
      type: "chart",
      kind,
      series,
      ...(title ? { title } : {}),
      ...(typeof content.yAxisLabel === "string" && content.yAxisLabel
        ? { yAxisLabel: content.yAxisLabel }
        : {}),
      ...(typeof content.sourceCitation === "string" && content.sourceCitation
        ? { sourceCitation: content.sourceCitation }
        : {}),
      ...(sources.length ? { sources } : {}),
      ...(fromTable ? { fromTable } : {}),
      ...(event.sessionId ? { sessionId: event.sessionId } : {}),
      ...(typeof event.sourceMessageSequenceNum === "number"
        ? { sourceMessageSequenceNum: event.sourceMessageSequenceNum }
        : {}),
    };
    return {
      id: event.blockId,
      type: "chart",
      x: pos.x,
      y: pos.y,
      width: pos.width,
      height: pos.height,
      data,
      tags: [],
      locked: false,
      createdAt,
      updatedAt: createdAt,
    };
  }

  if (blockType === "code") {
    const code = content.code;
    if (typeof code !== "string" || code.length === 0) return null;
    const rawLanguage = content.language;
    const language =
      typeof rawLanguage === "string" && rawLanguage.length > 0 ? rawLanguage : "plaintext";
    const rawFilename = content.filename;
    const data: CodeBlockData = {
      type: "code",
      content: code,
      language,
      ...(typeof rawFilename === "string" && rawFilename.length > 0
        ? { filename: rawFilename }
        : {}),
      ...(title ? { title } : {}),
      ...(event.sessionId ? { sessionId: event.sessionId } : {}),
      ...(typeof event.sourceMessageSequenceNum === "number"
        ? { sourceMessageSequenceNum: event.sourceMessageSequenceNum }
        : {}),
    };
    return {
      id: event.blockId,
      type: "code",
      x: pos.x,
      y: pos.y,
      width: pos.width,
      height: pos.height,
      data,
      tags: [],
      locked: false,
      createdAt,
      updatedAt: createdAt,
    };
  }

  // table
  const columns = content.columns;
  const rows = content.rows;
  if (!Array.isArray(columns) || !Array.isArray(rows)) return null;
  const normalizedColumns: TableColumn[] = columns
    .map((c) => {
      if (typeof c !== "object" || c === null) return null;
      const co = c as {
        id?: unknown;
        name?: unknown;
        type?: unknown;
        aiLocked?: unknown;
      };
      if (typeof co.id !== "string" || typeof co.name !== "string") return null;
      const type: ColumnType = isColumnType(co.type) ? co.type : "text";
      const col: TableColumn = { id: co.id, name: co.name, type };
      if (co.aiLocked === true) col.aiLocked = true;
      return col;
    })
    .filter((c): c is TableColumn => c !== null);
  if (normalizedColumns.length === 0) return null;
  // A citation belongs to any column that exists: a source column shows it as its pill, a value column (C4) as a
  // small marker beside the figure.
  const columnIds = new Set(normalizedColumns.map((c) => c.id));

  const normalizedRows = rows
    .map((r) => {
      if (typeof r !== "object" || r === null) return null;
      const ro = r as { id?: unknown; cells?: unknown; citations?: unknown };
      if (typeof ro.id !== "string") return null;
      if (typeof ro.cells !== "object" || ro.cells === null) return null;
      const cells: Record<string, string> = {};
      for (const [k, v] of Object.entries(ro.cells as Record<string, unknown>)) {
        cells[k] = typeof v === "string" ? v : String(v ?? "");
      }
      let citations: Record<string, CitationCellData> | undefined;
      if (typeof ro.citations === "object" && ro.citations !== null) {
        const buf: Record<string, CitationCellData> = {};
        for (const [colId, raw] of Object.entries(ro.citations as Record<string, unknown>)) {
          if (!columnIds.has(colId)) continue;
          const cell = normalizeCitationCell(raw);
          if (cell) buf[colId] = cell;
        }
        if (Object.keys(buf).length > 0) citations = buf;
      }
      const row: TableRow = { id: ro.id, cells };
      if (citations) row.citations = citations;
      return row;
    })
    .filter((r): r is TableRow => r !== null);

  return {
    id: event.blockId,
    type: "table",
    x: pos.x,
    y: pos.y,
    width: pos.width,
    height: pos.height,
    data: {
      type: "table",
      columns: normalizedColumns,
      rows: normalizedRows,
      ...(title ? { title } : {}),
      ...(event.sessionId ? { sessionId: event.sessionId } : {}),
      ...(typeof event.sourceMessageSequenceNum === "number"
        ? { sourceMessageSequenceNum: event.sourceMessageSequenceNum }
        : {}),
    },
    tags: [],
    locked: false,
    createdAt,
    updatedAt: createdAt,
  };
}

/**
 * Test-only alias — advertises that the builder is internal-but-test-reachable
 * (mirrors the prior `_buildCanvasBlockFromSpawnEventForTests` name).
 */
export function _buildCanvasBlockFromSpawnEventForTests(
  event: CanvasBlockSpawnedPayload
): CanvasBlock | null {
  return buildCanvasBlockFromSpawnEvent(event);
}

/**
 * Lean hook returning just the `onCanvasBlockSpawned` handler bound to the live
 * canvas store. Replaces the skill-coupled `useSkillEventCanvasHandlers` for
 * the plain-chat spawn path. H4: the turn that placed the block hears whether the page applied it.
 */
export function useCanvasBlockSpawnHandler(): Pick<MoeRunEvents, "onCanvasBlockSpawned"> {
  return useMemo(
    () => ({
      onCanvasBlockSpawned: (e) => {
        void reportMoeCanvasOutcome(e, spawnBlock(e).said);
      },
    }),
    []
  );
}

/**
 * Adds one of Moe's new blocks to the live canvas: the block it added, or null when nothing was added (the content did
 * not fit the type, the block is there already, or the analyst deleted it). Shared by the chat and the canvas's own
 * "Ask Moe" box (C3).
 */
export function addSpawnedBlock(event: CanvasBlockSpawnedPayload): CanvasBlock | null {
  return spawnBlock(event).block;
}

/**
 * Adds one of Moe's new blocks, and says what the page did with it (H4): applied (added now, or already there from an
 * earlier frame of the same turn), or skipped (its content did not fit its type, or the analyst deleted it).
 */
export function spawnBlock(event: CanvasBlockSpawnedPayload): {
  block: CanvasBlock | null;
  said: MoeCanvasWord;
} {
  const block = buildCanvasBlockFromSpawnEvent(event);
  if (!block) return { block: null, said: { outcome: "skipped", reason: "refused" } };
  const store = useCanvasStore.getState();
  // Idempotency: skip if the chat retries the same block id (server-side
  // reconnect race) — addBlock would otherwise double-append.
  if (store.blocks.some((b) => b.id === block.id))
    return { block: null, said: { outcome: "applied" } };
  // Issue #2 — the analyst deleted this block. Every replay path (live
  // SSE and the reload-reconcile that replays a run's durable spawn
  // artifacts) funnels through this handler, so honouring the tombstone
  // here is what stops a deleted block coming back on reload. Undo clears
  // the tombstone, so a restored block reconciles normally again.
  if (store.deletedBlockIds.includes(block.id))
    return { block: null, said: { outcome: "skipped", reason: "gone" } };
  store.addBlock(block);
  // Reveal the canvas on spawn so the artifact is actually visible.
  if (!useWorkspaceStore.getState().canvasVisible) {
    useWorkspaceStore.getState().setCanvasVisible(true);
  }
  // Center the canvas on the freshly-spawned block.
  store.focusBlock(block.id);
  return { block, said: { outcome: "applied" } };
}
