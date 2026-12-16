"use client";

/**
 * Table block — Phase 3 (BlockShell migration).
 *
 * Spec ref: `docs/CANVAS_BLOCK_SHELL_SPEC.md` §§ 2, 5, 9; audit §1.3,
 * Cross-cutting A, P1.1, P2.2.
 *
 * Phase 3 deltas vs Sprint 38B:
 *   - Drops BlockFrame; wraps in BlockShell. Floating-panel slots:
 *     drag / expand / Moe / context / delete / edit. The `edit` slot
 *     toggles **table edit mode**, the home for per-row X, per-col X,
 *     add-row, and add-col affordances (audit Cross-cutting A "hover
 *     surface declutter"). Sort chevrons stay outside edit mode —
 *     they're navigation, not editing.
 *   - Post-Sprint-39E: the shell's focus slot focuses the block
 *     on the canvas (pan + zoom + select) — the pre-39E fullscreen
 *     modal is retired.
 *   - Performance (audit P2.2): `sortedRows = [...rows].sort(...)` now
 *     memoizes on `[rows, sortColumn, sortDirection, columns]`.
 *   - Metadata move (spec §5 row for Table): sources / cost / model /
 *     created-modified all live in the context view. The grid/flat
 *     body renders only the artifact (table or SWOT quadrants).
 *   - Grid-shape (SWOT) keeps both render branches; both wrap in
 *     BlockShell. The SWOT body is read-only by design (skill-emitted)
 *     so the edit-mode toggle is hidden for grid layouts.
 */

import { memo, useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { ChevronDown, ChevronUp, Link2, Plus, X } from "lucide-react";
import type {
  CitationCellData,
  TableBlockData,
  TableColumn as TableColumnType,
  TableRow as TableRowType,
  TableBlockData as TableBlockDataType,
  BlockTag,
} from "@simplesurface/shared";
import { useCanvasStore } from "@/lib/canvas-store";
import { TagPills, LockIndicator } from "./shared";
import { BlockShell } from "./_block-shared/block-shell";
import { BlockHeader, type BlockHeaderEyebrowColor } from "./_block-shared/block-header";
import { RevealToggleButton } from "./_block-shared/reveal-toggle-button";
import { CitationPill } from "@/components/canvas/blocks/citation-pill";
import { CellSourceMarker } from "@/components/canvas/blocks/cell-source-marker";
import { AIProvenanceShell } from "@/components/canvas/blocks/ai-provenance-shell";
import { SourcePickerPopover } from "@/components/citation/source-picker-popover";
import { useCreateSourceFromUrl } from "@/components/citation/hooks/useCreateSourceFromUrl";
import type { SourceData } from "@/components/citation/hooks/useSourceById";

interface TableBlockNodeData {
  blockData: TableBlockData;
  tags: BlockTag[];
  locked: boolean;
  width: number;
  height: number;
  sourceIds?: string[];
  [key: string]: unknown;
}

const NUM_TYPES = new Set(["number", "currency", "percentage"]);

// "Reveal" cap (table-block-node + note-block-node share the same
// concept). Rows aren't virtualized, so an unbounded reveal on a huge
// table would render every row's DOM at once — this caps the grown box
// at a generous-but-bounded height; beyond it the table keeps its own
// internal scrollbar, same as the un-revealed state.
const TABLE_REVEAL_MAX_HEIGHT = 720;

/**
 * Citation-Parity M2 (2026-05-21) — match a markdown hyperlink pattern
 * inside a cell value: `[label](https://…)`. Used by the legacy-
 * convert affordance to detect text columns whose cells are
 * markdown-formatted "Source" links (the shape Moe emitted pre-M1)
 * and offer a one-click conversion to a real `type: "citation"`
 * column. The regex stays simple — match the FIRST markdown link in
 * a cell; multi-link cells are rare and the analyst can clean those
 * up manually post-conversion.
 */
const MARKDOWN_URL_RE = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/;

function formatCell(value: string, type: string): string {
  if (!value) return "";
  if (type === "currency") {
    // Never assert "$": a `currency` column may hold USD, ₹, or any unit
    // (the column header / source value carries the unit), and hardcoding
    // a dollar sign mislabels a TAM/₹ figure for a global, India-priced
    // product. If the source value already includes a symbol, parseFloat
    // yields NaN and we keep it verbatim; a bare number renders grouped,
    // symbol-free.
    const n = parseFloat(value);
    return isNaN(n) ? value : n.toLocaleString();
  }
  if (type === "percentage") {
    const cleaned = value.replace(/%\s*$/, "");
    const n = parseFloat(cleaned);
    if (isNaN(n)) return value;
    const pct = Math.abs(n) > 1 ? n : n * 100;
    return `${pct.toFixed(1)}%`;
  }
  return value;
}

/**
 * Render inline markdown emphasis (`**bold**`, `*italic*`) and links
 * (`[label](url)`) inside a table cell as React nodes.
 *
 * The model writes markdown into cell text, and text/note blocks format it —
 * but table cells stored the raw string and rendered it verbatim, so a cell
 * came out as literal `**ACCELERATING**` (or a dead `[label](url)` string).
 * This runs at RENDER time (not at ingest) so cells ALREADY persisted with
 * raw markdown — every table built before this fix — format correctly with
 * no data migration; cells stay raw at rest and the table data model is
 * unchanged.
 *
 * Emits plain React children, so React's own escaping is the XSS guard (no
 * dangerouslySetInnerHTML). Numeric currency/percentage cells never contain
 * markdown, so `formatCell` output passes through untouched. The link
 * alternative only matches an `http(s)` URL, so an anchor's `href` can never
 * carry a `javascript:` or other non-http(s) scheme.
 */
export function renderCellMarkdown(value: string): ReactNode {
  if (!value || !(value.includes("*") || value.includes("["))) return value;
  const nodes: ReactNode[] = [];
  const re = /\*\*([^*]+)\*\*|\*([^*]+)\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
  let last = 0;
  let key = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(value)) !== null) {
    if (m.index > last) nodes.push(value.slice(last, m.index));
    if (m[1] !== undefined) nodes.push(<strong key={key++}>{m[1]}</strong>);
    else if (m[2] !== undefined) nodes.push(<em key={key++}>{m[2]}</em>);
    else
      nodes.push(
        <a key={key++} href={m[4]} target="_blank" rel="noopener noreferrer">
          {m[3]}
        </a>
      );
    last = re.lastIndex;
  }
  // No complete emphasis/link match anywhere in the cell (e.g. a lone `*` or
  // an unterminated `[label](url`) — leave the value verbatim rather than
  // mangling it. A malformed span embedded alongside valid matches simply
  // never matches the regex, so it passes through untouched in the
  // surrounding slice — no special-casing needed.
  if (last === 0) return value;
  if (last < value.length) nodes.push(value.slice(last));
  return nodes;
}

