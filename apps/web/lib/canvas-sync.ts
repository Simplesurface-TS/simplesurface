import type { Node, Edge } from "@xyflow/react";
import { MarkerType } from "@xyflow/react";
import type { CanvasBlock, CanvasConnection } from "@simplesurface/shared";
import { RESIZE_POLICY } from "./canvas-resize-policy";

/**
 * Sprint 15 — transient signed-URL cache for image blocks.
 *
 * The extract-region API call returns a `signedUrl` valid for ~1h.
 * We persist only the GCS object path on the canvas block (via
 * `data.gcsPath`) so the persisted state survives reload, but
 * we ALSO want the freshly-extracted image to render immediately
 * without a round-trip back to the server.
 *
 * This module-level Map holds the transient URLs by block id.
 * Lost on page reload — Sprint 15.X.N can wire a "Refresh signed
 * URL" endpoint keyed by gcsPath so a stale block recovers its
 * preview after expiry.
 */
const SIGNED_URL_CACHE = new Map<string, string>();

export function setBlockSignedUrl(blockId: string, signedUrl: string): void {
  SIGNED_URL_CACHE.set(blockId, signedUrl);
}

export function getBlockSignedUrl(blockId: string): string | undefined {
  return SIGNED_URL_CACHE.get(blockId);
}

export function clearBlockSignedUrls(): void {
  SIGNED_URL_CACHE.clear();
}

const BLOCK_TYPE_TO_NODE_TYPE: Record<string, string> = {
  text: "textBlock",
  table: "tableBlock",
  note: "noteBlock",
  file: "fileBlock",
  group: "groupBlock",
  researchPrompt: "researchPromptBlock",
  // Sprint 26.2 — research / market-sizing / swot skill results now
  // route to `tableBlock` via the unified `type: "table" + aiProvenance`
  // shape (migrated on read by `migrateBlocks`). The bespoke
  // researchResultTable / marketSizingResultTable / swotResultTable
  // entries are gone with their node files.
  // Sprint 16.5 §3.5 Day 4 — refusal transparency on the refused branch.
  skillRefusal: "skillRefusalBlock",
  // Sprint 15 — image blocks render extracted PDF regions.
  image: "imageBlock",
  // Sprint 37B — chart blocks (bar / line / pie) from Moe skills.
  chart: "chartBlock",
  // First-class code primitive (analyst-spawned or Moe spawn_canvas_block).
  code: "codeBlock",
};

/**
 * Convert canvas store blocks → ReactFlow nodes.
 *
 * Sprint 17.8 #4 — `selectedId` (optional): when provided, the
 * matching node renders selected:true. Used by the canvas-area
 * sync effect to land the freshly-created block selected so the
 * user has a clear "this is your new block" cue alongside the
 * setCenter pan. Other call sites omit it (selection state is
 * otherwise owned by ReactFlow's internal node-state machinery).
 */
/**
 * Phase 9E (a11y) — a content-derived label for the React Flow node wrapper.
 * Without it a screen reader announces React Flow's generic "Node N of M",
 * making the analyst's deliverables opaque to AT. We surface the block kind
 * plus its title/caption when present (e.g. "SWOT analysis: Tata Motors"),
 * read defensively since the kind→fields mapping is a wide union.
 */
const BLOCK_TYPE_LABEL: Record<string, string> = {
  text: "Text block",
  table: "Table",
  note: "Note",
  file: "File",
  group: "Group",
  researchPrompt: "Skill prompt",
  skillRefusal: "Skill refusal",
  image: "Image",
  chart: "Chart",
};

function nodeAriaLabel(data: CanvasBlock["data"]): string {
  const kind = BLOCK_TYPE_LABEL[data.type] ?? "Block";
  const d = data as { title?: unknown; caption?: unknown };
  const heading =
    (typeof d.title === "string" && d.title.trim()) ||
    (typeof d.caption === "string" && d.caption.trim()) ||
    "";
  return heading ? `${kind}: ${heading}` : kind;
}

function orderBlocksForReactFlow(blocks: CanvasBlock[]): CanvasBlock[] {
  const byId = new Map(blocks.map((block) => [block.id, block]));
  const ordered: CanvasBlock[] = [];
  const visited = new Set<string>();
  const visiting = new Set<string>();

  const visit = (block: CanvasBlock) => {
    if (visited.has(block.id)) return;
    if (visiting.has(block.id)) return;

    visiting.add(block.id);
    const parent = block.parentId ? byId.get(block.parentId) : undefined;
    if (parent) visit(parent);
    visiting.delete(block.id);
    visited.add(block.id);
    ordered.push(block);
  };

  for (const block of blocks) visit(block);
  return ordered;
}

/**
 * The node height React Flow draws. A resizable block is drawn at its stored height and its content fills it (the
 * resize frame then sits on the block's edges). A block that can't be resized, or a table or note the analyst has
 * "revealed" to its full length, sizes to its content.
 */