const HTTP_URL_RE = /^https?:\/\/\S+$/i;

/**
 * Render a `url`-type cell. Only a genuine http(s) URL renders as a link —
 * a `url` column can still legitimately hold plain text (e.g. "N/A", "TBD")
 * and that must render as text, not be forced into a dead anchor.
 */
function renderUrlCell(value: string): ReactNode {
  if (!value) return "";
  const trimmed = value.trim();
  if (!HTTP_URL_RE.test(trimmed)) return value;
  return (
    <a href={trimmed} target="_blank" rel="noopener noreferrer">
      {trimmed}
    </a>
  );
}

export const TableBlockNode = memo(function TableBlockNode({ id, data, selected }: NodeProps) {
  const { blockData, tags, locked, width } = data as TableBlockNodeData;
  const updateBlock = useCanvasStore((s) => s.updateBlock);
  const [editingCell, setEditingCell] = useState<{ rowId: string; colId: string } | null>(null);
  const [editingColId, setEditingColId] = useState<string | null>(null);
  // Audit Cross-cutting A — edit-mode gates per-row X, per-col X,
  // add-row, and add-col. Default off → the table renders as a clean
  // read-only grid; click the floating-panel Edit slot to surface the
  // mutation affordances.
  const [editMode, setEditMode] = useState(false);
  // Citation-Parity M2 — when the analyst clicks "+ cite" on an empty
  // citation cell (or "Replace" on a populated one), this slot opens
  // the SourcePickerPopover anchored at the cell's bounding rect.
  const [pickerOpenFor, setPickerOpenFor] = useState<{
    rowId: string;
    colId: string;
    x: number;
    y: number;
  } | null>(null);
  // Citation-Parity M2 — markdown-URL-column convert button state.
  // Set when a conversion is mid-flight so the button can render a
  // wait state and we can short-circuit duplicate clicks.
  const [convertingColId, setConvertingColId] = useState<string | null>(null);
  const [convertError, setConvertError] = useState<string | null>(null);
  const workspaceId = useCanvasStore((s) => s.workspaceId);
  const { create: createSource } = useCreateSourceFromUrl();
  const inputRef = useRef<HTMLInputElement>(null);
  const colInputRef = useRef<HTMLInputElement>(null);

  const { columns, rows, sortColumn, sortDirection, title, revealed } = blockData;

  // Moe label.
  const columnNames = (columns || []).map((c) => c.name).filter(Boolean);
  const moeLabel = title
    ? `Table — ${title}`
    : columnNames.length
      ? `Table — ${columnNames.slice(0, 3).join(" × ")}`
      : "Table";

  const allColumnsAiLocked = (columns || []).length > 0 && (columns || []).every((c) => c.aiLocked);
  const hasAiProvenance = !!blockData.aiProvenance;
  // M4 (2026-05-22) — Moe-spawned blocks (via spawn_canvas_block)
  // get a lightweight provenance strip. Mutually exclusive with the
  // AIProvenanceShell; see TextBlockNode for the full rationale.
  const hasMoeProvenance =
    !hasAiProvenance &&
    typeof blockData.sessionId === "string" &&
    blockData.sessionId.length > 0 &&
    typeof blockData.sourceMessageSequenceNum === "number";

  // Audit P2.2 — memoize the sort. Pre-Phase 3 the row spread + sort
  // ran on every render (including unrelated parent re-renders); with
  // memo on the dependency tuple it only re-runs when those inputs
  // change.
  const sortedRows = useMemo(() => {
    const list = [...(rows || [])];
    if (!sortColumn || !sortDirection) return list;
    return list.sort((a, b) => {
      const va = a.cells[sortColumn] || "";
      const vb = b.cells[sortColumn] || "";
      const col = (columns || []).find((c) => c.id === sortColumn);
      if (col && NUM_TYPES.has(col.type)) {
        return sortDirection === "asc"
          ? (parseFloat(va) || 0) - (parseFloat(vb) || 0)
          : (parseFloat(vb) || 0) - (parseFloat(va) || 0);
      }
      return sortDirection === "asc" ? va.localeCompare(vb) : vb.localeCompare(va);
    });
  }, [rows, columns, sortColumn, sortDirection]);

  const handleTitleChange = useCallback(
    (next: string) => {
      const trimmed = next.trim();
      updateBlock(id, {
        data: { ...blockData, title: trimmed.length > 0 ? trimmed : undefined },
      });
    },
    [blockData, id, updateBlock]
  );

  // "Reveal" (live-reported pain point: tables clip to their stored
  // width/height and force internal scrolling to see every row/column).
  // Double-clicking the title bar auto-grows the box past the stored
  // size (capped) instead. Independent of width/height so a later manual
  // resize isn't fought, and un-revealing returns to the stored size.
  const handleToggleReveal = useCallback(() => {
    updateBlock(id, { data: { ...blockData, revealed: !revealed } });
  }, [blockData, id, revealed, updateBlock]);

  const handleSort = useCallback(
    (colId: string) => {
      if (locked) return;
      const col = (columns || []).find((c) => c.id === colId);
      if (col && (col.type === "citation" || col.aiLocked)) return;
      let dir: "asc" | "desc" | undefined = "asc";
      if (sortColumn === colId) {
        dir = sortDirection === "asc" ? "desc" : sortDirection === "desc" ? undefined : "asc";
      }
      updateBlock(id, {
        data: { ...blockData, sortColumn: colId, sortDirection: dir },
      });
    },
    [blockData, columns, sortColumn, sortDirection, id, updateBlock, locked]
  );

  const handleCellSave = useCallback(
    (rowId: string, colId: string, value: string) => {
      const newRows = (rows || []).map((r) => {
        if (r.id !== rowId) return r;
        const next = { ...r, cells: { ...r.cells, [colId]: value } };
        // C4 — a figure the analyst changes no longer stands on the source it was cited to.
        const col = (columns || []).find((c) => c.id === colId);
        if (col?.type !== "citation" && r.citations?.[colId] && (r.cells[colId] ?? "") !== value) {
          const { [colId]: _dropped, ...rest } = r.citations;
          return { ...next, citations: Object.keys(rest).length ? rest : undefined };
        }
        return next;
      });
      updateBlock(id, { data: { ...blockData, rows: newRows } });
      setEditingCell(null);
    },
    [blockData, rows, columns, id, updateBlock]
  );

  const addRow = useCallback(() => {
    const newRow = {
      id: crypto.randomUUID(),
      cells: Object.fromEntries((columns || []).map((c) => [c.id, ""])),
    };
    updateBlock(id, { data: { ...blockData, rows: [...(rows || []), newRow] } });
  }, [blockData, columns, rows, id, updateBlock]);

  const addColumn = useCallback(() => {
    const newColId = `col_${Date.now()}`;
    const newCol = {
      id: newColId,
      name: `Column ${(columns || []).length + 1}`,
      type: "text" as const,
    };
    const newRows = (rows || []).map((r) => ({ ...r, cells: { ...r.cells, [newColId]: "" } }));
    updateBlock(id, {
      data: { ...blockData, columns: [...(columns || []), newCol], rows: newRows },
    });
  }, [blockData, columns, rows, id, updateBlock]);

  const deleteColumn = useCallback(
    (colId: string) => {
      const newCols = (columns || []).filter((c) => c.id !== colId);
      if (newCols.length === 0) return;
      const newRows = (rows || []).map((r) => {
        const cells = { ...r.cells };
        delete cells[colId];
        return { ...r, cells };
      });
      updateBlock(id, { data: { ...blockData, columns: newCols, rows: newRows } });
    },
    [blockData, columns, rows, id, updateBlock]
  );

  const renameColumn = useCallback(
    (colId: string, newName: string) => {
      const newCols = (columns || []).map((c) => (c.id === colId ? { ...c, name: newName } : c));
      updateBlock(id, { data: { ...blockData, columns: newCols } });
    },
    [blockData, columns, id, updateBlock]
  );

  const deleteRow = useCallback(
    (rowId: string) => {
      const newRows = (rows || []).filter((r) => r.id !== rowId);
      updateBlock(id, { data: { ...blockData, rows: newRows } });
    },
    [blockData, rows, id, updateBlock]
  );

  /* ─── Citation-Parity M2 — citation cell mutations ─────────────── */

  // Set the citation metadata for a single (row, colId) cell. Called
  // by SourcePickerPopover when the analyst picks an existing source
  // or pastes-then-confirms a new URL. The rank is computed from the
  // row's position in `sortedRows` order (visible-1-based); the
  // legacy bulk converter passes an explicit rank below.
  const setCitationForCell = useCallback(
    (rowId: string, colId: string, citation: CitationCellData) => {
      const newRows = (rows || []).map((r) =>
        r.id === rowId ? { ...r, citations: { ...(r.citations ?? {}), [colId]: citation } } : r
      );
      updateBlock(id, { data: { ...blockData, rows: newRows } });
    },
    [blockData, rows, id, updateBlock]
  );

  // Strip the citation for a single (row, colId) cell. Cell text is
  // preserved so the analyst doesn't lose context; only the metadata
  // (sourceId + pill) goes away.
  const clearCitationForCell = useCallback(
    (rowId: string, colId: string) => {
      const newRows = (rows || []).map((r) => {
        if (r.id !== rowId) return r;
        if (!r.citations || !(colId in r.citations)) return r;
        const next = { ...r.citations };
        delete next[colId];
        return Object.keys(next).length > 0
          ? { ...r, citations: next }
          : { ...r, citations: undefined };
      });
      updateBlock(id, { data: { ...blockData, rows: newRows } });
    },
    [blockData, rows, id, updateBlock]
  );

  /**
   * Citation-Parity M2 — bulk-convert a text column to a citation
   * column by extracting markdown links from each row's cell value.
   *
   * Per row:
   *   - if cells[colId] contains a `[label](url)` markdown link:
   *       1. mint (idempotent) a workspace_sources row for the URL
   *       2. set row.citations[colId] = { sourceId, sourceUrl,
   *          sourceTitle: label, rank: <visible-position> }
   *       3. replace cells[colId] with just `label` (cleaner display
   *          next to the pill, and avoids the markdown syntax bleeding
   *          through the citation renderer)
   *   - if cells[colId] is empty or has no markdown link: cell is
   *     left as-is; the analyst can fill it via the "+ cite" button
   *     post-conversion.
   *
   * Finally: column.type flips to "citation" so the pills render.
   * column.aiLocked stays false — analyst-converted columns should
   * remain analyst-editable.
   */
  const convertColumnToCitations = useCallback(
    async (colId: string): Promise<void> => {
      if (!workspaceId) {
        setConvertError("No active workspace");
        return;
      }
      setConvertingColId(colId);
      setConvertError(null);
      try {
        // Mint each unique URL serially. Parallel mints risk Cloud SQL
        // hot-row contention on the workspace_sources unique-index
        // and the analyst-perceived speedup is small (<10 rows per
        // typical Moe table).
        const updatedRows: TableRowType[] = [];
        let visibleRank = 0;
        for (const r of rows || []) {
          const cellValue = r.cells[colId] ?? "";
          const match = MARKDOWN_URL_RE.exec(cellValue);
          if (!match) {
            updatedRows.push(r);
            continue;
          }
          visibleRank += 1;
          const [, label, url] = match;
          try {
            const source = await createSource(workspaceId, {
              url: url!,
              title: label!,
            });
            const citation: CitationCellData = {
              sourceId: source.id,
              sourceUrl: url!,
              sourceTitle: source.title ?? label!,
              rank: visibleRank,
            };
            updatedRows.push({
              ...r,
              cells: { ...r.cells, [colId]: label! },
              citations: { ...(r.citations ?? {}), [colId]: citation },
            });
          } catch (err) {
            // One row failing shouldn't abort the whole convert.
            // Keep the source-row markdown intact for that row; the
            // analyst can retry by clicking "+ cite" on that cell.
            updatedRows.push(r);
            // eslint-disable-next-line no-console
            console.warn("[convert-sources] mint failed", { url, err });
          }
        }
        const newCols = (columns || []).map((c) =>
          c.id === colId ? { ...c, type: "citation" as const } : c
        );
        updateBlock(id, {
          data: { ...blockData, columns: newCols, rows: updatedRows },
        });
      } catch (err) {
        setConvertError(err instanceof Error ? err.message : String(err));
      } finally {
        setConvertingColId(null);
      }
    },
    [blockData, columns, rows, id, updateBlock, workspaceId, createSource]
  );

  /**
   * Whether a text column has at least one cell with a markdown URL —
   * gates the "Convert to citations" header button. Pure helper;
   * memo'd on (columns, rows) by useMemo at call site.
   */
  const columnHasMarkdownUrls = useCallback(
    (col: TableColumnType): boolean => {
      if (col.type === "citation") return false;
      if (col.aiLocked) return false;
      const cellValues = rows || [];
      return cellValues.some((r) => MARKDOWN_URL_RE.test(r.cells[col.id] ?? ""));
    },
    [rows]
  );

  const getAdjacentCell = useCallback(
    (
      currentRowId: string,
      currentColId: string,
      direction: "right" | "left" | "down" | "up"
    ): { rowId: string; colId: string } | null => {
      const colIdx = (columns || []).findIndex((c) => c.id === currentColId);
      const rowIdx = sortedRows.findIndex((r) => r.id === currentRowId);
      if (colIdx < 0 || rowIdx < 0) return null;
      switch (direction) {
        case "right":
          if (colIdx + 1 < (columns || []).length)
            return { rowId: currentRowId, colId: columns[colIdx + 1].id };
          if (rowIdx + 1 < sortedRows.length)
            return { rowId: sortedRows[rowIdx + 1].id, colId: columns[0].id };
          return null;
        case "left":
          if (colIdx - 1 >= 0) return { rowId: currentRowId, colId: columns[colIdx - 1].id };
          if (rowIdx - 1 >= 0)
            return {
              rowId: sortedRows[rowIdx - 1].id,
              colId: columns[columns.length - 1].id,
            };
          return null;
        case "down":
          if (rowIdx + 1 < sortedRows.length)
            return { rowId: sortedRows[rowIdx + 1].id, colId: currentColId };
          return null;
        case "up":
          if (rowIdx - 1 >= 0) return { rowId: sortedRows[rowIdx - 1].id, colId: currentColId };
          return null;
      }
    },
    [columns, sortedRows]
  );

  // Edit-slot handler (floating panel) — toggles `editMode` so the
  // mutation affordances appear inline.
  const onEditSlot = useCallback(() => {
    if (locked) return;
    setEditMode((v) => !v);
  }, [locked]);

  /* ── Grid (SWOT) render branch ────────────────────────────────── */

  if (blockData.dataLayout === "grid" && blockData.gridConfig) {
    const gridInner = (
      <div
        data-testid="table-block-node"
        data-layout="grid"
        className={`nodrag nopan${selected ? " block-selected" : ""}`}
        style={{
          width: width || 720,
          height: "100%",
          background: "var(--color-block-bg)",
          border: locked
            ? "1px dashed var(--color-block-border)"
            : "1px solid var(--color-block-border)",
          borderRadius: 4,
          overflow: "auto",
          position: "relative",
          ...(selected
            ? { outline: "2px solid var(--color-accent-amber)", outlineOffset: -1 }
            : null),
        }}
      >
        {locked && <LockIndicator />}

        {tags.length > 0 && (
          <div style={{ padding: "6px 8px" }}>
            <TagPills tags={tags} />
          </div>
        )}

        {!hasAiProvenance && (
          <div style={{ padding: "8px 12px 4px" }}>
            <BlockHeader
              title={title}
              onTitleChange={handleTitleChange}
              titlePlaceholder="Untitled SWOT"
              locked={locked}
              titleAriaLabel="Table title"
            />
          </div>
        )}

        <SwotGridLayout
          blockData={blockData}
          gridConfig={blockData.gridConfig}
          columns={columns || []}
          rows={rows || []}
        />

        <Handle
          type="source"
          position={Position.Right}
          className="!bg-paper-parchment !border-paper-parchment !w-2 !h-2 opacity-0 hover:opacity-100"
        />
        <Handle
          type="target"
          position={Position.Left}
          className="!bg-paper-parchment !border-paper-parchment !w-2 !h-2 opacity-0 hover:opacity-100"
        />
      </div>
    );
    return (
      <BlockShell
        blockId={id}
        blockType="table"
        selected={!!selected}
        locked={locked}
        moeLabel={moeLabel}
        // Grid layouts are read-only by design (skill-emitted SWOT).
        // No edit slot — the analyst doesn't author SWOT cells inline.
        doubleClickToExpand={false}
      >
        {hasAiProvenance && blockData.aiProvenance ? (
          <AIProvenanceShell
            blockId={id}
            title={blockData.aiProvenance.title}
            locked={locked}
            provenance={{
              kind: "skill-run",
              runId: blockData.aiProvenance.skillRunId,
              skillName: blockData.aiProvenance.skillName,
              costUsd: blockData.aiProvenance.costUsd,
              durationMs: blockData.aiProvenance.durationMs,
              modelId: blockData.aiProvenance.modelId,
              completedAt: blockData.aiProvenance.completedAt,
              sourcesScraped: blockData.aiProvenance.sourcesScraped,
              verification: blockData.aiProvenance.verification,
            }}
          >
            {gridInner}
          </AIProvenanceShell>
        ) : hasMoeProvenance ? (
          <AIProvenanceShell
            blockId={id}
            title={blockData.title}
            provenance={{
              kind: "moe-spawn",
              sessionId: blockData.sessionId!,
              sourceMessageSequenceNum: blockData.sourceMessageSequenceNum!,
            }}
          >
            {gridInner}
          </AIProvenanceShell>
        ) : (
          gridInner
        )}
      </BlockShell>
    );
  }

  /* ── Flat (default) render branch ─────────────────────────────── */

  // Edit-mode affordance gating — these surfaces ONLY render when the
  // analyst flips edit mode on via the floating-panel Edit slot. Sort
  // chevrons + cell double-click-to-edit stay regardless (sort is
  // navigation; double-click is the analyst's escape hatch).
  const showAffordances = editMode && !locked && !allColumnsAiLocked && !blockData.aiProvenance;

  const flatInner = (
    <div
      data-testid="table-block-node"
      data-layout="flat"
      data-edit-mode={editMode || undefined}
      className={`group/table nodrag nopan${selected ? " block-selected" : ""}`}
      style={{
        width: width || 480,
        ...(revealed ? { maxHeight: TABLE_REVEAL_MAX_HEIGHT } : { height: "100%" }),
        background: "var(--color-block-bg)",
        border: locked
          ? "1px dashed var(--color-block-border)"
          : "1px solid var(--color-block-border)",
        borderRadius: 4,
        overflow: "auto",
        position: "relative",
        ...(selected
          ? { outline: "2px solid var(--color-accent-amber)", outlineOffset: -1 }
          : null),
      }}
    >
      {locked && <LockIndicator />}

      {tags.length > 0 && (
        <div style={{ padding: "6px 8px 0" }}>
          <TagPills tags={tags} />
        </div>
      )}

      {!hasAiProvenance && (
        // Mouse-only power-user shortcut (onDoubleClick below); the
        // RevealToggleButton in metaSlot is the real keyboard/screen-
        // reader-accessible control (see reveal-toggle-button.tsx for why
        // this isn't a role="button" div).
        // eslint-disable-next-line jsx-a11y/no-static-element-interactions
        <div style={{ padding: "8px 12px 4px" }} onDoubleClick={handleToggleReveal}>
          <BlockHeader
            title={title}
            onTitleChange={handleTitleChange}
            titlePlaceholder="Untitled table"
            locked={locked}
            titleAriaLabel="Table title"
            metaSlot={<RevealToggleButton revealed={!!revealed} onToggle={handleToggleReveal} />}
          />
        </div>
      )}

      <div style={{ position: "relative" }}>
        <table
          className="text-block-dense"
          style={{
            width: "100%",
            borderCollapse: "collapse",
            fontFamily: "var(--font-body)",
          }}
        >
          <thead>
            <tr>
              {(columns || []).map((col) => (
                <th
                  key={col.id}
                  onClick={() => {
                    if (editingColId !== col.id) handleSort(col.id);
                  }}
                  onDoubleClick={(e) => {
                    if (locked || col.aiLocked) return;
                    e.stopPropagation();
                    setEditingColId(col.id);
                    setTimeout(() => colInputRef.current?.focus(), 0);
                  }}
                  style={{
                    textAlign: NUM_TYPES.has(col.type) ? "right" : "left",
                    padding: "8px 12px",
                    background: "var(--color-block-header-bg)",
                    borderBottom: "1px solid var(--color-block-border)",
                    borderRight: "1px solid var(--color-block-divider)",
                    fontWeight: 600,
                    fontSize: 13,
                    color: "var(--color-ink-dark)",
                    cursor: "pointer",
                    position: "sticky",
                    top: 0,
                    userSelect: "none",
                    whiteSpace: "nowrap",
                    overflow: revealed ? "visible" : "hidden",
                    textOverflow: revealed ? "clip" : "ellipsis",
                    minWidth: col.width || 80,
                    // Revealed: don't clamp column width to the stored/default
                    // cap — let long headers show in full (the "reveal all
                    // columns" case). Un-revealed keeps the ellipsis-truncated
                    // compact width.
                    maxWidth: revealed ? "none" : col.width || 320,
                  }}
                  title={locked ? col.name : `${col.name} — Click: sort · Double-click: rename`}
                >
                  {editingColId === col.id ? (
                    <input
                      ref={colInputRef}
                      defaultValue={col.name}
                      onBlur={(e) => {
                        renameColumn(col.id, e.target.value || col.name);
                        setEditingColId(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          renameColumn(col.id, (e.target as HTMLInputElement).value || col.name);
                          setEditingColId(null);
                        }
                        if (e.key === "Escape") setEditingColId(null);
                      }}
                      onClick={(e) => e.stopPropagation()}
                      style={{
                        width: "100%",
                        border: "1px solid var(--color-accent-amber)",
                        borderRadius: 2,
                        padding: "2px 4px",
                        fontSize: 13,
                        fontWeight: 600,
                        outline: "none",
                        background: "var(--color-block-bg-alt)",
                      }}
                    />
                  ) : (
                    <span
                      data-testid={`table-col-header-${col.id}`}
                      className="group/col flex items-center gap-1"
                    >
                      <span
                        className="flex-1"
                        style={{ display: "inline-flex", alignItems: "center" }}
                      >
                        {col.name}
                      </span>
                      {/* Sort chevron — fixed 14px slot regardless of
                          sort state. Empty when not active so the slot
                          still reserves the same width. */}
                      <span
                        data-testid="table-col-sort-slot"
                        style={{
                          width: 14,
                          height: 14,
                          flexShrink: 0,
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        {sortColumn === col.id && sortDirection === "asc" && (
                          <ChevronUp size={12} className="text-accent-amber-dark" />
                        )}
                        {sortColumn === col.id && sortDirection === "desc" && (
                          <ChevronDown size={12} className="text-accent-amber-dark" />
                        )}
                      </span>
                      {/* Citation-Parity M2 — surface the "Convert to
                          citations" button on text columns whose cells
                          contain markdown `[label](url)` links. One
                          click rewrites the column type to "citation",
                          mints workspace_sources rows for each URL
                          (idempotent), and seeds row.citations
                          metadata so the [N] pills render and clicking
                          them opens the source pane. Replaces the
                          pre-M1 markdown-link Source column pattern. */}
                      {showAffordances &&
                        workspaceId &&
                        columnHasMarkdownUrls(col) &&
                        convertingColId !== col.id && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              void convertColumnToCitations(col.id);
                            }}
                            className="opacity-70 hover:opacity-100 transition-opacity"
                            aria-label="Convert column to citations"
                            title="Convert markdown links to citation pills"
                            data-testid="table-col-convert-citations"
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              border: "1px solid var(--color-paper-parchment, #e6e1d6)",
                              background: "transparent",
                              color: "var(--color-accent-amber-dark, #b07020)",
                              cursor: "pointer",
                              padding: "1px 4px",
                              fontSize: 10,
                              fontFamily: "var(--font-mono, monospace)",
                              borderRadius: 2,
                              gap: 2,
                            }}
                          >
                            <Link2 size={10} /> convert
                          </button>
                        )}
                      {convertingColId === col.id && (
                        <span
                          data-testid="table-col-converting"
                          style={{
                            fontSize: 10,
                            color: "var(--color-ink-light)",
                            fontFamily: "var(--font-mono, monospace)",
                          }}
                        >
                          converting…
                        </span>
                      )}
                      {/* Audit Cross-cutting A — per-col delete only
                          shows in edit mode. Read-only mode is a clean
                          column header with sort chevron. */}
                      {showAffordances && !col.aiLocked && (columns || []).length > 1 && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteColumn(col.id);
                          }}
                          className="opacity-60 hover:opacity-100 transition-opacity"
                          aria-label="Delete column"
                          title="Delete column"
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            border: "none",
                            background: "transparent",
                            color: "var(--color-semantic-error)",
                            cursor: "pointer",
                            padding: "1px 2px",
                          }}
                        >
                          <X size={12} />
                        </button>
                      )}
                    </span>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sortedRows.map((row, ri) => (
              <tr key={row.id} className="group/row">
                {(columns || []).map((col) => {
                  const isCitation = col.type === "citation";
                  const isEditable = !locked && !col.aiLocked && !isCitation;
                  const isEdit =
                    isEditable && editingCell?.rowId === row.id && editingCell?.colId === col.id;
                  const isNum = NUM_TYPES.has(col.type);
                  return (
                    <td
                      key={col.id}
                      onDoubleClick={() => {
                        if (isEditable) {
                          setEditingCell({ rowId: row.id, colId: col.id });
                          setTimeout(() => inputRef.current?.focus(), 0);
                        }
                      }}
                      style={{
                        padding: "8px 12px",
                        borderBottom: "1px solid var(--color-block-divider)",
                        borderRight: "1px solid var(--color-block-divider)",
                        textAlign: isNum || isCitation ? "right" : "left",
                        fontFamily: isNum ? "var(--font-mono)" : "inherit",
                        color: "var(--color-ink-dark)",
                        background:
                          ri % 2 === 0 ? "var(--color-block-bg)" : "var(--color-block-bg-alt)",
                        cursor: isEditable ? "text" : "default",
                        position: "relative",
                      }}
                    >
                      {isEdit ? (
                        <input
                          ref={inputRef}
                          defaultValue={row.cells[col.id] || ""}
                          onBlur={(e) => handleCellSave(row.id, col.id, e.target.value)}
                          onKeyDown={(e) => {
                            const val = (e.target as HTMLInputElement).value;
                            if (e.key === "Tab") {
                              e.preventDefault();
                              handleCellSave(row.id, col.id, val);
                              const next = getAdjacentCell(
                                row.id,
                                col.id,
                                e.shiftKey ? "left" : "right"
                              );
                              if (next) {
                                setEditingCell(next);
                                setTimeout(() => inputRef.current?.focus(), 0);
                              }
                              return;
                            }
                            if (e.key === "Enter") {
                              e.preventDefault();
                              handleCellSave(row.id, col.id, val);
                              const next = getAdjacentCell(row.id, col.id, "down");
                              if (next) {
                                setEditingCell(next);
                                setTimeout(() => inputRef.current?.focus(), 0);
                              }
                              return;
                            }
                            if (e.key === "Escape") {
                              setEditingCell(null);
                              return;
                            }
                            if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                              const input = e.target as HTMLInputElement;
                              const atEnd =
                                input.selectionStart === input.value.length &&
                                input.selectionEnd === input.value.length;
                              const atStart =
                                input.selectionStart === 0 && input.selectionEnd === 0;
                              if (
                                (e.key === "ArrowRight" && atEnd) ||
                                (e.key === "ArrowLeft" && atStart)
                              ) {
                                e.preventDefault();
                                handleCellSave(row.id, col.id, val);
                                const dir = e.key === "ArrowRight" ? "right" : "left";
                                const next = getAdjacentCell(row.id, col.id, dir);
                                if (next) {
                                  setEditingCell(next);
                                  setTimeout(() => inputRef.current?.focus(), 0);
                                }
                              }
                              return;
                            }
                            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                              e.preventDefault();
                              handleCellSave(row.id, col.id, val);
                              const dir = e.key === "ArrowDown" ? "down" : "up";
                              const next = getAdjacentCell(row.id, col.id, dir);
                              if (next) {
                                setEditingCell(next);
                                setTimeout(() => inputRef.current?.focus(), 0);
                              }
                              return;
                            }
                          }}
                          style={{
                            width: "100%",
                            border: "1px solid var(--color-accent-amber)",
                            borderRadius: 2,
                            padding: "2px 4px",
                            fontSize: 13,
                            fontFamily: isNum ? "var(--font-mono)" : "inherit",
                            outline: "none",
                            textAlign: isNum ? "right" : "left",
                            background: "var(--color-block-bg-alt)",
                          }}
                        />
                      ) : isCitation ? (
                        row.citations?.[col.id] ? (
                          // Populated: pill + (edit-mode-only) remove button.
                          <span
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 4,
                            }}
                          >
                            <CitationPill citation={row.citations[col.id]} />
                            {showAffordances && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  clearCitationForCell(row.id, col.id);
                                }}
                                aria-label="Remove citation"
                                title="Remove citation"
                                data-testid="table-cell-remove-citation"
                                className="opacity-60 hover:opacity-100 transition-opacity"
                                style={{
                                  border: "none",
                                  background: "transparent",
                                  color: "var(--color-semantic-error)",
                                  cursor: "pointer",
                                  padding: "0 2px",
                                  fontSize: 10,
                                  lineHeight: 1,
                                  display: "inline-flex",
                                  alignItems: "center",
                                }}
                              >
                                <X size={10} />
                              </button>
                            )}
                          </span>
                        ) : showAffordances && workspaceId ? (
                          // Empty + edit mode: "+ cite" affordance.
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                              setPickerOpenFor({
                                rowId: row.id,
                                colId: col.id,
                                x: rect.left,
                                y: rect.bottom + 4,
                              });
                            }}
                            aria-label="Add citation"
                            title="Add citation"
                            data-testid="table-cell-add-citation"
                            style={{
                              border: "1px dashed var(--color-paper-parchment, #e6e1d6)",
                              background: "transparent",
                              color: "var(--color-ink-light)",
                              cursor: "pointer",
                              padding: "1px 6px",
                              borderRadius: 2,
                              fontSize: 10,
                              fontFamily: "var(--font-mono, monospace)",
                            }}
                          >
                            + cite
                          </button>
                        ) : (
                          // Empty + read-only (or no workspace context):
                          // fall back to the pre-M2 "—" placeholder.
                          <span style={{ color: "var(--color-ink-light)", fontSize: 11 }}>
                            {row.cells[col.id] || "—"}
                          </span>
                        )
                      ) : col.type === "url" ? (
                        renderUrlCell(row.cells[col.id] || "")
                      ) : (
                        renderCellMarkdown(formatCell(row.cells[col.id] || "", col.type))
                      )}
                      {/* C4 — a figure that stands on a source shows a small marker; click shows the quote. */}
                      {!isCitation && !isEdit && row.citations?.[col.id] ? (
                        <CellSourceMarker citation={row.citations[col.id]!} />
                      ) : null}
                      {/* Audit Cross-cutting A — per-row delete only
                          shows in edit mode. Without edit mode the
                          row is a clean cell. */}
                      {showAffordances && col === columns[columns.length - 1] && (
                        <button
                          onClick={() => deleteRow(row.id)}
                          className="opacity-60 hover:opacity-100 transition-opacity"
                          aria-label="Delete row"
                          title="Delete row"
                          style={{
                            position: "absolute",
                            top: "50%",
                            right: 6,
                            transform: "translateY(-50%)",
                            border: "none",
                            background: "transparent",
                            color: "var(--color-semantic-error)",
                            cursor: "pointer",
                            padding: "1px 2px",
                            display: "inline-flex",
                            alignItems: "center",
                          }}
                        >
                          <X size={12} />
                        </button>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>

        {sortedRows.length === 0 && (
          <div
            className="text-block-aside"
            style={{
              padding: "12px 16px",
              textAlign: "center",
              color: "var(--color-ink-light)",
              borderBottom: "1px solid var(--color-block-divider)",
            }}
            aria-live="polite"
          >
            {locked ? "No rows" : "No rows yet. Use the pencil to add rows or columns."}
          </div>
        )}

        {/* Citation-Parity M2 — surface convert-column failures so
            the analyst knows why no pills appeared after click.
            Cleared the next time they invoke the convert action. */}
        {convertError && (
          <div
            data-testid="table-convert-error"
            style={{
              padding: "6px 12px",
              fontSize: 11,
              color: "var(--color-accent-red-dark, #b03030)",
              borderBottom: "1px solid var(--color-block-divider)",
            }}
          >
            Couldn&rsquo;t convert column: {convertError}
          </div>
        )}

        {/* Citation-Parity M2 — picker for empty citation cells. */}
        {pickerOpenFor && workspaceId && (
          <SourcePickerPopover
            workspaceId={workspaceId}
            x={pickerOpenFor.x}
            y={pickerOpenFor.y}
            onSelect={(source: SourceData) => {
              const refUrl = (source.reference as { url?: string } | null)?.url ?? "";
              // Rank = next available 1-based number for this column
              // in the current sortedRows order. Existing pills in the
              // column keep their ranks; we just append.
              const usedRanks = new Set(
                (rows || [])
                  .map((r) => r.citations?.[pickerOpenFor.colId]?.rank)
                  .filter((n): n is number => typeof n === "number")
              );
              let rank = 1;
              while (usedRanks.has(rank)) rank += 1;
              setCitationForCell(pickerOpenFor.rowId, pickerOpenFor.colId, {
                sourceId: source.id,
                sourceUrl: refUrl,
                sourceTitle: source.title ?? refUrl,
                rank,
              });
              setPickerOpenFor(null);
            }}
            onClose={() => setPickerOpenFor(null)}
          />
        )}

        {/* Audit Cross-cutting A — add-row + add-col only render in
            edit mode. Read-only mode is a clean grid. */}
        {showAffordances && (
          <button
            type="button"
            data-testid="table-add-row"
            onClick={addRow}
            aria-label="Add row"
            title="Add row"
            style={{
              width: "100%",
              padding: "4px",
              border: "none",
              background: "transparent",
              color: "var(--color-accent-amber-dark)",
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              borderTop: "1px dashed var(--color-accent-amber)",
            }}
          >
            <Plus size={14} />
          </button>
        )}

        {showAffordances && (
          <button
            type="button"
            data-testid="table-add-col"
            onClick={addColumn}
            aria-label="Add column"
            title="Add column"
            style={{
              position: "absolute",
              top: 0,
              right: 0,
              bottom: 0,
              width: 18,
              border: "none",
              background: "transparent",
              color: "var(--color-accent-amber-dark)",
              cursor: "pointer",
              display: "flex",
              alignItems: "flex-start",
              justifyContent: "center",
              paddingTop: 10,
              borderLeft: "1px dashed var(--color-accent-amber)",
            }}
          >
            <Plus size={14} />
          </button>
        )}
      </div>

      <Handle
        type="source"
        position={Position.Right}
        className="!bg-paper-parchment !border-paper-parchment !w-2 !h-2 opacity-0 hover:opacity-100"
      />
      <Handle
        type="target"
        position={Position.Left}
        className="!bg-paper-parchment !border-paper-parchment !w-2 !h-2 opacity-0 hover:opacity-100"
      />
    </div>
  );

  return (
    <BlockShell
      blockId={id}
      blockType="table"
      selected={!!selected}
      locked={locked}
      moeLabel={moeLabel}
      // Edit slot only when not skill-locked. The handler toggles
      // `editMode` so per-row X / per-col X / add-row / add-col show.
      extraSlots={!allColumnsAiLocked && !blockData.aiProvenance ? ["edit"] : undefined}
      onEdit={!allColumnsAiLocked && !blockData.aiProvenance ? onEditSlot : undefined}
      doubleClickToExpand={false}
    >
      {hasAiProvenance && blockData.aiProvenance ? (
        <AIProvenanceShell
          blockId={id}
          title={blockData.aiProvenance.title}
          locked={locked}
          provenance={{
            kind: "skill-run",
            runId: blockData.aiProvenance.skillRunId,
            skillName: blockData.aiProvenance.skillName,
            costUsd: blockData.aiProvenance.costUsd,
            durationMs: blockData.aiProvenance.durationMs,
            modelId: blockData.aiProvenance.modelId,
            completedAt: blockData.aiProvenance.completedAt,
            sourcesScraped: blockData.aiProvenance.sourcesScraped,
            verification: blockData.aiProvenance.verification,
          }}
          onTitleBarDoubleClick={handleToggleReveal}
          revealed={!!revealed}
        >
          {flatInner}
        </AIProvenanceShell>
      ) : hasMoeProvenance ? (
        <AIProvenanceShell
          blockId={id}
          title={blockData.title}
          provenance={{
            kind: "moe-spawn",
            sessionId: blockData.sessionId!,
            sourceMessageSequenceNum: blockData.sourceMessageSequenceNum!,
          }}
          onTitleBarDoubleClick={handleToggleReveal}
          revealed={!!revealed}
        >
          {flatInner}
        </AIProvenanceShell>
      ) : (
        flatInner
      )}
    </BlockShell>
  );
});