function nodeHeight(block: CanvasBlock): number | undefined {
  const data = block.data;
  if (data.type === "group") return data.collapsed ? 44 : block.height;
  if (!RESIZE_POLICY[data.type]) return undefined;
  if ("revealed" in data && data.revealed) return undefined;
  return block.height;
}

export function blocksToNodes(
  blocks: CanvasBlock[],
  selectedId?: string | null,
  /** K4 — other people's shared blocks on my canvas: drawn locked, still moved (their place is mine). */
  foreign?: ReadonlySet<string>
): Node[] {
  const byId = new Map(blocks.map((block) => [block.id, block]));

  const isHiddenByCollapsedAncestor = (block: CanvasBlock): boolean => {
    const visited = new Set<string>();
    let parentId = block.parentId;

    while (parentId && !visited.has(parentId)) {
      visited.add(parentId);
      const parent = byId.get(parentId);
      if (!parent) return false;
      if (parent.data.type === "group" && parent.data.collapsed) return true;
      parentId = parent.parentId;
    }

    return false;
  };

  return orderBlocksForReactFlow(blocks).map((block) => ({
    id: block.id,
    type: BLOCK_TYPE_TO_NODE_TYPE[block.data.type] || "textBlock",
    position: { x: block.x, y: block.y },
    // Phase 9E (a11y) — content-derived label so AT announces the artifact,
    // not React Flow's generic "Node N of M".
    ariaLabel: nodeAriaLabel(block.data),
    data: {
      blockData: block.data,
      tags: block.tags,
      locked: block.locked || (foreign?.has(block.id) ?? false),
      width: block.width,
      height: block.height,
      sourceIds: block.sourceIds ?? [],
      // Sprint 15 — pass the transient signed URL for image blocks
      // through to the node so <ImageBlockNode> can render the
      // freshly-extracted image without a round-trip. Undefined
      // for non-image blocks; that's fine, the node ignores it.
      signedUrl: block.data.type === "image" ? getBlockSignedUrl(block.id) : undefined,
    },
    draggable: !block.locked,
    selectable: true,
    selected: selectedId ? block.id === selectedId : undefined,
    parentId: block.parentId || undefined,
    extent: block.parentId ? "parent" : undefined,
    expandParent: Boolean(block.parentId),
    hidden: isHiddenByCollapsedAncestor(block),
    zIndex: block.data.type === "group" ? 0 : block.parentId ? 1 : undefined,
    // React Flow positive-match drag selector. When `dragHandle` is set,
    // xyflow ONLY starts a node drag from elements whose ancestry matches
    // the selector — every other surface is non-draggable by definition.
    // This neutralizes the `nodrag`-ancestor walk that previously aborted
    // drag-starts on the Grip button (the Grip lives inside the
    // FloatingPanel, which itself carried a `nodrag` class for legacy
    // reasons). The Grip slot button carries `block-shell-drag-handle`
    // so xyflow sees a positive match on pointer-down.
    dragHandle: ".block-shell-drag-handle",
    style: {
      width: block.width,
      height: nodeHeight(block),
    },
  }));
}

/**
 * Convert canvas store connections → ReactFlow edges
 *
 * Sprint 22 (H1 dark-mode audit) — edge stroke + label colors moved
 * to design tokens. Pre-22 the stroke was hardcoded `#DED4C2` (paper-
 * parchment in light mode) and the label fills were hardcoded
 * `#6B6B6B` / `#FFF8F0` — all of which became invisible/illegible
 * in dark mode where the paper-parchment is `#3D3730`. Tokens render
 * via CSS variable fallbacks so both modes inherit the right contrast.
 *
 * React Flow accepts `var(--token)` strings on stroke/fill — verified
 * in the canvas E2E suite. Marker colors also accept var() but the
 * SVG marker resolves once at render, so dark-mode toggling at runtime
 * needs the user to refresh — acceptable trade-off vs running an
 * effect to re-color markers on theme change.
 */
export function connectionsToEdges(connections: CanvasConnection[]): Edge[] {
  return connections.map((conn) => ({
    id: conn.id,
    source: conn.fromBlockId,
    target: conn.toBlockId,
    label: conn.label || "",
    type: "default",
    style: { stroke: "var(--color-paper-parchment)", strokeWidth: 1.5 },
    markerEnd: {
      type: MarkerType.ArrowClosed,
      color: "var(--color-paper-parchment)",
      width: 12,
      height: 12,
    },
    labelStyle: { fill: "var(--color-ink-medium)", fontSize: 12, fontFamily: "Inter" },
    labelBgStyle: { fill: "var(--color-paper-white)", fillOpacity: 0.9 },
    labelBgPadding: [4, 8] as [number, number],
    labelBgBorderRadius: 2,
  }));
}

/** Map ReactFlow node type back to block type */
export function nodeTypeToBlockType(nodeType: string): string {
  const map: Record<string, string> = {
    textBlock: "text",
    tableBlock: "table",
    noteBlock: "note",
    fileBlock: "file",
    groupBlock: "group",
    researchPromptBlock: "researchPrompt",
    imageBlock: "image",
    chartBlock: "chart",
    codeBlock: "code",
  };
  return map[nodeType] || "text";
}