/* ── SWOT grid (Sprint 38B redesign) ──────────────────────────── */

function quadrantTint(category: SwotCategory): string {
  switch (category) {
    case "strengths":
      return "color-mix(in srgb, var(--color-semantic-success) 5%, var(--color-block-bg))";
    case "weaknesses":
      return "color-mix(in srgb, var(--color-semantic-warning) 5%, var(--color-block-bg))";
    case "opportunities":
      return "color-mix(in srgb, var(--color-semantic-info) 5%, var(--color-block-bg))";
    case "threats":
      return "color-mix(in srgb, var(--color-semantic-error) 5%, var(--color-block-bg))";
    default:
      return "var(--color-block-bg)";
  }
}

function quadrantEyebrow(category: SwotCategory): BlockHeaderEyebrowColor {
  switch (category) {
    case "strengths":
      return "success";
    case "weaknesses":
      return "warning";
    case "opportunities":
      return "info";
    case "threats":
      return "error";
    default:
      return "default";
  }
}

type SwotCategory = "strengths" | "weaknesses" | "opportunities" | "threats" | string;

function SwotGridLayout({
  blockData,
  gridConfig,
  columns,
  rows,
}: {
  blockData: TableBlockDataType;
  gridConfig: NonNullable<TableBlockDataType["gridConfig"]>;
  columns: TableColumnType[];
  rows: TableRowType[];
}) {
  const { rows: gridRows, cols: gridCols, groupColId, groups } = gridConfig;

  const bucketedByKey = new Map<string, TableRowType[]>();
  const uncategorized: TableRowType[] = [];
  for (const row of rows) {
    const key = row.cells[groupColId];
    if (key && groups.some((g) => g.key === key)) {
      const list = bucketedByKey.get(key) ?? [];
      list.push(row);
      bucketedByKey.set(key, list);
    } else {
      uncategorized.push(row);
    }
  }

  const displayCols = columns.filter((c) => c.id !== groupColId);
  const primaryCol = displayCols[0];
  const chipCols = displayCols.filter((c, i) => i > 0 && c.type !== "citation" && c.type !== "url");
  const citationCol = displayCols.find((c) => c.type === "citation");

  return (
    <div
      data-testid="table-grid-layout"
      data-grid-rows={gridRows}
      data-grid-cols={gridCols}
      style={{
        display: "grid",
        gridTemplateColumns: `repeat(${gridCols}, minmax(0, 1fr))`,
        gridTemplateRows: `repeat(${gridRows}, auto)`,
        gap: 8,
        padding: 8,
        background: "transparent",
      }}
    >
      {groups.map((group) => {
        const groupRows = bucketedByKey.get(group.key) ?? [];
        const eyebrowColor = quadrantEyebrow(group.key as SwotCategory);
        const tint = quadrantTint(group.key as SwotCategory);
        return (
          <div
            key={group.key}
            data-testid="table-grid-cell"
            data-group-key={group.key}
            data-group-position={group.position}
            style={{
              gridRow: Math.floor(group.position / gridCols) + 1,
              gridColumn: (group.position % gridCols) + 1,
              background: tint,
              padding: "10px 12px",
              minHeight: 100,
              display: "flex",
              flexDirection: "column",
              gap: 8,
              border: "1px solid var(--color-block-border)",
              borderRadius: 4,
            }}
          >
            <div
              data-testid="table-grid-cell-title"
              className="text-block-eyebrow"
              data-eyebrow-color={eyebrowColor}
              style={{
                color: getEyebrowColorVar(eyebrowColor),
              }}
            >
              {group.title}
            </div>
            {groupRows.length === 0 ? (
              <div
                className="text-block-aside"
                style={{
                  fontSize: 11,
                  color: "var(--color-ink-light)",
                }}
              >
                No items
              </div>
            ) : (
              groupRows.map((row) => (
                <GridBullet
                  key={row.id}
                  row={row}
                  primaryCol={primaryCol}
                  chipCols={chipCols}
                  citationCol={citationCol}
                />
              ))
            )}
          </div>
        );
      })}
      {uncategorized.length > 0 && (
        <div
          data-testid="table-grid-uncategorized"
          style={{
            gridColumn: `1 / span ${gridCols}`,
            background: "var(--color-paper-cream, var(--color-block-bg-alt))",
            padding: "8px 12px",
            border: "1px solid var(--color-block-border)",
            borderRadius: 4,
          }}
        >
          <div
            className="text-block-eyebrow"
            style={{ color: "var(--color-ink-light)", marginBottom: 4 }}
          >
            Uncategorized ({uncategorized.length})
          </div>
          {uncategorized.map((row) => (
            <GridBullet
              key={row.id}
              row={row}
              primaryCol={primaryCol}
              chipCols={chipCols}
              citationCol={citationCol}
            />
          ))}
        </div>
      )}
      <span hidden aria-hidden data-block-type={blockData.type} />
    </div>
  );
}

function GridBullet({
  row,
  primaryCol,
  chipCols,
  citationCol,
}: {
  row: TableRowType;
  primaryCol: TableColumnType | undefined;
  chipCols: TableColumnType[];
  citationCol: TableColumnType | undefined;
}) {
  return (
    <div
      data-testid="table-grid-bullet"
      data-row-id={row.id}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 4,
        paddingBottom: 4,
        borderBottom: "1px dotted var(--color-block-divider)",
      }}
    >
      <div style={{ display: "flex", alignItems: "flex-start", gap: 6 }}>
        <span
          className="text-block-dense"
          style={{
            color: "var(--color-ink-dark)",
            lineHeight: 1.4,
            flex: 1,
            fontSize: 12,
          }}
        >
          {primaryCol ? row.cells[primaryCol.id] || "" : ""}
        </span>
        {citationCol && row.citations?.[citationCol.id] && (
          <span style={{ flexShrink: 0, paddingTop: 1 }}>
            <CitationPill citation={row.citations[citationCol.id]} />
          </span>
        )}
      </div>
      {chipCols.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
          {chipCols.map((c) => {
            const v = row.cells[c.id];
            if (!v) return null;
            return (
              <span
                key={c.id}
                data-chip-col={c.id}
                style={{
                  fontFamily: "var(--font-mono)",
                  fontSize: 9,
                  padding: "1px 5px",
                  borderRadius: 2,
                  background: "var(--color-block-bg-alt)",
                  color: "var(--color-ink-medium)",
                  border: "1px solid var(--color-block-divider)",
                }}
                title={c.name}
              >
                {c.name}: {v}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

function getEyebrowColorVar(c: BlockHeaderEyebrowColor): string {
  switch (c) {
    case "info":
      return "var(--color-semantic-info)";
    case "success":
      return "var(--color-semantic-success)";
    case "warning":
      return "var(--color-semantic-warning)";
    case "error":
      return "var(--color-semantic-error)";
    default:
      return "var(--color-ink-light)";
  }
}
